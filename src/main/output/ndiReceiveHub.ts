import type { MessagePortMain } from 'electron';
import type { NdiPortTarget, NdiReceiveState, NdiSourceInfo } from '../../shared/ndiStudio';
import type { FromNdiReceiver, NdiWatch, ToNdiReceiver } from './ndiReceiverProtocol';

/** The receiver process as the hub sees it (an Electron utility process; a fake in tests). */
export interface ReceiverProcess {
  postMessage(message: ToNdiReceiver, ports?: MessagePortMain[]): void;
  on(event: 'message', listener: (message: FromNdiReceiver) => void): void;
  on(event: 'exit', listener: (code: number) => void): void;
  kill(): void;
}

export type NdiReceiveHubState = NdiReceiveState;

export interface NdiReceiveHubOptions {
  onState(state: NdiReceiveHubState): void;
  onAudio(source: string, block: Float32Array): void;
  /** A new receiver process started: hand it the ports of the windows that want frames. */
  onSpawn?(): void;
  createProcess: () => ReceiverProcess;
  now?: () => number;
  /** How long the thread stays up after the last need goes away (quick page re-open). */
  lingerMs?: number;
}

const MAX_RESTARTS_PER_MINUTE = 3;

/**
 * Main-process side of NDI receiving. Consumers state what they need — discovery while the NDI
 * page is open, thumbnails (or live pictures) for the sources it shows, full frames and audio for the
 * studio scene — and the hub merges those into one declarative configuration for the receiver
 * process. Video goes from that process straight to the windows over their MessagePorts (attach).
 */
export class NdiReceiveHub {
  private worker: ReceiverProcess | null = null;
  private discovery = false;
  private previews = new Map<string, NdiSourceInfo>();
  private livePreviews = new Set<string>();
  private studioVideo = new Map<string, NdiSourceInfo>();
  private studioAudio: NdiSourceInfo | null = null;
  /** Sources shown by live-source slides (any number of windows; see attach 'slides'). */
  private slideVideo = new Map<string, NdiSourceInfo>();
  private known = new Map<string, NdiSourceInfo>();
  private restarts: number[] = [];
  private lingerTimer: ReturnType<typeof setTimeout> | null = null;
  private failed = false;
  private state: NdiReceiveHubState = { available: true, ndiVersion: null, discovering: false, sources: [], statuses: {}, error: null };

  constructor(private readonly options: NdiReceiveHubOptions) {}

  getState(): NdiReceiveHubState { return this.state; }

  setDiscovery(enabled: boolean): void {
    if (this.discovery === enabled) return;
    this.discovery = enabled;
    this.reconcile();
  }

  /** Pictures for the control window; sources named in `live` get every frame (the studio monitor). */
  setPreviews(sources: NdiSourceInfo[], live: string[] = []): void {
    this.previews = new Map(sources.slice(0, 12).map((s) => [s.name, s]));
    this.livePreviews = new Set(live.filter((name) => this.previews.has(name)).slice(0, 4));
    this.reconcile();
  }

  /** True while a receiver process runs (only then can a window port be attached). */
  get running(): boolean { return !!this.worker; }

  /** Frames for `target` go straight to this port. Returns false (port unused) when nothing runs. */
  attach(target: NdiPortTarget, port: MessagePortMain, id?: number): boolean {
    if (!this.worker) return false;
    try { this.worker.postMessage({ type: 'attach', target, ...(id !== undefined ? { id } : {}) }, [port]); return true; } catch { return false; }
  }

  /** A slide window went away: its port is closed in the receiver process too. */
  detachSlides(id: number): void { this.post({ type: 'detach', target: 'slides', id }); }

  /** Sources that live-source slides show, in any window. */
  setSlideNeeds(video: NdiSourceInfo[]): void {
    this.slideVideo = new Map(video.slice(0, 8).map((s) => [s.name, s]));
    this.reconcile();
  }

  setStudioNeeds(video: NdiSourceInfo[], audio: NdiSourceInfo | null): void {
    this.studioVideo = new Map(video.map((s) => [s.name, s]));
    this.studioAudio = audio;
    this.reconcile();
  }

  /** Retry after a fatal load error (e.g. the user installed the NDI runtime meanwhile). */
  retry(): void {
    this.failed = false;
    this.restarts = [];
    this.update({ available: true, error: null });
    this.reconcile();
  }

  dispose(): void {
    this.discovery = false;
    this.previews.clear();
    this.livePreviews.clear();
    this.studioVideo.clear();
    this.studioAudio = null;
    this.slideVideo.clear();
    this.shutdown();
  }

  /** The merged watch list: one receiver per source, upgraded to full quality when the scene needs it. */
  watches(): NdiWatch[] {
    const merged = new Map<string, NdiWatch>();
    const resolve = (s: NdiSourceInfo): NdiSourceInfo => (s.urlAddress ? s : this.known.get(s.name) ?? s);
    const add = (s: NdiSourceInfo, patch: Partial<NdiWatch>) => {
      const current = merged.get(s.name) ?? { source: resolve(s), full: false, preview: null, audio: false };
      merged.set(s.name, { ...current, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v)) });
    };
    for (const s of this.previews.values()) add(s, { preview: this.livePreviews.has(s.name) ? 'live' : 'thumb' });
    for (const s of this.studioVideo.values()) add(s, { full: true });
    if (this.studioAudio) add(this.studioAudio, { audio: true });
    for (const s of this.slideVideo.values()) add(s, { slides: true });
    return [...merged.values()];
  }

  private needed(): boolean {
    return this.discovery || this.previews.size > 0 || this.studioVideo.size > 0 || !!this.studioAudio || this.slideVideo.size > 0;
  }

  private reconcile(): void {
    if (this.failed) return;
    const needed = this.needed();
    if (needed && this.lingerTimer) { clearTimeout(this.lingerTimer); this.lingerTimer = null; }
    if (!needed) {
      if (!this.worker) return;
      this.post({ type: 'configure', discover: false, watches: [] });
      this.update({ discovering: false, statuses: {} });
      if (!this.lingerTimer) {
        this.lingerTimer = setTimeout(() => { this.lingerTimer = null; if (!this.needed()) this.shutdown(); }, this.options.lingerMs ?? 15_000);
        (this.lingerTimer as { unref?: () => void }).unref?.();
      }
      return;
    }
    if (!this.worker) this.spawn();
    this.post({ type: 'configure', discover: this.discovery, watches: this.watches() });
    if (this.state.discovering !== this.discovery) this.update({ discovering: this.discovery });
  }

  private post(message: ToNdiReceiver): void {
    try { this.worker?.postMessage(message); } catch { /* exited; the exit handler restarts it */ }
  }

  private shutdown(): void {
    if (this.lingerTimer) { clearTimeout(this.lingerTimer); this.lingerTimer = null; }
    const worker = this.worker;
    this.worker = null;
    if (worker) {
      try { worker.postMessage({ type: 'stop' } satisfies ToNdiReceiver); } catch { /* exited */ }
      setTimeout(() => { try { worker.kill(); } catch { /* exited */ } }, 1500).unref?.();
    }
    this.update({ discovering: false, statuses: {} });
  }

  private spawn(): void {
    let worker: ReceiverProcess;
    try { worker = this.options.createProcess(); }
    catch (error) {
      this.failed = true;
      this.update({ available: false, error: String((error as Error)?.message ?? error) });
      return;
    }
    this.worker = worker;
    worker.on('message', (message: FromNdiReceiver) => {
      if (worker !== this.worker) return;
      switch (message.type) {
        case 'ready':
          this.update({ available: true, ndiVersion: message.ndiVersion, error: null });
          break;
        case 'sources':
          for (const s of message.sources) this.known.set(s.name, s);
          this.update({ sources: message.sources });
          break;
        case 'status':
          this.update({ statuses: message.statuses });
          break;
        case 'audio':
          if (message.data instanceof ArrayBuffer && message.data.byteLength > 0 && message.data.byteLength % 8 === 0)
            this.options.onAudio(message.source, new Float32Array(message.data));
          break;
        case 'error':
          if (message.fatal) {
            this.failed = true;
            this.worker = null;
            try { worker.kill(); } catch { /* exited */ }
            this.update({ available: false, discovering: false, statuses: {}, error: message.message });
          } else {
            this.update({ error: message.message });
          }
          break;
      }
    });
    const onGone = (reason: string) => {
      if (worker !== this.worker) return;
      this.worker = null;
      this.update({ statuses: {}, error: reason });
      if (!this.needed()) return;
      const now = (this.options.now ?? Date.now)();
      this.restarts = this.restarts.filter((t) => now - t < 60_000);
      if (this.restarts.length >= MAX_RESTARTS_PER_MINUTE) { this.failed = true; this.update({ discovering: false }); return; }
      this.restarts.push(now);
      this.reconcile();
    };
    worker.on('exit', (code: number) => onGone(`NDI receiver exited (${code})`));
    this.options.onSpawn?.();
  }

  private update(patch: Partial<NdiReceiveHubState>): void {
    this.state = { ...this.state, ...patch };
    this.options.onState(this.state);
  }
}
