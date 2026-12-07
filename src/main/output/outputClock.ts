/**
 * Constant-rate output clock for network senders.
 *
 * Offscreen windows only paint when something changes, while NDI/encoders expect a steady frame
 * rate. The clock keeps the latest frame and hands it out on every tick, repeating it on static
 * slides. At most one send is in flight: a tick that finds the sender busy is counted as dropped
 * instead of queueing, so a slow receiver never builds latency or memory.
 */
export class OutputClock<T> {
  private latest: T | null = null;
  private busy = false;
  sent = 0;
  dropped = 0;
  repeated = 0;
  /** New frames discarded unsent (replaced by newer ones, or dropped to bound latency). */
  overwritten = 0;
  private fresh = false;
  private lastSentAt = -Infinity;
  // Paced mode: a short queue of new frames released on an even beat.
  private queue: T[] = [];
  private synced = false;
  private nextDue = 0;
  /** Arrival times of recent new frames, for the source's rate (jitter cancels out over the span). */
  private arrivals: number[] = [];

  /** Replaces the frame to send; `now` (ms) lets paced mode measure the frame rate. */
  push(frame: T, now?: number): void {
    this.latest = frame;
    this.fresh = true;
    this.queue.push(frame);
    if (this.queue.length > PACED_QUEUE_MAX) { this.queue.shift(); this.overwritten++; }
    if (now !== undefined) {
      // A pause (a still slide, a stalled source) says nothing about the frame rate: start over.
      const last = this.arrivals[this.arrivals.length - 1];
      if (last !== undefined && !(now - last > 0 && now - last < 150)) this.arrivals = [];
      this.arrivals.push(now);
      if (this.arrivals.length > RATE_WINDOW) this.arrivals.shift();
    }
  }

  /**
   * Paced mode, called every few ms. Offscreen paints arrive with up to a frame of jitter even when
   * the source is perfectly even; sending each one at once would pass that jitter on to the receiver.
   * New frames are instead released on a steady beat at the source's measured rate (never faster than
   * `minPeriodMs`), slightly faster while a backlog waits; started half a period after the first frame so early and late paints both land on
   * time. With nothing new, the last frame is repeated after `repeatMs`.
   */
  tickPaced(now: number, minPeriodMs: number, repeatMs: number): T | null {
    if (this.latest === null || this.busy) return null;
    // The source's own rate once it is known (29.97, 25 fps), never faster than the output rate.
    const n = this.arrivals.length;
    const interval = n >= 10 ? (this.arrivals[n - 1] - this.arrivals[0]) / (n - 1) : 0;
    const period = Math.max(minPeriodMs, interval);
    if (!this.queue.length) {
      // The beat ran ahead of the source: the next frame starts a new one, half a period behind again.
      if (this.synced && now > this.nextDue) this.synced = false;
      if (now - this.lastSentAt < repeatMs) return null;
      this.synced = false;
      this.repeated++;
      return this.take(now, this.latest);
    }
    if (!this.synced || now - this.nextDue > period) {
      this.synced = true;
      this.nextDue = now + period / 2;
    }
    if (now < this.nextDue) return null;
    // Never more than one frame behind: older frames are dropped rather than delaying the picture.
    while (this.queue.length > 2) { this.queue.shift(); this.overwritten++; }
    // A frame already waiting behind this one means the beat is slow: catch up gently.
    this.nextDue += this.queue.length > 1 ? period * 0.85 : period;
    return this.take(now, this.queue.shift()!);
  }

  private take(now: number, frame: T): T {
    this.busy = true;
    this.fresh = this.queue.length > 0;
    this.lastSentAt = now;
    return frame;
  }

  /** Called on every clock tick. Returns the frame to send now, or null. */
  tick(): T | null {
    if (this.latest === null) return null;
    if (this.busy) { this.dropped++; return null; }
    this.busy = true;
    if (!this.fresh) this.repeated++;
    this.fresh = false;
    this.queue = [];
    return this.latest;
  }

  /** The send started by the last non-null tick finished (successfully or not). */
  done(ok: boolean): void {
    this.busy = false;
    if (ok) this.sent++;
  }

  /** The frame that would be sent now (for previews), without taking it. */
  peek(): T | null { return this.latest; }

  clear(): void {
    this.latest = null;
    this.fresh = false;
    this.queue = [];
    this.synced = false;
    this.arrivals = [];
  }
}

/** Paced mode keeps at most this many new frames waiting. */
const PACED_QUEUE_MAX = 3;
/** New frames the rate is measured over (about 2 s at 30 fps). */
const RATE_WINDOW = 60;

/**
 * Holds video frames back by a fixed delay before they reach the output clock. The program audio
 * path (capture, 20 ms blocks, jitter buffer) trails the video; delaying the picture by the same
 * amount keeps lip sync on the receiver. Only a few frames are ever held.
 */
export class FrameDelay<T> {
  private queue: { frame: T; at: number }[] = [];
  constructor(private readonly delayMs: number, private readonly maxFrames = 8) {}

  push(frame: T, now: number): void {
    // Bursty paints or a delayed tick must never retain an unbounded number of full-size images.
    if (this.queue.length >= this.maxFrames) this.queue.shift();
    this.queue.push({ frame, at: now });
  }

  /** The newest frame old enough to show at `now`, or null if none became due. */
  release(now: number): T | null {
    let due: T | null = null;
    while (this.queue.length && now - this.queue[0].at >= this.delayMs) due = this.queue.shift()!.frame;
    return due;
  }

  clear(): void { this.queue = []; }
}
