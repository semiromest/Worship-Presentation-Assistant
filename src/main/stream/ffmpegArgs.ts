/**
 * FFmpeg command lines for live streaming, and the pure helpers around them (log redaction, error
 * classification, progress parsing, retry delays). No process handling here, so all of it is testable.
 *
 * Shape of a stream:
 *   encoder:      rawvideo BGRA (stdin) + f32le stereo 48 kHz (fd 3) → H.264 + AAC → FLV (stdout)
 *   destination:  FLV (stdin) → copied unchanged → RTMP(S) server, one process per destination
 * One encode feeds every destination, so CPU/GPU cost does not grow with the number of platforms.
 */
import type { LiveEncoder, LiveErrorCode, LiveFfmpegInfo, LiveVerticalLayout } from '../../shared/liveStream';

/**
 * One encoded picture: the landscape stream, or a 9:16 one (Instagram, Shorts) made from the same
 * frames. Outputs go to pipe:1, then pipe:4 (fd 3 is the sound input).
 */
export interface EncodeOutput {
  width: number;
  height: number;
  /** 'landscape' scales; the vertical layouts fit the 16:9 picture into 9:16. */
  layout: 'landscape' | LiveVerticalLayout;
}

/** stdout first, then fd 4: fd 3 carries the sound into ffmpeg. */
export const OUTPUT_PIPES = [1, 4] as const;

export interface EncodeSettings {
  encoder: LiveEncoder;
  /** Input frames (the offscreen output's size). */
  inputWidth: number;
  inputHeight: number;
  /** One or two pictures, encoded from the same frames and sound (OUTPUT_PIPES order). */
  outputs: EncodeOutput[];
  fps: number;
  videoKbps: number;
  audioKbps: number;
  /** H.264 profile: Main is what Facebook documents; High elsewhere. */
  profile: 'main' | 'high';
}

export const AUDIO_SAMPLE_RATE = 48_000;
/** Keyframe every 2 s: YouTube and Facebook recommend 2 s and refuse more than 4. */
export const KEYFRAME_SECONDS = 2;

/** Hardware encoders take NV12; the software ones want planar 4:2:0. */
function pixelFormat(encoder: LiveEncoder): string {
  return encoder === 'libopenh264' || encoder === 'libx264' ? 'yuv420p' : 'nv12';
}

/** Constant bit rate (the platforms ask for CBR), fixed keyframe interval, per encoder's own options. */
/** `height` is the picture's short side (it sets the H.264 level), also for 9:16 pictures. */
export function videoCodecArgs(s: Pick<EncodeSettings, 'encoder' | 'fps' | 'videoKbps' | 'profile'> & { height: number }): string[] {
  const b = `${s.videoKbps}k`;
  const buf = `${s.videoKbps * 2}k`;
  const gop = String(Math.round(s.fps * KEYFRAME_SECONDS));
  const level = s.height > 720 ? '4.1' : '3.1';
  const common = ['-g', gop, '-b:v', b, '-maxrate', b, '-bufsize', buf];
  switch (s.encoder) {
    case 'h264_nvenc':
      return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'll', '-rc', 'cbr', '-profile:v', s.profile, '-level', level, '-bf', '2', ...common];
    case 'h264_qsv':
      return ['-c:v', 'h264_qsv', '-preset', 'medium', '-profile:v', s.profile, ...common];
    case 'h264_amf':
      return ['-c:v', 'h264_amf', '-usage', 'transcoding', '-quality', 'balanced', '-rc', 'cbr', '-profile:v', s.profile, ...common];
    case 'h264_mf':
      // Media Foundation picks the GPU's encoder when there is one, else Windows' software encoder.
      return ['-c:v', 'h264_mf', '-rate_control', 'cbr', '-scenario', 'live_streaming', ...common];
    case 'h264_videotoolbox':
      return ['-c:v', 'h264_videotoolbox', '-realtime', '1', '-profile:v', s.profile, ...common];
    case 'libopenh264':
      return ['-c:v', 'libopenh264', '-rc_mode', 'bitrate', '-allow_skip_frames', '0', ...common];
    case 'libx264':
      return ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-profile:v', s.profile, '-level', level,
        '-keyint_min', gop, '-sc_threshold', '0', '-x264-params', 'nal-hrd=cbr', ...common];
  }
}

/**
 * Filter chain from the input label to [out]: landscape scales; 'fit' puts the whole picture on black,
 * 'blur' on a blurred, darkened copy of itself (blurred at quarter size: cheap), 'crop' cuts the middle.
 */
export function pictureFilter(o: EncodeOutput, input: { width: number; height: number }, pixFmt: string, inLabel: string, outLabel: string): string {
  const fmt = `format=${pixFmt}`;
  const { width: w, height: h } = o;
  switch (o.layout) {
    case 'landscape':
      return `[${inLabel}]${w !== input.width || h !== input.height ? `scale=${w}:${h}:flags=bicubic,` : ''}${fmt}[${outLabel}]`;
    case 'fit':
      return `[${inLabel}]scale=${w}:-2:flags=bicubic,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,${fmt}[${outLabel}]`;
    case 'crop':
      return `[${inLabel}]crop=trunc(ih*${w}/${h}/2)*2:ih,scale=${w}:${h}:flags=bicubic,${fmt}[${outLabel}]`;
    case 'blur': {
      const qw = Math.round(w / 8) * 2, qh = Math.round(h / 8) * 2;
      return `[${inLabel}]split=2[${outLabel}bg][${outLabel}fg];`
        + `[${outLabel}bg]scale=${qw}:${qh}:force_original_aspect_ratio=increase,crop=${qw}:${qh},boxblur=10:2,scale=${w}:${h},eq=brightness=-0.12[${outLabel}b];`
        + `[${outLabel}fg]scale=${w}:-2:flags=bicubic[${outLabel}f];`
        + `[${outLabel}b][${outLabel}f]overlay=(W-w)/2:(H-h)/2,${fmt}[${outLabel}]`;
    }
  }
}

export function encoderArgs(s: EncodeSettings): string[] {
  if (s.outputs.length < 1 || s.outputs.length > OUTPUT_PIPES.length) throw new Error('One or two outputs');
  const pixFmt = pixelFormat(s.encoder);
  const input = { width: s.inputWidth, height: s.inputHeight };
  const labels = s.outputs.map((_, i) => `v${i}`);
  const graph = s.outputs.length === 1
    ? pictureFilter(s.outputs[0], input, pixFmt, '0:v', labels[0])
    : `[0:v]split=${s.outputs.length}${labels.map((l) => `[${l}in]`).join('')};` + s.outputs.map((o, i) => pictureFilter(o, input, pixFmt, `${labels[i]}in`, labels[i])).join(';');
  const perOutput = s.outputs.flatMap((o, i) => [
    '-map', `[${labels[i]}]`, '-map', '1:a',
    ...videoCodecArgs({ ...s, height: Math.min(o.width, o.height) }),
    '-c:a', 'aac', '-b:a', `${s.audioKbps}k`, '-ar', String(AUDIO_SAMPLE_RATE), '-ac', '2',
    '-flush_packets', '1',
    '-f', 'flv', '-flvflags', 'no_duration_filesize', `pipe:${OUTPUT_PIPES[i]}`,
  ]);
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error',
    // key=value progress lines on stderr once a second (parseProgress).
    '-progress', 'pipe:2', '-stats_period', '1', '-nostats',
    // Timestamps come from the frame and sample counts: the writer keeps both on the wall clock.
    // Raw inputs need no probing; without this ffmpeg reads ~5 s of sound before it reads any more
    // pictures, and the picture pipe fills up (the writer would then skip everything).
    '-probesize', '32', '-analyzeduration', '0', '-f', 'rawvideo', '-pix_fmt', 'bgra', '-s', `${s.inputWidth}x${s.inputHeight}`, '-framerate', String(s.fps), '-thread_queue_size', '64', '-i', 'pipe:0',
    '-probesize', '32', '-analyzeduration', '0', '-f', 'f32le', '-ar', String(AUDIO_SAMPLE_RATE), '-ac', '2', '-thread_queue_size', '512', '-i', 'pipe:3',
    '-filter_complex', graph,
    ...perOutput,
  ];
}

/** A few seconds of black picture and silence as FLV on stdout: sent by our publisher, it proves the server accepts the key. */
export function testArgs(encoder: LiveEncoder, seconds = 4, vertical = false): string[] {
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=black:s=${vertical ? '360x640' : '640x360'}:r=30`,
    '-f', 'lavfi', '-i', `anullsrc=r=${AUDIO_SAMPLE_RATE}:cl=stereo`,
    '-t', String(seconds),
    '-vf', `format=${pixelFormat(encoder)}`,
    ...videoCodecArgs({ encoder, fps: 30, videoKbps: 1000, profile: 'main', height: 360 }),
    '-c:a', 'aac', '-b:a', '128k',
    '-f', 'flv', '-flvflags', 'no_duration_filesize', 'pipe:1',
  ];
}

/** Opens the encoder on three tiny frames: fails fast on a missing GPU, an old driver, or a build without it. */
export function probeArgs(encoder: LiveEncoder): string[] {
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:s=320x240:r=30', '-frames:v', '3',
    '-vf', `format=${pixelFormat(encoder)}`,
    ...videoCodecArgs({ encoder, fps: 30, videoKbps: 1000, profile: 'main', height: 240 }),
    '-f', 'null', '-',
  ];
}

// ─── Secrets ─────────────────────────────────────────────────────────────────

/**
 * Removes stream keys from text meant for logs or the UI: every known key, and the path of any
 * rtmp(s) URL (where keys live), so a key also stays hidden when ffmpeg rewrites or quotes the URL.
 */
export function redact(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const secret of secrets) if (secret && secret.length >= 4) out = out.split(secret).join('••••');
  return out.replace(/(rtmps?:\/\/[^\s/'"]+)\/[^\s'"]*/gi, '$1/••••');
}

// ─── Errors ──────────────────────────────────────────────────────────────────

/** What went wrong, from ffmpeg's stderr. Order matters: TLS failures also mention I/O errors. */
export function classifyError(stderr: string): LiveErrorCode {
  // '[tls @ 0x…]' only names the component that logged the line: not a TLS failure by itself.
  const s = stderr.toLowerCase().replace(/\[[a-z0-9_#:/.]+ @ [0-9a-fx]+\]/g, '').replace(/tls:\/\//g, '');
  if (/403|forbidden|401|unauthori[sz]ed|badname|badauth|authentication|publish\.rejected|invalid stream key|access denied/.test(s)) return 'auth';
  if (/protocol not found|unknown protocol|rtmps.*not (?:found|supported)/.test(s)) return 'protocol';
  if (/failed to resolve|getaddrinfo|name or service|does not resolve|connection refused/.test(s)) return 'network';
  if (/\btls\b|ssl|certificate|handshake|gnutls|schannel/.test(s)) return 'tls';
  if (/unknown encoder|encoder not found|could not open encoder|error while opening encoder|no capable devices|openencodesession|driver does not support|cannot load|no device available|initializeencoder|failed to initiali[sz]e|nvenc api|amf runtime|mfx_err|qsv init/.test(s)) return 'encoder';
  if (/connection refused|timed out|timeout|unreachable|getaddrinfo|failed to resolve|name or service|no route|connection reset|broken pipe|end of file|server returned|i\/o error|error number -10054|error number -138|cannot open connection|input\/output error/.test(s)) return 'network';
  return 'unknown';
}

/** The most useful line of ffmpeg's stderr for the user (redacted). */
export function errorDetail(stderr: string, secrets: readonly string[] = []): string {
  // "[h264_nvenc @ 0x…] " prefixes name the component, not the problem.
  const all = stderr.split(/\r?\n/).map((l) => l.replace(/^(?:\[[^\]]+ @ [0-9a-fx]+\]\s*)+/i, '').trim()).filter((l) => l && !/^[a-z_]+=/.test(l));
  // ffmpeg's follow-up lines repeat that something failed without saying why.
  const generic = /terminating thread|task finished|error sending frames|conversion failed|error opening output|maybe incorrect parameters|could not open encoder before eof|nothing was written/i;
  const lines = all.filter((l) => !generic.test(l));
  // The specific cause (often the first error line) beats the summary at the end.
  const pick = lines.find((l) => /failed to resolve|refused|timed out|handshake|certificate|403|forbidden|badname|badauth|driver|unknown encoder|not found|denied|reset|dll|session|not supported/i.test(l))
    ?? lines.find((l) => /error|fail|invalid|cannot|could not|unsupported/i.test(l)) ?? lines[0] ?? all.at(-1) ?? '';
  return redact(pick, secrets).slice(0, 240);
}

/** Retry delays: 2, 4, 8, 16, 30, 30, … s. */
export function retryDelayMs(attempt: number): number {
  return Math.min(2000 * 2 ** Math.max(0, attempt), 30_000);
}

// ─── Progress ────────────────────────────────────────────────────────────────

export interface FfmpegProgress {
  frame?: number;
  fps?: number;
  /** kbit/s, from the muxer's running average. */
  kbps?: number;
  /** Bytes written so far. */
  totalSize?: number;
  outTimeMs?: number;
  speed?: number;
  dropFrames?: number;
  dupFrames?: number;
  /** "end" on the last block. */
  progress?: string;
}

/**
 * Collects `-progress` blocks (key=value lines, each block closed by `progress=...`). Feed it stderr
 * chunks; it calls back once per complete block and keeps other lines (errors) for the caller.
 */
export class ProgressParser {
  private partial = '';
  private block: FfmpegProgress = {};
  /** Recent non-progress lines (errors), newest last. */
  readonly other: string[] = [];

  constructor(private readonly onBlock: (progress: FfmpegProgress) => void, private readonly keepLines = 40) {}

  push(chunk: string): void {
    const text = this.partial + chunk;
    const lines = text.split(/\r?\n/);
    this.partial = lines.pop() ?? '';
    if (this.partial.length > 4096) this.partial = this.partial.slice(-4096);
    for (const line of lines) this.line(line.trim());
  }

  /** Errors seen so far, as one text. */
  get errors(): string { return this.other.join('\n'); }

  private line(line: string): void {
    if (!line) return;
    const m = /^([a-z_]+)=\s*(.*)$/.exec(line);
    if (!m) {
      this.other.push(line);
      if (this.other.length > this.keepLines) this.other.shift();
      return;
    }
    const [, key, value] = m;
    const num = Number.parseFloat(value);
    switch (key) {
      case 'frame': this.block.frame = num; break;
      case 'fps': this.block.fps = num; break;
      case 'bitrate': if (Number.isFinite(num)) this.block.kbps = num; break;
      case 'total_size': if (Number.isFinite(num)) this.block.totalSize = num; break;
      case 'out_time_us': case 'out_time_ms': if (Number.isFinite(num)) this.block.outTimeMs = num / 1000; break;
      case 'speed': if (Number.isFinite(num)) this.block.speed = num; break;
      case 'drop_frames': this.block.dropFrames = num; break;
      case 'dup_frames': this.block.dupFrames = num; break;
      case 'progress': {
        this.block.progress = value;
        const done = this.block;
        this.block = {};
        this.onBlock(done);
        break;
      }
      default: break;
    }
  }
}

// ─── Version ─────────────────────────────────────────────────────────────────

/** Version and licence from `ffmpeg -version`. */
export function parseVersion(text: string): Pick<LiveFfmpegInfo, 'version' | 'license'> {
  const version = /ffmpeg version (\S+)/.exec(text)?.[1];
  const config = /configuration:(.*)/.exec(text)?.[1] ?? '';
  const license = /--enable-nonfree/.test(config) ? 'nonfree' : /--enable-gpl/.test(config) ? 'gpl' : 'lgpl';
  return { ...(version ? { version } : {}), license };
}

/** Encoders compiled into this ffmpeg (from `ffmpeg -encoders`). */
export function parseEncoders(text: string): Set<string> {
  const found = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*V[A-Z.]{5}\s+(\S+)/.exec(line);
    if (m) found.add(m[1]);
  }
  return found;
}
