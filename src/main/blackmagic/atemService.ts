import {
  IDLE_ATEM_SNAPSHOT,
  mapAtemSnapshot,
  normalizeAtemAddress,
  validateAtemCommand,
  validateCameraCommand,
  type AtemCommand,
  type AtemSnapshot,
  type AtemStateLike,
  type CameraCommand,
  type CameraStateLike,
} from '../../shared/blackmagic';

/**
 * One ATEM switcher on the network, driven from the main process: connection, program/preview,
 * transitions, and Blackmagic camera control (CCU) through the switcher.
 *
 * atem-connection and @atem-connection/camera-control load on the first connect, so an app that
 * never talks to a switcher does not pay for them (or for atem-connection's FreeType binding).
 */

/** The parts of atem-connection's Atem this service uses. */
export interface AtemLike {
  readonly state: unknown;
  on(event: 'connected' | 'disconnected', listener: () => void): unknown;
  on(event: 'stateChanged', listener: (state: unknown, paths: string[]) => void): unknown;
  on(event: 'receivedCommands', listener: (commands: unknown[]) => void): unknown;
  on(event: 'error', listener: (message: string) => void): unknown;
  removeAllListeners(): unknown;
  connect(address: string): Promise<void>;
  disconnect(): Promise<void>;
  destroy(): Promise<void>;
  cut(me?: number): Promise<void>;
  autoTransition(me?: number): Promise<void>;
  fadeToBlack(me?: number): Promise<void>;
  changeProgramInput(input: number, me?: number): Promise<void>;
  changePreviewInput(input: number, me?: number): Promise<void>;
}

export interface CameraSenderLike {
  lensFocus(camera: number, value: number): Promise<void>;
  lensTriggerAutoFocus(camera: number): Promise<void>;
  lensIrisNormalised(camera: number, value: number): Promise<void>;
  lensTriggerAutoIris(camera: number): Promise<void>;
  videoManualWhiteBalance(camera: number, kelvin: number, tint: number): Promise<void>;
  videoTriggerAutoWhiteBalance(camera: number): Promise<void>;
  videoGain(camera: number, db: number): Promise<void>;
}

export interface CameraStateBuilderLike {
  reset(count: number): void;
  getAll(): CameraStateLike[];
  applyCommands(commands: never[]): unknown[];
}

export interface AtemLibrary {
  createAtem(): AtemLike;
  createCameraSender(atem: AtemLike): CameraSenderLike;
  createCameraState(): CameraStateBuilderLike;
  /** Picks camera control updates out of the commands the switcher sent. */
  isCameraUpdate(command: unknown): boolean;
}

export async function loadAtemLibrary(): Promise<AtemLibrary> {
  const [{ Atem, Commands }, cc] = await Promise.all([import('atem-connection'), import('@atem-connection/camera-control')]);
  return {
    // No worker thread (the connection is light) and no SIGINT/SIGTERM handlers that call process.exit().
    createAtem: () => new Atem({ disableMultithreaded: true, disableExitHandlers: true }) as unknown as AtemLike,
    createCameraSender: (atem) => new cc.AtemCameraControlDirectCommandSender(atem as never) as unknown as CameraSenderLike,
    createCameraState: () => new cc.AtemCameraControlStateBuilder(0) as unknown as CameraStateBuilderLike,
    isCameraUpdate: (command) => command instanceof Commands.CameraControlUpdateCommand,
  };
}

export interface AtemServiceOptions {
  onState: (snapshot: AtemSnapshot) => void;
  load?: () => Promise<AtemLibrary>;
  /** State pushes are coalesced: a transition changes the state every frame. */
  throttleMs?: number;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

export class AtemService {
  private readonly options: AtemServiceOptions;
  private lib: AtemLibrary | null = null;
  private atem: AtemLike | null = null;
  private cameraSender: CameraSenderLike | null = null;
  private cameraState: CameraStateBuilderLike | null = null;
  private status: AtemSnapshot['status'] = 'disconnected';
  private address = '';
  private error: string | null = null;
  private snapshot: AtemSnapshot = IDLE_ATEM_SNAPSHOT;
  private pushTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPush = 0;
  /** Bumped by every connect/disconnect, so a late library load or event from an old switcher is ignored. */
  private generation = 0;

  constructor(options: AtemServiceOptions) {
    this.options = options;
  }

  getState(): AtemSnapshot {
    return this.snapshot;
  }

  async connect(rawAddress: unknown): Promise<AtemSnapshot> {
    const address = normalizeAtemAddress(rawAddress);
    if (!address) throw new Error('Invalid switcher address');
    await this.teardown();
    const generation = ++this.generation;
    this.address = address;
    this.status = 'connecting';
    this.error = null;
    this.refresh(true);
    try {
      this.lib ??= await (this.options.load ?? loadAtemLibrary)();
    } catch (e) {
      if (generation !== this.generation) return this.snapshot;
      this.status = 'disconnected';
      this.error = errorText(e);
      this.refresh(true);
      return this.snapshot;
    }
    if (generation !== this.generation) return this.snapshot;
    const lib = this.lib;
    const atem = lib.createAtem();
    this.atem = atem;
    this.cameraSender = lib.createCameraSender(atem);
    this.cameraState = lib.createCameraState();
    const current = () => generation === this.generation;
    atem.on('connected', () => {
      if (!current()) return;
      this.status = 'connected';
      this.error = null;
      this.refresh(true);
    });
    atem.on('disconnected', () => {
      if (!current()) return;
      // atem-connection keeps retrying on its own; show it as reconnecting.
      this.status = 'connecting';
      this.cameraState?.reset(0);
      this.refresh(true);
    });
    atem.on('stateChanged', () => { if (current()) this.refresh(false); });
    atem.on('receivedCommands', (commands) => {
      if (!current() || !this.cameraState) return;
      const updates = commands.filter((c) => lib.isCameraUpdate(c));
      if (updates.length && this.cameraState.applyCommands(updates as never[]).length) this.refresh(false);
    });
    atem.on('error', (message) => {
      if (!current()) return;
      this.error = String(message).slice(0, 300);
      this.refresh(false);
    });
    atem.connect(address).catch((e: unknown) => {
      if (!current()) return;
      this.status = 'disconnected';
      this.error = errorText(e);
      this.refresh(true);
    });
    return this.snapshot;
  }

  async disconnect(): Promise<AtemSnapshot> {
    this.generation++;
    await this.teardown();
    this.status = 'disconnected';
    this.address = '';
    this.error = null;
    this.refresh(true);
    return this.snapshot;
  }

  /** Runs a switcher command from the renderer; false when it is not valid for the connected switcher. */
  async command(raw: unknown): Promise<boolean> {
    const atem = this.atem;
    if (!atem || this.status !== 'connected') return false;
    const command = validateAtemCommand(raw, this.snapshot);
    if (!command) return false;
    await runAtemCommand(atem, command);
    return true;
  }

  async camera(raw: unknown): Promise<boolean> {
    const sender = this.cameraSender;
    if (!sender || this.status !== 'connected' || !this.snapshot.cameraControl) return false;
    const command = validateCameraCommand(raw);
    if (!command) return false;
    await runCameraCommand(sender, command);
    return true;
  }

  async dispose(): Promise<void> {
    this.generation++;
    if (this.pushTimer) clearTimeout(this.pushTimer);
    this.pushTimer = null;
    await this.teardown();
  }

  private async teardown(): Promise<void> {
    const atem = this.atem;
    this.atem = null;
    this.cameraSender = null;
    this.cameraState = null;
    if (!atem) return;
    atem.removeAllListeners();
    await atem.destroy().catch(() => undefined);
  }

  private refresh(immediate: boolean): void {
    this.snapshot = mapAtemSnapshot(
      this.atem && this.status !== 'disconnected' ? (this.atem.state as AtemStateLike | undefined) : undefined,
      this.cameraState?.getAll() ?? [],
      { status: this.status, address: this.address, error: this.error },
    );
    const throttle = this.options.throttleMs ?? 50;
    const wait = this.lastPush + throttle - Date.now();
    if (immediate || wait <= 0) {
      if (this.pushTimer) clearTimeout(this.pushTimer);
      this.pushTimer = null;
      this.push();
      return;
    }
    this.pushTimer ??= setTimeout(() => { this.pushTimer = null; this.push(); }, wait);
  }

  private push(): void {
    this.lastPush = Date.now();
    this.options.onState(this.snapshot);
  }
}

export function runAtemCommand(atem: AtemLike, command: AtemCommand): Promise<void> {
  switch (command.type) {
    case 'cut': return atem.cut(command.me);
    case 'auto': return atem.autoTransition(command.me);
    case 'ftb': return atem.fadeToBlack(command.me);
    case 'program': return atem.changeProgramInput(command.input, command.me);
    case 'preview': return atem.changePreviewInput(command.input, command.me);
  }
}

export function runCameraCommand(sender: CameraSenderLike, command: CameraCommand): Promise<void> {
  switch (command.type) {
    case 'focus': return sender.lensFocus(command.camera, command.value);
    case 'autoFocus': return sender.lensTriggerAutoFocus(command.camera);
    case 'iris': return sender.lensIrisNormalised(command.camera, command.value);
    case 'autoIris': return sender.lensTriggerAutoIris(command.camera);
    case 'whiteBalance': return sender.videoManualWhiteBalance(command.camera, command.kelvin, command.tint);
    case 'autoWhiteBalance': return sender.videoTriggerAutoWhiteBalance(command.camera);
    case 'gain': return sender.videoGain(command.camera, command.db);
  }
}
