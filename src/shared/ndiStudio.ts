/**
 * NDI Studio: a scene composed in the app and sent as one NDI source ("WPA Studio").
 *
 * The control window edits the scene; main validates it (normalizeStudioScene), keeps the current
 * copy, decides which NDI sources to receive and pushes the scene to the offscreen studio window,
 * which draws the layers bottom to top on a 1920x1080 page. Geometry is in fractions of the frame,
 * so the scene stays valid if the output size ever changes.
 */
import { androidKey, normalizeAndroidDevice, type AndroidDeviceInfo } from './androidScreen';
import { dshowKey } from './dshowCapture';
import type { NdiPixelFormat } from './pixelFormats';
import { PHONE_AUDIO_PREFIX, normalizePhoneSource, phoneKey, type PhoneSourceInfo } from './phoneLink';
import { normalizeCaptureFormat, type CaptureFormat } from './captureDevices';

/** A network NDI source as the finder lists it: "COMPUTER (Name)" plus its address when known. */
export interface NdiSourceInfo {
  name: string;
  urlAddress?: string;
}

/** Live state of a received source, reported once a second while it is watched. */
export interface NdiReceiveStatus {
  connected: boolean;
  width: number;
  height: number;
  /** Frames per second actually arriving (unique frames). */
  fps: number;
  /** Incoming audio format, when the source sends audio. */
  audio: { sampleRate: number; channels: number } | null;
  error: string | null;
}

/** Receiving side as the NDI page shows it: library state, discovered sources, watched sources. */
export interface NdiReceiveState {
  available: boolean;
  ndiVersion: string | null;
  discovering: boolean;
  sources: NdiSourceInfo[];
  statuses: Record<string, NdiReceiveStatus>;
  error: string | null;
}

/**
 * A received frame, tightly packed: UYVY 4:2:2 for opaque sources (half the bytes of RGBA, the format
 * NDI decodes to anyway), RGBA/BGRA with straight alpha for sources that carry transparency.
 */
export interface NdiVideoFrameMessage { source: string; format: NdiPixelFormat; width: number; height: number; data: Uint8Array }

/**
 * Received video does not pass through the main process: the receiver process talks to the studio
 * window and the control window over their own MessagePorts. Every message is acknowledged by its
 * window, so a busy window gets the newest frame instead of a queue.
 */
/** 'slides': windows that show a live-source slide (projectors, NDI Program, the control preview). */
export type NdiPortTarget = 'studio' | 'control' | 'slides';
export type NdiPortMessage =
  /** Studio port: full-quality frames for the scene. */
  | ({ type: 'frame' } & NdiVideoFrameMessage)
  /** Control port: RGBA thumbnails (a few per second) or live previews (every frame) for the page. */
  | ({ type: 'preview' } & NdiVideoFrameMessage);
export interface NdiPortAck { type: 'ack'; source: string }

/** What an NDI output sends, scaled down: RGBA with straight alpha, for the page's monitors. */
export interface NdiOutputFrameMessage { outputId: string; width: number; height: number; data: Uint8Array }

export type StudioLayerKind = 'camera' | 'ndi' | 'phone' | 'screen' | 'presentation' | 'lyrics' | 'captions' | 'image' | 'video' | 'text' | 'color';
export const STUDIO_LAYER_KINDS: readonly StudioLayerKind[] = ['camera', 'ndi', 'phone', 'screen', 'presentation', 'lyrics', 'captions', 'image', 'video', 'text', 'color'];

/**
 * A window or display captured from this computer (a wireless display receiver, a mirroring app). `id` is Chromium's desktop source id, which changes when the window reopens, so
 * the window is found again by `name` (its title) before it is captured.
 */
export interface WindowSourceInfo { id: string; name: string }
const DESKTOP_SOURCE_ID = /^(window|screen):[\d:-]{1,40}$/;

/** Image and video layers point at a file on disk through the media protocol (their extensions only). */
export const STUDIO_IMAGE_PREFIX = 'local-resource://mediafile/';
const IMAGE_FILE_RE = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;
/** Formats Chromium plays itself. */
const VIDEO_FILE_RE = /\.(mp4|m4v|webm|mov|mkv)$/i;

/** A disk path as an image layer's src, or '' when it is not an image file. */
export function studioImageSrc(filePath: string): string {
  const p = filePath.replace(/\\/g, '/');
  return IMAGE_FILE_RE.test(p) ? STUDIO_IMAGE_PREFIX + encodeURIComponent(p) : '';
}

/** A disk path as a video layer's src, or '' when it is not a playable video file. */
export function studioVideoSrc(filePath: string): string {
  const p = filePath.replace(/\\/g, '/');
  return VIDEO_FILE_RE.test(p) ? STUDIO_IMAGE_PREFIX + encodeURIComponent(p) : '';
}

/** Text layers: a title (name, verse, announcement) with an optional second line. */
export type StudioTextStyle = 'band' | 'box' | 'plain';
export const STUDIO_TEXT_STYLES: readonly StudioTextStyle[] = ['band', 'box', 'plain'];
export interface StudioText {
  title: string;
  subtitle: string;
  style: StudioTextStyle;
  align: 'left' | 'center' | 'right';
  /** Bar and second-line colour, #rrggbb. */
  accent: string;
}
export const DEFAULT_STUDIO_TEXT: StudioText = { title: '', subtitle: '', style: 'band', align: 'left', accent: '#3b82f6' };

/** "logo.png" from an image layer's src. */
export function studioImageName(src: string | undefined): string {
  if (!src?.startsWith(STUDIO_IMAGE_PREFIX)) return '';
  try { return decodeURIComponent(src.slice(STUDIO_IMAGE_PREFIX.length)).split('/').pop() ?? ''; } catch { return ''; }
}

export interface StudioRect { x: number; y: number; w: number; h: number }
export interface StudioCrop { left: number; top: number; right: number; bottom: number }

export interface StudioChroma {
  enabled: boolean;
  /** Key colour, #rrggbb. */
  color: string;
  /** 0..1: how far from the key colour still counts as background. */
  similarity: number;
  /** 0..1: soft edge width above the similarity threshold. */
  smoothness: number;
  /** 0..1: removes the key colour's tint from edges. */
  spill: number;
}

export interface StudioLayer {
  id: string;
  kind: StudioLayerKind;
  /** Operator label; the UI falls back to the source name. */
  label: string;
  visible: boolean;
  rect: StudioRect;
  /** 0..1 */
  opacity: number;
  /** How the source fills its box (media layers). */
  fit: 'cover' | 'contain' | 'stretch';
  /** Rounded corners in px at 1920 wide (picture-in-picture boxes). */
  radius: number;
  /** Fractions of the source cut away on each side, 0..0.45. */
  crop: StudioCrop;
  mirror: boolean;
  /** CSS-style adjustments: 1 = unchanged. */
  brightness: number;
  contrast: number;
  saturation: number;
  chroma: StudioChroma;
  /** camera: Chromium device id */
  deviceId?: string;
  /**
   * camera: a DirectShow device captured through the bundled ffmpeg instead of Chromium (Blackmagic
   * DeckLink and other WDM cards, which Chromium often shows black), by the name DirectShow lists.
   */
  dshow?: string;
  /** camera: requested capture format (a capture card's signal); omitted = 1080p30. */
  format?: CaptureFormat;
  /** screen: a window or display of this computer */
  window?: WindowSourceInfo;
  /** screen: an Android phone's screen over USB (built-in ADB + scrcpy-server); wins over `window`. */
  android?: AndroidDeviceInfo;
  /** ndi */
  source?: NdiSourceInfo;
  /** phone (Kadraj app) */
  phone?: PhoneSourceInfo;
  /** color: fill colour #rrggbb (with opacity for a dimmer). */
  color?: string;
  /** image, video: local-resource://mediafile/<encoded path>. */
  src?: string;
  /** text */
  text?: StudioText;
  /** Not moved or picked on the monitor (still editable in the panel). */
  locked?: boolean;
  /**
   * The box follows the picture's shape (a portrait phone gets a portrait box, no bars), and follows
   * it again when the source turns. Sources whose size the control window knows: phones, Android
   * screens, capture cards read through ffmpeg.
   */
  fitBox?: boolean;
  /**
   * Page layers (presentation, lyrics, captions): the part of the 1920x1080 page the box shows, so a
   * lower third is a box around its text instead of a full-frame page. Omitted = the whole page.
   */
  region?: StudioRect;
}

export interface StudioAudio {
  /** Sound of videos the presentation layer plays. */
  program: boolean;
  /** Background music from the control window. */
  music: boolean;
  /** Microphone / audio interface, '' = none. */
  micDeviceId: string;
  micGain: number;
  /** Audio of a received NDI source, by name, or of a phone ('phone:host:port'); '' = none. */
  ndiSource: string;
  ndiGain: number;
}

export interface StudioScene {
  /** Fill under every layer; 'transparent' keeps an alpha channel for keying in OBS. */
  background: { kind: 'transparent' } | { kind: 'color'; color: string };
  /** Bottom to top. */
  layers: StudioLayer[];
  audio: StudioAudio;
  /** Set when a scene is taken with a transition: the studio window cross-fades from the last one. */
  take?: { id: number; fadeMs: number };
}

export const MAX_FADE_MS = 3000;

export const MAX_STUDIO_LAYERS = 12;
export const MAX_GAIN = 4;

export const DEFAULT_CHROMA: StudioChroma = { enabled: false, color: '#00ff00', similarity: 0.32, smoothness: 0.08, spill: 0.3 };
export const NO_CROP: StudioCrop = { left: 0, top: 0, right: 0, bottom: 0 };
export const FULL_RECT: StudioRect = { x: 0, y: 0, w: 1, h: 1 };
export const STUDIO_PAGE_W = 1920;
export const STUDIO_PAGE_H = 1080;
/** Where lyrics and captions sit on their page: the lower band (captions set to the top use its mirror). */
export const LOWER_BAND: StudioRect = { x: 0, y: 0.58, w: 1, h: 0.42 };
export const UPPER_BAND: StudioRect = { x: 0, y: 0, w: 1, h: 0.42 };
const PAGE_KINDS: readonly StudioLayerKind[] = ['presentation', 'lyrics', 'captions'];
const sameRect = (a: StudioRect, b: StudioRect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

export const DEFAULT_STUDIO_AUDIO: StudioAudio = { program: true, music: true, micDeviceId: '', micGain: 1, ndiSource: '', ndiGain: 1 };

export const DEFAULT_STUDIO_SCENE: StudioScene = {
  background: { kind: 'color', color: '#000000' },
  layers: [],
  audio: DEFAULT_STUDIO_AUDIO,
};

/** Placement presets offered for a selected layer. */
export const STUDIO_LAYOUTS = {
  full: { x: 0, y: 0, w: 1, h: 1 },
  pipBottomRight: { x: 0.7, y: 0.66, w: 0.27, h: 0.3 },
  pipBottomLeft: { x: 0.03, y: 0.66, w: 0.27, h: 0.3 },
  pipTopRight: { x: 0.7, y: 0.04, w: 0.27, h: 0.3 },
  pipTopLeft: { x: 0.03, y: 0.04, w: 0.27, h: 0.3 },
  leftHalf: { x: 0, y: 0, w: 0.5, h: 1 },
  rightHalf: { x: 0.5, y: 0, w: 0.5, h: 1 },
  sideBySideLeft: { x: 0.02, y: 0.22, w: 0.47, h: 0.56 },
  sideBySideRight: { x: 0.51, y: 0.22, w: 0.47, h: 0.56 },
  lowerThird: { x: 0, y: 0.62, w: 1, h: 0.38 },
  upperThird: { x: 0, y: 0, w: 1, h: 0.38 },
} as const satisfies Record<string, StudioRect>;
export type StudioLayoutId = keyof typeof STUDIO_LAYOUTS;

const HEX = /^#[0-9a-f]{6}$/i;
const clamp = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, n));
};
const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');
const hex = (value: unknown, fallback: string): string => (typeof value === 'string' && HEX.test(value) ? value.toLowerCase() : fallback);
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export function normalizeWindowSource(value: unknown): WindowSourceInfo | undefined {
  if (!isObject(value)) return undefined;
  const id = text(value.id, 64);
  const name = text(value.name, 200).trim();
  if (!name && !id) return undefined;
  return { id: DESKTOP_SOURCE_ID.test(id) ? id : '', name };
}

export function normalizeNdiSource(value: unknown): NdiSourceInfo | undefined {
  if (!isObject(value)) return undefined;
  const name = text(value.name, 256).trim();
  if (!name) return undefined;
  const url = text(value.urlAddress, 256).trim();
  return url ? { name, urlAddress: url } : { name };
}

function normalizeRect(value: unknown): StudioRect {
  const r = isObject(value) ? value : {};
  const w = clamp(r.w, 0.02, 1, 1);
  const h = clamp(r.h, 0.02, 1, 1);
  // A box may hang partly outside the frame, but never disappear completely.
  return { x: clamp(r.x, -w + 0.02, 0.98, 0), y: clamp(r.y, -h + 0.02, 0.98, 0), w, h };
}

function normalizeCrop(value: unknown): StudioCrop {
  const c = isObject(value) ? value : {};
  return { left: clamp(c.left, 0, 0.45, 0), top: clamp(c.top, 0, 0.45, 0), right: clamp(c.right, 0, 0.45, 0), bottom: clamp(c.bottom, 0, 0.45, 0) };
}

function normalizeChroma(value: unknown): StudioChroma {
  const c = isObject(value) ? value : {};
  return {
    enabled: c.enabled === true,
    color: hex(c.color, DEFAULT_CHROMA.color),
    similarity: clamp(c.similarity, 0, 1, DEFAULT_CHROMA.similarity),
    smoothness: clamp(c.smoothness, 0, 1, DEFAULT_CHROMA.smoothness),
    spill: clamp(c.spill, 0, 1, DEFAULT_CHROMA.spill),
  };
}

export function normalizeStudioLayer(value: unknown, index = 0): StudioLayer | null {
  if (!isObject(value)) return null;
  const kind = STUDIO_LAYER_KINDS.includes(value.kind as StudioLayerKind) ? (value.kind as StudioLayerKind) : null;
  if (!kind) return null;
  const id = text(value.id, 64).replace(/[^\w-]/g, '') || `layer-${index}`;
  const fit = value.fit === 'contain' || value.fit === 'stretch' ? value.fit : 'cover';
  const layer: StudioLayer = {
    id,
    kind,
    label: text(value.label, 80),
    visible: value.visible !== false,
    rect: normalizeRect(value.rect),
    opacity: clamp(value.opacity, 0, 1, 1),
    fit,
    radius: clamp(value.radius, 0, 400, 0),
    crop: normalizeCrop(value.crop),
    mirror: value.mirror === true,
    brightness: clamp(value.brightness, 0, 3, 1),
    contrast: clamp(value.contrast, 0, 3, 1),
    saturation: clamp(value.saturation, 0, 3, 1),
    chroma: normalizeChroma(value.chroma),
  };
  if (kind === 'camera') {
    layer.deviceId = text(value.deviceId, 512);
    const dshow = text(value.dshow, 256).trim();
    if (dshow) layer.dshow = dshow;
    const format = normalizeCaptureFormat(value.format);
    if (format) layer.format = format;
  }
  if (kind === 'screen') {
    const window = normalizeWindowSource(value.window);
    if (window) layer.window = window;
    const android = normalizeAndroidDevice(value.android);
    if (android) layer.android = android;
  }
  if (kind === 'ndi') {
    const source = normalizeNdiSource(value.source);
    if (source) layer.source = source;
  }
  if (kind === 'phone') {
    const phone = normalizePhoneSource(value.phone);
    if (phone) layer.phone = phone;
  }
  if (kind === 'color') layer.color = hex(value.color, '#000000');
  if (PAGE_KINDS.includes(kind) && isObject(value.region)) {
    const region = normalizeRect(value.region);
    if (!sameRect(region, FULL_RECT)) layer.region = region;
  } else if (kind === 'lyrics' && value.region === undefined && sameRect(layer.rect, FULL_RECT)) {
    // Full-frame lyrics from older versions: the same picture, but the box now hugs the lines.
    layer.rect = { ...LOWER_BAND };
    layer.region = { ...LOWER_BAND };
  }
  if (kind === 'image' || kind === 'video') {
    const src = text(value.src, 4200);
    let path = '';
    try { path = src.startsWith(STUDIO_IMAGE_PREFIX) ? decodeURIComponent(src.slice(STUDIO_IMAGE_PREFIX.length)) : ''; } catch { /* malformed */ }
    layer.src = (kind === 'image' ? IMAGE_FILE_RE : VIDEO_FILE_RE).test(path) ? src : '';
  }
  if (kind === 'text') {
    const t = isObject(value.text) ? value.text : {};
    layer.text = {
      title: text(t.title, 200),
      subtitle: text(t.subtitle, 200),
      style: STUDIO_TEXT_STYLES.includes(t.style as StudioTextStyle) ? (t.style as StudioTextStyle) : DEFAULT_STUDIO_TEXT.style,
      align: t.align === 'center' || t.align === 'right' ? t.align : 'left',
      accent: hex(t.accent, DEFAULT_STUDIO_TEXT.accent),
    };
  }
  if (value.locked === true) layer.locked = true;
  if (value.fitBox === true) layer.fitBox = true;
  return layer;
}

export function normalizeStudioAudio(value: unknown): StudioAudio {
  const a = isObject(value) ? value : {};
  return {
    program: a.program !== false,
    music: a.music !== false,
    micDeviceId: text(a.micDeviceId, 512),
    micGain: clamp(a.micGain, 0, MAX_GAIN, 1),
    ndiSource: text(a.ndiSource, 256),
    ndiGain: clamp(a.ndiGain, 0, MAX_GAIN, 1),
  };
}

/** Validates a scene from storage or IPC; anything malformed falls back to safe defaults. */
export function normalizeStudioScene(value: unknown): StudioScene {
  const s = isObject(value) ? value : {};
  const bg = isObject(s.background) ? s.background : {};
  const background: StudioScene['background'] = bg.kind === 'transparent'
    ? { kind: 'transparent' }
    : { kind: 'color', color: hex(bg.color, '#000000') };
  const seen = new Set<string>();
  const layers: StudioLayer[] = [];
  for (const [index, raw] of (Array.isArray(s.layers) ? s.layers : []).entries()) {
    if (layers.length >= MAX_STUDIO_LAYERS) break;
    const layer = normalizeStudioLayer(raw, index);
    if (!layer) continue;
    while (seen.has(layer.id)) layer.id = `${layer.id}-${index}`;
    seen.add(layer.id);
    layers.push(layer);
  }
  const take = isObject(s.take) && typeof s.take.id === 'number' && Number.isFinite(s.take.id)
    ? { take: { id: s.take.id, fadeMs: Math.round(clamp(s.take.fadeMs, 0, MAX_FADE_MS, 0)) } } : {};
  return { background, layers, audio: normalizeStudioAudio(s.audio), ...take };
}

let idCounter = 0;
export function newLayerId(kind: StudioLayerKind): string {
  idCounter = (idCounter + 1) % 1_000_000;
  return `${kind}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

export function createStudioLayer(kind: StudioLayerKind, patch: Partial<StudioLayer> = {}): StudioLayer {
  const overlay = kind === 'lyrics' || kind === 'captions';
  return normalizeStudioLayer({
    id: newLayerId(kind),
    kind,
    label: '',
    visible: true,
    rect: overlay ? LOWER_BAND : FULL_RECT,
    ...(overlay ? { region: LOWER_BAND } : {}),
    opacity: 1,
    fit: overlay || kind === 'presentation' || kind === 'image' || kind === 'screen' ? 'contain' : 'cover',
    ...(kind === 'text' ? { rect: { x: 0.05, y: 0.74, w: 0.5, h: 0.14 }, text: DEFAULT_STUDIO_TEXT } : {}),
    radius: 0,
    crop: NO_CROP,
    mirror: false,
    brightness: 1,
    contrast: 1,
    saturation: 1,
    chroma: DEFAULT_CHROMA,
    ...(kind === 'color' ? { color: '#000000', opacity: 0.4 } : {}),
    ...patch,
  })!;
}

/** NDI sources the studio window needs as video (visible layers) and the one used for audio. */
export function studioNdiNeeds(scene: StudioScene): { video: string[]; audio: string | null; sources: Map<string, NdiSourceInfo> } {
  const sources = new Map<string, NdiSourceInfo>();
  const video: string[] = [];
  for (const layer of scene.layers) {
    if (layer.kind !== 'ndi' || !layer.source) continue;
    if (!sources.has(layer.source.name)) sources.set(layer.source.name, layer.source);
    if (layer.visible && !video.includes(layer.source.name)) video.push(layer.source.name);
  }
  const audio = scene.audio.ndiSource && !scene.audio.ndiSource.startsWith(PHONE_AUDIO_PREFIX) ? scene.audio.ndiSource : null;
  if (audio && !sources.has(audio)) sources.set(audio, { name: audio });
  return { video, audio, sources };
}

/** Phones the studio window shows (visible layers) and the one whose sound the studio uses. */
export function studioPhoneNeeds(scene: StudioScene): { video: PhoneSourceInfo[]; audio: string | null } {
  const video: PhoneSourceInfo[] = [];
  for (const layer of scene.layers) {
    if (layer.kind !== 'phone' || !layer.phone || !layer.visible) continue;
    if (!video.some((p) => phoneKey(p) === phoneKey(layer.phone!))) video.push(layer.phone);
  }
  const id = scene.audio.ndiSource;
  return { video, audio: id.startsWith(PHONE_AUDIO_PREFIX) ? id.slice(PHONE_AUDIO_PREFIX.length) : null };
}

/** DirectShow capture inputs (ffmpeg engine) the studio window shows, with the format each asks for. */
export function studioDshowNeeds(scene: StudioScene): Array<{ name: string; format?: CaptureFormat }> {
  const out: Array<{ name: string; format?: CaptureFormat }> = [];
  for (const layer of scene.layers) {
    if (layer.kind !== 'camera' || !layer.dshow || !layer.visible || out.some((n) => n.name === layer.dshow)) continue;
    out.push({ name: layer.dshow, ...(layer.format ? { format: layer.format } : {}) });
  }
  return out;
}

/** Android phones (USB) the studio window shows. */
export function studioAndroidNeeds(scene: StudioScene): string[] {
  const out: string[] = [];
  for (const layer of scene.layers) {
    if (layer.kind === 'screen' && layer.android && layer.visible && !out.includes(layer.android.serial)) out.push(layer.android.serial);
  }
  return out;
}

/** Pixel placement of the source inside a layer box (object-fit), in the box's own coordinates. */
export function fitRect(fit: StudioLayer['fit'], boxW: number, boxH: number, srcW: number, srcH: number): StudioRect {
  if (fit === 'stretch' || srcW <= 0 || srcH <= 0 || boxW <= 0 || boxH <= 0) return { x: 0, y: 0, w: boxW, h: boxH };
  const scale = fit === 'cover' ? Math.max(boxW / srcW, boxH / srcH) : Math.min(boxW / srcW, boxH / srcH);
  const w = srcW * scale;
  const h = srcH * scale;
  return { x: (boxW - w) / 2, y: (boxH - h) / 2, w, h };
}

/**
 * Where a page layer's whole 1920x1080 page sits in its box (fractions of the box), so that its region
 * fills the box as `fit` says. `region` overrides the layer's own (captions mirror theirs to the top).
 */
export function pagePlacement(layer: Pick<StudioLayer, 'rect' | 'fit' | 'region'>, region = layer.region ?? FULL_RECT): StudioRect {
  const boxW = layer.rect.w * STUDIO_PAGE_W;
  const boxH = layer.rect.h * STUDIO_PAGE_H;
  const srcW = region.w * STUDIO_PAGE_W;
  const srcH = region.h * STUDIO_PAGE_H;
  const placed = fitRect(layer.fit, boxW, boxH, srcW, srcH);
  const sx = placed.w / srcW;
  const sy = placed.h / srcH;
  return {
    x: (placed.x - region.x * STUDIO_PAGE_W * sx) / boxW,
    y: (placed.y - region.y * STUDIO_PAGE_H * sy) / boxH,
    w: (STUDIO_PAGE_W * sx) / boxW,
    h: (STUDIO_PAGE_H * sy) / boxH,
  };
}

/** CSS clip-path that keeps only `region` of a page (in the page's own percentages). */
export function regionClip(region: StudioRect | undefined): string | undefined {
  if (!region || sameRect(region, FULL_RECT)) return undefined;
  const pct = (v: number) => `${(v * 100).toFixed(3)}%`;
  return `inset(${pct(region.y)} ${pct(1 - region.x - region.w)} ${pct(1 - region.y - region.h)} ${pct(region.x)})`;
}

/** Captions configured at the top of the page show the mirrored band. */
export function captionsRegion(region: StudioRect | undefined, top: boolean): StudioRect | undefined {
  return region && top ? { ...region, y: Math.max(0, Math.round((1 - region.y - region.h) * 1e6) / 1e6) } : region;
}

// ─── Ready-made setups ──────────────────────────────────────────────────────

export type NdiScenarioId =
  | 'lyricsKey'
  | 'fullProgram'
  | 'captionsKey'
  | 'cameraLyrics'
  | 'presentationPip'
  | 'ndiRelay'
  | 'overlayPack'
  | 'greenScreen';

export interface NdiScenario {
  id: NdiScenarioId;
  /** Outputs this setup turns on. */
  outputs: string[];
  /** Studio scene it installs (studio setups only). */
  scene?: (input: { cameraId: string; micId: string; ndi: NdiSourceInfo | null }) => StudioScene;
  /** What the setup needs before it can run. */
  needs: Array<'camera' | 'ndi' | 'stt'>;
}

const studioScene = (layers: StudioLayer[], audio: Partial<StudioAudio>, background: StudioScene['background'] = { kind: 'color', color: '#000000' }): StudioScene =>
  normalizeStudioScene({ background, layers, audio: { ...DEFAULT_STUDIO_AUDIO, ...audio } });

export const NDI_SCENARIOS: readonly NdiScenario[] = [
  { id: 'lyricsKey', outputs: ['virtual:lyrics'], needs: [] },
  { id: 'fullProgram', outputs: ['virtual:program'], needs: [] },
  { id: 'captionsKey', outputs: ['virtual:captions'], needs: ['stt'] },
  {
    id: 'cameraLyrics', outputs: ['virtual:studio'], needs: ['camera'],
    scene: ({ cameraId, micId }) => studioScene([
      createStudioLayer('camera', { deviceId: cameraId }),
      createStudioLayer('lyrics'),
      createStudioLayer('captions'),
    ], { micDeviceId: micId }),
  },
  {
    id: 'presentationPip', outputs: ['virtual:studio'], needs: ['camera'],
    scene: ({ cameraId, micId }) => studioScene([
      createStudioLayer('presentation'),
      createStudioLayer('camera', { deviceId: cameraId, rect: STUDIO_LAYOUTS.pipBottomRight, radius: 24 }),
    ], { micDeviceId: micId }),
  },
  {
    id: 'ndiRelay', outputs: ['virtual:studio'], needs: ['ndi'],
    scene: ({ ndi }) => studioScene([
      createStudioLayer('ndi', ndi ? { source: ndi } : {}),
      createStudioLayer('lyrics'),
      createStudioLayer('captions'),
    ], { ndiSource: ndi?.name ?? '', program: true }),
  },
  {
    id: 'overlayPack', outputs: ['virtual:studio'], needs: [],
    scene: () => studioScene([
      createStudioLayer('lyrics'),
      createStudioLayer('captions'),
    ], { program: false, music: false }, { kind: 'transparent' }),
  },
  {
    id: 'greenScreen', outputs: ['virtual:studio'], needs: ['camera'],
    scene: ({ cameraId, micId }) => studioScene([
      createStudioLayer('presentation'),
      createStudioLayer('camera', { deviceId: cameraId, rect: { x: 0.52, y: 0.18, w: 0.46, h: 0.82 }, chroma: { ...DEFAULT_CHROMA, enabled: true } }),
    ], { micDeviceId: micId }),
  },
];

/** The key of a layer's H.264 source (phone, Android screen, ffmpeg capture), whose frames the windows decode. */
export function encodedSourceKey(layer: StudioLayer): string | null {
  if (layer.kind === 'phone' && layer.phone) return phoneKey(layer.phone);
  if (layer.kind === 'screen' && layer.android) return androidKey(layer.android.serial);
  if (layer.kind === 'camera' && layer.dshow) return dshowKey(layer.dshow);
  return null;
}

/**
 * A box of the picture's shape (`aspect` = width / height in pixels, after cropping) around the same
 * centre, kept inside the frame:
 * - 'inside': the largest such box within `rect` (the picture as it was shown, without the bars);
 * - 'area': the same area as `rect` (the source turned: a portrait box becomes a landscape one of
 *   similar size instead of shrinking each turn).
 */
export function fitRectToAspect(rect: StudioRect, aspect: number, mode: 'inside' | 'area'): StudioRect {
  if (!(aspect > 0) || !Number.isFinite(aspect)) return rect;
  const W = STUDIO_PAGE_W, H = STUDIO_PAGE_H;
  const bw = rect.w * W, bh = rect.h * H;
  let w: number, h: number;
  if (mode === 'inside') {
    if (bw / bh > aspect) { h = bh; w = bh * aspect; } else { w = bw; h = bw / aspect; }
  } else {
    h = Math.sqrt((bw * bh) / aspect);
    w = h * aspect;
  }
  const shrink = Math.min(1, W / w, H / h);
  w *= shrink; h *= shrink;
  const cx = (rect.x + rect.w / 2) * W, cy = (rect.y + rect.h / 2) * H;
  const x = Math.min(Math.max(0, cx - w / 2), W - w);
  const y = Math.min(Math.max(0, cy - h / 2), H - h);
  const r = (v: number) => Math.round(v * 10000) / 10000;
  return { x: r(x / W), y: r(y / H), w: r(w / W), h: r(h / H) };
}

/** The box's own shape in pixels (width / height). */
export function rectAspect(rect: StudioRect): number {
  return (rect.w * STUDIO_PAGE_W) / Math.max(1e-6, rect.h * STUDIO_PAGE_H);
}
