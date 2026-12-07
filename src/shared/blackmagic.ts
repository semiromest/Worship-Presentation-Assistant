/**
 * Blackmagic hardware control shared by main and the control window: an ATEM switcher on the
 * network (atem-connection), Blackmagic studio/URSA cameras through the ATEM's camera control
 * (CCU), and USB panels (Speed Editor, ATEM Micro Panel) as remote buttons.
 *
 * Everything here is pure: the state the control window sees, the commands it may send, and how
 * they are validated before main hands them to the hardware.
 */

export type AtemLinkStatus = 'disconnected' | 'connecting' | 'connected';

export type AtemInputKind = 'camera' | 'black' | 'bars' | 'color' | 'media' | 'supersource';

export interface AtemInput {
  id: number;
  shortName: string;
  longName: string;
  kind: AtemInputKind;
}

export interface AtemMixEffectView {
  index: number;
  program: number;
  preview: number;
  inTransition: boolean;
  fadeToBlack: boolean;
}

/** One Blackmagic camera as the ATEM reports it through camera control. */
export interface AtemCameraView {
  id: number;
  /** Lens focus, 0 (near) … 1 (far). */
  focus: number;
  /** f-number derived from the reported aperture value, 0 when the camera has not reported it. */
  fNumber: number;
  kelvin: number;
  tint: number;
  gainDb: number;
}

export interface AtemSnapshot {
  status: AtemLinkStatus;
  /** Address of the switcher connected (or being connected) to; '' when none. */
  address: string;
  /** Product name the switcher reports, e.g. "ATEM Mini Pro". */
  model: string;
  error: string | null;
  inputs: AtemInput[];
  mixEffects: AtemMixEffectView[];
  /** The switcher forwards Blackmagic camera control (SDI/HDMI CCU). */
  cameraControl: boolean;
  cameras: AtemCameraView[];
}

export const IDLE_ATEM_SNAPSHOT: AtemSnapshot = Object.freeze({
  status: 'disconnected',
  address: '',
  model: '',
  error: null,
  inputs: [],
  mixEffects: [],
  cameraControl: false,
  cameras: [],
}) as AtemSnapshot;

export type AtemCommand =
  | { type: 'cut'; me: number }
  | { type: 'auto'; me: number }
  | { type: 'ftb'; me: number }
  | { type: 'program'; me: number; input: number }
  | { type: 'preview'; me: number; input: number };

export type CameraCommand =
  | { type: 'focus'; camera: number; value: number }
  | { type: 'autoFocus'; camera: number }
  | { type: 'iris'; camera: number; value: number }
  | { type: 'autoIris'; camera: number }
  | { type: 'whiteBalance'; camera: number; kelvin: number; tint: number }
  | { type: 'autoWhiteBalance'; camera: number }
  | { type: 'gain'; camera: number; db: number };

export const CAMERA_LIMITS = Object.freeze({
  kelvin: { min: 2500, max: 10000, step: 50, default: 5600 },
  tint: { min: -50, max: 50, default: 0 },
  gainDb: { min: -12, max: 36, step: 2, default: 0 },
});

/** ATEM input ids are 16-bit; camera control addresses inputs 1…255. */
const MAX_INPUT_ID = 0xffff;
const MAX_CAMERA_ID = 255;
const MAX_ME = 7;

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/**
 * A switcher address typed by the operator: an IPv4 address or a host name, optionally with the
 * default port. Returns the bare host, or null when it is not one.
 */
export function normalizeAtemAddress(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let host = raw.trim();
  if (!host || host.length > 253) return null;
  host = host.replace(/:9910$/, '');
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) return ipv4.slice(1).every((part) => Number(part) <= 255 && String(Number(part)) === part) ? host : null;
  // Host names (atem.local, studio-switcher): letters, digits, hyphens and dots, no scheme or path.
  if (/^\d+(\.\d+)*$/.test(host)) return null;
  return /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(host) ? host : null;
}

/**
 * Checks a switcher command from the renderer. With a snapshot, the mix effect and the input must be
 * ones that switcher has; without one only the shape is checked.
 */
export function validateAtemCommand(raw: unknown, snapshot?: Pick<AtemSnapshot, 'inputs' | 'mixEffects'>): AtemCommand | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const me = c.me ?? 0;
  if (!isInt(me, 0, MAX_ME)) return null;
  if (snapshot && !snapshot.mixEffects.some((m) => m.index === me)) return null;
  switch (c.type) {
    case 'cut':
    case 'auto':
    case 'ftb':
      return { type: c.type, me };
    case 'program':
    case 'preview': {
      if (!isInt(c.input, 0, MAX_INPUT_ID)) return null;
      if (snapshot && !snapshot.inputs.some((i) => i.id === c.input)) return null;
      return { type: c.type, me, input: c.input };
    }
    default:
      return null;
  }
}

/** Checks a camera control command from the renderer; values outside the camera's range are clamped. */
export function validateCameraCommand(raw: unknown): CameraCommand | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  if (!isInt(c.camera, 1, MAX_CAMERA_ID)) return null;
  const camera = c.camera;
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  switch (c.type) {
    case 'autoFocus':
    case 'autoIris':
    case 'autoWhiteBalance':
      return { type: c.type, camera };
    case 'focus':
    case 'iris': {
      const value = num(c.value);
      return value === null ? null : { type: c.type, camera, value: clamp(value, 0, 1) };
    }
    case 'whiteBalance': {
      const kelvin = num(c.kelvin);
      const tint = num(c.tint);
      if (kelvin === null || tint === null) return null;
      const { kelvin: k, tint: t } = CAMERA_LIMITS;
      return { type: 'whiteBalance', camera, kelvin: Math.round(clamp(kelvin, k.min, k.max)), tint: Math.round(clamp(tint, t.min, t.max)) };
    }
    case 'gain': {
      const db = num(c.db);
      const g = CAMERA_LIMITS.gainDb;
      return db === null ? null : { type: 'gain', camera, db: Math.round(clamp(db, g.min, g.max)) };
    }
    default:
      return null;
  }
}

/** Blackmagic aperture value (AV) to an f-number: f = √(2^AV). */
export function apertureToFNumber(av: number): number {
  if (!Number.isFinite(av) || av <= 0) return 0;
  return Math.round(Math.sqrt(2 ** av) * 10) / 10;
}

// ── State mapping ────────────────────────────────────────────────────────────
// Structural subsets of atem-connection's AtemState, so the mapping is testable without the library.

export interface AtemInputLike {
  inputId: number;
  longName: string;
  shortName: string;
  internalPortType: number;
  meAvailability?: number;
}

export interface AtemStateLike {
  info?: { productIdentifier?: string; capabilities?: { mixEffects?: number; cameraControl?: boolean } };
  inputs?: Record<number, AtemInputLike | undefined> | Array<AtemInputLike | undefined>;
  video?: {
    mixEffects?: Array<{
      index: number;
      programInput: number;
      previewInput: number;
      transitionPosition?: { inTransition?: boolean };
      fadeToBlack?: { isFullyBlack?: boolean; inTransition?: boolean };
    } | undefined>;
  };
}

/** atem-connection InternalPortType values the operator can switch to. */
const INPUT_KINDS: Record<number, AtemInputKind> = {
  0: 'camera', // External
  1: 'black',
  2: 'bars',
  3: 'color',
  4: 'media', // Media player fill (its key channel is not a source of its own)
  6: 'supersource',
};

export function mapAtemInputs(state: AtemStateLike): AtemInput[] {
  const raw = state.inputs ? Object.values(state.inputs) : [];
  const inputs: AtemInput[] = [];
  for (const input of raw) {
    if (!input) continue;
    const kind = INPUT_KINDS[input.internalPortType];
    if (!kind) continue;
    // MeAvailability bit 0: usable on M/E 1. Older protocol versions do not report it.
    if (typeof input.meAvailability === 'number' && input.meAvailability !== 0 && (input.meAvailability & 1) === 0) continue;
    inputs.push({ id: input.inputId, shortName: input.shortName || String(input.inputId), longName: input.longName || input.shortName || String(input.inputId), kind });
  }
  const order: AtemInputKind[] = ['camera', 'media', 'supersource', 'color', 'bars', 'black'];
  return inputs.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.id - b.id);
}

export function mapAtemMixEffects(state: AtemStateLike): AtemMixEffectView[] {
  return (state.video?.mixEffects ?? []).flatMap((me) => (me ? [{
    index: me.index,
    program: me.programInput,
    preview: me.previewInput,
    inTransition: !!me.transitionPosition?.inTransition,
    fadeToBlack: !!(me.fadeToBlack?.isFullyBlack || me.fadeToBlack?.inTransition),
  }] : []));
}

export interface CameraStateLike {
  cameraId: number;
  lens: { focus: number; iris: number };
  video: { whiteBalance: [number, number]; gain: number };
}

export function mapCameras(cameras: readonly CameraStateLike[], inputs: readonly AtemInput[]): AtemCameraView[] {
  // Camera control ids follow the switcher's external input numbers.
  const external = new Set(inputs.filter((i) => i.kind === 'camera').map((i) => i.id));
  return cameras
    .filter((c) => external.size === 0 || external.has(c.cameraId))
    .map((c) => ({
      id: c.cameraId,
      focus: clamp(Number.isFinite(c.lens.focus) ? c.lens.focus : 0, 0, 1),
      fNumber: apertureToFNumber(c.lens.iris),
      kelvin: c.video.whiteBalance[0] || CAMERA_LIMITS.kelvin.default,
      tint: c.video.whiteBalance[1] ?? 0,
      gainDb: c.video.gain,
    }));
}

export function mapAtemSnapshot(state: AtemStateLike | undefined, cameras: readonly CameraStateLike[], base: Pick<AtemSnapshot, 'status' | 'address' | 'error'>): AtemSnapshot {
  if (!state) return { ...IDLE_ATEM_SNAPSHOT, ...base };
  const inputs = mapAtemInputs(state);
  const cameraControl = state.info?.capabilities?.cameraControl ?? false;
  return {
    ...base,
    model: state.info?.productIdentifier ?? '',
    inputs,
    mixEffects: mapAtemMixEffects(state),
    cameraControl,
    cameras: cameraControl ? mapCameras(cameras, inputs) : [],
  };
}

/** External (camera) inputs on the switcher, in order: what numbered buttons address. */
export function cameraInputs(snapshot: Pick<AtemSnapshot, 'inputs'>): AtemInput[] {
  return snapshot.inputs.filter((i) => i.kind === 'camera');
}

// ── USB panels ───────────────────────────────────────────────────────────────

export type PanelModel = 'speed-editor' | 'micro-panel' | 'replay-editor' | 'other';

export interface PanelDevice {
  /** Stable for the session: the HID path is not exposed to the renderer. */
  id: string;
  name: string;
  model: PanelModel;
}

export interface BlackmagicPanelState {
  enabled: boolean;
  /** The USB HID module loaded; false when it could not be on this system. */
  available: boolean;
  error: string | null;
  devices: PanelDevice[];
}

export const IDLE_PANEL_STATE: BlackmagicPanelState = Object.freeze({ enabled: false, available: true, error: null, devices: [] }) as BlackmagicPanelState;

export type PanelAction =
  | { type: 'slide'; direction: 'next' | 'prev' }
  | { type: 'blackout' }
  /** Take the n-th saved studio scene (0-based), in the control window. */
  | { type: 'scene'; index: number }
  | { type: 'atem'; command: 'cut' | 'auto' | 'ftb' }
  /** Put the n-th camera input (0-based) of the switcher on program or preview. */
  | { type: 'atem-input'; bus: 'program' | 'preview'; index: number };

export function panelModelOf(id: string): PanelModel {
  switch (id) {
    case 'davinci-resolve-speed-editor': return 'speed-editor';
    case 'atem-micro-panel': return 'micro-panel';
    case 'davinci-resolve-replay-editor': return 'replay-editor';
    default: return 'other';
  }
}

const numbered = (key: string, prefix: string, max: number): number | null => {
  if (!key.startsWith(prefix)) return null;
  const n = Number(key.slice(prefix.length));
  return Number.isInteger(n) && n >= 1 && n <= max ? n - 1 : null;
};

/**
 * What a panel button does. Speed Editor: CAM 1–9 take saved studio scenes, IN/OUT step slides,
 * STOP/PLAY is next slide, ESC blackout, CUT / DIS (dissolve) / SMTH CUT drive the ATEM.
 * ATEM Micro Panel: the program/preview rows, CUT and AUTO drive the ATEM; KEY 1–4 ON take studio
 * scenes 1–4, DSK 1 CUT / DSK 2 CUT step slides back / forward and DSK 1 AUTO is blackout.
 */
export function panelActionFor(model: PanelModel, key: string): PanelAction | null {
  if (model === 'speed-editor' || model === 'replay-editor') {
    const cam = numbered(key, 'cam', 9);
    if (cam !== null) return { type: 'scene', index: cam };
    switch (key) {
      case 'in': return { type: 'slide', direction: 'prev' };
      case 'out':
      case 'stop-play': return { type: 'slide', direction: 'next' };
      case 'esc': return { type: 'blackout' };
      case 'cut': return { type: 'atem', command: 'cut' };
      case 'dis':
      case 'smth-cut': return { type: 'atem', command: 'auto' };
      default: return null;
    }
  }
  if (model === 'micro-panel') {
    const program = numbered(key, 'program', 10);
    if (program !== null) return { type: 'atem-input', bus: 'program', index: program };
    const preview = numbered(key, 'preview', 10);
    if (preview !== null) return { type: 'atem-input', bus: 'preview', index: preview };
    const scene = /^key([1-4])-on$/.exec(key);
    if (scene) return { type: 'scene', index: Number(scene[1]) - 1 };
    switch (key) {
      case 'cut': return { type: 'atem', command: 'cut' };
      case 'auto': return { type: 'atem', command: 'auto' };
      case 'dsk1-cut': return { type: 'slide', direction: 'prev' };
      case 'dsk2-cut': return { type: 'slide', direction: 'next' };
      case 'dsk1-auto': return { type: 'blackout' };
      default: return null;
    }
  }
  return null;
}

/** Jog wheel velocity accumulated into whole slide steps (one step per JOG_STEP units of travel). */
export const JOG_STEP = 360;

export function jogSteps(accumulated: number, velocity: number): { steps: number; rest: number } {
  const total = accumulated + (Number.isFinite(velocity) ? velocity : 0);
  const steps = Math.trunc(total / JOG_STEP);
  return { steps, rest: total - steps * JOG_STEP };
}

export type PanelLed = 'red' | 'green' | 'off';

/** ATEM Micro Panel tally: program button red, preview green, for the first ten camera inputs. */
export function microPanelLeds(snapshot: Pick<AtemSnapshot, 'status' | 'inputs' | 'mixEffects'>): Array<{ key: string; led: PanelLed }> {
  const cams = cameraInputs(snapshot).slice(0, 10);
  const me = snapshot.status === 'connected' ? snapshot.mixEffects[0] : undefined;
  const leds: Array<{ key: string; led: PanelLed }> = [];
  for (let n = 0; n < 10; n++) {
    const input = cams[n]?.id;
    leds.push({ key: `program${n + 1}`, led: me && input !== undefined && me.program === input ? 'red' : 'off' });
    leds.push({ key: `preview${n + 1}`, led: me && input !== undefined && me.preview === input ? 'green' : 'off' });
  }
  return leds;
}
