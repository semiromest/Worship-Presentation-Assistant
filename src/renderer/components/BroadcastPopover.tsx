import ControlTooltip from './ControlTooltip';
import { playSfx } from '../sfx';
import { useEffect, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { ArrowRight, Cast, Captions, Clapperboard, Network, Type, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../state/useStore';
import { useShallow } from 'zustand/shallow';
import {
  IDLE_NDI_STATUS, NDI_CAPTIONS_OUTPUT_ID, NDI_LYRICS_OUTPUT_ID, NDI_PROGRAM_OUTPUT_ID, NDI_STUDIO_OUTPUT_ID,
  VIRTUAL_OUTPUT_IDS, type NdiStatus, type NdiStatusMap,
} from '../../shared/virtualOutputs';
import { LiveStreamSection } from './LiveStream';
import { useLiveStream } from '../hooks/useLiveStream';
import { useBroadcastView, type BroadcastView } from '../ndi/broadcastView';
import { useStudioNdiNetwork } from '../ndi/ndiHooks';
import { cn } from '../utils';

interface BroadcastPopoverProps {
  openOutput: (displayId: string) => Promise<void>;
  closeOutput: (displayId: string) => Promise<void>;
}

/** Null on platforms without NDI (web build): the toolbar then hides the entry. */
function useNdiStatus(): NdiStatusMap | null {
  const supported = typeof window.electronAPI?.getNdiStatus === 'function';
  const [status, setStatus] = useState<NdiStatusMap | null>(supported ? {} : null);
  useEffect(() => {
    if (!supported) return;
    let alive = true;
    void window.electronAPI?.getNdiStatus?.().then((value) => { if (alive && value) setStatus(value); }).catch(() => {});
    const off = window.electronAPI?.onNdiStatus?.((value) => setStatus(value));
    return () => { alive = false; off?.(); };
  }, [supported]);
  return status;
}

const OUTPUTS = [
  { id: NDI_PROGRAM_OUTPUT_ID, icon: Network, titleKey: 'broadcast.ndiProgram', testId: 'ndi-program-toggle' },
  { id: NDI_LYRICS_OUTPUT_ID, icon: Type, titleKey: 'broadcast.ndiLyrics', testId: 'ndi-lyrics-toggle' },
  { id: NDI_CAPTIONS_OUTPUT_ID, icon: Captions, titleKey: 'broadcast.ndiCaptions', testId: 'ndi-captions-toggle' },
  { id: NDI_STUDIO_OUTPUT_ID, icon: Clapperboard, titleKey: 'broadcast.ndiStudio', testId: 'ndi-studio-toggle-popover' },
] as const;

/** One NDI output as a single row with a switch. */
function NdiOutputRow({ output, status, isOpen, onToggle }: {
  output: (typeof OUTPUTS)[number];
  status: NdiStatus;
  isOpen: boolean;
  onToggle: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const Icon = output.icon;
  const toggle = async () => { setBusy(true); try { await onToggle(); } finally { setBusy(false); } };
  const error = status.error ? (status.available ? status.error : t('broadcast.unavailable', { error: status.error })) : '';
  return (
    <div className="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-white/[0.04]" title={[status.sourceName, error].filter(Boolean).join('\n') || undefined}>
      <Icon className={cn('w-3.5 h-3.5 shrink-0', isOpen ? 'text-white/80' : 'text-white/40')} aria-hidden="true" />
      <span className={cn('min-w-0 flex-1 truncate text-xs', isOpen ? 'text-white' : 'text-white/70', error && 'text-red-300')}>{t(output.titleKey)}</span>
      {isOpen && status.onProgram && <span className="rounded bg-red-600/30 px-1 text-[10px] font-bold text-red-200">{t('broadcast.onProgram')}</span>}
      {isOpen && status.active && (
        <span className="inline-flex items-center gap-0.5 text-[10px] tabular-nums text-white/45" aria-label={`${t('broadcast.receivers')}: ${status.connections}`}>
          <Users className="w-3 h-3" aria-hidden="true" />{status.connections}
        </span>
      )}
      <button
        type="button"
        role="switch"
        aria-checked={isOpen}
        aria-label={t(output.titleKey)}
        data-testid={output.testId}
        disabled={busy || (!status.available && !isOpen)}
        onClick={() => void toggle()}
        className={cn('relative h-[18px] w-8 shrink-0 rounded-full transition-colors disabled:opacity-40', isOpen ? 'bg-emerald-500' : 'bg-white/15')}
      >
        <span className={cn('absolute left-0.5 top-0.5 h-[14px] w-[14px] rounded-full bg-white shadow transition-transform', isOpen && 'translate-x-[14px]')} />
      </button>
    </div>
  );
}

/** Toolbar entry with the quick broadcast controls; everything else lives on the Broadcast page. Desktop only. */
export default function BroadcastPopover({ openOutput, closeOutput }: BroadcastPopoverProps) {
  const { t } = useTranslation();
  const statuses = useNdiStatus();
  const open = useStore(useShallow((s) => Object.fromEntries(VIRTUAL_OUTPUT_IDS.map((id) => [id, !!s.outputAssignments[id]?.isOpen])) as Record<string, boolean>));
  const studioNdi = useStudioNdiNetwork();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const live = useLiveStream();
  if (!statuses) return null;

  const statusOf = (id: string) => statuses[id] ?? IDLE_NDI_STATUS;
  const anyOpen = VIRTUAL_OUTPUT_IDS.some((id) => open[id]);
  const onAir = VIRTUAL_OUTPUT_IDS.some((id) => open[id] && statusOf(id).onProgram);
  const allActive = VIRTUAL_OUTPUT_IDS.every((id) => !open[id] || statusOf(id).active);
  const streaming = live.status.active || live.status.starting;
  const dot = onAir || streaming ? 'bg-red-500' : anyOpen && allActive ? 'bg-emerald-400' : anyOpen ? 'bg-amber-400' : null;
  const openPage = (view: BroadcastView) => {
    setPopoverOpen(false);
    useBroadcastView.getState().setView(view);
    useStore.getState().setActiveTab('ndi');
  };

  return (
    <Popover.Root open={popoverOpen} onOpenChange={(next) => { if (next !== popoverOpen) playSfx(next ? 'open' : 'close'); setPopoverOpen(next); }}>
      <ControlTooltip suppress={popoverOpen}><Popover.Trigger
        title={t('broadcast.title')}
        aria-label={t('broadcast.title')}
        data-testid="broadcast-popover-trigger"
        className="relative flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-md bg-white/5 hover:bg-white/10 border border-white/10 text-white/60 hover:text-white transition-colors focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none active:scale-[0.96]"
      >
        <Cast className="w-4 h-4" aria-hidden="true" />
        <span className="hidden xl:inline text-xs font-semibold">{t('broadcast.short')}</span>
        {dot && <span aria-hidden="true" className={`absolute top-1 right-1 w-2 h-2 rounded-full ${dot}`} />}
      </Popover.Trigger></ControlTooltip>

      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={8} className="z-[80]">
          <Popover.Popup
            aria-label={t('broadcast.title')}
            className="base-popover-popup w-[300px] max-w-[calc(100vw-24px)] rounded-xl border border-white/10 bg-surface-overlay shadow-2xl p-2.5 space-y-2.5 origin-[var(--transform-origin)] max-h-[80vh] overflow-y-auto"
          >
            <LiveStreamSection
              live={live}
              openOutput={openOutput}
              isOutputOpen={(id) => !!open[id]}
              onOpenSettings={() => openPage('live')}
            />
            <section aria-label={t('broadcast.ndiOutputs')}>
              <p className="px-1.5 pb-1 text-[10px] font-bold uppercase tracking-wide text-white/55">{t('broadcast.ndiOutputs')}</p>
              {OUTPUTS.filter((output) => output.id !== NDI_STUDIO_OUTPUT_ID || studioNdi?.on || open[output.id]).map((output) => (
                <NdiOutputRow
                  key={output.id}
                  output={output}
                  status={statusOf(output.id)}
                  isOpen={open[output.id]}
                  onToggle={() => (open[output.id] ? closeOutput(output.id) : openOutput(output.id))}
                />
              ))}
            </section>
            <button
              type="button"
              data-testid="open-ndi-studio"
              onClick={() => openPage('studio')}
              className="flex w-full items-center justify-between gap-2 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs font-semibold text-white/80 hover:bg-white/10 hover:text-white"
            >
              {t('broadcast.openStudio')}
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
