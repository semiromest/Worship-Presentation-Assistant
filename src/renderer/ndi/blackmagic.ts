import { useEffect, useRef, useState } from 'react';
import {
  IDLE_ATEM_SNAPSHOT,
  IDLE_PANEL_STATE,
  normalizeAtemAddress,
  type AtemCommand,
  type AtemSnapshot,
  type BlackmagicPanelState,
  type CameraCommand,
} from '../../shared/blackmagic';
import { useSavedScenes } from './savedScenes';

/**
 * Control-window side of the Blackmagic hardware (see main/blackmagic): the ATEM switcher state and
 * commands, USB panels, and the settings kept in this window's storage.
 */

const ATEM_KEY = 'wpa.blackmagic.atem.v1';
const PANELS_KEY = 'wpa.blackmagic.panels.v1';

export interface AtemSettings {
  address: string;
  /** Connect to the switcher when the app starts. */
  autoConnect: boolean;
}

export function loadAtemSettings(): AtemSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(ATEM_KEY) ?? '{}') as Partial<AtemSettings>;
    return { address: typeof raw.address === 'string' ? raw.address.slice(0, 253) : '', autoConnect: raw.autoConnect === true };
  } catch {
    return { address: '', autoConnect: false };
  }
}

export function saveAtemSettings(settings: AtemSettings): void {
  try { localStorage.setItem(ATEM_KEY, JSON.stringify(settings)); } catch { /* storage full: keep for this session */ }
}

export function loadPanelsEnabled(): boolean {
  try { return localStorage.getItem(PANELS_KEY) === '1'; } catch { return false; }
}

function savePanelsEnabled(enabled: boolean): void {
  try { localStorage.setItem(PANELS_KEY, enabled ? '1' : '0'); } catch { /* ignore */ }
}

const api = () => (typeof window !== 'undefined' ? window.electronAPI : undefined);

export function useAtem() {
  const supported = typeof api()?.atemConnect === 'function';
  const [snapshot, setSnapshot] = useState<AtemSnapshot>(IDLE_ATEM_SNAPSHOT);
  useEffect(() => {
    const bridge = api();
    if (!bridge?.atemGetState) return;
    let alive = true;
    void bridge.atemGetState().then((s) => { if (alive && s) setSnapshot(s); }).catch(() => {});
    const off = bridge.onAtemState?.((s) => setSnapshot(s));
    return () => { alive = false; off?.(); };
  }, []);
  return {
    supported,
    snapshot,
    connect: async (address: string) => {
      const host = normalizeAtemAddress(address);
      if (!host) return false;
      const next = await api()?.atemConnect?.(host);
      if (next) setSnapshot(next);
      return true;
    },
    disconnect: async () => {
      const next = await api()?.atemDisconnect?.();
      if (next) setSnapshot(next);
    },
    command: (command: AtemCommand) => api()?.atemCommand?.(command).catch(() => false) ?? Promise.resolve(false),
  };
}

export function usePanels() {
  const supported = typeof api()?.panelSetEnabled === 'function';
  const [state, setState] = useState<BlackmagicPanelState>(IDLE_PANEL_STATE);
  useEffect(() => {
    const bridge = api();
    if (!bridge?.panelGetState) return;
    let alive = true;
    void bridge.panelGetState().then((s) => { if (alive && s) setState(s); }).catch(() => {});
    const off = bridge.onPanelState?.((s) => setState(s));
    return () => { alive = false; off?.(); };
  }, []);
  return {
    supported,
    state,
    setEnabled: async (enabled: boolean) => {
      savePanelsEnabled(enabled);
      const next = await api()?.panelSetEnabled?.(enabled).catch(() => null);
      if (next) setState(next);
    },
  };
}

/**
 * Camera control sliders send while they move: at most one command per parameter every `ms`, and
 * always the last value.
 */
export function useCameraSender(ms = 40) {
  const pending = useRef(new Map<string, { command: CameraCommand; timer: ReturnType<typeof setTimeout> | null; last: number }>());
  useEffect(() => () => {
    for (const entry of pending.current.values()) if (entry.timer) clearTimeout(entry.timer);
    pending.current.clear();
  }, []);
  return (command: CameraCommand) => {
    const send = (c: CameraCommand) => { void api()?.atemCamera?.(c).catch(() => false); };
    if (command.type === 'autoFocus' || command.type === 'autoIris' || command.type === 'autoWhiteBalance') { send(command); return; }
    const key = `${command.camera}:${command.type}`;
    const entry = pending.current.get(key) ?? { command, timer: null, last: 0 };
    entry.command = command;
    pending.current.set(key, entry);
    const wait = entry.last + ms - Date.now();
    if (wait <= 0 && !entry.timer) {
      entry.last = Date.now();
      send(command);
      return;
    }
    entry.timer ??= setTimeout(() => {
      entry.timer = null;
      entry.last = Date.now();
      send(entry.command);
    }, Math.max(0, wait));
  };
}

/**
 * App-wide bridge (mounted once in the control window): reconnects the saved switcher and USB panels
 * at startup, and takes saved studio scenes when a panel button asks for one.
 */
export function useBlackmagicBridge(enabled: boolean): void {
  useEffect(() => {
    const bridge = api();
    if (!enabled || !bridge?.atemConnect) return;
    const atem = loadAtemSettings();
    if (atem.autoConnect && normalizeAtemAddress(atem.address)) {
      void bridge.atemGetState?.().then((s) => { if (s?.status === 'disconnected') void bridge.atemConnect?.(atem.address); }).catch(() => {});
    }
    if (loadPanelsEnabled()) void bridge.panelSetEnabled?.(true).catch(() => {});
    return bridge.onPanelAction?.((action) => {
      if (action.type !== 'scene') return;
      const { list, take } = useSavedScenes.getState();
      const scene = list[action.index];
      if (scene) take(scene.id);
    });
  }, [enabled]);
}
