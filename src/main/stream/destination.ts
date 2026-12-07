/**
 * One platform the stream goes to: our RTMP(S) publisher fed with the shared FLV stream, reconnected
 * with growing delays when the connection drops. A refused key stops the retries (they cannot
 * succeed); everything else is retried until the user stops the stream.
 *
 * The key stays inside this process: no command line, no log line carries it.
 */
import type { LiveDestinationStatus, LiveErrorCode } from '../../shared/liveStream';
import { redact, retryDelayMs } from './ffmpegArgs';
import { FlvParser, type FlvRelay, type FlvSubscription } from './flvRelay';
import { parseTarget, RtmpError, RtmpPublisher, type ConnectFn } from './rtmpClient';

type PublisherLike = Pick<RtmpPublisher, 'start' | 'close' | 'sendTag' | 'on' | 'queued' | 'bytesWritten'>;

export interface DestinationOptions {
  /** Server URL as the platform gives it (rtmp:// or rtmps://). */
  server: string;
  key: string;
  relay: FlvRelay;
  onStatus(status: LiveDestinationStatus): void;
  createPublisher?: (server: string, key: string) => PublisherLike;
  /** Used by the default publisher (tests point it at a fake socket). */
  connect?: ConnectFn;
  now?: () => number;
  /** Queued bytes above which a slow server makes the relay skip to the next keyframe. */
  maxQueuedBytes?: number;
  /** Connecting longer than this counts as a failure. */
  connectTimeoutMs?: number;
  /** How often the send rate is measured. */
  rateIntervalMs?: number;
}

const IDLE: LiveDestinationStatus = { state: 'idle', attempts: 0, kbps: 0 };
/** Errors that a retry cannot fix. */
const FINAL: LiveErrorCode[] = ['auth', 'protocol'];

export class Destination {
  private status: LiveDestinationStatus = { ...IDLE };
  private publisher: PublisherLike | null = null;
  private sub: FlvSubscription | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private rateTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private lastBytes = 0;
  private lastAt = 0;
  /** Has been live since start(): a hang-up after publish is then a hiccup, not a wrong key. */
  private wasLive = false;

  constructor(private readonly options: DestinationOptions) {}

  get current(): LiveDestinationStatus { return this.status; }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.wasLive = false;
    this.status = { ...IDLE };
    this.connect();
  }

  stop(): void {
    this.running = false;
    this.clearTimers();
    this.teardown();
    this.update({ ...IDLE });
  }

  private now(): number { return (this.options.now ?? Date.now)(); }

  private createPublisher(): PublisherLike {
    if (this.options.createPublisher) return this.options.createPublisher(this.options.server, this.options.key);
    return new RtmpPublisher(parseTarget(this.options.server, this.options.key), { connect: this.options.connect });
  }

  private connect(): void {
    if (!this.running) return;
    this.update({ state: this.status.attempts > 0 ? 'reconnecting' : 'connecting', retryAt: undefined, kbps: 0 });
    let publisher: PublisherLike;
    try { publisher = this.createPublisher(); }
    catch (error) { this.fail(error instanceof RtmpError ? error : new RtmpError('protocol', String((error as Error)?.message ?? error))); return; }
    this.publisher = publisher;
    publisher.on('publishing', () => { if (publisher === this.publisher) this.live(publisher); });
    publisher.on('error', (error: RtmpError) => { if (publisher === this.publisher) this.ended(error); });
    publisher.on('close', () => { if (publisher === this.publisher) this.ended(new RtmpError('network', 'disconnected')); });

    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      if (publisher === this.publisher && this.status.state !== 'live') this.ended(new RtmpError('network', 'Connection timed out'));
    }, this.options.connectTimeoutMs ?? 30_000);
    this.connectTimer.unref?.();
    publisher.start();
  }

  /** The server accepted the stream: from now on it gets the relay's tags, starting at a keyframe. */
  private live(publisher: PublisherLike): void {
    if (this.connectTimer) { clearTimeout(this.connectTimer); this.connectTimer = null; }
    this.wasLive = true;
    this.update({ state: 'live', attempts: 0, error: undefined, detail: undefined, liveSince: this.now() });
    const parser = new FlvParser();
    const limit = this.options.maxQueuedBytes ?? 4 * 1024 * 1024;
    this.sub = this.options.relay.subscribe({
      write: (data) => {
        try {
          for (const tag of parser.push(data)) publisher.sendTag(tag.type, tag.timestamp, tag.raw.subarray(11, tag.raw.length - 4));
        } catch (error) {
          // Nothing more would be sent while the status says live: reconnect and start again from a keyframe.
          if (publisher === this.publisher) queueMicrotask(() => {
            if (publisher === this.publisher) this.ended(new RtmpError('encoder', String((error as Error)?.message ?? error), true));
          });
        }
      },
      busy: () => publisher.queued > limit,
    });
    this.lastBytes = publisher.bytesWritten;
    this.lastAt = this.now();
    this.rateTimer = setInterval(() => {
      if (publisher !== this.publisher) return;
      const now = this.now();
      const bytes = publisher.bytesWritten;
      const seconds = (now - this.lastAt) / 1000;
      if (seconds > 0 && bytes >= this.lastBytes) this.update({ kbps: Math.round(((bytes - this.lastBytes) * 8) / 1000 / seconds) });
      this.lastBytes = bytes;
      this.lastAt = now;
    }, this.options.rateIntervalMs ?? 2000);
    this.rateTimer.unref?.();
  }

  private ended(error: RtmpError): void {
    this.teardown();
    if (!this.running) return;
    this.fail(error);
  }

  private fail(error: RtmpError): void {
    if (this.connectTimer) { clearTimeout(this.connectTimer); this.connectTimer = null; }
    const code = error.afterPublish && this.wasLive ? 'network' : error.code;
    const detail = redact(error.message, [this.options.key]) || undefined;
    if (FINAL.includes(code)) {
      this.running = false;
      this.update({ state: 'error', error: code, detail, kbps: 0, liveSince: undefined, retryAt: undefined });
      return;
    }
    const attempts = this.status.attempts + 1;
    const delay = retryDelayMs(attempts - 1);
    this.update({ state: 'reconnecting', error: code, detail, attempts, kbps: 0, liveSince: undefined, retryAt: this.now() + delay });
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.connect(); }, delay);
    this.retryTimer.unref?.();
  }

  private teardown(): void {
    if (this.rateTimer) { clearInterval(this.rateTimer); this.rateTimer = null; }
    this.sub?.close();
    this.sub = null;
    const publisher = this.publisher;
    this.publisher = null;
    try { publisher?.close(); } catch { /* gone */ }
  }

  private clearTimers(): void {
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    if (this.connectTimer) { clearTimeout(this.connectTimer); this.connectTimer = null; }
  }

  private update(patch: Partial<LiveDestinationStatus>): void {
    this.status = { ...this.status, ...patch };
    for (const key of Object.keys(this.status) as (keyof LiveDestinationStatus)[]) if (this.status[key] === undefined) delete this.status[key];
    this.options.onStatus(this.status);
  }
}
