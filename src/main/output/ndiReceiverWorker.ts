/**
 * NDI receiver process (an Electron utility process): discovers sources on the network and receives
 * the ones the studio scene and the control window need.
 *
 * Video never passes through the main process. Main hands this process one MessagePort per window
 * (studio, control) and frames go straight to it; measured on Windows, an 8 MB 1080p frame costs the
 * sender ~7.7 ms to post, which on the main thread made the whole app and the studio output stutter.
 * Opaque sources arrive as UYVY (half the bytes of RGBA, and what NDI decodes to anyway); the studio
 * window converts them on the GPU.
 *
 * Pictures the studio shows (and the live monitor) are captured with blocking receives: each frame is
 * taken the moment it arrives, so the source's cadence survives (measured with a steady 29.97 fps
 * source: 33.5 ± 1.5 ms between frames, where a frame-synchronizer polled at 60 Hz gave 18/48 ms
 * judder). Blocking calls hold a libuv pool thread each, which is why this runs in its own process
 * with a larger pool. Thumbnails use a cheap frame-synchronizer on NDI's low-bandwidth stream, and
 * audio a separate audio-only receiver whose frame-synchronizer resamples to 48 kHz stereo.
 */
import type { MessagePortMain } from 'electron';
import type { NdiPortAck, NdiPortMessage, NdiReceiveStatus, NdiSourceInfo } from '../../shared/ndiStudio';
import { fitSize, packRows, packedRowBytes, toPreviewRgba, type NdiPixelFormat } from '../../shared/pixelFormats';
import { AudioClock } from './audioMixer';
import { toPlanarStereo } from './frameScale';
import {
  FULL_MAX_HEIGHT, FULL_MAX_WIDTH, LIVE_PREVIEW_MAX_HEIGHT, LIVE_PREVIEW_MAX_WIDTH, PORT_ACK_TIMEOUT_MS, TICK_MS,
  THUMB_INTERVAL_MS, THUMB_MAX_HEIGHT, THUMB_MAX_WIDTH, type FromNdiReceiver, type NdiWatch, type ToNdiReceiver,
} from './ndiReceiverProtocol';

type GrandiModule = typeof import('grandi');
type NativeReceiver = import('grandi').Receiver;
type NativeFrameSync = import('grandi').FrameSync;
type NativeFinder = import('grandi').Finder;

/** Blocking receive for full frames and live previews; a polled frame-sync for thumbnails. */
type VideoMode = 'direct' | 'sync';

interface AudioLink {
  rx: NativeReceiver | null;
  sync: NativeFrameSync | null;
  creating: Promise<void> | null;
  busy: boolean;
  closed: boolean;
  clock: AudioClock;
  start: number;
  lastPull: number;
}

interface Receiver {
  name: string;
  watch: NdiWatch;
  mode: VideoMode;
  rx: NativeReceiver | null;
  sync: NativeFrameSync | null;
  creating: Promise<void> | null;
  busy: boolean;
  lastStamp: bigint | null;
  lastPreview: number;
  lastProbe: number;
  framesThisSecond: number;
  fps: number;
  width: number;
  height: number;
  audio: AudioLink | null;
  error: string | null;
  closed: boolean;
}

const parent = process.parentPort;
if (!parent) throw new Error('ndiReceiverWorker must run in a utility process');
const post = (message: FromNdiReceiver) => parent.postMessage(message);

let grandi: GrandiModule | null = null;
let loading: Promise<void> | null = null;
let finder: NativeFinder | null = null;
let creatingFinder: Promise<void> | null = null;
let discover = false;
let stopping = false;
let lastSources = '';
const receivers = new Map<string, Receiver>();
let tickTimer: ReturnType<typeof setInterval> | null = null;
let slowTimer: ReturnType<typeof setInterval> | null = null;

function errorText(error: unknown): string { return String((error as Error)?.message ?? error); }

// ─── Window ports: one frame in flight per source, the newest one waiting ─────────────────────

interface PortLink { port: MessagePortMain; inFlight: Map<string, number>; pending: Map<string, NdiPortMessage> }
const links: Partial<Record<'studio' | 'control', PortLink>> = {};
/** Windows showing live-source slides, by webContents id (projectors, NDI Program, the control preview). */
const slideLinks = new Map<number, PortLink>();

function attachSlides(id: number, port: MessagePortMain): void {
  const previous = slideLinks.get(id);
  if (previous) { try { previous.port.close(); } catch { /* gone */ } }
  const link = linkFor(port);
  slideLinks.set(id, link);
  port.on('close', () => { if (slideLinks.get(id) === link) slideLinks.delete(id); });
  port.start();
}

function detachSlides(id: number): void {
  const link = slideLinks.get(id);
  slideLinks.delete(id);
  try { link?.port.close(); } catch { /* gone */ }
}

function linkFor(port: MessagePortMain): PortLink {
  const link: PortLink = { port, inFlight: new Map(), pending: new Map() };
  port.on('message', (event) => {
    const ack = event.data as NdiPortAck;
    if (!ack || ack.type !== 'ack' || typeof ack.source !== 'string') return;
    link.inFlight.delete(ack.source);
    const next = link.pending.get(ack.source);
    if (next) { link.pending.delete(ack.source); deliver(link, next); }
  });
  return link;
}

function attach(target: 'studio' | 'control', port: MessagePortMain): void {
  const previous = links[target];
  if (previous) { try { previous.port.close(); } catch { /* gone */ } }
  const link = linkFor(port);
  links[target] = link;
  port.on('close', () => { if (links[target] === link) delete links[target]; });
  port.start();
}

function deliver(link: PortLink, message: NdiPortMessage): void {
  link.inFlight.set(message.source, performance.now());
  try { link.port.postMessage(message); } catch { link.inFlight.delete(message.source); }
}

/** Sends now, or keeps the frame as the newest waiting one while the window is still drawing. */
function sendTo(target: 'studio' | 'control', message: NdiPortMessage): void {
  const link = links[target];
  if (link) sendOn(link, message);
}

function sendOn(link: PortLink, message: NdiPortMessage): void {
  const sentAt = link.inFlight.get(message.source);
  if (sentAt !== undefined && performance.now() - sentAt < PORT_ACK_TIMEOUT_MS) { link.pending.set(message.source, message); return; }
  deliver(link, message);
}

// ─── NDI ──────────────────────────────────────────────────────────────────────────────────────

function load(): Promise<void> {
  loading ??= (async () => {
    const mod = await import('grandi');
    if (!mod.isSupportedCPU()) throw new Error('This CPU is not supported by NDI');
    grandi = mod;
    post({ type: 'ready', ndiVersion: String(mod.version()) });
  })();
  return loading;
}

/** Receivers resolve sources through discovery, so the finder runs whenever anything is received. */
async function ensureFinder(needed: boolean): Promise<void> {
  if (!needed) {
    if (finder) { try { finder.destroy(); } catch { /* gone */ } finder = null; lastSources = ''; }
    return;
  }
  if (finder || creatingFinder) return;
  creatingFinder = (async () => {
    const created = await grandi!.find({ showLocalSources: true });
    if (stopping) { created.destroy(); return; }
    finder = created;
  })().finally(() => { creatingFinder = null; });
  await creatingFinder;
}

function publishSources(): void {
  if (!finder) return;
  let sources: NdiSourceInfo[] = [];
  try { sources = finder.sources().map((s) => ({ name: String(s.name), ...(s.urlAddress ? { urlAddress: String(s.urlAddress) } : {}) })); }
  catch { return; }
  sources.sort((a, b) => a.name.localeCompare(b.name));
  const key = JSON.stringify(sources);
  if (key === lastSources) return;
  lastSources = key;
  post({ type: 'sources', sources });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Destroys native handles once no capture is running on them (a blocking receive returns within 250 ms). */
function closeHandles(owner: { busy: boolean; creating: Promise<void> | null; closed: boolean; rx: NativeReceiver | null; sync: NativeFrameSync | null }): void {
  owner.closed = true;
  const { sync, rx } = owner;
  owner.sync = null;
  owner.rx = null;
  const destroy = () => {
    try { sync?.destroy(); } catch { /* gone */ }
    try { rx?.destroy(); } catch { /* gone */ }
  };
  if (owner.busy || owner.creating) {
    void (async () => {
      await owner.creating?.catch(() => {});
      while (owner.busy) await sleep(10);
      destroy();
    })();
  } else destroy();
}

function closeReceiver(receiver: Receiver): void {
  if (receiver.audio) closeHandles(receiver.audio);
  receiver.audio = null;
  closeHandles(receiver);
}

function videoMode(watch: NdiWatch): VideoMode { return watch.full || watch.slides || watch.preview === 'live' ? 'direct' : 'sync'; }

function openReceiver(receiver: Receiver): void {
  receiver.creating = (async () => {
    try {
      const ndi = grandi!;
      const direct = receiver.mode === 'direct';
      const rx = await ndi.receive({
        source: receiver.watch.source,
        // Opaque sources come as UYVY (what NDI decodes to, no conversion); alpha sources as RGBA/BGRA.
        colorFormat: ndi.ColorFormat.UYVY_RGBA,
        // Thumbnails can use NDI's low-bandwidth proxy stream; the scene and the live monitor need the full one.
        bandwidth: direct ? ndi.Bandwidth.Highest : ndi.Bandwidth.Lowest,
        allowVideoFields: false,
        name: 'WPA Studio',
      });
      if (receiver.closed || stopping) { rx.destroy(); return; }
      if (!direct) {
        const sync = await ndi.frameSync(rx);
        if (receiver.closed || stopping) { sync.destroy(); rx.destroy(); return; }
        receiver.sync = sync;
      }
      receiver.rx = rx;
      receiver.error = null;
      if (direct) void captureLoop(receiver);
    } catch (error) {
      receiver.error = errorText(error);
    }
  })().finally(() => { receiver.creating = null; });
}

function openAudio(receiver: Receiver): void {
  const link: AudioLink = { rx: null, sync: null, creating: null, busy: false, closed: false, clock: new AudioClock(), start: performance.now(), lastPull: 0 };
  receiver.audio = link;
  link.creating = (async () => {
    try {
      const ndi = grandi!;
      const rx = await ndi.receive({ source: receiver.watch.source, bandwidth: ndi.Bandwidth.AudioOnly, allowVideoFields: false, name: 'WPA Studio audio' });
      if (link.closed || stopping) { rx.destroy(); return; }
      const sync = await ndi.frameSync(rx);
      if (link.closed || stopping) { sync.destroy(); rx.destroy(); return; }
      link.rx = rx;
      link.sync = sync;
      link.start = performance.now();
      link.clock = new AudioClock();
    } catch (error) {
      receiver.error = errorText(error);
    }
  })().finally(() => { link.creating = null; });
}

async function configure(nextDiscover: boolean, watches: NdiWatch[]): Promise<void> {
  discover = nextDiscover;
  if (!discover && watches.length === 0) {
    for (const receiver of receivers.values()) closeReceiver(receiver);
    receivers.clear();
    await ensureFinder(false);
    return;
  }
  await load();
  if (stopping) return;
  await ensureFinder(true);
  const wanted = new Map(watches.map((w) => [w.source.name, w]));
  for (const [name, receiver] of receivers) {
    const watch = wanted.get(name);
    if (!watch || videoMode(watch) !== receiver.mode || (watch.source.urlAddress ?? '') !== (receiver.watch.source.urlAddress ?? '')) {
      closeReceiver(receiver);
      receivers.delete(name);
    } else {
      receiver.watch = watch;
      if (watch.audio && !receiver.audio) openAudio(receiver);
      if (!watch.audio && receiver.audio) { closeHandles(receiver.audio); receiver.audio = null; }
    }
  }
  for (const [name, watch] of wanted) {
    if (receivers.has(name)) continue;
    const receiver: Receiver = {
      name, watch, mode: videoMode(watch), rx: null, sync: null, creating: null, busy: false, lastStamp: null, lastPreview: 0, lastProbe: 0,
      framesThisSecond: 0, fps: 0, width: 0, height: 0, audio: null, error: null, closed: false,
    };
    receivers.set(name, receiver);
    openReceiver(receiver);
    if (watch.audio) openAudio(receiver);
  }
  tickTimer ??= setInterval(tick, TICK_MS);
  slowTimer ??= setInterval(slowTick, 1000);
  publishSources();
}

function pixelFormat(fourCC: number): NdiPixelFormat | null {
  const f = grandi!.FourCC;
  switch (fourCC) {
    case f.UYVY: return 'uyvy';
    case f.RGBA: return 'rgba';
    case f.RGBX: return 'rgbx';
    case f.BGRA: return 'bgra';
    case f.BGRX: return 'bgrx';
    default: return null;
  }
}

type VideoFrame = import('grandi').ReceivedVideoFrame;

/** Sends one new source frame on: full quality to the studio, a scaled picture to the control window. */
function handleFrame(receiver: Receiver, frame: VideoFrame, now: number): void {
  const format = pixelFormat(frame.fourCC);
  if (!format || !frame.data || !frame.xres || !frame.yres || receiver.closed) return;
  const width = frame.xres, height = frame.yres;
  const rowBytes = packedRowBytes(format, width);
  const stride = frame.lineStrideBytes || rowBytes;
  receiver.width = width;
  receiver.height = height;
  receiver.framesThisSecond++;
  const { full, preview } = receiver.watch;
  const toSlides = !!receiver.watch.slides && slideLinks.size > 0;
  if ((full && links.studio) || toSlides) {
    let message: NdiPortMessage;
    if (width > FULL_MAX_WIDTH || height > FULL_MAX_HEIGHT) {
      // Rare (4K sources): scaled down to RGBA on the CPU rather than sending 33 MB frames.
      message = { type: 'frame', source: receiver.name, format: 'rgba', ...toPreviewRgba(format, frame.data, width, height, stride, FULL_MAX_WIDTH, FULL_MAX_HEIGHT) };
    } else {
      // A tightly packed buffer of its own is posted as it is; anything else is packed first (posting a
      // view would serialize its whole backing store).
      const whole = stride === rowBytes && frame.data.byteOffset === 0 && frame.data.byteLength === frame.data.buffer.byteLength;
      const data = whole ? frame.data : packRows(frame.data, rowBytes, height, stride);
      message = { type: 'frame', source: receiver.name, format, width, height, data };
    }
    if (full) sendTo('studio', message);
    if (toSlides) for (const link of slideLinks.values()) sendOn(link, message);
  }
  const previewMode = preview && links.control ? preview : null;
  if (previewMode === 'live' || (previewMode === 'thumb' && now - receiver.lastPreview >= THUMB_INTERVAL_MS)) {
    receiver.lastPreview = now;
    const [maxW, maxH] = previewMode === 'live' ? [LIVE_PREVIEW_MAX_WIDTH, LIVE_PREVIEW_MAX_HEIGHT] : [THUMB_MAX_WIDTH, THUMB_MAX_HEIGHT];
    const size = fitSize(width, height, maxW, maxH);
    sendTo('control', { type: 'preview', source: receiver.name, format: 'rgba', ...toPreviewRgba(format, frame.data, width, height, stride, size.width, size.height) });
  }
}

/** Direct mode: every frame is taken as it arrives (the call waits up to 250 ms on a pool thread). */
async function captureLoop(receiver: Receiver): Promise<void> {
  while (!receiver.closed && !stopping) {
    const rx = receiver.rx;
    if (!rx) return;
    receiver.busy = true;
    const started = performance.now();
    let frame: VideoFrame | null = null;
    try { frame = await rx.video(250); } catch { /* timeout: no frame within 250 ms */ } finally { receiver.busy = false; }
    if (frame?.type === 'video') {
      try { handleFrame(receiver, frame, performance.now()); } catch (error) { receiver.error = errorText(error); }
    } else if (performance.now() - started < 5) {
      // A receive that fails at once (not a timeout) must not spin.
      await sleep(50);
    }
  }
}

/** Sync mode (thumbnails): the frame-sync returns the latest frame at once; only new ones are used. */
async function pollThumbnail(receiver: Receiver, now: number): Promise<void> {
  const sync = receiver.sync;
  const due = receiver.watch.preview && links.control ? now - receiver.lastPreview >= THUMB_INTERVAL_MS : now - receiver.lastProbe >= 1000;
  if (!sync || !due) return;
  receiver.lastProbe = now;
  const frame = await sync.video(grandi!.FrameType.Progressive);
  if (frame.type !== 'video') return;
  const stamp = frame.timestamp ?? frame.timecode ?? null;
  if (stamp !== null && stamp === receiver.lastStamp && receiver.lastPreview !== 0) return;
  receiver.lastStamp = stamp;
  handleFrame(receiver, frame, now);
}

/** Received audio in ~20 ms blocks, resampled by the audio receiver's frame-sync to 48 kHz stereo. */
async function pullAudio(receiver: Receiver, link: AudioLink, now: number): Promise<void> {
  const sync = link.sync;
  if (!sync || now - link.lastPull < 20) return;
  link.lastPull = now;
  const samples = link.clock.due(now - link.start);
  // Sources without audio would only add silence to the mix.
  if (samples <= 0 || !sync.audioFormat()) return;
  const block = await sync.audio({ sampleRate: 48_000, channels: 2, samples });
  if (link.closed || block.samples <= 0) return;
  const planar = toPlanarStereo(block.data, block.channels, block.samples, block.channelStrideInBytes);
  post({ type: 'audio', source: receiver.name, data: planar.buffer as ArrayBuffer });
}

function tick(): void {
  if (stopping) return;
  const now = performance.now();
  for (const receiver of receivers.values()) {
    if (receiver.mode === 'sync' && !receiver.busy && receiver.sync) {
      receiver.busy = true;
      pollThumbnail(receiver, now).catch((error: unknown) => { receiver.error = errorText(error); })
        .finally(() => { receiver.busy = false; });
    }
    const link = receiver.audio;
    if (link && !link.busy && link.sync) {
      link.busy = true;
      pullAudio(receiver, link, now).catch((error: unknown) => { receiver.error = errorText(error); })
        .finally(() => { link.busy = false; });
    }
  }
}

function slowTick(): void {
  if (stopping) return;
  if (discover || receivers.size) publishSources();
  const statuses: Record<string, NdiReceiveStatus> = {};
  for (const receiver of receivers.values()) {
    receiver.fps = receiver.framesThisSecond;
    receiver.framesThisSecond = 0;
    let connected = false;
    let audio: NdiReceiveStatus['audio'] = null;
    try { connected = (receiver.rx?.connections() ?? 0) > 0; } catch { /* best effort */ }
    try { audio = receiver.audio?.sync?.audioFormat() ?? null; } catch { /* best effort */ }
    statuses[receiver.name] = { connected, width: receiver.width, height: receiver.height, fps: receiver.fps, audio, error: receiver.error };
  }
  post({ type: 'status', statuses });
}

async function stop(): Promise<void> {
  stopping = true;
  if (tickTimer) clearInterval(tickTimer);
  if (slowTimer) clearInterval(slowTimer);
  tickTimer = slowTimer = null;
  for (const receiver of receivers.values()) closeReceiver(receiver);
  receivers.clear();
  for (const link of Object.values(links)) { try { link?.port.close(); } catch { /* gone */ } }
  await creatingFinder?.catch(() => {});
  try { finder?.destroy(); } catch { /* gone */ }
  finder = null;
  // Let pending native destroys (after a blocking receive returns) finish before the process exits.
  setTimeout(() => process.exit(0), 400);
}

let queue: Promise<void> = Promise.resolve();
parent.on('message', (event) => {
  const message = event.data as ToNdiReceiver;
  if (stopping || !message || typeof message !== 'object') return;
  if (message.type === 'configure') {
    const watches = Array.isArray(message.watches) ? message.watches.filter((w) => w && typeof w.source?.name === 'string').slice(0, 16) : [];
    // Configurations apply in order; a failure to load the library is fatal for this machine.
    queue = queue.then(() => configure(!!message.discover, watches)).catch((error: unknown) => {
      const fatal = !grandi;
      if (fatal) loading = null;
      post({ type: 'error', message: errorText(error), fatal });
    });
  } else if (message.type === 'attach') {
    const [port] = event.ports;
    if (port && (message.target === 'studio' || message.target === 'control')) attach(message.target, port);
    else if (port && message.target === 'slides' && Number.isInteger(message.id)) attachSlides(message.id!, port);
  } else if (message.type === 'detach') {
    if (Number.isInteger(message.id)) detachSlides(message.id);
  } else if (message.type === 'stop') {
    void stop();
  }
});
