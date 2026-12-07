import { execFile, spawn, type ChildProcess } from 'node:child_process';
import type { CaptureFormat } from '../../shared/captureDevices';
import {
  AccessUnitSplitter, DSHOW_ENCODERS, dshowCaptureArgs, dshowKey, isFormatRejected, parseDshowDevices, type DshowEncoder, type DshowState, type DshowStatus,
} from '../../shared/dshowCapture';
import type { PhoneVideoMessage } from '../../shared/phoneLink';

/**
 * Capture cards through ffmpeg (DirectShow): one ffmpeg per device that some window needs, its
 * H.264 access units forwarded like a phone camera's packets (see shared/dshowCapture.ts).
 */

export type EncodedTarget = 'studio' | 'control' | 'slides';


export interface DshowHubOptions {
  /** Path of a working ffmpeg, or null. */
  locateFfmpeg: () => Promise<string | null>;
  onVideo: (target: EncodedTarget, message: PhoneVideoMessage) => void;
  onState: (state: DshowState) => void;
  spawnProcess?: (file: string, args: string[]) => ChildProcess;
}

interface Need { format?: CaptureFormat }
interface Capture {
  name: string;
  format?: CaptureFormat;
  proc: ChildProcess | null;
  splitter: AccessUnitSplitter;
  frames: number;
  bytes: number;
  stderr: string;
  retryTimer: ReturnType<typeof setTimeout> | null;
  retryDelay: number;
  /** Drops the format after the card refused it. */
  plain: boolean;
  closed: boolean;
  status: DshowStatus;
  pts: number;
}

const RETRY_MIN = 1500;
const RETRY_MAX = 10_000;

function run(file: string, args: string[], timeout: number): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

export class DshowHub {
  private ffmpeg: string | null | undefined;
  private encoder: DshowEncoder | null | undefined;
  private devices: string[] = [];
  private studio = new Map<string, Need>();
  private previews = new Map<string, Need>();
  private slides = new Map<string, Need>();
  private readonly captures = new Map<string, Capture>();
  private statsTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly opts: DshowHubOptions) {}

  get supported(): boolean { return process.platform === 'win32'; }

  getState(): DshowState {
    const statuses: Record<string, DshowStatus> = {};
    for (const [name, c] of this.captures) statuses[name] = c.status;
    return { available: this.supported && !!this.ffmpeg, devices: this.devices, statuses };
  }

  /** Lists DirectShow video inputs (and finds ffmpeg the first time). */
  async listDevices(): Promise<DshowState> {
    if (!this.supported) return this.getState();
    const ffmpeg = await this.ffmpegPath();
    if (ffmpeg) {
      const result = await run(ffmpeg, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], 10_000);
      this.devices = parseDshowDevices(result.stderr + '\n' + result.stdout);
    }
    this.emit();
    return this.getState();
  }

  setStudioNeeds(needs: Array<{ name: string; format?: CaptureFormat }>): void { this.studio = toMap(needs); this.reconcile(); }
  setPreviews(names: string[]): void { this.previews = toMap(names.slice(0, 8).map((name) => ({ name }))); this.reconcile(); }
  setSlideNeeds(needs: Array<{ name: string; format?: CaptureFormat }>): void { this.slides = toMap(needs); this.reconcile(); }

  /** Which targets already receive this source (main skips them when it fans out to slide windows). */
  wants(key: string): { studio: boolean; control: boolean } {
    const name = key.startsWith('dshow:') ? key.slice(6) : key;
    return { studio: this.studio.has(name), control: this.previews.has(name) };
  }

  dispose(): void {
    this.studio.clear(); this.previews.clear(); this.slides.clear();
    this.reconcile();
  }

  private async ffmpegPath(): Promise<string | null> {
    // A miss is not cached: ffmpeg may be added (or unblocked) while the app runs.
    if (!this.ffmpeg) this.ffmpeg = await this.opts.locateFfmpeg().catch(() => null);
    return this.ffmpeg;
  }

  /** The first low-latency H.264 encoder this ffmpeg lists and this GPU opens. */
  private async pickEncoder(ffmpeg: string): Promise<DshowEncoder | null> {
    if (this.encoder !== undefined) return this.encoder;
    const listed = (await run(ffmpeg, ['-hide_banner', '-encoders'], 8000)).stdout;
    for (const encoder of DSHOW_ENCODERS) {
      if (!new RegExp(`\\s${encoder}\\s`).test(listed)) continue;
      const probe = await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=black:s=1280x720:r=30:d=0.2', '-pix_fmt', 'nv12', '-c:v', encoder, '-f', 'null', '-'], 15_000);
      if (probe.ok) { this.encoder = encoder; return encoder; }
    }
    this.encoder = null;
    return null;
  }

  private wanted(): Map<string, Need> {
    const all = new Map<string, Need>();
    for (const map of [this.previews, this.slides, this.studio]) for (const [name, need] of map) all.set(name, need.format ? need : all.get(name) ?? need);
    return all;
  }

  private reconcile(): void {
    const wanted = this.wanted();
    for (const [name, capture] of this.captures) {
      const need = wanted.get(name);
      if (!need || !sameFormat(need.format, capture.format)) { this.stop(capture); this.captures.delete(name); }
    }
    for (const [name, need] of wanted) {
      if (this.captures.has(name)) continue;
      const capture: Capture = {
        name, format: need.format, proc: null, splitter: new AccessUnitSplitter(), frames: 0, bytes: 0, stderr: '',
        retryTimer: null, retryDelay: RETRY_MIN, plain: false, closed: false, pts: 0,
        status: { running: false, fps: 0, kbps: 0, encoder: null, error: null },
      };
      this.captures.set(name, capture);
      void this.start(capture);
    }
    if (this.captures.size && !this.statsTimer) this.statsTimer = setInterval(() => this.tick(), 1000);
    if (!this.captures.size && this.statsTimer) { clearInterval(this.statsTimer); this.statsTimer = null; }
    this.emit();
  }

  private async start(capture: Capture): Promise<void> {
    if (!this.supported) { capture.status = { ...capture.status, error: 'DirectShow capture needs Windows' }; this.emit(); return; }
    const ffmpeg = await this.ffmpegPath();
    const encoder = ffmpeg ? await this.pickEncoder(ffmpeg) : null;
    if (capture.closed) return;
    if (!ffmpeg || !encoder) {
      capture.status = { ...capture.status, error: ffmpeg ? 'No H.264 encoder' : 'ffmpeg not found' };
      this.emit();
      return;
    }
    const args = dshowCaptureArgs(capture.name, encoder, capture.plain ? undefined : capture.format);
    const proc = (this.opts.spawnProcess ?? ((file, a) => spawn(file, a, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })))(ffmpeg, args);
    capture.proc = proc;
    capture.splitter = new AccessUnitSplitter();
    capture.stderr = '';
    capture.status = { ...capture.status, encoder, error: null };
    const key = dshowKey(capture.name);
    const width = capture.format?.width ?? 0, height = capture.format?.height ?? 0;
    const frameUs = Math.round(1_000_000 / (capture.format?.fps ?? 30));
    proc.stdout?.on('data', (chunk: Buffer) => {
      if (capture.closed) return;
      for (const unit of capture.splitter.push(chunk)) {
        capture.frames++;
        capture.bytes += unit.data.byteLength;
        capture.pts += frameUs;
        if (!capture.status.running) { capture.status = { ...capture.status, running: true }; capture.retryDelay = RETRY_MIN; this.emit(); }
        const message: PhoneVideoMessage = { key, codec: 'h264', width, height, keyframe: unit.keyframe, pts: capture.pts, data: unit.data };
        if (this.studio.has(capture.name)) this.opts.onVideo('studio', message);
        if (this.previews.has(capture.name)) this.opts.onVideo('control', message);
        if (this.slides.has(capture.name)) this.opts.onVideo('slides', message);
      }
    });
    proc.stderr?.setEncoding('utf8');
    proc.stderr?.on('data', (text: string) => { if (capture.stderr.length < 16_000) capture.stderr += text; });
    proc.on('error', (error) => { capture.stderr += String(error.message); });
    // 'close' follows both a normal exit and a failed spawn ('exit' may not come after 'error').
    proc.on('close', () => {
      if (capture.proc !== proc) return;
      capture.proc = null;
      if (capture.closed) return;
      if (!capture.plain && capture.format && isFormatRejected(capture.stderr)) capture.plain = true;
      const detail = capture.stderr.trim().split(/\r?\n/).filter(Boolean).pop() ?? 'ffmpeg stopped';
      capture.status = { ...capture.status, running: false, fps: 0, kbps: 0, error: detail.slice(0, 300) };
      this.emit();
      capture.retryTimer = setTimeout(() => { capture.retryTimer = null; if (!capture.closed) void this.start(capture); }, capture.retryDelay);
      capture.retryDelay = Math.min(RETRY_MAX, capture.retryDelay * 2);
    });
  }

  private stop(capture: Capture): void {
    capture.closed = true;
    if (capture.retryTimer) clearTimeout(capture.retryTimer);
    const proc = capture.proc;
    capture.proc = null;
    try { proc?.kill(); } catch { /* gone */ }
  }

  private tick(): void {
    for (const c of this.captures.values()) {
      c.status = { ...c.status, fps: c.frames, kbps: Math.round((c.bytes * 8) / 1000) };
      c.frames = 0; c.bytes = 0;
    }
    this.emit();
  }

  private emit(): void { this.opts.onState(this.getState()); }
}

function toMap(needs: Array<{ name: string; format?: CaptureFormat }>): Map<string, Need> {
  return new Map(needs.map((n) => [n.name, n.format ? { format: n.format } : {}]));
}

function sameFormat(a?: CaptureFormat, b?: CaptureFormat): boolean {
  return (!a && !b) || (!!a && !!b && a.width === b.width && a.height === b.height && a.fps === b.fps);
}
