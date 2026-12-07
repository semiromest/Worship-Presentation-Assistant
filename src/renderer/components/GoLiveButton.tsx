/**
 * "Go Live" in the toolbar: one press opens the stream's picture output, starts the chosen platforms
 * and starts projection, as the plan (chosen once, beside the button) says. Shows each step as it
 * goes, with "Try again" for one that failed; while on air it becomes "End Stream".
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Popover } from '@base-ui/react/popover';
import { AlertTriangle, Check, ChevronDown, Film, Loader2, Radio, RotateCcw, Settings2, X } from 'lucide-react';
import { LIVE_SOURCES, type LiveDestination, type LiveSource } from '../../shared/liveStream';
import { endGoLive, goLiveIssues, loadGoLivePlan, runGoLive, saveGoLivePlan, type GoLiveIssue, type GoLivePlan, type GoLiveProgress, type GoLiveStep, type GoLiveStepState } from '../goLive';
import { Segmented, Toggle } from '../ndi/controls';
import { useBroadcastView } from '../ndi/broadcastView';
import { useStore } from '../state/useStore';
import { playSfx } from '../sfx';
import { cn } from '../utils';
import ControlTooltip from './ControlTooltip';
import { useLiveStream } from '../hooks/useLiveStream';

interface GoLiveButtonProps {
  openLive: () => Promise<void>;
  closeLive: () => Promise<void>;
  openOutput: (displayId: string) => Promise<void>;
}

type View = 'plan' | 'progress' | 'issues';

function StepIcon({ state }: { state?: GoLiveStepState | 'live' | 'waiting' }) {
  if (state === 'running' || state === 'waiting') return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-amber-300" aria-hidden="true" />;
  if (state === 'ok' || state === 'live') return <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />;
  if (state === 'failed') return <X className="h-3.5 w-3.5 shrink-0 text-red-400" aria-hidden="true" />;
  return <span className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
}

const destinationLabel = (d: Pick<LiveDestination, 'name' | 'platform'>, t: (key: string) => string) => d.name || t(`liveStream.platform.${d.platform}`);

export default function GoLiveButton({ openLive, closeLive, openOutput }: GoLiveButtonProps) {
  const { t } = useTranslation();
  const live = useLiveStream();
  const { settings, status } = live;
  const [plan, setPlanState] = useState<GoLivePlan>(() => loadGoLivePlan());
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>('plan');
  const [progress, setProgress] = useState<GoLiveProgress | null>(null);
  const [issues, setIssues] = useState<GoLiveIssue[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const probed = useRef(false);

  useEffect(() => {
    if (!confirmEnd) return;
    const id = setTimeout(() => setConfirmEnd(false), 4000);
    return () => clearTimeout(id);
  }, [confirmEnd]);

  if (!live.supported) return null;

  const onAir = status.active || status.starting;
  const enabled = settings?.destinations.filter((d) => d.enabled) ?? [];
  const setPlan = (patch: Partial<GoLivePlan>) => setPlanState((current) => {
    const next = { ...current, ...patch };
    saveGoLivePlan(next);
    return next;
  });
  const isOutputOpen = (id: string) => !!useStore.getState().outputAssignments[id]?.isOpen;
  const isProjectionOpen = () => useStore.getState().isProjectorWindowOpen;
  // Finding ffmpeg runs a short test encode: done once, when the operator reaches for the button.
  const probeOnce = () => { if (!probed.current && plan.stream) { probed.current = true; void live.probe(); } };

  const show = (next: View) => { setView(next); if (!open) playSfx('open'); setOpen(true); };

  const goLive = async () => {
    if (busy) return;
    const found = goLiveIssues(plan, { supported: live.supported, settings, ffmpegFound: live.info ? live.info.found : null });
    if (found.length) { setIssues(found); show('issues'); playSfx('error'); return; }
    setBusy(true);
    setProgress({});
    show('progress');
    try {
      const result = await runGoLive(plan, {
        source: settings?.source ?? LIVE_SOURCES[0],
        isOutputOpen, openOutput,
        startStream: async () => (await window.electronAPI?.liveStart?.()) ?? null,
        isProjectionOpen, openProjection: openLive,
      }, (step, state, error) => setProgress((current) => ({ ...current, [step]: error ? { state, error } : { state } })));
      playSfx(Object.values(result).some((s) => s?.state === 'failed') ? 'error' : 'success');
    } finally {
      setBusy(false);
    }
  };

  const endStream = async () => {
    if (!confirmEnd) { setConfirmEnd(true); return; }
    setConfirmEnd(false);
    setBusy(true);
    try {
      await endGoLive(plan, { stopStream: async () => window.electronAPI?.liveStop?.(), isProjectionOpen, closeProjection: closeLive });
      setProgress(null);
      playSfx('close');
    } finally { setBusy(false); }
  };

  const openStreamSettings = () => {
    setOpen(false);
    useBroadcastView.getState().setView('live');
    useStore.getState().setActiveTab('ndi');
  };

  const toggleDestination = async (d: LiveDestination) => {
    await window.electronAPI?.liveSaveDestination?.({ id: d.id, platform: d.platform, name: d.name, server: d.server, enabled: !d.enabled, vertical: d.vertical });
    await live.reload();
  };
  const setSource = async (source: LiveSource) => {
    const next = await window.electronAPI?.liveUpdateSettings?.({ source });
    if (next) live.setSettings(next);
  };

  const issueText = (issue: GoLiveIssue) => {
    if (issue.code === 'no-key') {
      const d = settings?.destinations.find((x) => x.id === issue.destinationId);
      return t('goLive.issues.no-key', { name: d ? destinationLabel(d, t) : '' });
    }
    return t(`goLive.issues.${issue.code}`);
  };

  const stepRow = (step: GoLiveStep, label: string, failedLabel: string) => {
    const s = progress?.[step];
    if (!s) return null;
    return (
      <li className="flex items-start gap-2 py-1">
        <StepIcon state={s.state} />
        <div className="min-w-0 flex-1">
          <p className={cn('text-xs', s.state === 'failed' ? 'text-red-200' : 'text-white/85')}>{s.state === 'failed' ? failedLabel : label}</p>
          {s.state === 'failed' && s.error && step === 'stream' && <p className="text-[11px] leading-snug text-white/55">{t(`liveStream.errors.${s.error}`, { defaultValue: s.error })}</p>}
        </div>
        {s.state === 'failed' && !busy && (
          <button type="button" onClick={() => void goLive()} className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-blue-200 hover:bg-white/10">
            <RotateCcw className="h-3 w-3" aria-hidden="true" />{t('goLive.retry')}
          </button>
        )}
      </li>
    );
  };

  // One row per platform once the stream is under way, from the stream's own status.
  const destinationRows = () => {
    if (!settings || progress?.stream?.state !== 'ok') return null;
    return settings.destinations.filter((d) => status.destinations[d.id]).map((d) => {
      const s = status.destinations[d.id];
      const icon = s.state === 'live' ? 'live' : s.state === 'error' ? 'failed' : 'waiting';
      return (
        <li key={d.id} className="flex items-start gap-2 py-1 pl-4">
          <StepIcon state={icon} />
          <div className="min-w-0 flex-1">
            <p className="text-xs text-white/85">
              <span className="truncate">{destinationLabel(d, t)}</span>
              <span className="ml-1.5 text-[10px] font-bold text-white/50">{t(`liveStream.state.${s.state === 'idle' ? 'connecting' : s.state}`)}</span>
            </p>
            {s.state === 'error' && s.error && <p className="text-[11px] leading-snug text-white/55">{t(`liveStream.errors.${s.error}`)}</p>}
          </div>
          {s.state === 'error' && (
            <button type="button" onClick={() => void window.electronAPI?.liveRetryDestination?.(d.id)} className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-blue-200 hover:bg-white/10">
              <RotateCcw className="h-3 w-3" aria-hidden="true" />{t('goLive.retry')}
            </button>
          )}
        </li>
      );
    });
  };

  const planEditor = (
    <div className="space-y-2.5">
      <div>
        <p className="text-xs font-semibold">{t('goLive.plan')}</p>
        <p className="text-[11px] leading-snug text-white/55">{t('goLive.planHint')}</p>
      </div>
      <Toggle checked={plan.stream} onChange={(stream) => setPlan({ stream })} label={t('goLive.startStream')} />
      {plan.stream && settings && (
        <div className="space-y-2 rounded-lg border border-white/10 bg-black/20 p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-white/55">{t('liveStream.source')}</span>
            <Segmented
              label={t('liveStream.source')}
              value={settings.source}
              onChange={(source) => { if (!onAir) void setSource(source); }}
              options={LIVE_SOURCES.map((value) => ({
                value,
                label: t(value === 'virtual:program' ? 'ndiStudio.outputs.program.title' : 'ndiStudio.views.studio'),
                title: t(value === 'virtual:program' ? 'liveStream.sourceProgram' : 'liveStream.sourceStudio'),
                icon: value === 'virtual:program' ? <Film className="h-3 w-3" aria-hidden="true" /> : <Radio className="h-3 w-3" aria-hidden="true" />,
              }))}
            />
          </div>
          <p className="text-[11px] text-white/55">{t('goLive.platforms')}</p>
          {settings.destinations.length === 0 ? (
            <p className="text-[11px] text-white/60">{t('goLive.noPlatforms')}</p>
          ) : (
            <ul className="space-y-1">
              {settings.destinations.map((d) => (
                <li key={d.id} className="flex items-center gap-2 text-[11px]">
                  <input type="checkbox" checked={d.enabled} disabled={onAir} onChange={() => void toggleDestination(d)} aria-label={destinationLabel(d, t)} className="accent-red-500" />
                  <span className={cn('min-w-0 flex-1 truncate', d.enabled ? 'text-white/85' : 'text-white/50')}>{destinationLabel(d, t)}</span>
                  {!d.hasKey && <span className="text-amber-300">{t('liveStream.noKeyShort')}</span>}
                </li>
              ))}
            </ul>
          )}
          <button type="button" onClick={openStreamSettings} className="inline-flex items-center gap-1 text-[11px] text-blue-200 hover:underline">
            <Settings2 className="h-3 w-3" aria-hidden="true" />{t('goLive.streamSettings')}
          </button>
        </div>
      )}
      <Toggle checked={plan.projection} onChange={(projection) => setPlan({ projection })} label={t('goLive.startProjection')} />
      <Toggle checked={plan.stopProjectionOnEnd} onChange={(stopProjectionOnEnd) => setPlan({ stopProjectionOnEnd })} label={t('goLive.stopProjection')} disabled={!plan.stream} />
    </div>
  );

  const sourceLabel = t(settings?.source === 'virtual:studio' ? 'goLive.steps.outputStudio' : 'goLive.steps.outputProgram');

  return (
    <Popover.Root open={open} onOpenChange={(next) => { if (next !== open) playSfx(next ? 'open' : 'close'); setOpen(next); if (next && !busy && !progress) setView('plan'); }}>
      <div ref={anchorRef} className="flex shrink-0 items-stretch" onPointerEnter={probeOnce} onFocus={probeOnce}>
        {onAir ? (
          <ControlTooltip description={t('goLive.endHint')}><button type="button" disabled={busy} onClick={() => void endStream()} data-testid="go-live-end"
            className="inline-flex items-center gap-1.5 rounded-l-md bg-red-600 px-3 py-1.5 text-sm font-bold text-white shadow-lg shadow-red-900/20 hover:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 disabled:opacity-60">
            <span className="h-2 w-2 rounded-sm bg-white" aria-hidden="true" />
            <span className="whitespace-nowrap">{confirmEnd ? t('goLive.confirmEnd') : t('goLive.end')}</span>
          </button></ControlTooltip>
        ) : (
          <ControlTooltip description={t('goLive.hint')}><button type="button" disabled={busy} onClick={() => void goLive()} data-testid="go-live"
            className="inline-flex items-center gap-1.5 rounded-l-md bg-red-600/85 px-3 py-1.5 text-sm font-bold text-white shadow-lg shadow-red-900/20 hover:bg-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 disabled:opacity-60">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Radio className="h-4 w-4" aria-hidden="true" />}
            <span className="whitespace-nowrap">{t('goLive.button')}</span>
          </button></ControlTooltip>
        )}
        <Popover.Trigger aria-label={t('goLive.plan')} title={t('goLive.plan')} data-testid="go-live-plan"
          className={cn('inline-flex items-center rounded-r-md border-l border-white/20 px-1.5 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400', onAir ? 'bg-red-600 hover:bg-red-700' : 'bg-red-600/85 hover:bg-red-600')}>
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </Popover.Trigger>
      </div>
      <Popover.Portal>
        <Popover.Positioner anchor={anchorRef} side="bottom" align="end" sideOffset={8} className="z-[80]">
          <Popover.Popup aria-label={t('goLive.plan')} data-testid="go-live-popup"
            className="base-popover-popup w-[300px] max-w-[calc(100vw-24px)] max-h-[80vh] overflow-y-auto rounded-xl border border-white/10 bg-surface-overlay p-3 shadow-2xl origin-[var(--transform-origin)]">
            {view === 'issues' && (
              <div className="space-y-2" role="alert">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-200"><AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />{t('goLive.issuesTitle')}</p>
                <ul className="list-disc space-y-1 pl-5 text-[11px] text-white/75">{issues.map((issue, i) => <li key={i}>{issueText(issue)}</li>)}</ul>
                <div className="flex flex-wrap gap-2 pt-1">
                  {issues.some((i) => i.code !== 'nothing' && i.code !== 'stream-unavailable') && (
                    <button type="button" onClick={openStreamSettings} className="workspace-secondary-action text-xs">{t('goLive.streamSettings')}</button>
                  )}
                  <button type="button" onClick={() => setView('plan')} className="workspace-secondary-action text-xs">{t('goLive.editPlan')}</button>
                </div>
              </div>
            )}
            {view === 'progress' && progress && (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold">{busy ? t('goLive.progress') : t('goLive.progressDone')}</p>
                <ul aria-live="polite">
                  {stepRow('output', sourceLabel, t('goLive.steps.outputFailed'))}
                  {stepRow('stream', t('goLive.steps.stream', { count: enabled.length }), t('goLive.steps.streamFailed'))}
                  {destinationRows()}
                  {stepRow('projection', t('goLive.steps.projection'), t('goLive.steps.projectionFailed'))}
                </ul>
                <button type="button" onClick={() => setView('plan')} className="text-[11px] text-blue-200 hover:underline">{t('goLive.editPlan')}</button>
              </div>
            )}
            {view === 'plan' && planEditor}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
