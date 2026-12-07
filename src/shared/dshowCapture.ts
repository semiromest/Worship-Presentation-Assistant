/**
 * Capture cards through ffmpeg's DirectShow input (Windows).
 *
 * Chromium opens most capture devices itself, but Blackmagic DeckLink cards (and other WDM-only
 * drivers) often give it a black picture. For those the app runs its bundled LGPL ffmpeg:
 * `-f dshow` reads the card, a hardware H.264 encoder (NVENC / QSV / AMF / Media Foundation) packs
 * each frame, and the Annex-B stream goes to the windows like a phone camera's, where WebCodecs
 * decodes it on the GPU. Only a few Mbit/s cross the IPC instead of ~120 MB/s of raw 1080p.
 *
 * This file holds the pure parts (device list parsing, command line, access-unit splitting).
 */
import type { CaptureFormat } from './captureDevices';

export const DSHOW_KEY_PREFIX = 'dshow:';
export const dshowKey = (name: string): string => DSHOW_KEY_PREFIX + name;

/** Video devices from `ffmpeg -hide_banner -list_devices true -f dshow -i dummy` (stderr). */
export function parseDshowDevices(output: string): string[] {
  const names: string[] = [];
  let section: 'video' | 'audio' | null = null;
  for (const line of output.split(/\r?\n/)) {
    if (/DirectShow video devices/i.test(line)) { section = 'video'; continue; }
    if (/DirectShow audio devices/i.test(line)) { section = 'audio'; continue; }
    if (/Alternative name/i.test(line)) continue;
    const match = /\]\s+"([^"]+)"(?:\s+\((video|audio|none)\))?/.exec(line);
    if (!match) continue;
    const kind = match[2] ?? section;
    if (kind === 'video' && !names.includes(match[1])) names.push(match[1]);
  }
  return names;
}

export type DshowEncoder = 'h264_nvenc' | 'h264_qsv' | 'h264_amf' | 'h264_mf' | 'libopenh264' | 'libx264';
export const DSHOW_ENCODERS: readonly DshowEncoder[] = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_mf', 'libopenh264', 'libx264'];

/** Picture quality over the IPC: generous, the link is local. */
const VIDEO_KBPS = 12_000;

/** Low-latency settings per encoder: no B-frames, a keyframe every second, no look-ahead. */
function encoderArgs(encoder: DshowEncoder, fps: number): string[] {
  const gop = String(Math.max(1, Math.round(fps)));
  const rate = ['-b:v', `${VIDEO_KBPS}k`, '-maxrate', `${VIDEO_KBPS}k`, '-bufsize', `${VIDEO_KBPS}k`, '-g', gop, '-bf', '0'];
  switch (encoder) {
    case 'h264_nvenc': return ['-c:v', 'h264_nvenc', '-preset', 'p1', '-tune', 'ull', '-zerolatency', '1', '-rc', 'cbr', '-forced-idr', '1', ...rate];
    case 'h264_qsv': return ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-look_ahead', '0', '-async_depth', '1', ...rate];
    case 'h264_amf': return ['-c:v', 'h264_amf', '-usage', 'ultralowlatency', '-quality', 'speed', '-rc', 'cbr', ...rate];
    case 'h264_mf': return ['-c:v', 'h264_mf', '-scenario', 'display_remoting', '-rate_control', 'cbr', ...rate];
    case 'libopenh264': return ['-c:v', 'libopenh264', '-rc_mode', 'bitrate', ...rate];
    case 'libx264': return ['-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', ...rate];
  }
}

/**
 * The capture command. `format` is passed to the card only when chosen: a DeckLink card must be
 * asked for its signal's mode (or it delivers black); a card that cannot set it is retried without.
 */
export function dshowCaptureArgs(name: string, encoder: DshowEncoder, format?: CaptureFormat): string[] {
  const fps = format?.fps ?? 30;
  return [
    '-hide_banner', '-nostats', '-loglevel', 'error',
    '-f', 'dshow', '-rtbufsize', '256M',
    ...(format ? ['-video_size', `${format.width}x${format.height}`, '-framerate', String(format.fps)] : []),
    '-i', `video=${name}`,
    '-an',
    // Larger than 1080p is scaled down (the studio and outputs are 1080p); interlaced signals are deinterlaced.
    '-vf', "yadif=deint=interlaced,scale='min(1920,iw)':-2,format=nv12",
    ...encoderArgs(encoder, fps),
    // Every keyframe carries SPS/PPS (a window can join any time), every frame starts with an AUD.
    '-bsf:v', 'dump_extra=freq=keyframe,h264_metadata=aud=insert',
    '-flush_packets', '1',
    '-f', 'h264', 'pipe:1',
  ];
}

/** ffmpeg could not set the requested mode on this card; worth one retry with the card's default. */
export const isFormatRejected = (stderr: string): boolean => /Could not set video options|Could not find output pin|I\/O error/i.test(stderr);

export interface AccessUnit { data: Uint8Array; keyframe: boolean }

/**
 * Splits an Annex-B H.264 byte stream into access units at access unit delimiters (NAL type 9),
 * which the command inserts before every frame. Feed chunks as they come; complete units come out.
 */
export class AccessUnitSplitter {
  private buffer: Uint8Array = new Uint8Array(0);
  /** Start of the access unit being collected, -1 before the first delimiter. */
  private start = -1;
  private scanFrom = 0;
  /** Bytes buffered at most before the pending data is dropped (a stream without delimiters). */
  constructor(private readonly maxBytes = 8 * 1024 * 1024) {}

  push(chunk: Uint8Array): AccessUnit[] {
    const merged = new Uint8Array(this.buffer.length + chunk.length);
    merged.set(this.buffer, 0);
    merged.set(chunk, this.buffer.length);
    this.buffer = merged;
    const out: AccessUnit[] = [];
    const b = this.buffer;
    let i = Math.max(0, this.scanFrom);
    for (; i + 3 < b.length; i++) {
      if (b[i] !== 0 || b[i + 1] !== 0 || b[i + 2] !== 1 || (b[i + 3] & 0x1f) !== 9) continue;
      const begin = i > 0 && b[i - 1] === 0 ? i - 1 : i;
      if (this.start >= 0 && begin > this.start) {
        const data = b.slice(this.start, begin);
        out.push({ data, keyframe: hasIdr(data) });
      }
      this.start = begin;
      i += 3;
    }
    // Keep the unfinished unit (and up to 3 bytes that may begin the next start code).
    const keepFrom = this.start >= 0 ? this.start : Math.max(0, b.length - 4);
    this.buffer = b.slice(keepFrom);
    this.scanFrom = Math.max(0, i - keepFrom);
    if (this.start >= 0) this.start = 0;
    if (this.buffer.length > this.maxBytes) { this.buffer = new Uint8Array(0); this.start = -1; this.scanFrom = 0; }
    return out;
  }
}

/** True when the access unit holds an IDR slice (NAL type 5): a decoder can start there. */
export function hasIdr(au: Uint8Array): boolean {
  for (let i = 0; i + 3 < au.length; i++) {
    if (au[i] === 0 && au[i + 1] === 0 && au[i + 2] === 1) {
      const type = au[i + 3] & 0x1f;
      if (type === 5) return true;
      i += 2;
    }
  }
  return false;
}

export interface DshowStatus {
  running: boolean;
  fps: number;
  kbps: number;
  encoder: DshowEncoder | null;
  error: string | null;
}

export interface DshowState {
  /** ffmpeg (bundled or the user's) was found. */
  available: boolean;
  devices: string[];
  statuses: Record<string, DshowStatus>;
}
