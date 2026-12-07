import { useTranslation } from 'react-i18next';
import { Plus, Scissors, Blend, X } from 'lucide-react';
import { useStudioStore } from './studioStore';
import { DEFAULT_FADE_MS, MAX_SAVED_SCENES, useSavedScenes } from './savedScenes';
import { Segmented } from './controls';
import { playSfx } from '../sfx';
import { cn } from '../utils';

/**
 * One-click scene switching under the monitor (vMix/OBS-style): saved scenes as buttons, taken with a
 * cut or a fade. The full list, ready-made scenes and naming live in the Scenes menu.
 */
export default function SceneBar() {
  const { t } = useTranslation();
  const list = useSavedScenes((s) => s.list);
  const fadeMs = useSavedScenes((s) => s.fadeMs);
  const takenId = useSavedScenes((s) => s.takenId);
  const { save, take, setFade, remove } = useSavedScenes.getState();
  const scene = useStudioStore((s) => s.scene);

  const saveCurrent = () => {
    // The first free "Scene N", so a new button never replaces one with the same name.
    const taken = new Set(list.map((s) => s.name.toLowerCase()));
    let n = 1;
    while (taken.has(t('ndiStudio.scenes.untitled', { n }).toLowerCase())) n++;
    save(t('ndiStudio.scenes.untitled', { n }), scene);
    playSfx('forward');
  };

  return (
    <div className="flex min-w-0 items-center gap-1.5" data-testid="ndi-scene-bar">
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {list.map((item, index) => (
          <div
            key={item.id}
            className={cn('group inline-flex h-7 max-w-[180px] shrink-0 items-center rounded-md border text-[11px] font-semibold transition-colors',
              takenId === item.id ? 'border-red-500/60 bg-red-600/20 text-white' : 'border-white/10 bg-white/[0.04] text-white/70 hover:bg-white/10 hover:text-white')}
          >
            <button
              type="button"
              onClick={() => { take(item.id); playSfx('forward'); }}
              data-testid={`ndi-take-${index + 1}`}
              title={t('ndiStudio.sceneBar.take', { name: item.name })}
              className="inline-flex h-full min-w-0 items-center gap-1.5 pl-2 pr-0.5"
            >
              <span className="tabular-nums text-white/55">{index + 1}</span>
              <span className="truncate">{item.name}</span>
            </button>
            {/* Shown on hover only, so it is not hit while switching scenes. */}
            <button
              type="button"
              onClick={() => { remove(item.id); playSfx('close'); }}
              data-testid={`ndi-scene-delete-${index + 1}`}
              aria-label={t('ndiStudio.scenes.delete', { name: item.name })}
              title={t('ndiStudio.scenes.delete', { name: item.name })}
              className="mr-0.5 grid h-5 w-5 shrink-0 place-items-center rounded text-white/45 opacity-0 transition-opacity hover:bg-white/10 hover:text-red-300 group-hover:opacity-100 focus-visible:opacity-100"
            >
              <X className="w-3 h-3" aria-hidden="true" />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={saveCurrent}
          disabled={scene.layers.length === 0 || list.length >= MAX_SAVED_SCENES}
          data-testid="ndi-scene-save"
          title={t('ndiStudio.sceneBar.saveHint')}
          aria-label={t('ndiStudio.sceneBar.save')}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-dashed border-white/15 px-2 text-[11px] text-white/55 hover:bg-white/5 hover:text-white disabled:opacity-30"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          {list.length === 0 && t('ndiStudio.sceneBar.save')}
        </button>
      </div>
      {list.length > 0 && (
        <Segmented
          label={t('ndiStudio.sceneBar.transition')}
          value={fadeMs > 0 ? 'fade' : 'cut'}
          onChange={(mode) => setFade(mode === 'fade' ? DEFAULT_FADE_MS : 0)}
          options={[
            { value: 'cut', label: t('ndiStudio.sceneBar.cut'), icon: <Scissors className="w-3 h-3" aria-hidden="true" />, title: t('ndiStudio.sceneBar.cutHint') },
            { value: 'fade', label: t('ndiStudio.sceneBar.fade'), icon: <Blend className="w-3 h-3" aria-hidden="true" />, title: t('ndiStudio.sceneBar.fadeHint') },
          ]}
        />
      )}
    </div>
  );
}
