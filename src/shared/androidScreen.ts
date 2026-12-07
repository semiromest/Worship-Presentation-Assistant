/**
 * Android phone screens over USB, built in: the app speaks ADB itself (Tango, MIT) through the
 * native `usb` module and runs the bundled scrcpy-server (Apache-2.0) on the phone, which sends the
 * screen as H.264. The user installs nothing: they turn on USB debugging once and plug the phone in.
 * Packets travel like a phone camera's (key 'adb:<serial>') and every window decodes them itself.
 */

export const ANDROID_KEY_PREFIX = 'adb:';

export interface AndroidDeviceInfo {
  /** USB serial number (stable for a phone). */
  serial: string;
  /** Model name ("Pixel 8"), or the USB product name before the phone was opened. */
  name: string;
}

/**
 * Why a phone gives no picture:
 * - 'authorize': the phone shows "Allow USB debugging?" and waits for the user
 * - 'busy': another program (adb, Android Studio, scrcpy) holds the phone's ADB connection
 * - 'driver': Windows has no WinUSB driver for the phone's ADB interface
 * - 'server': scrcpy-server is missing from this installation
 * - 'failed': anything else (see `detail`)
 */
export type AndroidScreenError = 'authorize' | 'busy' | 'driver' | 'server' | 'failed';

export interface AndroidScreenStatus {
  running: boolean;
  fps: number;
  kbps: number;
  width: number;
  height: number;
  error: AndroidScreenError | null;
  detail: string;
}

export interface AndroidScreenState {
  /** The USB module loaded and scrcpy-server is bundled. */
  available: boolean;
  /** Set when unavailable: 'usb' (module failed to load) or 'server' (file missing). */
  reason: 'usb' | 'server' | null;
  devices: AndroidDeviceInfo[];
  statuses: Record<string, AndroidScreenStatus>;
}

const SERIAL_RE = /^[\w.:-]{1,64}$/;

export function androidKey(serial: string): string {
  return ANDROID_KEY_PREFIX + serial;
}

export function normalizeAndroidDevice(value: unknown): AndroidDeviceInfo | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const serial = typeof v.serial === 'string' ? v.serial.trim() : '';
  if (!SERIAL_RE.test(serial)) return undefined;
  const name = typeof v.name === 'string' ? v.name.trim().slice(0, 120) : '';
  return { serial, name: name || serial };
}

/**
 * System properties read for a phone's name, best first: the marketing names makers set (Xiaomi,
 * vendor partitions, Oppo/Realme/OnePlus, Huawei and others), then the model code as the last resort.
 */
export const MODEL_NAME_PROPS = [
  'ro.product.marketname',
  'ro.product.vendor.marketname',
  'ro.vendor.oplus.market.name',
  'ro.config.marketing_name',
  'ro.product.model',
] as const;

/** The first usable value of {@link MODEL_NAME_PROPS}, in the same order. */
export function phoneDisplayName(values: readonly string[]): string {
  for (const value of values) {
    const name = value.trim();
    if (name) return name.slice(0, 120);
  }
  return '';
}

/** One entry per serial, the first one kept. */
export function uniqueBySerial<T extends { serial: string }>(list: readonly T[]): T[] {
  const seen = new Set<string>();
  return list.filter((d) => (seen.has(d.serial) ? false : (seen.add(d.serial), true)));
}

/** Classifies a failure of opening or authenticating a phone. */
export function androidErrorCode(error: unknown): AndroidScreenError {
  const name = error && typeof error === 'object' && 'name' in error ? String((error as { name: unknown }).name) : '';
  const message = error instanceof Error ? error.message : String(error ?? '');
  // On Windows a phone another program holds open (an adb server, Android Studio, scrcpy) fails with
  // "claimInterface error: failed to open device (error 5)", ERROR_ACCESS_DENIED from WinUSB.
  if (name === 'DeviceBusyError' || /busy|claimed|in use|claimInterface|failed to open device \(error 5\)/i.test(message)) return 'busy';
  if (/access (is )?denied|not supported|driver|LIBUSB_ERROR_(ACCESS|NOT_SUPPORTED)|unsupported/i.test(message)) return 'driver';
  return 'failed';
}

/**
 * Capture settings sent to scrcpy-server: the longer side capped at 1920 (a phone's native 2400+
 * costs bandwidth and decode time for no visible gain on a projector), 60 fps, a keyframe every
 * second so a window that starts showing the phone gets a picture quickly.
 */
export const ANDROID_CAPTURE = { maxSize: 1920, maxFps: 60, videoBitRate: 12_000_000, iFrameInterval: 1 } as const;
