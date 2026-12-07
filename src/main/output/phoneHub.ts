import dgram from 'node:dgram';
import net from 'node:net';
import {
  LINK_AUDIO, LINK_FLAG_KEY, LINK_HELLO, LINK_STATS, LINK_VIDEO, LinkParser, buildMdnsQuery, encodeLinkControl,
  parseMdnsResponse, pcm16MonoToPlanarStereo, phoneKey,
  type PhoneLinkState, type PhoneSourceInfo, type PhoneStatus, type PhoneVideoMessage, type PhoneVideoTarget,
} from '../../shared/phoneLink';

/**
 * Phone cameras (Kadraj app): finds them with mDNS, keeps one TCP connection per phone that some
 * window needs, and forwards each compressed video packet to the windows that show it. Packets are
 * a few tens of kB (hardware H.264), so passing them through main costs nothing next to raw NDI
 * frames; decoding happens in the windows (WebCodecs, hardware).
 */

export interface PhoneHubOptions {
  onState: (state: PhoneLinkState) => void;
  onVideo: (target: PhoneVideoTarget, message: PhoneVideoMessage) => void;
  /** Planar stereo float32 at 48 kHz from the phone chosen as the studio's sound. */
  onAudio: (block: Float32Array) => void;
  connect?: (port: number, host: string) => net.Socket;
  createUdp?: () => dgram.Socket;
  now?: () => number;
  /**
   * Addresses of phones this computer has found (mDNS) or the user added, kept across launches. Only
   * these are connected to: a phone address that comes from a presentation file is not enough.
   */
  known?: { load(): string[]; save(keys: string[]): void };
}

/** Status of a phone that is needed but not known yet (see PhoneHubOptions.known). */
export const PHONE_UNKNOWN_ERROR = 'Waiting for this phone on the network. Open the Kadraj app, or add it by address.';
const MAX_KNOWN = 64;

interface Link {
  source: PhoneSourceInfo;
  socket: net.Socket | null;
  parser: LinkParser;
  status: PhoneStatus;
  codec: 'h264' | 'hevc';
  frames: number;
  bytes: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
  retryDelay: number;
  closed: boolean;
}

const DISCOVERY_INTERVAL = 3000;
/** A phone that stops answering mDNS disappears from the list after this long. */
const DISCOVERY_TTL = 12_000;
const RETRY_MIN = 1000;
const RETRY_MAX = 5000;

const idleStatus = (): PhoneStatus => ({
  connected: false, width: 0, height: 0, fps: 0, kbps: 0, codec: '', audio: false,
  batteryLevel: null, batteryTemp: null, thermal: null, error: null,
});

export class PhoneHub {
  private readonly opts: PhoneHubOptions;
  private discovery = false;
  private udp: dgram.Socket | null = null;
  private discoveryTimer: ReturnType<typeof setInterval> | null = null;
  private readonly found = new Map<string, { source: PhoneSourceInfo; seen: number }>();
  private readonly manual = new Map<string, PhoneSourceInfo>();
  private readonly links = new Map<string, Link>();
  private studio = new Set<string>();
  private previews = new Set<string>();
  /** Phones shown by live-source slides (projectors, NDI Program, the control preview). */
  private slides = new Set<string>();
  private audioKey: string | null = null;
  private readonly wanted = new Map<string, PhoneSourceInfo>();
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private lastStateJson = '';
  /** Phones that may be connected to (found, added, or either in an earlier launch), most recent last. */
  private readonly known: Set<string>;
  /** Needed phones that are not known yet: shown as waiting, and discovery runs to find them. */
  private waiting = new Set<string>();

  constructor(opts: PhoneHubOptions) {
    this.opts = opts;
    let saved: string[] = [];
    try { saved = opts.known?.load() ?? []; } catch { /* unreadable: start with none */ }
    this.known = new Set(saved.filter((key) => typeof key === 'string').slice(-MAX_KNOWN));
  }

  private trust(key: string): void {
    if (this.known.has(key)) return;
    this.known.add(key);
    while (this.known.size > MAX_KNOWN) this.known.delete(this.known.values().next().value as string);
    try { this.opts.known?.save([...this.known]); } catch (error) { console.warn('[phone] could not save known phones:', error); }
  }

  private now(): number { return this.opts.now?.() ?? Date.now(); }

  getState(): PhoneLinkState {
    const sources = new Map<string, PhoneSourceInfo>();
    for (const { source } of this.found.values()) sources.set(phoneKey(source), source);
    for (const [key, source] of this.manual) if (!sources.has(key)) sources.set(key, source);
    const statuses: Record<string, PhoneStatus> = {};
    for (const [key, link] of this.links) statuses[key] = { ...link.status };
    for (const key of this.waiting) statuses[key] = { ...idleStatus(), error: PHONE_UNKNOWN_ERROR };
    return { discovering: this.discovery, sources: [...sources.values()], statuses };
  }

  private emitState(force = false): void {
    const state = this.getState();
    const json = JSON.stringify(state);
    if (!force && json === this.lastStateJson) return;
    this.lastStateJson = json;
    this.opts.onState(state);
  }

  // ─── Discovery ───────────────────────────────────────────────────────────

  setDiscovery(enabled: boolean): void {
    if (enabled === this.discovery) return;
    this.discovery = enabled;
    this.syncDiscovery();
    this.emitState();
  }

  /** mDNS runs while the user asks for it, or while a needed phone is not known yet. */
  private syncDiscovery(): void {
    const run = this.discovery || this.waiting.size > 0;
    if (run && !this.udp) this.startDiscovery();
    else if (!run && this.udp) this.stopDiscovery();
  }

  /** Adds a phone by address (when mDNS cannot see it, e.g. across subnets). The user's choice: it is trusted. */
  addManual(source: PhoneSourceInfo): void {
    const key = phoneKey(source);
    this.manual.set(key, source);
    this.trust(key);
    if (this.waiting.has(key)) this.reconcile();
    else this.emitState();
  }

  private startDiscovery(): void {
    try {
      const udp = this.opts.createUdp?.() ?? dgram.createSocket({ type: 'udp4' });
      this.udp = udp;
      udp.on('error', () => { /* a lost interface; the next query retries */ });
      udp.on('message', (message: Buffer, remote: dgram.RemoteInfo) => this.onMdns(message, remote.address));
      udp.bind(0, () => {
        if (this.udp !== udp) return; // stopped before the socket was ready
        this.query();
        this.discoveryTimer = setInterval(() => { this.query(); this.expire(); }, DISCOVERY_INTERVAL);
      });
    } catch {
      this.udp = null;
    }
  }

  private stopDiscovery(): void {
    if (this.discoveryTimer) clearInterval(this.discoveryTimer);
    this.discoveryTimer = null;
    try { this.udp?.close(); } catch { /* already closed */ }
    this.udp = null;
  }

  private query(): void {
    try { this.udp?.send(buildMdnsQuery(), 5353, '224.0.0.251'); } catch { /* no network */ }
  }

  private onMdns(message: Uint8Array, from: string): void {
    let changed = false;
    let unblocked = false;
    for (const service of parseMdnsResponse(message)) {
      const source: PhoneSourceInfo = { name: service.name, host: service.address ?? from, port: service.port };
      const key = phoneKey(source);
      const known = this.found.get(key);
      if (!known || known.source.name !== source.name) changed = true;
      this.found.set(key, { source, seen: this.now() });
      // A phone that announces itself on this network is a real phone: it may be connected to.
      this.trust(key);
      if (this.waiting.has(key)) unblocked = true;
    }
    if (unblocked) this.reconcile();
    else if (changed) this.emitState();
  }

  private expire(): void {
    const limit = this.now() - DISCOVERY_TTL;
    let changed = false;
    for (const [key, entry] of this.found) if (entry.seen < limit) { this.found.delete(key); changed = true; }
    if (changed) this.emitState();
  }

  // ─── Who needs which phone ─────────────────────────────────────────────

  /** Phones the studio output window shows, and the one (by key) whose sound it uses. */
  setStudioNeeds(video: PhoneSourceInfo[], audioKey: string | null): void {
    this.studio = new Set(video.map(phoneKey));
    this.audioKey = audioKey;
    for (const s of video) this.wanted.set(phoneKey(s), s);
    this.reconcile();
  }

  /** Phones the control window shows pictures of (source list, editor monitor). */
  setPreviews(sources: PhoneSourceInfo[]): void {
    const before = this.previews;
    this.previews = new Set(sources.map(phoneKey));
    for (const s of sources) this.wanted.set(phoneKey(s), s);
    // A window that starts showing a phone needs a keyframe to start decoding.
    for (const key of this.previews) if (!before.has(key)) this.requestKeyframe(key);
    this.reconcile();
  }

  /** Phones that live-source slides show. */
  setSlideNeeds(sources: PhoneSourceInfo[]): void {
    const before = this.slides;
    this.slides = new Set(sources.map(phoneKey));
    for (const s of sources) this.wanted.set(phoneKey(s), s);
    for (const key of this.slides) if (!before.has(key)) this.requestKeyframe(key);
    this.reconcile();
  }

  /** Which targets already receive this phone (main skips them when it fans out to slide windows). */
  wants(key: string): { studio: boolean; control: boolean } {
    return { studio: this.studio.has(key), control: this.previews.has(key) };
  }

  requestKeyframe(key: string): void {
    const link = this.links.get(key);
    if (link?.socket && link.status.connected) link.socket.write(encodeLinkControl({ cmd: 'keyframe' }));
  }

  /** Forwards a camera command (zoom, exposure, torch, focus) to the phone. */
  sendControl(key: string, command: Record<string, unknown>): void {
    const link = this.links.get(key);
    if (link?.socket && link.status.connected) link.socket.write(encodeLinkControl(command));
  }

  private reconcile(): void {
    const needed = new Set<string>([...this.studio, ...this.previews, ...this.slides]);
    if (this.audioKey) needed.add(this.audioKey);
    for (const [key, link] of this.links) {
      if (!needed.has(key)) { this.closeLink(link); this.links.delete(key); }
    }
    this.waiting = new Set();
    for (const key of needed) {
      if (this.links.has(key)) continue;
      // Never connect to an address only because a slide or scene names it (it may come from a shared file).
      if (!this.known.has(key)) { this.waiting.add(key); continue; }
      const source = this.wanted.get(key) ?? this.sourceFromKey(key);
      if (!source) continue;
      const link: Link = {
        source, socket: null, parser: new LinkParser(), status: idleStatus(), codec: 'h264',
        frames: 0, bytes: 0, retryTimer: null, retryDelay: RETRY_MIN, closed: false,
      };
      this.links.set(key, link);
      this.open(link);
    }
    if (this.links.size > 0 && !this.statsTimer) this.statsTimer = setInterval(() => this.tickStats(), 1000);
    if (this.links.size === 0 && this.statsTimer) { clearInterval(this.statsTimer); this.statsTimer = null; }
    this.syncDiscovery();
    this.emitState();
  }

  private sourceFromKey(key: string): PhoneSourceInfo | null {
    const i = key.lastIndexOf(':');
    if (i <= 0) return null;
    const port = Number(key.slice(i + 1));
    return Number.isInteger(port) ? { name: key.slice(0, i), host: key.slice(0, i), port } : null;
  }

  // ─── Connections ───────────────────────────────────────────────────────

  private open(link: Link): void {
    if (link.closed) return;
    const key = phoneKey(link.source);
    const socket = this.opts.connect?.(link.source.port, link.source.host) ?? net.connect({ port: link.source.port, host: link.source.host });
    link.socket = socket;
    link.parser = new LinkParser();
    socket.setNoDelay?.(true);
    socket.setTimeout?.(5000);
    socket.on('connect', () => {
      link.retryDelay = RETRY_MIN;
      link.status = { ...link.status, connected: true, error: null };
      this.emitState();
    });
    socket.on('timeout', () => socket.destroy(new Error('no data from the phone')));
    socket.on('data', (chunk: Buffer) => {
      try {
        for (const packet of link.parser.push(chunk)) this.onPacket(link, key, packet.type, packet.flags, packet.pts, packet.payload);
      } catch (error) {
        socket.destroy(error instanceof Error ? error : new Error(String(error)));
      }
    });
    socket.on('error', (error: Error) => { link.status = { ...link.status, error: error.message }; });
    socket.on('close', () => {
      if (link.socket !== socket) return;
      link.socket = null;
      link.status = { ...idleStatus(), error: link.status.error ?? 'disconnected' };
      this.emitState();
      if (!link.closed) {
        link.retryTimer = setTimeout(() => { link.retryTimer = null; this.open(link); }, link.retryDelay);
        link.retryDelay = Math.min(RETRY_MAX, link.retryDelay * 2);
      }
    });
  }

  private closeLink(link: Link): void {
    link.closed = true;
    if (link.retryTimer) clearTimeout(link.retryTimer);
    link.retryTimer = null;
    link.socket?.destroy();
    link.socket = null;
  }

  private onPacket(link: Link, key: string, type: number, flags: number, pts: number, payload: Uint8Array): void {
    if (type === LINK_VIDEO) {
      link.frames++;
      link.bytes += payload.byteLength;
      const message: PhoneVideoMessage = {
        key, codec: link.codec, width: link.status.width, height: link.status.height,
        keyframe: (flags & LINK_FLAG_KEY) !== 0, pts, data: payload,
      };
      const toStudio = this.studio.has(key), toControl = this.previews.has(key);
      if (toStudio) this.opts.onVideo('studio', message);
      // IPC copies the message, so one packet can go to both windows.
      if (toControl) this.opts.onVideo('control', message);
      if (this.slides.has(key)) this.opts.onVideo('slides', message);
    } else if (type === LINK_AUDIO) {
      if (key === this.audioKey) this.opts.onAudio(pcm16MonoToPlanarStereo(payload));
    } else if (type === LINK_HELLO) {
      try {
        const hello = JSON.parse(new TextDecoder().decode(payload)) as { name?: unknown; video?: { codec?: unknown; width?: unknown; height?: unknown }; audio?: unknown };
        link.codec = hello.video?.codec === 'hevc' ? 'hevc' : 'h264';
        link.status = {
          ...link.status,
          codec: link.codec,
          width: Number(hello.video?.width) || 0,
          height: Number(hello.video?.height) || 0,
          audio: !!hello.audio,
        };
        if (typeof hello.name === 'string' && hello.name) link.source = { ...link.source, name: hello.name.slice(0, 120) };
        this.emitState();
      } catch { /* a malformed hello leaves the defaults */ }
    } else if (type === LINK_STATS) {
      try {
        const s = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
        const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
        link.status = { ...link.status, batteryLevel: num(s.batteryLevel), batteryTemp: num(s.batteryTemp), thermal: num(s.thermal) };
      } catch { /* ignore */ }
    }
  }

  private tickStats(): void {
    for (const link of this.links.values()) {
      link.status = { ...link.status, fps: link.frames, kbps: Math.round((link.bytes * 8) / 1000) };
      link.frames = 0;
      link.bytes = 0;
    }
    this.emitState();
  }

  dispose(): void {
    this.discovery = false;
    this.waiting.clear();
    this.stopDiscovery();
    for (const link of this.links.values()) this.closeLink(link);
    this.links.clear();
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.statsTimer = null;
  }
}
