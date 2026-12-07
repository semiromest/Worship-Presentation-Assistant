/**
 * Live streaming without OBS: takes the pictures and program sound of an offscreen output (NDI
 * Program or Studio), encodes them once (worker thread + ffmpeg) and sends the result to every
 * enabled destination (YouTube, Facebook, Instagram, any RTMP server) with our own RTMP(S)
 * publisher (rtmpClient.ts): the stream keys never reach a command line.
 */
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { NativeImage } from 'electron';
import {
  IDLE_LIVE_STATUS, LIVE_AUDIO_KBPS, LIVE_QUALITY_INFO, verticalSize, videoKbpsOf,
  type LiveDestination, type LiveDestinationStatus, type LiveEncoder, type LiveFfmpegInfo, type LiveSource, type LiveStreamStatus, type LiveTestResult,
} from '../../shared/liveStream';
import { Destination } from './destination';
import { classifyError, encoderArgs, errorDetail, type EncodeOutput } from './ffmpegArgs';
import { locateFfmpeg, probeEncoders, testPublish } from './ffmpegTools';
import { FlvRelay } from './flvRelay';
import type { LiveStreamStore } from './liveStreamStore';
import type { FromStreamWorker, ToStreamWorker } from './streamProtocol';

type WorkerLike = Pick<Worker, 'postMessage' | 'terminate' | 'on'>;

export interface LiveStreamServiceOptions {
  store: LiveStreamStore;
  /** ffmpeg binaries to try, given the user's own choice ('' = none). */
  ffmpegCandidates(custom: string): string[];
  onStatus(status: LiveStreamStatus): void;
  /** Opens the source output when it is not open; false when it cannot be opened. */
  ensureSource(source: LiveSource): Promise<boolean>;
  /** Asks the source window to paint (offscreen windows paint only on change). */
  requestFrame(source: LiveSource): void;
  /** Size of the source output's frames. */
  inputSize: { width: number; height: number };
  createWorker?: () => WorkerLike;
  /** Injected in tests. */
  locate?: typeof locateFfmpeg;
  probe?: typeof probeEncoders;
  test?: typeof testPublish;
  createDestination?: (options: ConstructorParameters<typeof Destination>[0]) => Pick<Destination, 'start' | 'stop'>;
}

/** An encoder that crashed after running this long is restarted (at most 3 times in 10 minutes). */
const RESTART_AFTER_MS = 30_000;
const MAX_RESTARTS = 3;

export class LiveStreamService {
  private status: LiveStreamStatus = { ...IDLE_LIVE_STATUS };
  private info: Promise<LiveFfmpegInfo> | null = null;
  private infoFor = '';
  private worker: WorkerLike | null = null;
  /** One relay per encoded picture (OUTPUT_PIPES order). */
  private relays: FlvRelay[] = [];
  private destinations = new Map<string, Pick<Destination, 'start' | 'stop'>>();
  private secrets: string[] = [];
  private source: LiveSource | null = null;
  private workerReady = false;
  private frameInFlight = false;
  private pending: NativeImage | null = null;
  private restarts: number[] = [];
  private session: {
    ffmpeg: string; args: string[]; width: number; height: number; fps: number; outputs: number;
    /** Which output feeds landscape and which vertical destinations (-1: none). */
    tracks: { landscape: number; vertical: number };
  } | null = null;
  private encoderStartedAt = 0;

  constructor(private readonly options: LiveStreamServiceOptions) {}

  get current(): LiveStreamStatus { return this.status; }
  get activeSource(): LiveSource | null { return this.status.active || this.status.starting ? this.source : null; }

  /** ffmpeg and the encoders that work here (cached; `refresh` probes again, e.g. after a driver update). */
  ffmpegInfo(refresh = false): Promise<LiveFfmpegInfo> {
    const custom = this.options.store.get().ffmpegPath;
    if (!this.info || refresh || custom !== this.infoFor) {
      this.infoFor = custom;
      this.info = (async (): Promise<LiveFfmpegInfo> => {
        const found = await (this.options.locate ?? locateFfmpeg)(this.options.ffmpegCandidates(custom));
        if (!found) return { found: false, encoders: [] };
        const probed = await (this.options.probe ?? probeEncoders)(found.path);
        return { found: true, ...found, ...probed };
      })();
      // A failed probe must not stick.
      this.info.catch(() => { this.info = null; });
    }
    return this.info;
  }

  async start(): Promise<LiveStreamStatus> {
    if (this.status.active || this.status.starting) return this.status;
    const settings = this.options.store.get();
    const targets = settings.destinations.filter((d) => d.enabled);
    this.set({ ...IDLE_LIVE_STATUS, starting: true, source: settings.source });
    const fail = (error: LiveStreamStatus['error'], detail?: string) => {
      this.set({ ...IDLE_LIVE_STATUS, error, ...(detail ? { detail } : {}) });
      return this.status;
    };
    if (!targets.length || targets.some((d) => !this.options.store.key(d.id))) return fail('no-key');
    const info = await this.ffmpegInfo();
    if (!info.found) return fail('ffmpeg-missing');
    const encoder: LiveEncoder | undefined = settings.encoder === 'auto' ? info.encoders[0] : settings.encoder;
    if (!encoder) return fail('encoder', Object.values(info.encoderErrors ?? {})[0]);
    if (!(await this.options.ensureSource(settings.source))) return fail('no-picture');
    if (!this.status.starting) return this.status; // stopped meanwhile

    const quality = LIVE_QUALITY_INFO[settings.quality];
    const { width: inputWidth, height: inputHeight } = this.options.inputSize;
    // One encode per orientation in use: 16:9 for most platforms, 9:16 for Instagram (and Shorts).
    const outputs: EncodeOutput[] = [];
    const tracks = { landscape: -1, vertical: -1 };
    if (targets.some((d) => !d.vertical)) { tracks.landscape = outputs.length; outputs.push({ width: quality.width, height: quality.height, layout: 'landscape' }); }
    const vertical = verticalSize(settings.quality);
    if (targets.some((d) => d.vertical)) { tracks.vertical = outputs.length; outputs.push({ ...vertical, layout: settings.verticalLayout }); }
    const args = encoderArgs({
      encoder, inputWidth, inputHeight, outputs, fps: quality.fps,
      videoKbps: videoKbpsOf(settings), audioKbps: LIVE_AUDIO_KBPS,
      // Facebook documents Main profile; one encode feeds every destination.
      profile: targets.some((d) => d.platform === 'facebook') ? 'main' : 'high',
    });
    this.source = settings.source;
    this.secrets = targets.map((d) => this.options.store.key(d.id)!);
    this.session = { ffmpeg: info.path!, args, width: inputWidth, height: inputHeight, fps: quality.fps, outputs: outputs.length, tracks };
    this.restarts = [];
    this.set({
      encoder,
      ...(tracks.landscape >= 0 ? { width: quality.width, height: quality.height } : {}),
      ...(tracks.vertical >= 0 ? { verticalWidth: vertical.width, verticalHeight: vertical.height } : {}),
      destinations: Object.fromEntries(targets.map((d) => [d.id, { state: 'connecting', attempts: 0, kbps: 0 } satisfies LiveDestinationStatus])) });
    this.startEncoder();
    return this.status;
  }

  stop(): void {
    this.session = null;
    this.stopDestinations();
    this.stopEncoder();
    this.source = null;
    this.set({ ...IDLE_LIVE_STATUS });
  }

  /** Sends a few seconds of black to one destination (not while live: it would compete with the stream). */
  async test(destinationId: string): Promise<LiveTestResult> {
    const settings = this.options.store.get();
    const destination = settings.destinations.find((d) => d.id === destinationId);
    const key = destination && this.options.store.key(destination.id);
    if (!destination || !key) return { ok: false, error: 'no-key' };
    const info = await this.ffmpegInfo();
    if (!info.found) return { ok: false, error: 'ffmpeg-missing' };
    const encoder = settings.encoder === 'auto' ? info.encoders[0] : settings.encoder;
    if (!encoder) return { ok: false, error: 'encoder' };
    return (this.options.test ?? testPublish)(info.path!, destination.server, key, encoder, { vertical: destination.vertical });
  }

  /** One paint of an offscreen output; used only when it is the stream's source. */
  pushImage(outputId: string, image: NativeImage): void {
    if (outputId !== this.source || !this.worker || !this.workerReady) return;
    if (this.frameInFlight) { this.pending = image; return; }
    const { width, height } = image.getSize();
    if (!width || !height) return;
    const bitmap = image.toBitmap();
    const data = bitmap.buffer.slice(bitmap.byteOffset, bitmap.byteOffset + bitmap.byteLength) as ArrayBuffer;
    this.frameInFlight = true;
    this.post({ type: 'frame', data, width, height, stride: bitmap.length / height }, [data]);
  }

  /** One planar stereo block of program sound for `outputId`. Copied: the NDI sender takes the original. */
  pushAudio(outputId: string, source: string, block: Float32Array): void {
    if (outputId !== this.source || !this.worker || !this.workerReady) return;
    const data = block.slice().buffer as ArrayBuffer;
    this.post({ type: 'audio', source, data }, [data]);
  }

  /** The source output was closed: a frozen picture must not stay on air. */
  sourceClosed(outputId: string): void {
    if (this.activeSource !== outputId) return;
    this.stop();
    this.set({ error: 'no-picture' });
  }

  dispose(): void { this.stop(); }

  // ─── Encoder ─────────────────────────────────────────────────────────────

  private startEncoder(): void {
    const session = this.session;
    if (!session) return;
    let worker: WorkerLike;
    try { worker = this.options.createWorker?.() ?? new Worker(path.join(__dirname, 'streamWorker.js')); }
    catch (error) { this.encoderFailed(String((error as Error)?.message ?? error)); return; }
    this.worker = worker;
    this.workerReady = false;
    // Set again on 'started': an encoder that never started must not count as one that ran a while.
    this.encoderStartedAt = 0;
    this.frameInFlight = false;
    this.pending = null;
    this.relays = Array.from({ length: session.outputs }, () => new FlvRelay());
    const relays = this.relays;
    worker.on('message', (message: FromStreamWorker) => {
      if (worker !== this.worker) return;
      switch (message.type) {
        case 'started':
          this.workerReady = true;
          this.encoderStartedAt = Date.now();
          this.set({ starting: false, active: true, startedAt: this.status.startedAt ?? Date.now(), error: undefined, detail: undefined });
          if (this.source) this.options.requestFrame(this.source);
          this.startDestinations(relays);
          break;
        case 'frame-accepted': {
          this.frameInFlight = false;
          const next = this.pending;
          this.pending = null;
          if (next && this.source) this.pushImage(this.source, next);
          break;
        }
        case 'flv':
          try { relays[message.track]?.push(Buffer.from(message.data)); }
          catch (error) { this.encoderFailed(String((error as Error)?.message ?? error)); }
          break;
        case 'progress':
          this.set({ fps: message.fps, kbps: Math.round(message.kbps), speed: message.speed, skipped: message.skipped });
          break;
        case 'error':
          this.encoderFailed(message.message);
          break;
        case 'exit':
          if (!message.stopping) this.encoderFailed(message.errors || `encoder exited (${message.code})`);
          break;
      }
    });
    worker.on('error', (error: Error) => { if (worker === this.worker) this.encoderFailed(error.message); });
    worker.on('exit', () => { if (worker === this.worker && this.session) this.encoderFailed('encoder thread exited'); });
    this.post({ type: 'start', ffmpeg: session.ffmpeg, args: session.args, width: session.width, height: session.height, fps: session.fps, outputs: session.outputs });
  }

  private stopEncoder(): void {
    const worker = this.worker;
    this.worker = null;
    this.workerReady = false;
    this.relays = [];
    this.frameInFlight = false;
    this.pending = null;
    if (!worker) return;
    try { worker.postMessage({ type: 'stop' } satisfies ToStreamWorker); } catch { /* gone */ }
    setTimeout(() => { void worker.terminate(); }, 5000).unref?.();
  }

  private encoderFailed(reason: string): void {
    const session = this.session;
    this.stopDestinations();
    this.stopEncoder();
    const now = Date.now();
    this.restarts = this.restarts.filter((t) => now - t < 10 * 60_000);
    if (session && this.encoderStartedAt > 0 && now - this.encoderStartedAt > RESTART_AFTER_MS && this.restarts.length < MAX_RESTARTS) {
      // Ran fine for a while, then died: start again; the destinations reconnect.
      this.restarts.push(now);
      this.set({ detail: errorDetail(reason, this.secrets) || undefined });
      this.startEncoder();
      return;
    }
    this.session = null;
    this.source = null;
    this.set({ ...IDLE_LIVE_STATUS, error: classifyError(reason) === 'unknown' ? 'encoder' : classifyError(reason), detail: errorDetail(reason, this.secrets) || undefined });
  }

  // ─── Destinations ────────────────────────────────────────────────────────

  private startDestinations(relays: FlvRelay[]): void {
    this.stopDestinations();
    if (!this.session) return;
    for (const d of this.options.store.get().destinations.filter((x) => x.enabled)) this.startDestination(d, relays);
  }

  /** Connects one destination to its picture, with the key as stored now. */
  private startDestination(d: LiveDestination, relays: FlvRelay[]): boolean {
    const session = this.session;
    if (!session) return false;
    const key = this.options.store.key(d.id);
    const relay = relays[d.vertical ? session.tracks.vertical : session.tracks.landscape];
    if (!key || !relay) return false;
    const options = {
      server: d.server, key, relay,
      onStatus: (status: LiveDestinationStatus) => {
        if (this.destinations.get(d.id) !== destination) return;
        this.set({ destinations: { ...this.status.destinations, [d.id]: status } });
      },
    };
    const destination = this.options.createDestination?.(options) ?? new Destination(options);
    this.destinations.set(d.id, destination);
    destination.start();
    return true;
  }

  /**
   * Tries one destination again while the stream runs, after it stopped with an error (a wrong key, a
   * refused server). Reads the server and key afresh, so a key fixed meanwhile is used. The others go on.
   */
  retryDestination(id: string): boolean {
    const current = this.destinations.get(id);
    if (!current || this.status.destinations[id]?.state !== 'error') return false;
    const d = this.options.store.get().destinations.find((x) => x.id === id && x.enabled);
    if (!d || !this.options.store.key(id)) return false;
    this.destinations.delete(id); // its last "idle" report is then ignored
    current.stop();
    return this.startDestination(d, this.relays);
  }

  private stopDestinations(): void {
    const all = [...this.destinations.values()];
    this.destinations.clear();
    for (const d of all) d.stop();
  }

  private post(message: ToStreamWorker, transfer: ArrayBuffer[] = []): void {
    const worker = this.worker;
    if (!worker) return;
    try { worker.postMessage(message, transfer); }
    catch {
      if (message.type === 'frame') this.frameInFlight = false;
    }
  }

  private set(patch: Partial<LiveStreamStatus>): void {
    const next = { ...this.status, ...patch } as LiveStreamStatus;
    for (const key of Object.keys(next) as (keyof LiveStreamStatus)[]) if (next[key] === undefined) delete next[key];
    this.status = next;
    this.options.onStatus(this.status);
  }
}
