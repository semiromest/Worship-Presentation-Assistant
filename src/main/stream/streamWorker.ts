/**
 * Live stream encoder thread. Owns the ffmpeg encoder process and feeds it in lockstep slots: each
 * slot (1/fps s of wall clock) writes one picture to stdin and exactly 48000/fps audio samples to fd 3.
 * ffmpeg timestamps both inputs by count, so picture and sound stay together for hours: when ffmpeg
 * falls behind, a whole slot (picture and its sound) is skipped, never one of them alone.
 * Runs off the main thread because a 1080p30 BGRA feed is ~250 MB/s of pipe writes.
 */
import { parentPort } from 'node:worker_threads';
import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { AudioMixer, MIXER_CHANNELS, MIXER_SAMPLE_RATE } from '../output/audioMixer';
import { FrameDelay } from '../output/outputClock';
import { ProgressParser } from './ffmpegArgs';
import type { FromStreamWorker, ToStreamWorker } from './streamProtocol';

const port = parentPort;
if (!port) throw new Error('streamWorker must run in a worker thread');
const post = (message: FromStreamWorker, transfer?: ArrayBuffer[]) => port.postMessage(message, transfer ?? []);

/** Same sources and the same picture delay as the NDI sender (see ndiWorker AV_VIDEO_DELAY_MS). */
const AUDIO_SOURCES: ReadonlySet<string> = new Set(['video', 'music', 'mic', 'ndi']);
const AV_VIDEO_DELAY_MS = 100;
const POLL_MS = 5;
/** More than this many pictures queued in the pipe means ffmpeg is behind. */
const MAX_QUEUED_FRAMES = 3;
/** After a stall longer than this, the missed slots are skipped instead of written in a burst. */
const MAX_CATCH_UP_SLOTS = 5;

let child: ChildProcess | null = null;
let video: Writable | null = null;
let audio: Writable | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let stopping = false;
let width = 0;
let height = 0;
let fps = 30;
let samplesPerSlot = 1600;
let startAt = 0;
let slots = 0;
let skipped = 0;
let current: Buffer | null = null;
let black: Buffer | null = null;
const mixer = new AudioMixer();
let delay: FrameDelay<Buffer> | null = null;

function start(ffmpeg: string, args: string[], w: number, h: number, rate: number, outputs: number): void {
  width = w;
  height = h;
  fps = rate;
  samplesPerSlot = Math.round(MIXER_SAMPLE_RATE / fps);
  black = Buffer.alloc(width * height * 4);
  for (let i = 3; i < black.length; i += 4) black[i] = 255;
  delay = new FrameDelay(AV_VIDEO_DELAY_MS, Math.ceil(fps * AV_VIDEO_DELAY_MS / 1000) + 2);

  // fd 3: sound in; fd 4: the second picture out (9:16), when there is one.
  const stdio: ('pipe' | 'ignore')[] = outputs > 1 ? ['pipe', 'pipe', 'pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe', 'pipe'];
  const proc = spawn(ffmpeg, args, { stdio, windowsHide: true });
  child = proc;
  video = proc.stdin;
  audio = proc.stdio[3] as Writable;
  // A dead encoder makes writes fail; its exit event reports why.
  video?.on('error', () => {});
  audio?.on('error', () => {});

  const progress = new ProgressParser((p) => {
    post({ type: 'progress', fps: p.fps ?? 0, kbps: p.kbps ?? 0, speed: p.speed ?? 0, skipped });
  });
  proc.stderr?.setEncoding('utf8');
  proc.stderr?.on('data', (chunk: string) => progress.push(chunk));
  const forward = (track: number) => (chunk: Buffer) => {
    const data = chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength) as ArrayBuffer;
    post({ type: 'flv', track, data }, [data]);
  };
  proc.stdout?.on('data', forward(0));
  if (outputs > 1) (proc.stdio[4] as Readable | null)?.on('data', forward(1));
  proc.on('error', (error) => post({ type: 'error', message: error.message }));
  proc.on('exit', (code) => {
    if (timer) clearInterval(timer);
    timer = null;
    child = video = audio = null;
    post({ type: 'exit', code, errors: progress.errors, stopping });
    if (stopping) port!.close();
  });

  startAt = performance.now();
  slots = 0;
  post({ type: 'started' });
  timer = setInterval(tick, POLL_MS);
}

function interleave(planar: Float32Array, n: number): Buffer {
  const out = new Float32Array(n * MIXER_CHANNELS);
  for (let i = 0; i < n; i++) {
    out[2 * i] = planar[i];
    out[2 * i + 1] = planar[n + i];
  }
  return Buffer.from(out.buffer);
}

function tick(): void {
  if (!video || !audio || stopping) return;
  const now = performance.now();
  const released = delay?.release(now);
  if (released) current = released;
  let due = Math.floor(((now - startAt) * fps) / 1000) - slots;
  if (due <= 0) return;
  if (due > MAX_CATCH_UP_SLOTS) {
    // The thread stalled (or the machine slept): drop the missed time from both streams.
    const drop = due - 1;
    slots += drop;
    skipped += drop;
    mixer.pull(drop * samplesPerSlot, now - startAt);
    due = 1;
  }
  for (; due > 0; due--) {
    slots++;
    const sound = mixer.pull(samplesPerSlot, now - startAt);
    if (video.writableLength > MAX_QUEUED_FRAMES * width * height * 4) { skipped++; continue; }
    video.write(current ?? black!);
    audio.write(interleave(sound, samplesPerSlot));
  }
}

function stop(): void {
  if (stopping) return;
  stopping = true;
  if (timer) clearInterval(timer);
  timer = null;
  delay?.clear();
  const proc = child;
  if (!proc) { port!.close(); return; }
  // Closing the inputs lets ffmpeg flush and end the FLV cleanly; kill is the backstop.
  try { video?.end(); } catch { /* gone */ }
  try { audio?.end(); } catch { /* gone */ }
  setTimeout(() => { if (child === proc) proc.kill(); }, 3000).unref?.();
}

port.on('message', (message: ToStreamWorker) => {
  if (message.type === 'frame') {
    post({ type: 'frame-accepted' });
    if (stopping || !delay || message.width !== width || message.height !== height) return;
    if (message.stride < width * 4 || message.data.byteLength < message.stride * height) return;
    let data = Buffer.from(message.data);
    if (message.stride !== width * 4) {
      // Repack rows: ffmpeg reads tightly packed BGRA.
      const packed = Buffer.alloc(width * height * 4);
      for (let y = 0; y < height; y++) data.copy(packed, y * width * 4, y * message.stride, y * message.stride + width * 4);
      data = packed;
    } else if (data.length !== width * height * 4) {
      data = data.subarray(0, width * height * 4);
    }
    delay.push(data, performance.now());
  } else if (message.type === 'audio') {
    if (!stopping && AUDIO_SOURCES.has(message.source) && message.data.byteLength > 0 &&
        message.data.byteLength % (4 * MIXER_CHANNELS) === 0 && message.data.byteLength <= 4 * 4096 * MIXER_CHANNELS)
      mixer.push(message.source, new Float32Array(message.data), performance.now() - startAt);
  } else if (message.type === 'start') {
    if (child || stopping) return;
    try { start(message.ffmpeg, message.args, message.width, message.height, message.fps, message.outputs === 2 ? 2 : 1); }
    catch (error) { post({ type: 'error', message: String((error as Error)?.message ?? error) }); }
  } else if (message.type === 'stop') {
    stop();
  }
});
