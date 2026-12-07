import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { NativeImage } from 'electron';
import { IDLE_NDI_STATUS, type NdiStatus } from '../../shared/virtualOutputs';
import type { FromNdiWorker, NdiPacing, ToNdiWorker } from './ndiProtocol';

type WorkerLike = Pick<Worker, 'postMessage' | 'terminate' | 'on'>;

export interface NdiSenderOptions {
  name: string;
  fps: number;
  /** Convert Electron's premultiplied alpha to the straight alpha NDI expects (keyed outputs). */
  straightAlpha?: boolean;
  /** Mix program audio sources and send them with the video (NDI Program). */
  audio?: boolean;
  /** Publish the source on the network (default). Off: frames only feed the previews (see setNetwork). */
  network?: boolean;
  /** Video pacing in the worker (see NdiPacing); defaults to a steady clock. */
  pacing?: NdiPacing;
  /**
   * Paints closer together than this are coalesced (the newest wins), so a 60 Hz offscreen window
   * that follows a camera closely costs no more bitmap readbacks than the output rate needs.
   */
  minPushIntervalMs?: number;
  onStatus(status: NdiStatus): void;
  /** Scaled RGBA copies of what is sent (see setPreview). */
  onPreview?(frame: { data: Buffer; width: number; height: number }): void;
  /**
   * The sender is ready but has no frame yet. Offscreen windows only paint on change, so a static
   * slide painted before the sender started (or before a worker restart) must be repainted.
   */
  onNeedFrame?(): void;
  /** Injected in tests; defaults to the bundled worker thread. */
  createWorker?: () => WorkerLike;
  now?: () => number;
}

const MAX_RESTARTS_PER_MINUTE = 3;

/**
 * Main-process side of the NDI program sender. Owns the worker thread, restarts it after a crash
 * (at most three times a minute) and forwards offscreen paints without blocking on the network.
 */
export class NdiSender {
  private worker: WorkerLike | null = null;
  private running = false;
  private started = false;
  private frameInFlight = false;
  private pendingFrame: (() => void) | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPushAt = -Infinity;
  private preview: { intervalMs: number; maxWidth: number; maxHeight: number } = { intervalMs: 0, maxWidth: 384, maxHeight: 216 };
  /** The worker has been told to make previews (so turning them off must reach it too). */
  private previewOn = false;
  private restarts: number[] = [];
  private status: NdiStatus = { ...IDLE_NDI_STATUS, available: true };
  private network: boolean;
  /** Stopped by a fatal error while publishing (the NDI library would not load). */
  private libraryFailed = false;

  constructor(private readonly options: NdiSenderOptions) {
    this.network = options.network !== false;
  }

  /** Publishes the source on the network or withdraws it; a running sender restarts its worker. */
  setNetwork(on: boolean): void {
    if (on === this.network) return;
    this.network = on;
    if (!this.running) {
      // Stopped because the NDI library failed: previews need no library, so run again unpublished.
      if (!on && this.libraryFailed) { this.libraryFailed = false; this.update({ available: true, error: null }); this.start(); }
      return;
    }
    const worker = this.worker;
    this.worker = null;
    this.started = false;
    this.restarts = [];
    if (worker) {
      try { worker.postMessage({ type: 'stop' } satisfies ToNdiWorker); } catch { /* exited */ }
      setTimeout(() => { void worker.terminate(); }, 1000).unref?.();
    }
    // A library that failed to load is only needed again when publishing.
    this.update({ active: false, connections: 0, onProgram: false, onPreview: false, audio: undefined, sourceName: null, error: null, ...(on ? {} : { available: true }) });
    this.spawn();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.spawn();
  }

  stop(): void {
    this.running = false;
    this.libraryFailed = false;
    this.started = false;
    this.clearFrames();
    const worker = this.worker;
    this.worker = null;
    if (worker) {
      try { worker.postMessage({ type: 'stop' } satisfies ToNdiWorker); } catch { /* exited */ }
      // The worker destroys the sender and exits on its own; terminate is the backstop.
      setTimeout(() => { void worker.terminate(); }, 1000).unref?.();
    }
    this.update({ active: false, connections: 0, onProgram: false, onPreview: false, audio: undefined });
  }

  /** Monitor previews of what is sent: every intervalMs at most (0 turns them off). */
  setPreview(intervalMs: number, maxWidth = 384, maxHeight = 216): void {
    this.preview = { intervalMs, maxWidth, maxHeight };
    this.postPreview();
  }

  /** Forwards one offscreen paint. BGRA, stride = width * 4 (measured on Electron 43). */
  pushImage(image: NativeImage): void {
    if (!this.worker || !this.started) return;
    const wait = (this.options.minPushIntervalMs ?? 0) - (this.clock() - this.lastPushAt);
    if (this.frameInFlight || wait > 0) {
      // Keep only the latest paint, and defer the expensive bitmap readback until it is needed.
      this.pendingFrame = () => this.pushImage(image);
      if (!this.frameInFlight && !this.pendingTimer) {
        this.pendingTimer = setTimeout(() => {
          this.pendingTimer = null;
          const pending = this.pendingFrame;
          this.pendingFrame = null;
          pending?.();
        }, wait);
      }
      return;
    }
    const size = image.getSize();
    if (!size.width || !size.height) return;
    this.lastPushAt = this.clock();
    this.pushBitmap(image.toBitmap(), size.width, size.height);
  }

  pushBitmap(bitmap: Buffer, width: number, height: number): void {
    if (!this.worker || !this.started) return;
    const stride = bitmap.length / height;
    if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0 ||
        !Number.isSafeInteger(stride) || stride < width * 4) return;
    if (this.frameInFlight) {
      this.pendingFrame = () => this.pushBitmap(bitmap, width, height);
      return;
    }
    const whole = bitmap.byteOffset === 0 && bitmap.byteLength === bitmap.buffer.byteLength && bitmap.buffer instanceof ArrayBuffer;
    const data = whole ? (bitmap.buffer as ArrayBuffer) : bitmap.buffer.slice(bitmap.byteOffset, bitmap.byteOffset + bitmap.byteLength) as ArrayBuffer;
    const message: ToNdiWorker = { type: 'frame', data, width, height, stride };
    this.frameInFlight = true;
    try {
      this.worker.postMessage(message, [data]);
    } catch {
      // Some externally backed buffers cannot be detached; a copy keeps the frame flowing.
      try { this.worker.postMessage({ ...message, data: data.slice(0) }); }
      catch (error) {
        this.clearFrames();
        this.update({ error: String((error as Error)?.message ?? error) });
      }
    }
  }

  /** One planar stereo 48 kHz block from a program audio source ('video' | 'music'). */
  pushAudio(source: string, block: Float32Array): void {
    if (!this.worker || !this.started || !this.options.audio || !this.network) return;
    const data = block.byteOffset === 0 && block.byteLength === block.buffer.byteLength && block.buffer instanceof ArrayBuffer
      ? block.buffer : block.slice().buffer;
    try { this.worker.postMessage({ type: 'audio', source, data } satisfies ToNdiWorker, [data]); }
    catch {
      try { this.worker.postMessage({ type: 'audio', source, data: data.slice(0) } satisfies ToNdiWorker); }
      catch (error) { this.update({ error: String((error as Error)?.message ?? error) }); }
    }
  }

  getStatus(): NdiStatus { return this.status; }

  private spawn(): void {
    this.clearFrames();
    let worker: WorkerLike;
    try { worker = this.options.createWorker?.() ?? new Worker(path.join(__dirname, 'ndiWorker.js')); }
    catch (error) {
      this.running = false;
      this.update({ active: false, error: String((error as Error)?.message ?? error) });
      return;
    }
    this.worker = worker;
    worker.on('message', (message: FromNdiWorker) => {
      if (worker !== this.worker) return;
      if (message.type === 'started') {
        this.started = true;
        this.previewOn = false;
        this.update({ ...IDLE_NDI_STATUS, audio: undefined, active: true, sourceName: message.sourceName || null });
        this.postPreview();
        this.options.onNeedFrame?.();
      } else if (message.type === 'preview') {
        if (message.data instanceof ArrayBuffer && message.width > 0 && message.height > 0 && message.data.byteLength === message.width * message.height * 4)
          this.options.onPreview?.({ data: Buffer.from(message.data), width: message.width, height: message.height });
      } else if (message.type === 'frame-accepted') {
        this.frameInFlight = false;
        const pending = this.pendingFrame;
        this.pendingFrame = null;
        pending?.();
      } else if (message.type === 'stats') {
        this.update({ connections: message.connections, onProgram: message.onProgram, onPreview: message.onPreview, sent: message.sent, dropped: message.dropped, audio: message.audio });
      } else if (message.type === 'error') {
        if (message.fatal) {
          // The library could not load or create a sender: retrying will not help.
          this.running = false;
          this.libraryFailed = this.network;
          this.started = false;
          this.clearFrames();
          this.worker = null;
          void worker.terminate();
          this.update({ available: false, active: false, connections: 0, onProgram: false, onPreview: false, audio: undefined, error: message.message });
        } else {
          this.update({ error: message.message });
        }
      }
    });
    const onGone = (reason: string) => {
      if (worker !== this.worker) return;
      this.worker = null;
      this.started = false;
      this.clearFrames();
      this.update({ active: false, connections: 0, onProgram: false, onPreview: false, audio: undefined, error: reason });
      if (!this.running) return;
      const now = (this.options.now ?? Date.now)();
      this.restarts = this.restarts.filter((t) => now - t < 60_000);
      if (this.restarts.length >= MAX_RESTARTS_PER_MINUTE) { this.running = false; return; }
      this.restarts.push(now);
      this.spawn();
    };
    worker.on('error', (error: Error) => onGone(error.message));
    worker.on('exit', (code: number) => onGone(`NDI sender exited (${code})`));
    try {
      worker.postMessage({ type: 'start', name: this.options.name, fps: this.options.fps, straightAlpha: !!this.options.straightAlpha, audio: !!this.options.audio, network: this.network, ...(this.options.pacing ? { pacing: this.options.pacing } : {}) } satisfies ToNdiWorker);
    } catch (error) {
      void worker.terminate();
      onGone(String((error as Error)?.message ?? error));
    }
  }

  private clearFrames(): void {
    this.frameInFlight = false;
    this.pendingFrame = null;
    if (this.pendingTimer) { clearTimeout(this.pendingTimer); this.pendingTimer = null; }
  }

  private clock(): number { return (this.options.now ?? Date.now)(); }

  private postPreview(): void {
    if (!this.worker || !this.started || (!this.previewOn && this.preview.intervalMs <= 0)) return;
    this.previewOn = this.preview.intervalMs > 0;
    try { this.worker.postMessage({ type: 'preview', ...this.preview } satisfies ToNdiWorker); } catch { /* exited; resent on restart */ }
  }

  private update(patch: Partial<NdiStatus>): void {
    this.status = { ...this.status, ...patch };
    this.options.onStatus(this.status);
  }
}
