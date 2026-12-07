/**
 * Live-source slides: a slide of a presentation that shows a live picture when it is on air: a camera
 * or capture card (SDI/HDMI), a network NDI source, a phone camera (Kadraj), an Android phone's screen
 * over USB or a window of this computer. Stored on a 'screen' slide as `liveSource`, so every place that
 * already knows screen slides (lists, thumbnails, file format, export) handles it without a new type.
 */
import { normalizeAndroidDevice, type AndroidDeviceInfo } from './androidScreen';
import { normalizeCaptureFormat, type CaptureFormat } from './captureDevices';
import { normalizeNdiSource, normalizeWindowSource, type NdiSourceInfo, type StudioLayer, type WindowSourceInfo } from './ndiStudio';
import { normalizePhoneSource, type PhoneSourceInfo } from './phoneLink';

export type LiveSlideSource =
  | {
    kind: 'camera';
    /** Chromium device id; '' with `dshow` set. */
    deviceId: string;
    /** DirectShow device captured through ffmpeg (DeckLink and other WDM cards). */
    dshow?: string;
    label: string;
    format?: CaptureFormat;
    /** The card's (or another) audio input, played with the picture. */
    audioDeviceId?: string;
  }
  | { kind: 'ndi'; source: NdiSourceInfo }
  | { kind: 'phone'; phone: PhoneSourceInfo }
  | { kind: 'android'; android: AndroidDeviceInfo }
  | { kind: 'window'; window: WindowSourceInfo };

export const LIVE_SOURCE_KINDS = ['camera', 'ndi', 'phone', 'android', 'window'] as const;

const str = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : '');

export function normalizeLiveSource(value: unknown): LiveSlideSource | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  switch (v.kind) {
    case 'camera': {
      const deviceId = str(v.deviceId, 512);
      const dshow = str(v.dshow, 256).trim();
      if (!deviceId && !dshow) return undefined;
      const format = normalizeCaptureFormat(v.format);
      const audioDeviceId = str(v.audioDeviceId, 512);
      return {
        kind: 'camera', deviceId, label: str(v.label, 200),
        ...(dshow ? { dshow } : {}), ...(format ? { format } : {}), ...(audioDeviceId ? { audioDeviceId } : {}),
      };
    }
    case 'ndi': {
      const source = normalizeNdiSource(v.source);
      return source ? { kind: 'ndi', source } : undefined;
    }
    case 'phone': {
      const phone = normalizePhoneSource(v.phone);
      return phone ? { kind: 'phone', phone } : undefined;
    }
    case 'android': {
      const android = normalizeAndroidDevice(v.android);
      return android ? { kind: 'android', android } : undefined;
    }
    case 'window': {
      const window = normalizeWindowSource(v.window);
      return window?.name ? { kind: 'window', window } : undefined;
    }
    default:
      return undefined;
  }
}

/** Stable identity of a source (two slides of the same camera share it). */
export function liveSourceKey(source: LiveSlideSource): string {
  switch (source.kind) {
    case 'camera': return source.dshow ? `dshow:${source.dshow}` : `camera:${source.deviceId}`;
    case 'ndi': return `ndi:${source.source.name}`;
    case 'phone': return `phone:${source.phone.host}:${source.phone.port}`;
    case 'android': return `adb:${source.android.serial}`;
    case 'window': return `window:${source.window.name}`;
  }
}

/** "Studio Cam (MACHINE)" → readable name for slide titles. */
export function liveSourceName(source: LiveSlideSource): string {
  switch (source.kind) {
    case 'camera': return source.label || source.dshow || 'Camera';
    case 'ndi': {
      const match = /^(.*?)\s*\((.*)\)\s*$/.exec(source.source.name);
      return match ? match[2] : source.source.name;
    }
    case 'phone': return source.phone.name;
    case 'android': return `${source.android.name} · USB`;
    case 'window': return source.window.name;
  }
}

/** The live source a studio layer shows, so it can become a slide; null for layers that are not a source. */
export function liveSourceFromLayer(layer: StudioLayer, label: string, audioDeviceId = ''): LiveSlideSource | null {
  switch (layer.kind) {
    case 'camera':
      if (!layer.deviceId && !layer.dshow) return null;
      return normalizeLiveSource({ kind: 'camera', deviceId: layer.deviceId ?? '', dshow: layer.dshow, label, format: layer.format, audioDeviceId }) ?? null;
    case 'ndi': return layer.source ? { kind: 'ndi', source: layer.source } : null;
    case 'phone': return layer.phone ? { kind: 'phone', phone: layer.phone } : null;
    case 'screen':
      if (layer.android) return { kind: 'android', android: layer.android };
      return layer.window?.name ? { kind: 'window', window: layer.window } : null;
    default: return null;
  }
}

/** What a window must ask main to receive for the live slides it shows (the rest it opens itself). */
export interface LiveSlideWatch {
  ndi: NdiSourceInfo[];
  phones: PhoneSourceInfo[];
  dshow: Array<{ name: string; format?: CaptureFormat }>;
  /** Android phone serials (USB screen). */
  android: string[];
}

export function normalizeLiveSlideWatch(value: unknown): LiveSlideWatch {
  const v = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const list = (x: unknown) => (Array.isArray(x) ? x.slice(0, 8) : []);
  const ndi = list(v.ndi).map(normalizeNdiSource).filter((s): s is NdiSourceInfo => !!s);
  const phones = list(v.phones).map(normalizePhoneSource).filter((s): s is PhoneSourceInfo => !!s);
  const dshow = list(v.dshow).flatMap((d) => {
    const o = d && typeof d === 'object' ? d as Record<string, unknown> : {};
    const name = str(o.name, 256).trim();
    const format = normalizeCaptureFormat(o.format);
    return name ? [{ name, ...(format ? { format } : {}) }] : [];
  });
  const android = list(v.android).flatMap((serial) => {
    const device = normalizeAndroidDevice({ serial });
    return device ? [device.serial] : [];
  });
  return { ndi, phones, dshow, android };
}
