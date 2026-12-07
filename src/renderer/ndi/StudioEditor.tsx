import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronDown, ChevronUp, Clapperboard, Copy, Frame, Lock, LockOpen, Eye, EyeOff, ImagePlus, Keyboard, Layers, Magnet, Network, Play, Plus, Search, Smartphone, Square, Trash2, Volume2, Palette,
} from 'lucide-react';
import { FULL_RECT, MAX_STUDIO_LAYERS, captionsRegion, encodedSourceKey, fitRectToAspect, pagePlacement, rectAspect, regionClip, studioImageSrc, studioVideoSrc, type NdiReceiveState, type StudioLayer, type StudioLayerKind, type StudioRect } from '../../shared/ndiStudio';
import { NDI_OUTPUT_FPS, NDI_OUTPUT_HEIGHT, NDI_OUTPUT_WIDTH, NDI_STUDIO_OUTPUT_ID, type NdiStatus } from '../../shared/virtualOutputs';
import { useStudioStore } from './studioStore';
import { useOutputFrameReady, useStudioNdiNetwork, type MediaDeviceLists } from './ndiHooks';
import { Badge, CameraThumb, EncodedThumb, NdiThumb, OutputPicture, Panel, PhoneThumb, Segmented, WindowThumb } from './controls';
import { CapturePanel, PhoneScreenPanel, SlideButton, type AddLiveSlide } from './LiveSourcePanels';
import { dshowKey } from '../../shared/dshowCapture';
import { androidKey } from '../../shared/androidScreen';
import { lastEncodedFrame, usePhoneLink } from './phoneVideo';
import { parsePhoneAddress, phoneKey } from '../../shared/phoneLink';
import { CHECKERBOARD } from './checkerboard';
import { LAYER_ICONS, isOwnSource, isOwnStudioSource, layerName, splitNdiName } from './layerMeta';
import LayerInspector from './LayerInspector';
import StudioTextView from './StudioText';
import SceneBar from './SceneBar';
import { useSavedScenes } from './savedScenes';
import AudioPanel from './AudioPanel';
import { cn } from '../utils';
import { useCaptionOverlayStore } from '../state/useCaptionOverlayStore';

type DragMode = 'move' | 'nw' | 'ne' | 'sw' | 'se';
interface DragState { id: string; mode: DragMode; startX: number; startY: number; rect: StudioRect }
const SNAP = 0.012;
const SAFE_AREA_KEY = 'wpa.ndiStudio.safeArea';

/** Snaps a moving value to the nearest guide within SNAP; returns the value and the guide used. */
function snapValue(value: number, guides: number[]): [number, number | null] {
  let best: number | null = null;
  for (const g of guides) if (Math.abs(g - value) < SNAP && (best === null || Math.abs(g - value) < Math.abs(best - value))) best = g;
  return best === null ? [value, null] : [best, best];
}

/**
 * A box that shows an image at its own proportions: near-16:9 pictures fill the frame, others get a
 * box 40% of the frame wide (shorter when tall), centred on `at` (frame fractions) or the middle.
 */
function imageRect(src: string, at?: { x: number; y: number }): Promise<StudioRect> {
  return new Promise((resolve) => {
    const img = new Image();
    const done = (rect: StudioRect) => { img.onload = img.onerror = null; resolve(rect); };
    img.onerror = () => done({ ...FULL_RECT });
    img.onload = () => {
      const aspect = img.naturalWidth / Math.max(1, img.naturalHeight);
      if (!at && Math.abs(aspect / (16 / 9) - 1) < 0.06) { done({ ...FULL_RECT }); return; }
      let w = 0.4;
      let h = (w * 16) / 9 / aspect;
      if (h > 0.6) { h = 0.6; w = (h * 9 * aspect) / 16; }
      const cx = at?.x ?? 0.5, cy = at?.y ?? 0.5;
      done({ x: Math.min(1 - w, Math.max(0, cx - w / 2)), y: Math.min(1 - h, Math.max(0, cy - h / 2)), w, h });
    };
    img.src = src;
  });
}

/** Asks for image files and adds each as a layer. */
async function pickImages(add: (src: string, rect: StudioRect) => void): Promise<void> {
  const paths = await window.electronAPI?.selectMediaFiles?.('image');
  for (const p of paths ?? []) {
    const src = studioImageSrc(p);
    if (src) add(src, await imageRect(src));
  }
}

/** Asks for a video file (played muted, in a loop) and adds it as a layer. */
async function pickVideo(add: (src: string) => void): Promise<void> {
  const file = await window.electronAPI?.selectMediaFile?.('video');
  const src = file ? studioVideoSrc(file) : '';
  if (src) add(src);
}

/** A page layer's 1920x1080 page placed in its box the way the studio window draws it. */
function DraftPage({ layer, region, children }: { layer: StudioLayer; region: StudioRect | undefined; children: (pageScale: number) => ReactNode }) {
  const p = pagePlacement(layer, region);
  return (
    <div className="absolute" style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: `${p.w * 100}%`, height: `${p.h * 100}%`, clipPath: regionClip(region) }}>
      {children(p.w * layer.rect.w)}
    </div>
  );
}

function DraftContent({ layer, scale }: { layer: StudioLayer; scale: number }) {
  const { t } = useTranslation();
  const captionsTop = useCaptionOverlayStore((s) => s.config.position === 'top');
  const Icon = LAYER_ICONS[layer.kind];
  const filter = `brightness(${layer.brightness}) contrast(${layer.contrast}) saturate(${layer.saturation})`;
  switch (layer.kind) {
    case 'camera':
      return layer.dshow
        ? <div className="absolute inset-0" style={{ filter }}><EncodedThumb sourceKey={dshowKey(layer.dshow)} mirror={layer.mirror} fit={layer.fit} transparent className="!aspect-auto h-full w-full !rounded-none" /></div>
        : <div className="absolute inset-0" style={{ filter }}><CameraThumb deviceId={layer.deviceId ?? ''} mirror={layer.mirror} className="!aspect-auto h-full w-full !rounded-none" /></div>;
    case 'screen':
      if (layer.android) return <div className="absolute inset-0" style={{ filter }}><EncodedThumb sourceKey={androidKey(layer.android.serial)} mirror={layer.mirror} fit={layer.fit} transparent className="!aspect-auto h-full w-full !rounded-none" /></div>;
      return layer.window
        ? <div className="absolute inset-0" style={{ filter, transform: layer.mirror ? 'scaleX(-1)' : undefined }}><WindowThumb source={layer.window} className="!aspect-auto h-full w-full !rounded-none" /></div>
        : <div className="absolute inset-0 grid place-items-center bg-black/50 text-[11px] text-white/50">{t('ndiStudio.inspector.chooseSource')}</div>;
    case 'ndi':
      return layer.source
        ? <div className="absolute inset-0" style={{ filter, transform: layer.mirror ? 'scaleX(-1)' : undefined }}><NdiThumb source={layer.source.name} className="!aspect-auto h-full w-full !rounded-none" /></div>
        : <div className="absolute inset-0 grid place-items-center bg-black/50 text-[11px] text-white/50">{t('ndiStudio.inspector.chooseSource')}</div>;
    case 'phone':
      return layer.phone
        ? <div className="absolute inset-0" style={{ filter }}><PhoneThumb source={layer.phone} mirror={layer.mirror} fit={layer.fit} transparent className="!aspect-auto h-full w-full !rounded-none" /></div>
        : <div className="absolute inset-0 grid place-items-center bg-black/50 text-[11px] text-white/50">{t('ndiStudio.inspector.chooseSource')}</div>;
    case 'presentation':
      return (
        <div className="absolute inset-0 grid place-items-center bg-gradient-to-br from-indigo-950 via-slate-900 to-black">
          <span className="flex flex-col items-center gap-1 text-white/60"><Icon className="w-6 h-6" aria-hidden="true" /><span style={{ fontSize: Math.max(9, 28 * scale) }}>{t('ndiStudio.kind.presentation')}</span></span>
        </div>
      );
    case 'lyrics':
      return (
        <DraftPage layer={layer} region={layer.region}>
          {(page) => (
            <div className="absolute inset-x-0 flex justify-center" style={{ bottom: `${(64 / 1080) * 100}%` }}>
              <span className="rounded bg-black/55 px-[3%] py-[1%] text-center font-bold text-white whitespace-nowrap" style={{ fontSize: Math.max(6, 64 * scale * page) }}>
                {t('ndiStudio.draft.lyrics')}
              </span>
            </div>
          )}
        </DraftPage>
      );
    case 'captions':
      return (
        <DraftPage layer={layer} region={captionsRegion(layer.region, captionsTop)}>
          {(page) => (
            <div className="absolute inset-x-[6%] flex justify-center" style={captionsTop ? { top: '8%' } : { bottom: '8%' }}>
              <span className="text-center font-semibold text-white whitespace-nowrap" style={{ fontSize: Math.max(6, 54 * scale * page), textShadow: '0 0 4px #000, 0 1px 2px #000' }}>
                {t('ndiStudio.draft.captions')}
              </span>
            </div>
          )}
        </DraftPage>
      );
    case 'image':
      return layer.src
        ? <img src={layer.src} alt="" draggable={false} className="absolute inset-0 h-full w-full" style={{ objectFit: layer.fit === 'stretch' ? 'fill' : layer.fit, filter, transform: layer.mirror ? 'scaleX(-1)' : undefined }} />
        : <div className="absolute inset-0 grid place-items-center bg-black/50"><Icon className="w-5 h-5 text-white/40" aria-hidden="true" /></div>;
    case 'video':
      return layer.src
        ? <video src={layer.src} muted loop autoPlay playsInline className="absolute inset-0 h-full w-full" style={{ objectFit: layer.fit === 'stretch' ? 'fill' : layer.fit, filter, transform: layer.mirror ? 'scaleX(-1)' : undefined }} />
        : <div className="absolute inset-0 grid place-items-center bg-black/50"><Icon className="w-5 h-5 text-white/40" aria-hidden="true" /></div>;
    case 'text':
      return <StudioTextView text={layer.text} height={layer.rect.h * 1080 * scale} placeholder={t('ndiStudio.text.placeholder')} />;
    case 'color':
      return <div className="absolute inset-0" style={{ background: layer.color ?? '#000' }} />;
  }
}

/**
 * Layers with "fit box to picture" follow their source's shape: the first time the box shrinks to the
 * picture inside it (the bars go), later turns of the source (a phone rotated) keep its area. Reads the
 * newest decoded frame of the thumbnails this monitor already shows; nothing new is decoded for it.
 */
function useFitBoxes(paused: () => boolean): void {
  const fitted = useRef(new Map<string, number>());
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (paused()) return;
      const { scene, updateLayer } = useStudioStore.getState();
      for (const layer of scene.layers) {
        const key = layer.fitBox ? encodedSourceKey(layer) : null;
        if (!key) { fitted.current.delete(layer.id); continue; }
        const frame = lastEncodedFrame(key);
        if (!frame?.displayWidth || !frame.displayHeight) continue;
        const { left, right, top, bottom } = layer.crop;
        const aspect = (frame.displayWidth * (1 - left - right)) / Math.max(1, frame.displayHeight * (1 - top - bottom));
        const before = fitted.current.get(layer.id);
        fitted.current.set(layer.id, aspect);
        if (Math.abs(rectAspect(layer.rect) / aspect - 1) < 0.01) continue;
        const mode = before !== undefined && Math.abs(before / aspect - 1) > 0.01 ? 'area' : 'inside';
        updateLayer(layer.id, { rect: fitRectToAspect(layer.rect, aspect, mode) });
      }
    }, 400);
    return () => window.clearInterval(timer);
  }, [paused]);
}

function Monitor({ live, cameras, onNotice }: { live: boolean; cameras: MediaDeviceInfo[]; onNotice: (text: string) => void }) {
  const { t } = useTranslation();
  const scene = useStudioStore((s) => s.scene);
  const selectedId = useStudioStore((s) => s.selectedId);
  const { select, updateLayer, removeLayer, duplicateLayer, addLayer } = useStudioStore.getState();
  const [dropping, setDropping] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<DragState | null>(null);
  const [isDragging] = useState(() => () => drag.current !== null);
  useFitBoxes(isDragging);
  const [width, setWidth] = useState(640);
  const [guides, setGuides] = useState<{ x: number[]; y: number[] }>({ x: [], y: [] });
  const [snap, setSnap] = useState(true);
  const [safeArea, setSafeArea] = useState(() => { try { return localStorage.getItem(SAFE_AREA_KEY) === '1'; } catch { return false; } });
  const toggleSafeArea = () => setSafeArea((on) => { try { localStorage.setItem(SAFE_AREA_KEY, on ? '0' : '1'); } catch { /* private mode */ } return !on; });
  // While the output runs, the monitor shows exactly what it sends (every frame, scaled by its sender).
  const showLive = useOutputFrameReady(NDI_STUDIO_OUTPUT_ID, live) && live;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth || 640));
    observer.observe(el);
    setWidth(el.clientWidth || 640);
    return () => observer.disconnect();
  }, []);
  const scale = width / 1920;

  const begin = (layer: StudioLayer, mode: DragMode) => (event: ReactPointerEvent) => {
    if (event.button !== 0 || layer.locked) return;
    event.stopPropagation();
    event.preventDefault();
    select(layer.id);
    ref.current?.focus({ preventScroll: true });
    ref.current?.setPointerCapture(event.pointerId);
    drag.current = { id: layer.id, mode, startX: event.clientX, startY: event.clientY, rect: { ...layer.rect } };
  };

  const onPointerMove = (event: ReactPointerEvent) => {
    const state = drag.current;
    const box = ref.current?.getBoundingClientRect();
    if (!state || !box) return;
    const dx = (event.clientX - state.startX) / box.width;
    const dy = (event.clientY - state.startY) / box.height;
    const r = state.rect;
    let { x, y, w, h } = r;
    const others = scene.layers.filter((l) => l.id !== state.id && l.visible);
    const gx = snap && !event.altKey ? [0, 0.5, 1, ...others.flatMap((l) => [l.rect.x, l.rect.x + l.rect.w])] : [];
    const gy = snap && !event.altKey ? [0, 0.5, 1, ...others.flatMap((l) => [l.rect.y, l.rect.y + l.rect.h])] : [];
    const usedX: number[] = [], usedY: number[] = [];
    if (state.mode === 'move') {
      x = r.x + dx; y = r.y + dy;
      // Try the left edge, centre and right edge against the guides.
      for (const offset of [0, w / 2, w]) { const [v, g] = snapValue(x + offset, gx); if (g !== null) { x = v - offset; usedX.push(g); break; } }
      for (const offset of [0, h / 2, h]) { const [v, g] = snapValue(y + offset, gy); if (g !== null) { y = v - offset; usedY.push(g); break; } }
    } else {
      const left = state.mode === 'nw' || state.mode === 'sw';
      const top = state.mode === 'nw' || state.mode === 'ne';
      let x0 = r.x, y0 = r.y, x1 = r.x + r.w, y1 = r.y + r.h;
      if (left) x0 += dx; else x1 += dx;
      if (top) y0 += dy; else y1 += dy;
      if (left) { const [v, g] = snapValue(x0, gx); x0 = v; if (g !== null) usedX.push(g); } else { const [v, g] = snapValue(x1, gx); x1 = v; if (g !== null) usedX.push(g); }
      if (top) { const [v, g] = snapValue(y0, gy); y0 = v; if (g !== null) usedY.push(g); } else { const [v, g] = snapValue(y1, gy); y1 = v; if (g !== null) usedY.push(g); }
      w = Math.max(0.03, x1 - x0); h = Math.max(0.03, y1 - y0);
      if (event.shiftKey) {
        // Shift keeps the box's proportions (in frame pixels).
        const ratio = (r.w * 16) / (r.h * 9);
        if (w * 16 / (h * 9) > ratio) w = (h * 9 * ratio) / 16; else h = (w * 16) / (9 * ratio);
      }
      x = left ? x1 - w : x0;
      y = top ? y1 - h : y0;
    }
    setGuides({ x: usedX, y: usedY });
    updateLayer(state.id, { rect: { x, y, w, h } });
  };

  const end = () => { drag.current = null; setGuides({ x: [], y: [] }); };

  const onKeyDown = (event: KeyboardEvent) => {
    // 1-9: take a saved scene (like vMix's input numbers).
    if (/^[1-9]$/.test(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const entry = useSavedScenes.getState().list[Number(event.key) - 1];
      if (entry) { useSavedScenes.getState().take(entry.id); event.preventDefault(); event.stopPropagation(); }
      return;
    }
    const layer = scene.layers.find((l) => l.id === selectedId);
    if (!layer) return;
    const step = event.shiftKey ? 0.05 : event.altKey ? 0.001 : 0.01;
    const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (move) { if (!layer.locked) updateLayer(layer.id, { rect: { ...layer.rect, x: layer.rect.x + move[0], y: layer.rect.y + move[1] } }); }
    else if (event.key === 'Delete' || event.key === 'Backspace') removeLayer(layer.id);
    else if (event.key === 'Escape') select(null);
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd') duplicateLayer(layer.id);
    else return;
    // The slide list listens for arrows and Delete on the window; keep them in the editor.
    event.preventDefault();
    event.stopPropagation();
  };

  const background: CSSProperties = scene.background.kind === 'transparent' ? CHECKERBOARD : { background: scene.background.color };

  // Image files dropped on the monitor become image layers where they were dropped.
  const onDragOver = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropping(true);
  };
  const onDrop = async (event: DragEvent) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    setDropping(false);
    const box = ref.current?.getBoundingClientRect();
    const at = box ? { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height } : undefined;
    let rejected = false;
    for (const file of Array.from(event.dataTransfer.files)) {
      const filePath = await window.electronAPI?.getDroppedImagePath?.(file);
      const src = filePath ? studioImageSrc(filePath) : '';
      if (!src) { rejected = true; continue; }
      if (!addLayer('image', { src, rect: await imageRect(src, at) })) { onNotice(t('ndiStudio.layers.full')); return; }
    }
    if (rejected) onNotice(t('ndiStudio.monitor.dropOnlyImages'));
  };

  return (
    <div className="space-y-2">
      <div
        ref={ref}
        tabIndex={0}
        role="application"
        aria-label={t('ndiStudio.monitor.label')}
        onPointerMove={onPointerMove}
        onPointerUp={end}
        onPointerCancel={end}
        onPointerDown={() => select(null)}
        onKeyDown={onKeyDown}
        onDragOver={onDragOver}
        onDragLeave={() => setDropping(false)}
        onDrop={(e) => void onDrop(e)}
        className={cn('relative aspect-video w-full overflow-hidden rounded-lg border outline-none focus-visible:ring-2 focus-visible:ring-blue-500 select-none touch-none', dropping ? 'border-blue-400 ring-2 ring-blue-500/50' : 'border-white/10')}
        style={showLive && scene.background.kind === 'transparent' ? CHECKERBOARD : showLive ? { background: '#000' } : background}
        data-testid="ndi-studio-monitor"
      >
        {live && <OutputPicture outputId={NDI_STUDIO_OUTPUT_ID} className={cn('absolute inset-0 h-full w-full object-contain pointer-events-none', !showLive && 'invisible')} />}
        {scene.layers.map((layer) => {
          const selected = layer.id === selectedId;
          const style: CSSProperties = {
            left: `${layer.rect.x * 100}%`, top: `${layer.rect.y * 100}%`, width: `${layer.rect.w * 100}%`, height: `${layer.rect.h * 100}%`,
            borderRadius: layer.radius * scale,
          };
          return (
            <div key={layer.id} className={cn('absolute', !layer.visible && 'opacity-30')} style={style}>
              {!showLive && layer.visible && (
                <div className="absolute inset-0 overflow-hidden pointer-events-none" style={{ borderRadius: layer.radius * scale, opacity: layer.opacity }}>
                  <DraftContent layer={layer} scale={scale} />
                </div>
              )}
              <div
                onPointerDown={begin(layer, 'move')}
                className={cn(
                  'absolute inset-0 transition-[box-shadow]',
                  // A locked layer lets clicks through to the layers under it (pick it in the list).
                  layer.locked ? 'pointer-events-none' : 'cursor-move',
                  selected ? (layer.locked ? 'shadow-[0_0_0_2px_rgba(148,163,184,0.8)]' : 'shadow-[0_0_0_2px_rgb(59,130,246)]') : !layer.locked && 'hover:shadow-[0_0_0_1px_rgba(255,255,255,0.6)]',
                  !layer.visible && 'shadow-[0_0_0_1px_rgba(255,255,255,0.35)] [background:repeating-linear-gradient(45deg,transparent_0_6px,rgba(255,255,255,0.06)_6px_12px)]',
                )}
                style={{ borderRadius: layer.radius * scale }}
                title={layerName(layer, t, cameras)}
              />
              {selected && (
                <>
                  <span className={cn('absolute -top-5 left-0 inline-flex items-center gap-1 rounded px-1.5 text-[10px] font-semibold text-white whitespace-nowrap pointer-events-none', layer.locked ? 'bg-slate-500' : 'bg-blue-500')}>
                    {layer.locked && <Lock className="w-2.5 h-2.5" aria-hidden="true" />}{layerName(layer, t, cameras)}
                  </span>
                  {!layer.locked && (['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
                    <span
                      key={corner}
                      onPointerDown={begin(layer, corner)}
                      className={cn(
                        'absolute h-3 w-3 rounded-sm border-2 border-blue-500 bg-white',
                        corner === 'nw' && '-left-1.5 -top-1.5 cursor-nwse-resize',
                        corner === 'ne' && '-right-1.5 -top-1.5 cursor-nesw-resize',
                        corner === 'sw' && '-left-1.5 -bottom-1.5 cursor-nesw-resize',
                        corner === 'se' && '-right-1.5 -bottom-1.5 cursor-nwse-resize',
                      )}
                    />
                  ))}
                </>
              )}
            </div>
          );
        })}
        {safeArea && (
          <div className="pointer-events-none absolute inset-0" aria-hidden="true">
            <div className="absolute inset-[3.5%] border border-dashed border-amber-300/45" />
            <div className="absolute inset-[5%_10%] border border-amber-300/30" />
            <div className="absolute left-1/2 top-1/2 h-4 w-px -translate-x-1/2 -translate-y-1/2 bg-amber-300/50" />
            <div className="absolute left-1/2 top-1/2 h-px w-4 -translate-x-1/2 -translate-y-1/2 bg-amber-300/50" />
          </div>
        )}
        {guides.x.map((g) => <span key={`x${g}`} className="absolute top-0 bottom-0 w-px bg-fuchsia-400 pointer-events-none" style={{ left: `${g * 100}%` }} />)}
        {guides.y.map((g) => <span key={`y${g}`} className="absolute left-0 right-0 h-px bg-fuchsia-400 pointer-events-none" style={{ top: `${g * 100}%` }} />)}
        {scene.layers.length === 0 && (
          <div className="absolute inset-0 grid place-items-center pointer-events-none">
            <div className="text-center max-w-xs">
              <Layers className="w-8 h-8 mx-auto text-white/30" aria-hidden="true" />
              <p className="mt-2 text-sm font-semibold text-white/70">{t('ndiStudio.monitor.emptyTitle')}</p>
              <p className="text-xs text-white/45">{t('ndiStudio.monitor.emptyHint')}</p>
            </div>
          </div>
        )}
        {live && <span className="absolute right-2 top-2"><Badge tone={showLive ? 'live' : 'warn'}>{showLive ? t('ndiStudio.monitor.live') : t('ndiStudio.monitor.waiting')}</Badge></span>}
        {!live && scene.layers.length > 0 && <span className="absolute right-2 top-2"><Badge>{t('ndiStudio.monitor.draft')}</Badge></span>}
      </div>
      <div className="flex items-center gap-1 text-[11px] text-white/45">
        <button type="button" onClick={() => setSnap(!snap)} aria-pressed={snap} className={cn('inline-flex items-center gap-1 rounded px-1.5 py-0.5', snap ? 'text-blue-300 bg-blue-500/15' : 'hover:bg-white/5')}>
          <Magnet className="w-3.5 h-3.5" aria-hidden="true" />{t('ndiStudio.monitor.snap')}
        </button>
        <button type="button" onClick={toggleSafeArea} aria-pressed={safeArea} title={t('ndiStudio.monitor.safeAreaHint')} className={cn('inline-flex items-center gap-1 rounded px-1.5 py-0.5', safeArea ? 'text-amber-200 bg-amber-500/15' : 'hover:bg-white/5')}>
          <Frame className="w-3.5 h-3.5" aria-hidden="true" />{t('ndiStudio.monitor.safeArea')}
        </button>
        <span className="inline-flex cursor-help items-center rounded p-1 hover:bg-white/5" tabIndex={0} title={t('ndiStudio.monitor.keys')} aria-label={t('ndiStudio.monitor.keys')}>
          <Keyboard className="w-3.5 h-3.5" aria-hidden="true" />
        </span>
        <span className="ml-auto tabular-nums text-white/55">{NDI_OUTPUT_WIDTH}×{NDI_OUTPUT_HEIGHT} · {NDI_OUTPUT_FPS} fps</span>
      </div>
    </div>
  );
}

function LayerList({ cameras }: { cameras: MediaDeviceInfo[] }) {
  const { t } = useTranslation();
  const scene = useStudioStore((s) => s.scene);
  const selectedId = useStudioStore((s) => s.selectedId);
  const { select, updateLayer, moveLayer, duplicateLayer, removeLayer } = useStudioStore.getState();
  const ordered = [...scene.layers].reverse();
  const iconButton = 'p-0.5 rounded text-white/50 hover:text-white hover:bg-white/10 disabled:opacity-25 disabled:hover:bg-transparent';
  return (
    <Panel title={t('ndiStudio.layers.title')} icon={<Layers className="w-4 h-4" />} actions={<span className="text-[11px] text-white/55 tabular-nums">{scene.layers.length}/{MAX_STUDIO_LAYERS}</span>}>
      {ordered.length === 0 ? (
        <p className="text-[11px] text-white/55">{t('ndiStudio.layers.empty')}</p>
      ) : (
        <ul className="-mx-1 max-h-56 space-y-px overflow-y-auto" aria-label={t('ndiStudio.layers.title')}>
          {ordered.map((layer, index) => {
            const Icon = LAYER_ICONS[layer.kind];
            const selected = layer.id === selectedId;
            return (
              <li key={layer.id}>
                <div
                  className={cn('group flex h-7 items-center gap-1 rounded-md border px-1 cursor-pointer', selected ? 'border-blue-500/50 bg-blue-500/10' : 'border-transparent hover:bg-white/5')}
                  onClick={() => select(layer.id)}
                >
                  <button type="button" className={iconButton} onClick={(e) => { e.stopPropagation(); updateLayer(layer.id, { visible: !layer.visible }); }} aria-label={layer.visible ? t('ndiStudio.layers.hide') : t('ndiStudio.layers.show')} title={layer.visible ? t('ndiStudio.layers.hide') : t('ndiStudio.layers.show')}>
                    {layer.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  </button>
                  <Icon className="w-3.5 h-3.5 shrink-0 text-white/50" aria-hidden="true" />
                  <span className={cn('flex-1 min-w-0 truncate text-[12px]', layer.visible ? 'text-white/85' : 'text-white/50')}>{layerName(layer, t, cameras)}</span>
                  {layer.chroma.enabled && <Badge tone="alpha">key</Badge>}
                  <button type="button" data-testid={`ndi-lock-${layer.id}`}
                    className={cn(iconButton, !layer.locked && 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100', layer.locked && 'text-amber-300/80')}
                    onClick={(e) => { e.stopPropagation(); updateLayer(layer.id, { locked: !layer.locked }); }}
                    aria-pressed={!!layer.locked} aria-label={layer.locked ? t('ndiStudio.layers.unlock') : t('ndiStudio.layers.lock')} title={layer.locked ? t('ndiStudio.layers.unlock') : t('ndiStudio.layers.lock')}>
                    {layer.locked ? <Lock className="w-3.5 h-3.5" /> : <LockOpen className="w-3.5 h-3.5" />}
                  </button>
                  <span className={cn('flex items-center group-hover:opacity-100 group-focus-within:opacity-100', selected ? 'opacity-100' : 'opacity-0')}>
                    <button type="button" className={iconButton} disabled={index === 0} onClick={(e) => { e.stopPropagation(); moveLayer(layer.id, 1); }} aria-label={t('ndiStudio.layers.forward')} title={t('ndiStudio.layers.forward')}><ChevronUp className="w-3.5 h-3.5" /></button>
                    <button type="button" className={iconButton} disabled={index === ordered.length - 1} onClick={(e) => { e.stopPropagation(); moveLayer(layer.id, -1); }} aria-label={t('ndiStudio.layers.backward')} title={t('ndiStudio.layers.backward')}><ChevronDown className="w-3.5 h-3.5" /></button>
                    <button type="button" className={iconButton} disabled={scene.layers.length >= MAX_STUDIO_LAYERS} onClick={(e) => { e.stopPropagation(); duplicateLayer(layer.id); }} aria-label={t('ndiStudio.layers.duplicate')} title={t('ndiStudio.layers.duplicate')}><Copy className="w-3.5 h-3.5" /></button>
                    <button type="button" className={cn(iconButton, 'hover:text-red-300')} onClick={(e) => { e.stopPropagation(); removeLayer(layer.id); }} aria-label={t('ndiStudio.layers.remove')} title={t('ndiStudio.layers.remove')}><Trash2 className="w-3.5 h-3.5" /></button>
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

/** Network search for sources: on demand (a timed scan) or held on while the scene uses that kind of source. */
export interface ScanControl { on: boolean; held: boolean; toggle: () => void }

function ScanButton({ scan }: { scan: ScanControl }) {
  const { t } = useTranslation();
  const label = scan.held ? t('ndiStudio.sources.scanHeld') : scan.on ? t('ndiStudio.sources.stopScan') : t('ndiStudio.sources.scan');
  return (
    <button type="button" onClick={scan.toggle} disabled={scan.held} aria-pressed={scan.on} title={label} aria-label={label}
      className={cn('inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold disabled:cursor-default',
        scan.on ? 'text-emerald-300/90 hover:bg-white/5' : 'text-white/50 hover:bg-white/10 hover:text-white')}>
      {scan.on ? <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" aria-hidden="true" /> : <Search className="w-3 h-3" aria-hidden="true" />}
      {scan.on ? t('ndiStudio.sources.searching') : t('ndiStudio.sources.scanShort')}
    </button>
  );
}

function AddButton({ onClick, disabled, label }: { onClick: () => void; disabled?: boolean; label: string }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-label={label} title={label}
      className="shrink-0 grid place-items-center h-7 w-7 rounded-md bg-blue-600/80 text-white hover:bg-blue-500 disabled:opacity-30 disabled:hover:bg-blue-600/80">
      <Plus className="w-4 h-4" aria-hidden="true" />
    </button>
  );
}

/** Phone cameras running the Kadraj app: found on the network, or added by address. */
function PhonePanel({ full, scan, onAddSlide }: { full: boolean; scan: ScanControl; onAddSlide?: AddLiveSlide }) {
  const { t } = useTranslation();
  const addLayer = useStudioStore((s) => s.addLayer);
  const link = usePhoneLink();
  const [address, setAddress] = useState('');
  const [invalid, setInvalid] = useState(false);
  const addByAddress = () => {
    const source = parsePhoneAddress(address);
    if (!source) { setInvalid(true); return; }
    setInvalid(false);
    setAddress('');
    void window.electronAPI?.phoneAdd?.(source);
  };
  return (
    <Panel title={t('ndiStudio.phones.title')} icon={<Smartphone className="w-4 h-4" />} actions={<ScanButton scan={scan} />}>
      {link.sources.length === 0 ? (
        <p className="text-[11px] text-white/55">{t('ndiStudio.phones.none')}</p>
      ) : (
        <ul className="space-y-2">
          {link.sources.map((source) => {
            const status = link.statuses[phoneKey(source)];
            const details = [source.host];
            if (status?.connected && status.height) details.push(`${status.height}p ${status.fps} fps`, `${(status.kbps / 1000).toFixed(1)} Mbps`);
            if (status?.batteryTemp) details.push(`${Math.round(status.batteryTemp)}°C`);
            return (
              <li key={phoneKey(source)} className="flex items-center gap-2">
                <PhoneThumb source={source} className="w-16 shrink-0" />
                <span className="flex-1 min-w-0">
                  <span className="block text-[12px] font-semibold text-white/85 truncate" title={source.name}>{source.name}</span>
                  <span className="block text-[10px] text-white/55 truncate">{details.join(' · ')}</span>
                  {status && !status.connected && status.error && <span className="block text-[10px] text-amber-300/80 truncate" title={status.error}>{t('ndiStudio.phones.offline')}</span>}
                </span>
                <SlideButton source={{ kind: 'phone', phone: source }} onAddSlide={onAddSlide} />
                <AddButton disabled={full} onClick={() => addLayer('phone', { phone: source, fitBox: true })} label={t('ndiStudio.sources.add')} />
              </li>
            );
          })}
        </ul>
      )}
      <form className="mt-2 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); addByAddress(); }}>
        <input
          value={address}
          onChange={(e) => { setAddress(e.target.value); setInvalid(false); }}
          placeholder={t('ndiStudio.phones.addressPlaceholder')}
          aria-label={t('ndiStudio.phones.addressPlaceholder')}
          aria-invalid={invalid}
          className={cn('min-w-0 flex-1 h-7 rounded-md border bg-black/30 px-2 text-[11px] text-white/90 outline-none focus:border-blue-500/70', invalid ? 'border-red-500/70' : 'border-white/10')}
        />
        <button type="submit" className="h-7 shrink-0 rounded-md border border-white/15 px-2 text-[11px] text-white/80 hover:bg-white/10">{t('ndiStudio.phones.addAddress')}</button>
      </form>
    </Panel>
  );
}

function SourceBrowser({ devices, receive, ndiScan, phoneScan, onAddSlide, onNotice }: {
  devices: MediaDeviceLists; receive: NdiReceiveState; ndiScan: ScanControl; phoneScan: ScanControl; onAddSlide?: AddLiveSlide; onNotice: (text: string) => void;
}) {
  const { t } = useTranslation();
  const scene = useStudioStore((s) => s.scene);
  const addLayer = useStudioStore((s) => s.addLayer);
  const full = scene.layers.length >= MAX_STUDIO_LAYERS;
  const sources = receive.sources.filter((s) => !isOwnStudioSource(s.name));
  const appLayers: StudioLayerKind[] = ['presentation', 'lyrics', 'captions', 'text', 'color'];
  const chip = 'flex min-w-0 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1.5 text-[11px] font-semibold text-white/75 hover:border-blue-500/50 hover:bg-blue-500/10 hover:text-white disabled:opacity-30';
  return (
    <div className="space-y-2">
      <Panel title={t('ndiStudio.sources.addTitle')} icon={<Plus className="w-4 h-4" />}>
        <div className="grid grid-cols-2 gap-1.5">
          {appLayers.map((kind) => {
            const Icon = LAYER_ICONS[kind];
            return (
              <button key={kind} type="button" disabled={full} onClick={() => addLayer(kind)} className={chip} data-testid={`ndi-add-${kind}`} title={t(`ndiStudio.kind.${kind}`)}>
                <Icon className="w-3.5 h-3.5 shrink-0 text-white/55" aria-hidden="true" />
                <span className="min-w-0 text-left leading-tight [overflow-wrap:anywhere]">{t(`ndiStudio.kind.${kind}`)}</span>
              </button>
            );
          })}
          <button type="button" disabled={full} className={chip} data-testid="ndi-add-image" title={t('ndiStudio.sources.imageHint')}
            onClick={() => void pickImages((src, rect) => addLayer('image', { src, rect }))}>
            <ImagePlus className="w-3.5 h-3.5 shrink-0 text-white/55" aria-hidden="true" />
            <span className="min-w-0 truncate">{t('ndiStudio.kind.image')}</span>
          </button>
          <button type="button" disabled={full} className={chip} data-testid="ndi-add-video" title={t('ndiStudio.sources.videoHint')}
            onClick={() => void pickVideo((src) => addLayer('video', { src }))}>
            <Clapperboard className="w-3.5 h-3.5 shrink-0 text-white/55" aria-hidden="true" />
            <span className="min-w-0 truncate">{t('ndiStudio.kind.video')}</span>
          </button>
        </div>
      </Panel>

      <CapturePanel devices={devices} full={full} onAddSlide={onAddSlide} onNotice={onNotice} />

      <PhonePanel full={full} scan={phoneScan} onAddSlide={onAddSlide} />

      <PhoneScreenPanel full={full} onAddSlide={onAddSlide} onNotice={onNotice} />

      <Panel title={t('ndiStudio.sources.network')} icon={<Network className="w-4 h-4" />}
        actions={<ScanButton scan={ndiScan} />}>
        {!receive.available ? (
          <div className="space-y-2">
            <p className="text-[11px] text-red-300">{t('ndiStudio.sources.unavailable', { error: receive.error ?? '' })}</p>
            <button type="button" onClick={() => void window.electronAPI?.ndiRetry?.()} className="rounded-md border border-white/15 px-2 py-1 text-[11px] text-white/80 hover:bg-white/10">{t('ndiStudio.sources.retry')}</button>
          </div>
        ) : sources.length === 0 ? (
          <p className="text-[11px] text-white/55" title={t('ndiStudio.sources.noNdiHint')}>{ndiScan.on ? t('ndiStudio.sources.noNdi') : t('ndiStudio.sources.scanPrompt')}</p>
        ) : (
          <ul className="space-y-2">
            {sources.map((source) => {
              const parts = splitNdiName(source.name);
              const status = receive.statuses[source.name];
              return (
                <li key={source.name} className="flex items-center gap-2">
                  <NdiThumb source={source.name} className="w-16 shrink-0" />
                  <span className="flex-1 min-w-0">
                    <span className="block text-[12px] font-semibold text-white/85 truncate" title={source.name}>{parts.name}</span>
                    <span className="block text-[10px] text-white/55 truncate">
                      {parts.machine}
                      {status?.width ? ` · ${status.width}×${status.height}` : ''}
                      {status?.audio ? ' · ♪' : ''}
                    </span>
                    {isOwnSource(source.name) && <Badge tone="info">{t('ndiStudio.sources.thisApp')}</Badge>}
                  </span>
                  <SlideButton source={{ kind: 'ndi', source }} onAddSlide={onAddSlide} />
                  <AddButton disabled={full} onClick={() => addLayer('ndi', { source })} label={t('ndiStudio.sources.add')} />
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </div>
  );
}

export default function StudioEditor({ devices, receive, status, isOpen, onToggle, scenes, onNotice, ndiScan, phoneScan, onAddSlide }: {
  devices: MediaDeviceLists; receive: NdiReceiveState; status: NdiStatus | null; isOpen: boolean; onToggle: () => Promise<void>;
  ndiScan: ScanControl; phoneScan: ScanControl;
  /** Adds a source as a live slide of the open presentation. */
  onAddSlide?: AddLiveSlide;
  /** The ready-made / saved scenes menu, shown in the toolbar. */
  scenes: ReactNode;
  onNotice: (text: string) => void;
}) {
  const { t } = useTranslation();
  const scene = useStudioStore((s) => s.scene);
  const selectedId = useStudioStore((s) => s.selectedId);
  const setBackground = useStudioStore((s) => s.setBackground);
  const [tab, setTab] = useState<'layer' | 'audio'>('layer');
  const [busy, setBusy] = useState(false);
  const selected = scene.layers.find((layer) => layer.id === selectedId) ?? null;
  useEffect(() => { if (selectedId) setTab('layer'); }, [selectedId]);
  const toggle = async () => { setBusy(true); try { await onToggle(); } finally { setBusy(false); } };
  const ndi = useStudioNdiNetwork();
  const ndiOn = !!ndi?.on;
  const lastColor = useRef(scene.background.kind === 'color' ? scene.background.color : '#000000');
  if (scene.background.kind === 'color') lastColor.current = scene.background.color;

  return (
    <div className="grid gap-3 xl:grid-cols-[minmax(220px,250px)_minmax(0,1fr)_minmax(260px,290px)] lg:grid-cols-[minmax(220px,250px)_minmax(0,1fr)]">
      <aside className="order-2 lg:order-1 min-w-0" aria-label={t('ndiStudio.sources.title')}>
        <SourceBrowser devices={devices} receive={receive} ndiScan={ndiScan} phoneScan={phoneScan} onAddSlide={onAddSlide} onNotice={onNotice} />
      </aside>

      <div className="order-1 lg:order-2 min-w-0 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="ndi-studio-toggle"
            onClick={() => void toggle()}
            disabled={busy || (!isOpen && ndiOn && status?.available === false)}
            className={cn(
              'inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-bold transition-colors disabled:opacity-40',
              isOpen ? 'bg-red-600 text-white hover:bg-red-500' : 'bg-emerald-600 text-white hover:bg-emerald-500',
            )}
          >
            {isOpen ? <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" /> : <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />}
            {isOpen ? t('ndiStudio.studio.stop') : t('ndiStudio.studio.start')}
          </button>
          {ndi && (
            <button
              type="button"
              role="switch"
              aria-checked={ndiOn}
              data-testid="ndi-studio-network"
              onClick={() => ndi.set(!ndiOn)}
              title={t('ndiStudio.studio.ndiHint')}
              className={cn('inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors',
                ndiOn ? 'border-blue-400/50 bg-blue-500/15 text-blue-100' : 'border-white/10 text-white/50 hover:bg-white/5 hover:text-white')}
            >
              <Network className="w-3.5 h-3.5" aria-hidden="true" />
              {t('ndiStudio.studio.ndi')}
              <span className={cn('h-1.5 w-1.5 rounded-full', ndiOn ? 'bg-blue-400' : 'bg-white/25')} aria-hidden="true" />
            </button>
          )}
          {isOpen && (ndiOn || !status?.active) && (
            <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-white/55">
              {status?.active && status.sourceName ? (
                <>
                  <span className="font-mono text-white/75">{status.sourceName}</span>
                  <span>· {t('ndiStudio.outputs.receivers', { n: status.connections })}</span>
                  {status.onProgram && <Badge tone="live">{t('broadcast.onProgram')}</Badge>}
                  {!status.onProgram && status.onPreview && <Badge tone="ok">{t('broadcast.onPreview')}</Badge>}
                </>
              ) : t('broadcast.starting')}
            </div>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            {scenes}
            <Segmented
              label={t('ndiStudio.studio.background')}
              value={scene.background.kind}
              onChange={(kind) => setBackground(kind === 'transparent' ? { kind } : { kind, color: lastColor.current })}
              options={[
                { value: 'transparent', label: t('ndiStudio.studio.transparent'), title: t('ndiStudio.studio.transparentHint') },
                { value: 'color', label: t('ndiStudio.studio.color'), icon: <Palette className="w-3 h-3" aria-hidden="true" /> },
              ]}
            />
            {scene.background.kind === 'color' && (
              <input type="color" value={scene.background.color} onChange={(e) => setBackground({ kind: 'color', color: e.target.value })} className="h-7 w-8 rounded border border-white/15 bg-transparent" aria-label={t('ndiStudio.studio.color')} />
            )}
          </div>
        </div>
        <Monitor live={isOpen} cameras={devices.cameras} onNotice={onNotice} />
        <SceneBar />
      </div>

      <aside className="order-3 lg:col-span-2 xl:col-span-1 min-w-0 space-y-2" aria-label={t('ndiStudio.inspector.title')}>
        <LayerList cameras={devices.cameras} />
        <Segmented
          value={tab}
          onChange={setTab}
          label={t('ndiStudio.inspector.title')}
          options={[
            { value: 'layer', label: t('ndiStudio.inspector.layerTab'), icon: <Layers className="w-3.5 h-3.5" aria-hidden="true" /> },
            { value: 'audio', label: t('ndiStudio.inspector.audioTab'), icon: <Volume2 className="w-3.5 h-3.5" aria-hidden="true" /> },
          ]}
        />
        {tab === 'layer' && (selected
          ? <LayerInspector layer={selected} cameras={devices.cameras} sources={receive.sources} />
          : <Panel><p className="py-5 text-center text-[12px] text-white/55">{t('ndiStudio.inspector.empty')}</p></Panel>)}
        {tab === 'audio' && <AudioPanel scene={scene} microphones={devices.microphones} receive={receive} status={status} active={tab === 'audio'} />}
      </aside>
    </div>
  );
}
