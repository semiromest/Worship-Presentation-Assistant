import { create } from 'zustand';
import { MAX_FADE_MS, normalizeStudioScene, type StudioScene } from '../../shared/ndiStudio';
import { useStudioStore } from './studioStore';

/**
 * Scenes the operator saved, and how a saved scene is taken: a cut, or a cross-fade drawn by the
 * studio window (vMix/OBS-style transition). Kept in this window's storage.
 */
const SAVED_KEY = 'wpa.ndiStudio.savedScenes.v1';
const FADE_KEY = 'wpa.ndiStudio.fadeMs';
export const MAX_SAVED_SCENES = 12;
export const DEFAULT_FADE_MS = 500;

export interface SavedScene { id: string; name: string; scene: StudioScene }

function loadSaved(): SavedScene[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SAVED_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((item) => {
      const v = item as Partial<SavedScene>;
      if (!v || typeof v.id !== 'string' || typeof v.name !== 'string') return [];
      return [{ id: v.id.slice(0, 64), name: v.name.slice(0, 60), scene: withoutTake(normalizeStudioScene(v.scene)) }];
    }).slice(0, MAX_SAVED_SCENES);
  } catch {
    return [];
  }
}

function loadFade(): number {
  try {
    const raw = localStorage.getItem(FADE_KEY);
    const n = raw === null ? DEFAULT_FADE_MS : Number(raw);
    return Number.isFinite(n) ? Math.min(MAX_FADE_MS, Math.max(0, Math.round(n))) : DEFAULT_FADE_MS;
  } catch {
    return DEFAULT_FADE_MS;
  }
}

function withoutTake(scene: StudioScene): StudioScene {
  const { take: _take, ...rest } = scene;
  return rest;
}

interface SavedScenesStore {
  list: SavedScene[];
  /** 0 = cut. */
  fadeMs: number;
  /** The saved scene taken last (highlighted until the scene is edited). */
  takenId: string | null;
  save: (name: string, scene: StudioScene) => void;
  remove: (id: string) => void;
  setFade: (ms: number) => void;
  take: (id: string) => void;
}

export const useSavedScenes = create<SavedScenesStore>((set, get) => {
  const store = (list: SavedScene[]) => {
    set({ list });
    try { localStorage.setItem(SAVED_KEY, JSON.stringify(list)); } catch { /* storage full: keep in memory */ }
  };
  return {
    list: loadSaved(),
    fadeMs: loadFade(),
    takenId: null,
    save: (name, scene) => {
      const { list } = get();
      const existing = list.find((s) => s.name.toLowerCase() === name.toLowerCase());
      const entry: SavedScene = { id: existing?.id ?? `s${Date.now().toString(36)}`, name, scene: withoutTake(scene) };
      store(existing ? list.map((s) => (s.id === existing.id ? entry : s)) : [...list, entry].slice(-MAX_SAVED_SCENES));
      set({ takenId: entry.id });
    },
    remove: (id) => store(get().list.filter((s) => s.id !== id)),
    setFade: (ms) => {
      set({ fadeMs: ms });
      try { localStorage.setItem(FADE_KEY, String(ms)); } catch { /* private mode */ }
    },
    take: (id) => {
      const entry = get().list.find((s) => s.id === id);
      if (!entry) return;
      const { fadeMs } = get();
      useStudioStore.getState().setScene({ ...entry.scene, ...(fadeMs > 0 ? { take: { id: Date.now(), fadeMs } } : {}) });
      set({ takenId: id });
    },
  };
});

// Any edit after a take means the scene on air is no longer that saved scene.
let lastScene = useStudioStore.getState().scene;
useStudioStore.subscribe((state) => {
  if (state.scene === lastScene) return;
  const taken = useSavedScenes.getState().takenId;
  const wasTake = !!state.scene.take && state.scene.take.id !== lastScene.take?.id;
  lastScene = state.scene;
  if (taken && !wasTake) {
    const entry = useSavedScenes.getState().list.find((s) => s.id === taken);
    // A cut (no take) of the same saved scene also arrives here: keep it highlighted then.
    if (!entry || JSON.stringify(withoutTake(state.scene)) !== JSON.stringify(entry.scene)) useSavedScenes.setState({ takenId: null });
  }
});
