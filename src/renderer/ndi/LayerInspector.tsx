import { useTranslation } from 'react-i18next';
import { AlignCenter, AlignLeft, AlignRight, Crop, FlipHorizontal, ImageUp, LayoutGrid, SlidersHorizontal, Sparkles, Type } from 'lucide-react';
import {
  DEFAULT_CHROMA, DEFAULT_STUDIO_TEXT, NO_CROP, STUDIO_LAYOUTS, STUDIO_TEXT_STYLES, encodedSourceKey, studioImageName, studioImageSrc, studioVideoSrc,
  type NdiSourceInfo, type StudioLayer, type StudioLayoutId, type StudioText,
} from '../../shared/ndiStudio';
import { useStudioStore } from './studioStore';
import { Panel, SelectRow, SliderRow, Segmented, Toggle } from './controls';
import { LAYER_ICONS, isOwnStudioSource, layerName, splitNdiName } from './layerMeta';
import { cn } from '../utils';
import { CAPTURE_FORMATS, captureKind, formatLabel } from '../../shared/captureDevices';

const pct = (v: number) => `${Math.round(v * 100)}%`;
const times = (v: number) => `${v.toFixed(2)}×`;

const LAYOUT_ORDER: StudioLayoutId[] = ['full', 'pipTopLeft', 'pipTopRight', 'pipBottomLeft', 'pipBottomRight', 'leftHalf', 'rightHalf', 'sideBySideLeft', 'sideBySideRight', 'upperThird', 'lowerThird'];

function LayoutIcon({ id }: { id: StudioLayoutId }) {
  const r = STUDIO_LAYOUTS[id];
  return (
    <svg viewBox="0 0 32 18" className="w-full h-auto" aria-hidden="true">
      <rect x="0.5" y="0.5" width="31" height="17" rx="2" className="fill-black/30 stroke-white/25" />
      <rect x={1 + r.x * 30} y={1 + r.y * 16} width={Math.max(1, r.w * 30)} height={Math.max(1, r.h * 16)} rx="1" className="fill-blue-400/80" />
    </svg>
  );
}

function NumberField({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <label className="flex items-center gap-1.5 rounded-md border border-white/10 bg-black/30 px-2 h-7 focus-within:border-blue-500/70">
      <span className="text-[10px] font-bold text-white/55 w-3">{label}</span>
      <input
        type="number"
        step={1}
        value={Math.round(value * 1000) / 10}
        onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) onChange(n / 100); }}
        className="w-full min-w-0 bg-transparent text-[12px] text-white/90 tabular-nums outline-none"
      />
      <span className="text-[10px] text-white/55">%</span>
    </label>
  );
}

export default function LayerInspector({ layer, cameras, sources }: { layer: StudioLayer; cameras: MediaDeviceInfo[]; sources: NdiSourceInfo[] }) {
  const { t } = useTranslation();
  const update = useStudioStore((s) => s.updateLayer);
  const set = (patch: Partial<StudioLayer>) => update(layer.id, patch);
  const Icon = LAYER_ICONS[layer.kind];
  const media = layer.kind === 'camera' || layer.kind === 'ndi' || layer.kind === 'phone' || layer.kind === 'screen';
  const formatValue = layer.format ? formatLabel(layer.format) : '';
  const cameraLabel = layer.dshow ?? cameras.find((d) => d.deviceId === layer.deviceId)?.label ?? '';
  const image = layer.kind === 'image' || layer.kind === 'video';
  const changeFile = async () => {
    const video = layer.kind === 'video';
    const file = await window.electronAPI?.selectMediaFile?.(video ? 'video' : 'image');
    const src = file ? (video ? studioVideoSrc(file) : studioImageSrc(file)) : '';
    if (src) set({ src });
  };
  const text = layer.text ?? DEFAULT_STUDIO_TEXT;
  const setText = (patch: Partial<StudioText>) => set({ text: { ...text, ...patch } });
  const field = 'w-full h-8 rounded-md border border-white/10 bg-black/30 px-2 text-[12px] text-white/90 outline-none focus:border-blue-500/70';
  const choices = sources.filter((s) => !isOwnStudioSource(s.name));
  if (layer.kind === 'ndi' && layer.source && !choices.some((s) => s.name === layer.source!.name)) choices.unshift(layer.source);

  return (
    <div className="space-y-3">
      {layer.kind === 'text' && (
        <Panel title={t('ndiStudio.text.title')} icon={<Type className="w-4 h-4" />}>
          <div className="space-y-1.5">
            <input value={text.title} onChange={(e) => setText({ title: e.target.value })} placeholder={t('ndiStudio.text.titlePlaceholder')} aria-label={t('ndiStudio.text.titlePlaceholder')} className={field} data-testid="ndi-text-title" autoFocus={!text.title && !text.subtitle} />
            <input value={text.subtitle} onChange={(e) => setText({ subtitle: e.target.value })} placeholder={t('ndiStudio.text.subtitlePlaceholder')} aria-label={t('ndiStudio.text.subtitlePlaceholder')} className={field} />
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <Segmented
                label={t('ndiStudio.text.style')}
                value={text.style}
                onChange={(style) => setText({ style })}
                options={STUDIO_TEXT_STYLES.map((value) => ({ value, label: t(`ndiStudio.text.styles.${value}`) }))}
              />
              <Segmented
                label={t('ndiStudio.text.align')}
                value={text.align}
                onChange={(align) => setText({ align })}
                options={[
                  { value: 'left', label: '', title: t('ndiStudio.text.alignLeft'), icon: <AlignLeft className="w-3 h-3" aria-hidden="true" /> },
                  { value: 'center', label: '', title: t('ndiStudio.text.alignCenter'), icon: <AlignCenter className="w-3 h-3" aria-hidden="true" /> },
                  { value: 'right', label: '', title: t('ndiStudio.text.alignRight'), icon: <AlignRight className="w-3 h-3" aria-hidden="true" /> },
                ]}
              />
            </div>
            {text.style === 'band' && (
              <div className="flex items-center gap-1.5 pt-0.5">
                <input type="color" value={text.accent} onChange={(e) => setText({ accent: e.target.value })} className="h-6 w-8 rounded border border-white/15 bg-transparent" aria-label={t('ndiStudio.text.accent')} title={t('ndiStudio.text.accent')} />
                {['#3b82f6', '#ef4444', '#f59e0b', '#10b981', '#a855f7', '#ffffff'].map((accent) => (
                  <button key={accent} type="button" onClick={() => setText({ accent })} aria-label={accent} title={accent}
                    className={cn('h-5 w-5 rounded-full border', text.accent === accent ? 'border-white' : 'border-white/20')} style={{ background: accent }} />
                ))}
              </div>
            )}
          </div>
        </Panel>
      )}

      <Panel title={layerName(layer, t, cameras)} icon={<Icon className="w-4 h-4" />}>
        <label className="block py-1">
          <span className="block text-[11px] text-white/60 mb-1">{t('ndiStudio.inspector.label')}</span>
          <input
            value={layer.label}
            placeholder={layerName({ ...layer, label: '' }, t, cameras)}
            onChange={(e) => set({ label: e.target.value })}
            className="w-full h-8 rounded-md border border-white/10 bg-black/30 px-2 text-[12px] text-white/90 outline-none focus:border-blue-500/70"
          />
        </label>
        {layer.kind === 'camera' && !layer.dshow && (
          <SelectRow label={t('ndiStudio.inspector.camera')} value={layer.deviceId ?? ''} onChange={(deviceId) => set({ deviceId })}>
            <option value="">{t('ndiStudio.inspector.defaultCamera')}</option>
            {cameras.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `${t('ndiStudio.kind.camera')} ${i + 1}`}</option>)}
          </SelectRow>
        )}
        {layer.kind === 'camera' && (
          <SelectRow
            label={t('ndiStudio.capture.format')}
            value={formatValue}
            onChange={(value) => set({ format: CAPTURE_FORMATS.find((f) => formatLabel(f) === value) })}
          >
            <option value="">{t('ndiStudio.capture.formatAuto')}</option>
            {CAPTURE_FORMATS.map((f) => <option key={formatLabel(f)} value={formatLabel(f)}>{formatLabel(f)}</option>)}
          </SelectRow>
        )}
        {layer.kind === 'camera' && (captureKind(cameraLabel) || layer.dshow) && (
          <p className="pb-1 text-[10px] leading-snug text-white/45">{t('ndiStudio.capture.formatHint')}</p>
        )}
        {layer.kind === 'ndi' && (
          <SelectRow
            label={t('ndiStudio.inspector.ndiSource')}
            value={layer.source?.name ?? ''}
            onChange={(name) => set({ source: choices.find((s) => s.name === name) ?? (name ? { name } : undefined) })}
          >
            <option value="">{t('ndiStudio.inspector.chooseSource')}</option>
            {choices.map((s) => {
              const parts = splitNdiName(s.name);
              return <option key={s.name} value={s.name}>{parts.name}{parts.machine ? ` — ${parts.machine}` : ''}</option>;
            })}
          </SelectRow>
        )}
        {image && (
          <button type="button" onClick={() => void changeFile()} title={studioImageName(layer.src)}
            className="my-1 flex w-full items-center gap-2 rounded-md border border-white/10 bg-black/30 px-2 h-8 text-left text-[12px] text-white/80 hover:bg-white/10">
            <ImageUp className="w-3.5 h-3.5 shrink-0 text-white/50" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{studioImageName(layer.src) || t(layer.kind === 'video' ? 'ndiStudio.inspector.chooseVideo' : 'ndiStudio.inspector.chooseImage')}</span>
            <span className="shrink-0 text-[11px] text-blue-300">{t('ndiStudio.inspector.changeImage')}</span>
          </button>
        )}
        {layer.kind === 'color' && (
          <label className="flex items-center gap-2 py-1.5">
            <input type="color" value={layer.color ?? '#000000'} onChange={(e) => set({ color: e.target.value })} className="h-7 w-10 rounded border border-white/15 bg-transparent" />
            <span className="text-[11px] text-white/60">{t('ndiStudio.inspector.fillColor')}</span>
          </label>
        )}
        <SliderRow label={t('ndiStudio.inspector.opacity')} value={layer.opacity} min={0} max={1} onChange={(opacity) => set({ opacity })} format={pct} resetTo={layer.kind === 'color' ? undefined : 1} />
      </Panel>

      <Panel title={t('ndiStudio.inspector.placement')} icon={<LayoutGrid className="w-4 h-4" />}>
        <div className="grid grid-cols-6 gap-1 mb-2">
          {LAYOUT_ORDER.map((id) => {
            const r = STUDIO_LAYOUTS[id];
            const active = Math.abs(r.x - layer.rect.x) < 0.005 && Math.abs(r.y - layer.rect.y) < 0.005 && Math.abs(r.w - layer.rect.w) < 0.005 && Math.abs(r.h - layer.rect.h) < 0.005;
            return (
              <button
                key={id}
                type="button"
                title={t(`ndiStudio.layouts.${id}`)}
                aria-label={t(`ndiStudio.layouts.${id}`)}
                aria-pressed={active}
                onClick={() => set({ rect: { ...r } })}
                className={cn('rounded-md p-1 border transition-colors', active ? 'border-blue-500 bg-blue-500/15' : 'border-white/10 hover:border-white/25 hover:bg-white/5')}
              >
                <LayoutIcon id={id} />
              </button>
            );
          })}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <NumberField label="X" value={layer.rect.x} onChange={(x) => set({ rect: { ...layer.rect, x } })} />
          <NumberField label="Y" value={layer.rect.y} onChange={(y) => set({ rect: { ...layer.rect, y } })} />
          <NumberField label="W" value={layer.rect.w} onChange={(w) => set({ rect: { ...layer.rect, w } })} />
          <NumberField label="H" value={layer.rect.h} onChange={(h) => set({ rect: { ...layer.rect, h } })} />
        </div>
        {layer.kind !== 'color' && layer.kind !== 'text' && (
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-[11px] text-white/60">{t('ndiStudio.inspector.fit')}</span>
            <Segmented
              label={t('ndiStudio.inspector.fit')}
              value={layer.fit}
              onChange={(fit) => set({ fit })}
              options={[
                { value: 'cover', label: t('ndiStudio.fit.cover') },
                { value: 'contain', label: t('ndiStudio.fit.contain') },
                { value: 'stretch', label: t('ndiStudio.fit.stretch') },
              ]}
            />
          </div>
        )}
        {encodedSourceKey(layer) && (
          <Toggle checked={!!layer.fitBox} onChange={(fitBox) => set({ fitBox })} label={t('ndiStudio.inspector.fitBox')} />
        )}
        <SliderRow label={t('ndiStudio.inspector.radius')} value={layer.radius} min={0} max={120} step={1} onChange={(radius) => set({ radius })} format={(v) => `${Math.round(v)} px`} resetTo={0} />
      </Panel>

      {(media || image) && (
        <Panel title={t('ndiStudio.inspector.image')} icon={<SlidersHorizontal className="w-4 h-4" />}>
          <Toggle checked={layer.mirror} onChange={(mirror) => set({ mirror })} label={<span className="inline-flex items-center gap-1.5"><FlipHorizontal className="w-3.5 h-3.5" aria-hidden="true" />{t('ndiStudio.inspector.mirror')}</span>} />
          <SliderRow label={t('ndiStudio.inspector.brightness')} value={layer.brightness} min={0} max={2} onChange={(brightness) => set({ brightness })} format={times} resetTo={1} />
          <SliderRow label={t('ndiStudio.inspector.contrast')} value={layer.contrast} min={0} max={2} onChange={(contrast) => set({ contrast })} format={times} resetTo={1} />
          <SliderRow label={t('ndiStudio.inspector.saturation')} value={layer.saturation} min={0} max={2} onChange={(saturation) => set({ saturation })} format={times} resetTo={1} />
          {media && (
            <>
              <div className="mt-2 flex items-center gap-1.5 text-[11px] font-semibold text-white/70"><Crop className="w-3.5 h-3.5" aria-hidden="true" />{t('ndiStudio.inspector.crop')}</div>
              <div className="grid grid-cols-2 gap-x-3">
                {(['left', 'right', 'top', 'bottom'] as const).map((side) => (
                  <SliderRow key={side} label={t(`ndiStudio.inspector.crop_${side}`)} value={layer.crop[side]} min={0} max={0.45} onChange={(v) => set({ crop: { ...layer.crop, [side]: v } })} format={pct} resetTo={NO_CROP[side]} />
                ))}
              </div>
            </>
          )}
        </Panel>
      )}

      {media && (
        <Panel title={t('ndiStudio.inspector.chroma')} icon={<Sparkles className="w-4 h-4" />}>
          <Toggle
            checked={layer.chroma.enabled}
            onChange={(enabled) => set({ chroma: { ...layer.chroma, enabled } })}
            label={t('ndiStudio.inspector.chromaEnable')}
            hint={t('ndiStudio.inspector.chromaHint')}
          />
          {layer.chroma.enabled && (
            <>
              <div className="flex items-center gap-2 py-1.5">
                <input type="color" value={layer.chroma.color} onChange={(e) => set({ chroma: { ...layer.chroma, color: e.target.value } })} className="h-7 w-10 rounded border border-white/15 bg-transparent" aria-label={t('ndiStudio.inspector.keyColor')} />
                <div className="flex gap-1">
                  {['#00ff00', '#0047bb', '#00b140'].map((color) => (
                    <button key={color} type="button" onClick={() => set({ chroma: { ...layer.chroma, color } })} className="h-6 w-6 rounded border border-white/20" style={{ background: color }} aria-label={color} title={color} />
                  ))}
                </div>
                <span className="text-[11px] text-white/50">{t('ndiStudio.inspector.keyColor')}</span>
              </div>
              <SliderRow label={t('ndiStudio.inspector.similarity')} value={layer.chroma.similarity} min={0} max={1} onChange={(similarity) => set({ chroma: { ...layer.chroma, similarity } })} format={pct} resetTo={DEFAULT_CHROMA.similarity} />
              <SliderRow label={t('ndiStudio.inspector.smoothness')} value={layer.chroma.smoothness} min={0} max={1} onChange={(smoothness) => set({ chroma: { ...layer.chroma, smoothness } })} format={pct} resetTo={DEFAULT_CHROMA.smoothness} />
              <SliderRow label={t('ndiStudio.inspector.spill')} value={layer.chroma.spill} min={0} max={1} onChange={(spill) => set({ chroma: { ...layer.chroma, spill } })} format={pct} resetTo={DEFAULT_CHROMA.spill} />
            </>
          )}
        </Panel>
      )}
    </div>
  );
}
