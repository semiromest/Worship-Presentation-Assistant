import {
  IDLE_PANEL_STATE,
  jogSteps,
  microPanelLeds,
  panelActionFor,
  panelModelOf,
  type AtemSnapshot,
  type BlackmagicPanelState,
  type PanelAction,
  type PanelDevice,
  type PanelModel,
} from '../../shared/blackmagic';

/**
 * Blackmagic USB panels (DaVinci Resolve Speed Editor, ATEM Micro Panel) as remote buttons:
 * slides, blackout, studio scene takes and ATEM switching. @blackmagic-controller/node and its
 * node-hid binding load only when the operator turns panels on.
 */

export interface PanelControlLike {
  id: string | number;
  type: 'button' | 'tbar' | 'jog';
}

export interface PanelLike {
  readonly MODEL: string;
  readonly PRODUCT_NAME: string;
  on(event: 'down', listener: (control: PanelControlLike) => void): unknown;
  on(event: 'jog', listener: (control: PanelControlLike, velocity: number) => void): unknown;
  on(event: 'error', listener: (error: unknown) => void): unknown;
  removeAllListeners(): unknown;
  setButtonStates(values: Array<{ type: 'rgb'; keyId: string; red: boolean; green: boolean; blue: boolean }>): Promise<void>;
  close(): Promise<void>;
}

export interface PanelLibrary {
  list(): Promise<Array<{ path: string; model: string }>>;
  open(path: string): Promise<PanelLike>;
}

export async function loadPanelLibrary(): Promise<PanelLibrary> {
  const lib = await import('@blackmagic-controller/node');
  return {
    list: async () => (await lib.listBlackmagicControllers()).map((d) => ({ path: d.path, model: String(d.model) })),
    open: async (path) => (await lib.openBlackmagicController(path, { clearOnClose: true })) as unknown as PanelLike,
  };
}

export interface PanelServiceOptions {
  onState: (state: BlackmagicPanelState) => void;
  onAction: (action: PanelAction) => void;
  load?: () => Promise<PanelLibrary>;
  /** How often USB is scanned for panels plugged in or out. */
  pollMs?: number;
}

interface OpenPanel {
  device: PanelDevice;
  panel: PanelLike;
  jog: number;
  leds: string;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
/** At most this many slides per jog report, so a hard spin does not skip a whole song. */
const MAX_JOG_STEPS = 2;

export class PanelService {
  private readonly options: PanelServiceOptions;
  private state: BlackmagicPanelState = IDLE_PANEL_STATE;
  private lib: PanelLibrary | null = null;
  private readonly open = new Map<string, OpenPanel>();
  /** HID paths that failed to open (busy in another app): retried only when replugged. */
  private readonly failed = new Set<string>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private scanning = false;
  private nextId = 1;
  private tally: Pick<AtemSnapshot, 'status' | 'inputs' | 'mixEffects'> | null = null;

  constructor(options: PanelServiceOptions) {
    this.options = options;
  }

  getState(): BlackmagicPanelState {
    return this.state;
  }

  async setEnabled(enabled: boolean): Promise<BlackmagicPanelState> {
    if (enabled === this.state.enabled) return this.state;
    if (!enabled) {
      this.stopPolling();
      await this.closeAll();
      this.failed.clear();
      this.update({ enabled: false, error: null, devices: [] });
      return this.state;
    }
    this.update({ enabled: true, error: null });
    try {
      this.lib ??= await (this.options.load ?? loadPanelLibrary)();
    } catch (e) {
      this.update({ available: false, error: errorText(e) });
      return this.state;
    }
    if (!this.state.enabled) return this.state;
    this.update({ available: true });
    await this.scan();
    this.pollTimer ??= setInterval(() => { void this.scan(); }, this.options.pollMs ?? 2000);
    return this.state;
  }

  /** Program/preview tally for ATEM Micro Panels. */
  setTally(snapshot: Pick<AtemSnapshot, 'status' | 'inputs' | 'mixEffects'>): void {
    this.tally = snapshot;
    for (const entry of this.open.values()) void this.paint(entry);
  }

  async dispose(): Promise<void> {
    this.stopPolling();
    await this.closeAll();
  }

  /** Opens panels that appeared and forgets ones that were unplugged. */
  async scan(): Promise<void> {
    const lib = this.lib;
    if (!lib || this.scanning || !this.state.enabled) return;
    this.scanning = true;
    try {
      const found = await lib.list();
      const paths = new Set(found.map((d) => d.path));
      for (const [path, entry] of this.open) {
        if (paths.has(path)) continue;
        this.open.delete(path);
        entry.panel.removeAllListeners();
        await entry.panel.close().catch(() => undefined);
      }
      for (const path of this.failed) if (!paths.has(path)) this.failed.delete(path);
      for (const info of found) {
        if (this.open.has(info.path) || this.failed.has(info.path) || !this.state.enabled) continue;
        try {
          const panel = await lib.open(info.path);
          if (!this.state.enabled) { await panel.close().catch(() => undefined); break; }
          this.attach(info.path, panel, panelModelOf(String(panel.MODEL ?? info.model)));
        } catch (e) {
          this.failed.add(info.path);
          this.update({ error: errorText(e) });
        }
      }
      this.publishDevices();
      // The last open error stays shown while that panel is still plugged in and failing.
      if (this.failed.size === 0 && this.state.error) this.update({ error: null });
    } catch (e) {
      this.update({ error: errorText(e) });
    } finally {
      this.scanning = false;
    }
  }

  private attach(path: string, panel: PanelLike, model: PanelModel): void {
    const entry: OpenPanel = { device: { id: `panel-${this.nextId++}`, name: panel.PRODUCT_NAME || model, model }, panel, jog: 0, leds: '' };
    this.open.set(path, entry);
    panel.on('down', (control) => {
      if (control.type !== 'button') return;
      const action = panelActionFor(model, String(control.id));
      if (action) this.options.onAction(action);
    });
    panel.on('jog', (_control, velocity) => {
      const { steps, rest } = jogSteps(entry.jog, velocity);
      entry.jog = rest;
      const count = Math.min(MAX_JOG_STEPS, Math.abs(steps));
      for (let i = 0; i < count; i++) this.options.onAction({ type: 'slide', direction: steps > 0 ? 'next' : 'prev' });
    });
    panel.on('error', (e) => this.update({ error: errorText(e) }));
    void this.paint(entry);
  }

  private async paint(entry: OpenPanel): Promise<void> {
    if (entry.device.model !== 'micro-panel' || !this.tally) return;
    const leds = microPanelLeds(this.tally);
    const key = leds.map((l) => l.led[0]).join('');
    if (key === entry.leds) return;
    entry.leds = key;
    await entry.panel.setButtonStates(leds.map(({ key: keyId, led }) => ({ type: 'rgb', keyId, red: led === 'red', green: led === 'green', blue: false })))
      .catch((e: unknown) => this.update({ error: errorText(e) }));
  }

  private publishDevices(): void {
    const devices = [...this.open.values()].map((e) => e.device);
    const same = devices.length === this.state.devices.length && devices.every((d, i) => d.id === this.state.devices[i]?.id);
    if (!same) this.update({ devices });
  }

  private stopPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  private async closeAll(): Promise<void> {
    const entries = [...this.open.values()];
    this.open.clear();
    await Promise.all(entries.map(async (e) => {
      e.panel.removeAllListeners();
      await e.panel.close().catch(() => undefined);
    }));
  }

  private update(patch: Partial<BlackmagicPanelState>): void {
    this.state = { ...this.state, ...patch };
    this.options.onState(this.state);
  }
}
