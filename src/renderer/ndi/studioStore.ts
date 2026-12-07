import { create } from 'zustand';
import {
  DEFAULT_STUDIO_SCENE, MAX_STUDIO_LAYERS, STUDIO_LAYOUTS, UPPER_BAND, createStudioLayer, newLayerId, normalizeStudioScene,
  type StudioAudio, type StudioLayer, type StudioLayerKind, type StudioScene,
} from '../../shared/ndiStudio';
import { useCaptionOverlayStore } from '../state/useCaptionOverlayStore';

export const STUDIO_SCENE_STORAGE_KEY = 'wpa.ndiStudio.scene.v1';

function readStoredScene(): StudioScene {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(STUDIO_SCENE_STORAGE_KEY);
    return raw ? normalizeStudioScene(JSON.parse(raw)) : DEFAULT_STUDIO_SCENE;
  } catch {
    return DEFAULT_STUDIO_SCENE;
  }
}

const PICTURE_KINDS: readonly StudioLayerKind[] = ['camera', 'ndi', 'phone', 'screen', 'presentation', 'image'];
const coversFrame = (l: StudioLayer) => l.visible && PICTURE_KINDS.includes(l.kind) && l.rect.x <= 0 && l.rect.y <= 0 && l.rect.w >= 1 && l.rect.h >= 1;

/**
 * Where a new layer goes: captions follow their top/bottom setting, and a picture added over one that
 * already fills the frame starts as a corner window instead of covering it.
 */
function defaultPlacement(kind: StudioLayerKind, layers: StudioLayer[]): Partial<StudioLayer> {
  if (kind === 'captions' && useCaptionOverlayStore.getState().config.position === 'top') return { rect: { ...UPPER_BAND } };
  if (PICTURE_KINDS.includes(kind) && kind !== 'image' && layers.some(coversFrame)) {
    const rect = STUDIO_LAYOUTS.pipBottomRight;
    // Not exactly on top of an earlier corner window.
    const taken = layers.some((l) => l.rect.x === rect.x && l.rect.y === rect.y);
    return { rect: taken ? STUDIO_LAYOUTS.pipTopRight : rect, ...(kind === 'presentation' ? {} : { radius: 16 }) };
  }
  return {};
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let latest: StudioScene | null = null;

/**
 * Storage is written at most every 300 ms; main (and the studio window) get the scene within a
 * frame, so dragging a layer or a slider moves the NDI picture live without flooding IPC.
 */
function persist(scene: StudioScene): void {
  latest = scene;
  if (!pushTimer) {
    pushTimer = setTimeout(() => {
      pushTimer = null;
      if (latest) void window.electronAPI?.ndiStudioSetScene?.(latest).catch(() => {});
    }, 33);
  }
  if (!saveTimer) {
    saveTimer = setTimeout(() => {
      saveTimer = null;
      try { if (latest) localStorage.setItem(STUDIO_SCENE_STORAGE_KEY, JSON.stringify(latest)); } catch { /* storage unavailable */ }
    }, 300);
  }
}

interface StudioStore {
  scene: StudioScene;
  selectedId: string | null;
  setScene: (scene: StudioScene) => void;
  select: (id: string | null) => void;
  addLayer: (kind: StudioLayerKind, patch?: Partial<StudioLayer>) => string | null;
  updateLayer: (id: string, patch: Partial<StudioLayer>) => void;
  removeLayer: (id: string) => void;
  duplicateLayer: (id: string) => void;
  /** +1 = one step towards the front. */
  moveLayer: (id: string, direction: 1 | -1) => void;
  setAudio: (patch: Partial<StudioAudio>) => void;
  setBackground: (background: StudioScene['background']) => void;
}

export const useStudioStore = create<StudioStore>((set, get) => {
  const commit = (scene: StudioScene, selectedId = get().selectedId) => {
    const next = normalizeStudioScene(scene);
    const selected = selectedId && next.layers.some((layer) => layer.id === selectedId) ? selectedId : null;
    set({ scene: next, selectedId: selected });
    persist(next);
  };
  const withLayers = (layers: StudioLayer[]) => ({ ...get().scene, layers });
  return {
    scene: readStoredScene(),
    selectedId: null,
    setScene: (scene) => commit(scene, null),
    select: (selectedId) => set({ selectedId }),
    addLayer: (kind, patch) => {
      const { scene } = get();
      if (scene.layers.length >= MAX_STUDIO_LAYERS) return null;
      const layer = createStudioLayer(kind, { ...defaultPlacement(kind, scene.layers), ...patch });
      // Overlays go on top; pictures go under the existing overlays.
      const overlay = kind === 'lyrics' || kind === 'captions';
      const firstOverlay = scene.layers.findIndex((l) => l.kind === 'lyrics' || l.kind === 'captions');
      const layers = [...scene.layers];
      if (overlay || firstOverlay < 0) layers.push(layer); else layers.splice(firstOverlay, 0, layer);
      commit(withLayers(layers), layer.id);
      return layer.id;
    },
    updateLayer: (id, patch) => commit(withLayers(get().scene.layers.map((layer) => (layer.id === id ? { ...layer, ...patch } : layer)))),
    removeLayer: (id) => commit(withLayers(get().scene.layers.filter((layer) => layer.id !== id))),
    duplicateLayer: (id) => {
      const { scene } = get();
      const index = scene.layers.findIndex((layer) => layer.id === id);
      if (index < 0 || scene.layers.length >= MAX_STUDIO_LAYERS) return;
      const source = scene.layers[index];
      const copy: StudioLayer = {
        ...source,
        id: newLayerId(source.kind),
        rect: { ...source.rect, x: Math.min(0.9, source.rect.x + 0.03), y: Math.min(0.9, source.rect.y + 0.03) },
      };
      const layers = [...scene.layers];
      layers.splice(index + 1, 0, copy);
      commit(withLayers(layers), copy.id);
    },
    moveLayer: (id, direction) => {
      const layers = [...get().scene.layers];
      const index = layers.findIndex((layer) => layer.id === id);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= layers.length) return;
      [layers[index], layers[target]] = [layers[target], layers[index]];
      commit(withLayers(layers));
    },
    setAudio: (patch) => commit({ ...get().scene, audio: { ...get().scene.audio, ...patch } }),
    setBackground: (background) => commit({ ...get().scene, background }),
  };
});

/** Main keeps the scene the studio window draws; send the saved one at startup (the output may open from the toolbar). */
export function syncStoredStudioScene(): void {
  void window.electronAPI?.ndiStudioSetScene?.(useStudioStore.getState().scene).catch(() => {});
}
