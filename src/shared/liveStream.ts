/**
 * Live streaming to platforms (YouTube, Facebook, Instagram, Twitch, Kick, TikTok, Vimeo, any RTMP server) straight from the app:
 * one encode of an offscreen output (NDI Program or Studio), fanned out to every enabled destination.
 * Shared between main and the control renderer. Stream keys never leave main: the renderer sees only
 * whether a destination has one and its last four characters.
 */
import { NDI_PROGRAM_OUTPUT_ID, NDI_STUDIO_OUTPUT_ID } from './virtualOutputs';

export type LivePlatform = 'youtube' | 'facebook' | 'instagram' | 'twitch' | 'kick' | 'tiktok' | 'vimeo' | 'custom';
export const LIVE_PLATFORMS: readonly LivePlatform[] = ['youtube', 'facebook', 'instagram', 'twitch', 'kick', 'tiktok', 'vimeo', 'custom'];

export interface LivePlatformInfo {
  /** Ingest server the key is appended to (the user may change it). */
  server: string;
  /** Where the user finds the stream key. */
  keyPage: string;
  /** Only RTMPS is accepted (Facebook, Instagram). */
  rtmpsOnly: boolean;
}

/**
 * Ingest servers: YouTube from its encoder help and OBS services.json, Facebook from the Live Video API
 * reference, Instagram from Live Producer (the user should paste the one Live Producer shows), Twitch
 * from its broadcast docs (the global endpoint routes to the nearest ingest), Vimeo from its network
 * guide (RTMPS on 443). Kick and TikTok hand each account its own server with the key, so the user
 * pastes both.
 */
export const LIVE_PLATFORM_INFO: Readonly<Record<LivePlatform, LivePlatformInfo>> = {
  youtube: { server: 'rtmps://a.rtmps.youtube.com:443/live2', keyPage: 'https://www.youtube.com/live_dashboard', rtmpsOnly: false },
  facebook: { server: 'rtmps://live-api-s.facebook.com:443/rtmp/', keyPage: 'https://www.facebook.com/live/producer', rtmpsOnly: true },
  instagram: { server: 'rtmps://live-upload.instagram.com:443/rtmp/', keyPage: 'https://www.instagram.com/', rtmpsOnly: true },
  twitch: { server: 'rtmp://live.twitch.tv/app', keyPage: 'https://dashboard.twitch.tv/settings/stream', rtmpsOnly: false },
  kick: { server: '', keyPage: 'https://dashboard.kick.com/', rtmpsOnly: false },
  tiktok: { server: '', keyPage: 'https://www.tiktok.com/live/producer', rtmpsOnly: false },
  vimeo: { server: 'rtmps://rtmp-global.cloud.vimeo.com:443/live', keyPage: 'https://vimeo.com/manage/events', rtmpsOnly: false },
  custom: { server: '', keyPage: '', rtmpsOnly: false },
};

/** Outputs that can be streamed: both carry sound. */
export const LIVE_SOURCES = [NDI_PROGRAM_OUTPUT_ID, NDI_STUDIO_OUTPUT_ID] as const;
export type LiveSource = (typeof LIVE_SOURCES)[number];

export type LiveQuality = '720p30' | '1080p30';
export const LIVE_QUALITIES: readonly LiveQuality[] = ['720p30', '1080p30'];
export const LIVE_QUALITY_INFO: Readonly<Record<LiveQuality, { width: number; height: number; fps: number; videoKbps: number }>> = {
  // YouTube recommends 4-10 Mbps for 1080p30 (H.264); Facebook ~6 Mbps; 720p30 ~4 Mbps on both.
  '720p30': { width: 1280, height: 720, fps: 30, videoKbps: 4000 },
  '1080p30': { width: 1920, height: 1080, fps: 30, videoKbps: 6000 },
};
export const LIVE_AUDIO_KBPS = 160;

/**
 * How the 16:9 picture becomes 9:16 for vertical destinations (Instagram, Shorts): the whole picture
 * on a blurred copy of itself, the whole picture on black, or the middle cut out (slides lose their sides).
 */
export const LIVE_VERTICAL_LAYOUTS = ['blur', 'fit', 'crop'] as const;
export type LiveVerticalLayout = (typeof LIVE_VERTICAL_LAYOUTS)[number];

/** The 9:16 size that goes with a quality: 720p → 720×1280, 1080p → 1080×1920. */
export function verticalSize(quality: LiveQuality): { width: number; height: number } {
  const q = LIVE_QUALITY_INFO[quality];
  return { width: q.height, height: q.width };
}

/** Instagram and TikTok are vertical; other platforms default to landscape. */
export function defaultVertical(platform: LivePlatform): boolean {
  return platform === 'instagram' || platform === 'tiktok';
}
export const MIN_VIDEO_KBPS = 1000;
export const MAX_VIDEO_KBPS = 12000;

/** H.264 encoders the app knows how to drive, in the order 'auto' tries them (per platform). */
export const LIVE_ENCODERS = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_mf', 'h264_videotoolbox', 'libopenh264', 'libx264'] as const;
export type LiveEncoder = (typeof LIVE_ENCODERS)[number];
export type LiveEncoderChoice = 'auto' | LiveEncoder;

export interface LiveDestination {
  id: string;
  platform: LivePlatform;
  /** Shown in the list ("Church YouTube"). */
  name: string;
  server: string;
  enabled: boolean;
  /** Gets the 9:16 picture (Instagram, YouTube Shorts) instead of the 16:9 one. */
  vertical: boolean;
  hasKey: boolean;
  /** Last four characters of the key, for recognising it. */
  keyHint: string | null;
}

export interface LiveStreamSettings {
  source: LiveSource;
  quality: LiveQuality;
  encoder: LiveEncoderChoice;
  /** 0 = the quality's default. */
  videoKbps: number;
  destinations: LiveDestination[];
  /** A user-chosen ffmpeg binary, or '' for the bundled/system one. */
  ffmpegPath: string;
  verticalLayout: LiveVerticalLayout;
}

/** What the renderer sends to add or change a destination; `key` only when the user typed a new one. */
export interface LiveDestinationInput {
  id?: string;
  platform: LivePlatform;
  name: string;
  server: string;
  enabled: boolean;
  /** Omitted: the platform's default. */
  vertical?: boolean;
  key?: string;
}

export const MAX_LIVE_DESTINATIONS = 8;

export const DEFAULT_LIVE_SETTINGS: LiveStreamSettings = {
  source: NDI_PROGRAM_OUTPUT_ID,
  quality: '1080p30',
  encoder: 'auto',
  videoKbps: 0,
  destinations: [],
  ffmpegPath: '',
  verticalLayout: 'blur',
};

export type LiveErrorCode = 'auth' | 'network' | 'tls' | 'protocol' | 'encoder' | 'ffmpeg-missing' | 'no-key' | 'no-picture' | 'unknown';
export type LiveDestinationState = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'error';

export interface LiveDestinationStatus {
  state: LiveDestinationState;
  error?: LiveErrorCode;
  /** Redacted detail (never contains the key). */
  detail?: string;
  /** Failed attempts since it was last live. */
  attempts: number;
  /** Measured send rate, kbit/s. */
  kbps: number;
  /** ms since epoch when it went live. */
  liveSince?: number;
  /** Next attempt, ms since epoch. */
  retryAt?: number;
}

export interface LiveFfmpegInfo {
  found: boolean;
  path?: string;
  version?: string;
  /** From `-version`'s configuration line: GPL builds (x264) must not be shipped with the app. */
  license?: 'lgpl' | 'gpl' | 'nonfree';
  /** Encoders that opened a test encode on this machine. */
  encoders: LiveEncoder[];
  /** Why the others failed (first line), e.g. an old GPU driver. */
  encoderErrors?: Partial<Record<LiveEncoder, string>>;
}

export interface LiveStreamStatus {
  active: boolean;
  starting: boolean;
  source?: LiveSource;
  encoder?: LiveEncoder;
  width?: number;
  height?: number;
  /** Size of the 9:16 picture, when a vertical destination is on. */
  verticalWidth?: number;
  verticalHeight?: number;
  /** Encoder: frames/s, kbit/s, speed (1 = real time), frames skipped because it fell behind. */
  fps: number;
  kbps: number;
  speed: number;
  skipped: number;
  startedAt?: number;
  error?: LiveErrorCode;
  detail?: string;
  destinations: Record<string, LiveDestinationStatus>;
}

export const IDLE_LIVE_STATUS: LiveStreamStatus = { active: false, starting: false, fps: 0, kbps: 0, speed: 0, skipped: 0, destinations: {} };

export interface LiveTestResult {
  ok: boolean;
  error?: LiveErrorCode;
  detail?: string;
}

// ─── Validation (renderer input is untrusted) ────────────────────────────────

const SERVER_RE = /^rtmps?:\/\/[^\s/?#]+(?::\d{1,5})?(?:\/[^\s]*)?$/i;
/** Keys are opaque tokens; refuse whitespace and control characters (they would break the URL). */
const KEY_RE = /^[\x21-\x7e]{4,512}$/;

export function isLivePlatform(value: unknown): value is LivePlatform {
  return typeof value === 'string' && (LIVE_PLATFORMS as readonly string[]).includes(value);
}

export function validServer(platform: LivePlatform, server: unknown): string | null {
  if (typeof server !== 'string') return null;
  const s = server.trim();
  if (s.length > 512 || !SERVER_RE.test(s)) return null;
  if (LIVE_PLATFORM_INFO[platform].rtmpsOnly && !/^rtmps:/i.test(s)) return null;
  return s;
}

export function validKey(key: unknown): string | null {
  if (typeof key !== 'string') return null;
  const k = key.trim();
  return KEY_RE.test(k) ? k : null;
}

/**
 * Server + key, the way every platform expects them: "<server>/<key>". Amazon IVS ingest (Kick shows
 * "rtmps://<id>.global-contribute.live-video.net" without a path) needs the "/app" application first.
 */
export function publishUrl(server: string, key: string): string {
  const base = /^rtmps?:\/\/[^/]+\.live-video\.net(:\d+)?\/?$/i.test(server) ? `${server.replace(/\/$/, '')}/app` : server;
  return base.endsWith('/') ? base + key : `${base}/${key}`;
}

export function keyHint(key: string): string {
  return key.slice(-4);
}

export function normalizeLiveSettings(value: unknown): LiveStreamSettings {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const source = (LIVE_SOURCES as readonly unknown[]).includes(v.source) ? v.source as LiveSource : DEFAULT_LIVE_SETTINGS.source;
  const quality = (LIVE_QUALITIES as readonly unknown[]).includes(v.quality) ? v.quality as LiveQuality : DEFAULT_LIVE_SETTINGS.quality;
  const encoder = v.encoder === 'auto' || (LIVE_ENCODERS as readonly unknown[]).includes(v.encoder) ? v.encoder as LiveEncoderChoice : 'auto';
  const kbps = Number(v.videoKbps);
  const videoKbps = Number.isFinite(kbps) && kbps > 0 ? Math.round(Math.min(MAX_VIDEO_KBPS, Math.max(MIN_VIDEO_KBPS, kbps))) : 0;
  const destinations = (Array.isArray(v.destinations) ? v.destinations : []).map(normalizeDestination)
    .filter((d): d is LiveDestination => !!d).slice(0, MAX_LIVE_DESTINATIONS);
  const ffmpegPath = typeof v.ffmpegPath === 'string' && v.ffmpegPath.length <= 1024 ? v.ffmpegPath.trim() : '';
  const verticalLayout = (LIVE_VERTICAL_LAYOUTS as readonly unknown[]).includes(v.verticalLayout) ? v.verticalLayout as LiveVerticalLayout : 'blur';
  return { source, quality, encoder, videoKbps, destinations, ffmpegPath, verticalLayout };
}

function normalizeDestination(value: unknown): LiveDestination | null {
  const d = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  if (typeof d.id !== 'string' || !/^[\w-]{1,64}$/.test(d.id) || !isLivePlatform(d.platform)) return null;
  const server = validServer(d.platform, d.server);
  if (!server) return null;
  return {
    id: d.id,
    platform: d.platform,
    name: typeof d.name === 'string' ? d.name.trim().slice(0, 60) : '',
    server,
    enabled: d.enabled !== false,
    vertical: typeof d.vertical === 'boolean' ? d.vertical : defaultVertical(d.platform),
    hasKey: d.hasKey === true,
    keyHint: typeof d.keyHint === 'string' ? d.keyHint.slice(-4) : null,
  };
}

/** The bitrate an encode uses. */
export function videoKbpsOf(settings: Pick<LiveStreamSettings, 'quality' | 'videoKbps'>): number {
  return settings.videoKbps > 0 ? settings.videoKbps : LIVE_QUALITY_INFO[settings.quality].videoKbps;
}
