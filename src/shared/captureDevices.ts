/**
 * Capture cards (SDI / HDMI) as live sources.
 *
 * A capture card (Blackmagic DeckLink / UltraStudio, AJA, Magewell, Elgato Cam Link, AVerMedia…)
 * installs a Windows video driver (DirectShow / Media Foundation), so Chromium lists its inputs as
 * ordinary `videoinput` devices next to the webcams. What makes them different for a broadcast:
 *  - they carry a fixed signal format (1080p50, 1080i59.94…), which the request should match, and
 *  - the card's embedded audio appears as a separate `audioinput` device with a related name.
 * This module recognises them by their driver names and pairs each with its audio input.
 */

export type CaptureKind = 'sdi' | 'hdmi' | 'capture';

export interface CaptureFormat {
  width: number;
  height: number;
  fps: number;
}

/** Formats offered for a capture input; the card delivers the nearest mode its signal allows. */
export const CAPTURE_FORMATS: readonly CaptureFormat[] = [
  { width: 1920, height: 1080, fps: 60 },
  { width: 1920, height: 1080, fps: 50 },
  { width: 1920, height: 1080, fps: 30 },
  { width: 1920, height: 1080, fps: 25 },
  { width: 1280, height: 720, fps: 60 },
  { width: 1280, height: 720, fps: 50 },
  { width: 3840, height: 2160, fps: 30 },
];

const SDI_RE = /\bsdi\b|decklink|ultrastudio|\baja\b|\bkona\b|\bio 4k\b|\bcorvid\b|bluefish|deltacast/i;
const HDMI_RE = /\bhdmi\b|elgato|cam ?link|game ?capture|\bhd60\b|\b4k60\b|avermedia|live gamer|intensity|\bezcap\b|razer ripsaw/i;
const CAPTURE_RE = /capture|magewell|epiphan|datapath|yuan|osprey|blackmagic|\bwdm\b|video grabber/i;

/** 'sdi' / 'hdmi' for a recognised capture card, 'capture' for one whose connector is unknown. */
export function captureKind(label: string | undefined): CaptureKind | null {
  const text = label ?? '';
  if (!text) return null;
  if (SDI_RE.test(text)) return 'sdi';
  if (HDMI_RE.test(text)) return 'hdmi';
  if (CAPTURE_RE.test(text)) return 'capture';
  return null;
}

export const isCaptureDevice = (label: string | undefined): boolean => captureKind(label) !== null;

export function formatLabel(format: CaptureFormat): string {
  const lines = format.height >= 2160 ? '2160p' : `${format.height}p`;
  return `${lines}${format.fps}`;
}

export function normalizeCaptureFormat(value: unknown): CaptureFormat | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  const int = (n: unknown, min: number, max: number) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(Math.min(max, Math.max(min, n))) : 0);
  const width = int(v.width, 160, 7680);
  const height = int(v.height, 90, 4320);
  const fps = int(v.fps, 1, 120);
  return width && height && fps ? { width, height, fps } : undefined;
}

/**
 * getUserMedia constraints for a camera or capture input. A chosen format is asked for as `ideal`
 * (never `exact`), so a card whose signal differs still opens in its nearest mode instead of failing.
 */
export function cameraVideoConstraints(deviceId: string, format?: CaptureFormat): MediaTrackConstraints {
  return {
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    width: { ideal: format?.width ?? 1920 },
    height: { ideal: format?.height ?? 1080 },
    frameRate: { ideal: format?.fps ?? 30 },
  };
}

/** Audio constraints for a broadcast signal (card audio, mixer feed): no voice-call processing. */
export function broadcastAudioConstraints(deviceId: string): MediaTrackConstraints {
  return {
    deviceId: deviceId === 'default' ? undefined : { exact: deviceId },
    echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 },
  };
}

const STOP_WORDS = new Set([
  'video', 'audio', 'capture', 'device', 'devices', 'input', 'digital', 'interface', 'microphone', 'line', 'usb',
  'wdm', 'the', 'and', 'default', 'communications', 'analog', 'stereo', 'mono', 'driver', 'source', 'virtual',
  'channel', 'channels', 'record', 'speakers', 'output',
]);

function tokens(label: string): string[] {
  return label
    .toLowerCase()
    // Chromium appends "(vid:pid)" to USB video device names; audio names never carry it.
    .replace(/\([0-9a-f]{4}:[0-9a-f]{4}\)/g, ' ')
    // Windows numbers duplicate endpoints: "2- Cam Link 4K".
    .replace(/\b\d+-\s/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t) && !/^\d$/.test(t));
}

/**
 * The audio input that belongs to a capture card's video input ("DeckLink Video Capture" →
 * "DeckLink Audio Capture", "Cam Link 4K (0fd9:0066)" → "Digital Audio Interface (Cam Link 4K)"),
 * or '' when no input shares a distinctive word with it.
 */
export function matchCaptureAudio(videoLabel: string, microphones: ReadonlyArray<{ deviceId: string; label: string }>): string {
  const wanted = new Set(tokens(videoLabel));
  if (!wanted.size) return '';
  let best = '';
  let bestScore = 0;
  for (const mic of microphones) {
    if (!mic.deviceId || mic.deviceId === 'default' || mic.deviceId === 'communications') continue;
    const score = tokens(mic.label).filter((t) => wanted.has(t)).length;
    if (score > bestScore) { best = mic.deviceId; bestScore = score; }
  }
  return best;
}
