import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Popover } from '@base-ui/react/popover';
import { Camera, ChevronDown, Eraser, Layers, LayoutTemplate, Network, PictureInPicture2, Save, Sparkles, Trash2, type LucideIcon } from 'lucide-react';
import { NDI_SCENARIOS, type NdiScenario, type NdiScenarioId } from '../../shared/ndiStudio';
import { MAX_SAVED_SCENES, useSavedScenes } from './savedScenes';
import { useStudioStore } from './studioStore';
import { playSfx } from '../sfx';
import { cn } from '../utils';

const ICONS: Partial<Record<NdiScenarioId, LucideIcon>> = {
  cameraLyrics: Camera,
  presentationPip: PictureInPicture2,
  ndiRelay: Network,
  overlayPack: Layers,
  greenScreen: Sparkles,
};

/** Ready-made scenes only: the plain outputs (program, lyrics, captions) are switched in the header. */
const SCENE_SCENARIOS = NDI_SCENARIOS.filter((s) => !!s.scene);

const row = 'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-white/85 hover:bg-white/10 disabled:opacity-35 disabled:hover:bg-transparent';

export default function ScenesMenu({ onApply, missing }: {
  onApply: (scenario: NdiScenario) => Promise<void>;
  /** Why a setup cannot run yet, per need. */
  missing: { camera: boolean; ndi: boolean };
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const saved = useSavedScenes((s) => s.list);
  const { save: saveScene, remove, take } = useSavedScenes.getState();
  const [name, setName] = useState('');
  const scene = useStudioStore((s) => s.scene);
  const setScene = useStudioStore((s) => s.setScene);

  const save = () => {
    saveScene(name.trim() || t('ndiStudio.scenes.untitled', { n: saved.length + 1 }), scene);
    setName('');
    playSfx('forward');
  };
  const apply = async (scenario: NdiScenario) => { setOpen(false); await onApply(scenario); };

  return (
    <Popover.Root open={open} onOpenChange={(next) => { if (next !== open) playSfx(next ? 'open' : 'close'); setOpen(next); }}>
      <Popover.Trigger
        data-testid="ndi-scenes-trigger"
        className={cn('inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors',
          open ? 'border-blue-500/50 bg-blue-500/15 text-white' : 'border-white/10 bg-white/5 text-white/75 hover:bg-white/10 hover:text-white')}
      >
        <LayoutTemplate className="w-3.5 h-3.5" aria-hidden="true" />
        {t('ndiStudio.scenes.title')}
        <ChevronDown className="w-3 h-3 opacity-60" aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={6} className="z-[80]">
          <Popover.Popup
            aria-label={t('ndiStudio.scenes.title')}
            className="base-popover-popup w-[280px] max-w-[calc(100vw-24px)] rounded-xl border border-white/10 bg-surface-overlay p-1.5 shadow-2xl origin-[var(--transform-origin)]"
          >
            <p className="px-2 pb-1 pt-1 text-[10px] font-bold uppercase tracking-wide text-white/55">{t('ndiStudio.scenes.ready')}</p>
            {SCENE_SCENARIOS.map((scenario) => {
              const Icon = ICONS[scenario.id] ?? LayoutTemplate;
              const blocked = scenario.needs.find((need) => need !== 'stt' && missing[need]);
              return (
                <button key={scenario.id} type="button" className={row} disabled={!!blocked} data-testid={`ndi-scenario-${scenario.id}`}
                  title={blocked ? t(`ndiStudio.scenarios.needs_${blocked}`) : t(`ndiStudio.scenarios.${scenario.id}.desc`)}
                  onClick={() => void apply(scenario)}>
                  <Icon className="w-3.5 h-3.5 shrink-0 text-blue-300" aria-hidden="true" />
                  <span className="truncate">{t(`ndiStudio.scenarios.${scenario.id}.title`)}</span>
                </button>
              );
            })}

            <div className="my-1.5 h-px bg-white/[0.08]" />
            <p className="px-2 pb-1 text-[10px] font-bold uppercase tracking-wide text-white/55">{t('ndiStudio.scenes.mine')}</p>
            {saved.map((item) => (
              <div key={item.id} className="group flex items-center rounded-md hover:bg-white/10">
                <button type="button" className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-[12px] text-white/85"
                  onClick={() => { take(item.id); setOpen(false); playSfx('forward'); }}>
                  <Layers className="w-3.5 h-3.5 shrink-0 text-white/45" aria-hidden="true" />
                  <span className="truncate">{item.name}</span>
                  <span className="ml-auto text-[10px] tabular-nums text-white/55">{item.scene.layers.length}</span>
                </button>
                <button type="button" className="mr-1 rounded p-1 text-white/40 opacity-0 hover:text-red-300 group-hover:opacity-100 focus-visible:opacity-100"
                  aria-label={t('ndiStudio.scenes.delete', { name: item.name })} title={t('ndiStudio.scenes.delete', { name: item.name })}
                  onClick={() => remove(item.id)}>
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
            <form className="flex gap-1 px-1 pt-1" onSubmit={(e) => { e.preventDefault(); save(); }}>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60}
                placeholder={t('ndiStudio.scenes.namePlaceholder')} aria-label={t('ndiStudio.scenes.namePlaceholder')}
                className="h-7 min-w-0 flex-1 rounded-md border border-white/10 bg-black/30 px-2 text-[11px] text-white/90 outline-none focus:border-blue-500/70" />
              <button type="submit" disabled={scene.layers.length === 0 || (saved.length >= MAX_SAVED_SCENES && !saved.some((s) => s.name.toLowerCase() === name.trim().toLowerCase()))} title={t('ndiStudio.scenes.save')} aria-label={t('ndiStudio.scenes.save')}
                className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-blue-600/80 text-white hover:bg-blue-500 disabled:opacity-30">
                <Save className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </form>

            <div className="my-1.5 h-px bg-white/[0.08]" />
            <button type="button" className={cn(row, 'text-white/60')} disabled={scene.layers.length === 0}
              onClick={() => { setScene({ ...scene, layers: [] }); setOpen(false); playSfx('close'); }}>
              <Eraser className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              {t('ndiStudio.scenes.clear')}
            </button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
