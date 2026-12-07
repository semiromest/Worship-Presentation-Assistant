import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { CircleCheck, Clapperboard, Radio, SlidersHorizontal, TriangleAlert, X } from 'lucide-react';
import { IDLE_NDI_STATUS, NDI_STUDIO_OUTPUT_ID, VIRTUAL_OUTPUT_IDS } from '../shared/virtualOutputs';
import type { NdiScenario, NdiSourceInfo } from '../shared/ndiStudio';
import type { LiveSlideSource } from '../shared/liveSource';
import { useStore } from './state/useStore';
import { useStudioStore } from './ndi/studioStore';
import { useMediaDevices, useNdiOutputStatus, useNdiReceive, useOutputFrameReady, useOutputPreviews, useSourcePreviews } from './ndi/ndiHooks';
import { isOwnSource, isOwnStudioSource } from './ndi/layerMeta';
import { usePhoneLink, usePhonePreviews } from './ndi/phoneVideo';
import { phoneKey, type PhoneSourceInfo } from '../shared/phoneLink';
import { OutputPicture, Segmented } from './ndi/controls';
import ScenesMenu from './ndi/ScenesMenu';
import StudioEditor, { type ScanControl } from './ndi/StudioEditor';
import { useBroadcastView, type BroadcastView } from './ndi/broadcastView';
import AtemPanel from './ndi/AtemPanel';
import { LiveStats, LiveStreamPanel } from './components/LiveStream';
import { useLiveStream } from './hooks/useLiveStream';
import { playSfx } from './sfx';
import GoLiveButton from './components/GoLiveButton';
import { cn } from './utils';

interface NdiStudioTabProps {
  openOutput: (displayId: string) => Promise<void>;
  closeOutput: (displayId: string) => Promise<void>;
  /** Projection on/off, for the Go Live button. */
  openLive: () => Promise<void>;
  closeLive: () => Promise<void>;
  /** Adds a camera / capture card / NDI / phone source as a live slide of the open presentation. */
  onAddLiveSlide?: (source: LiveSlideSource, name: string) => void;
}

const SCAN_MS = 30_000;

/** A network search that runs for a while when asked, or stays on while `held`. */
function useScan(held: boolean): ScanControl {
  const [until, setUntil] = useState(0);
  useEffect(() => {
    if (!until) return;
    const id = setTimeout(() => setUntil(0), Math.max(0, until - Date.now()));
    return () => clearTimeout(id);
  }, [until]);
  const scanning = until > 0;
  return { on: scanning || held, held, toggle: () => setUntil(scanning ? 0 : Date.now() + SCAN_MS) };
}

/** What the stream sends: the source output's picture, or its icon while it is off. */
function StreamPreview({ outputId, isOpen }: { outputId: string; isOpen: boolean }) {
  const ready = useOutputFrameReady(outputId, isOpen);
  return (
    <>
      {isOpen && <OutputPicture outputId={outputId} className={cn('absolute inset-0 h-full w-full object-contain', !ready && 'invisible')} />}
      {!(isOpen && ready) && (
        <div className="absolute inset-0 grid place-items-center">
          <Radio className={cn('w-8 h-8', isOpen ? 'text-white/30 animate-pulse' : 'text-white/15')} aria-hidden="true" />
        </div>
      )}
    </>
  );
}

/**
 * Broadcast page: the in-app studio that composes cameras, phones, network NDI sources, images and the
 * presentation into one source, and live streaming to social platforms. The plain NDI outputs
 * (program, lyrics, captions) are switched from the toolbar's Broadcast popover.
 */
export default function NdiStudioTab({ openOutput, closeOutput, openLive, closeLive, onAddLiveSlide }: NdiStudioTabProps) {
  const { t } = useTranslation();
  const [notice, setNotice] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const view = useBroadcastView((s) => s.view);
  const setView = useBroadcastView((s) => s.setView);
  const scene = useStudioStore((s) => s.scene);
  const setScene = useStudioStore((s) => s.setScene);
  const statuses = useNdiOutputStatus();
  const live = useLiveStream();
  const open = useStore(useShallow((s) => Object.fromEntries(VIRTUAL_OUTPUT_IDS.map((id) => [id, !!s.outputAssignments[id]?.isOpen])) as Record<string, boolean>));

  // Network searches run only when asked, or while the scene uses that kind of source.
  const ndiScan = useScan(scene.layers.some((l) => l.kind === 'ndi'));
  const phoneScan = useScan(scene.layers.some((l) => l.kind === 'phone'));
  const receive = useNdiReceive(ndiScan.on);
  const devices = useMediaDevices();
  const studioView = view === 'studio';

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), notice.tone === 'ok' ? 3500 : 7000);
    return () => clearTimeout(timer);
  }, [notice]);

  // Thumbnails for the network sources the studio shows (and the ones the scene uses).
  const previewSources = useMemo(() => {
    const map = new Map<string, NdiSourceInfo>();
    for (const s of receive.sources) if (!isOwnStudioSource(s.name)) map.set(s.name, s);
    for (const layer of scene.layers) if (layer.kind === 'ndi' && layer.source) map.set(layer.source.name, map.get(layer.source.name) ?? layer.source);
    return [...map.values()];
  }, [receive.sources, scene.layers]);
  // The studio monitor draws the scene's network sources itself until the output runs (then it shows
  // the output): those get every frame instead of thumbnails, so the draft moves as smoothly as the camera.
  const studioOpen = !!open[NDI_STUDIO_OUTPUT_ID];
  const liveSources = useMemo(() => (studioView && !studioOpen
    ? [...new Set(scene.layers.filter((l) => l.kind === 'ndi' && l.visible && l.source).map((l) => l.source!.name))]
    : []), [studioView, studioOpen, scene.layers]);
  useSourcePreviews(previewSources, studioView, liveSources);
  // Phones: the ones found and the ones the scene uses, decoded in this window for their pictures.
  const phoneLink = usePhoneLink();
  const previewPhones = useMemo(() => {
    const map = new Map<string, PhoneSourceInfo>();
    for (const p of phoneLink.sources) map.set(phoneKey(p), p);
    for (const layer of scene.layers) if (layer.kind === 'phone' && layer.phone && !map.has(phoneKey(layer.phone))) map.set(phoneKey(layer.phone), layer.phone);
    return [...map.values()];
  }, [phoneLink.sources, scene.layers]);
  usePhonePreviews(previewPhones, studioView, phoneScan.on);
  // Every frame of the output the current view shows: the studio scene, or what the stream sends.
  const streamSource = live.settings?.source ?? null;
  const previewOutput = studioView ? (studioOpen ? NDI_STUDIO_OUTPUT_ID : null) : view === 'live' && streamSource && open[streamSource] ? streamSource : null;
  useOutputPreviews(!!previewOutput, previewOutput);

  const toggle = async (id: string) => {
    playSfx(open[id] ? 'close' : 'open');
    if (open[id]) await closeOutput(id); else await openOutput(id);
  };

  const firstExternalNdi = receive.sources.find((s) => !isOwnSource(s.name)) ?? null;
  const missing = { camera: devices.labelled && devices.cameras.length === 0, ndi: !firstExternalNdi };

  const applyScenario = async (scenario: NdiScenario) => {
    let cameras = devices.cameras;
    let microphones = devices.microphones;
    if (scenario.needs.includes('camera') && !devices.labelled) {
      await devices.requestAccess();
      const list = await navigator.mediaDevices?.enumerateDevices?.().catch(() => [] as MediaDeviceInfo[]) ?? [];
      cameras = list.filter((d) => d.kind === 'videoinput' && d.deviceId);
      microphones = list.filter((d) => d.kind === 'audioinput' && d.deviceId);
      if (!cameras.length) { setNotice({ tone: 'warn', text: t('ndiStudio.scenarios.needs_camera') }); return; }
    }
    if (scenario.scene) {
      const micId = microphones.find((d) => d.deviceId === 'default')?.deviceId ?? microphones[0]?.deviceId ?? '';
      setScene(scenario.scene({ cameraId: cameras[0]?.deviceId ?? '', micId, ndi: firstExternalNdi }));
    }
    for (const id of scenario.outputs) if (!open[id]) await openOutput(id);
    playSfx('forward');
    setNotice({ tone: 'ok', text: t('ndiStudio.scenarios.applied', { name: t(`ndiStudio.scenarios.${scenario.id}.title`) }) });
  };

  if (!statuses) {
    return (
      <div className="h-full grid place-items-center p-8 text-center">
        <div className="max-w-sm space-y-2">
          <Radio className="w-8 h-8 mx-auto text-white/30" aria-hidden="true" />
          <p className="text-sm text-white/70">{t('ndiStudio.desktopOnly')}</p>
        </div>
      </div>
    );
  }

  const version = receive.ndiVersion?.replace(/^.*?(\d+\.\d+\.\d+).*$/, '$1');
  const streaming = live.status.active || live.status.starting;

  return (
    <div className="relative flex h-full min-h-0 flex-col" data-testid="ndi-studio-tab">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-white/[0.06] px-4 py-2">
        <h2 className="flex items-center gap-2 text-sm font-bold text-white">
          <Radio className="w-4 h-4 text-blue-400" aria-hidden="true" />
          {t('ndiStudio.title')}
        </h2>
        <Segmented<BroadcastView>
          label={t('ndiStudio.title')}
          value={view}
          onChange={(next) => { if (next !== view) playSfx('forward'); setView(next); }}
          options={[
            { value: 'studio', label: t('ndiStudio.views.studio'), icon: <Clapperboard className="w-3 h-3" aria-hidden="true" /> },
            ...(live.supported ? [{
              value: 'live' as const,
              label: t('ndiStudio.views.live'),
              icon: <span className={cn('h-1.5 w-1.5 rounded-full', streaming ? 'bg-red-500 animate-pulse' : 'bg-white/30')} aria-hidden="true" />,
            }] : []),
            { value: 'switcher', label: t('ndiStudio.views.switcher'), icon: <SlidersHorizontal className="w-3 h-3" aria-hidden="true" /> },
          ]}
        />
        {studioView && live.status.active && (
          <button type="button" onClick={() => setView('live')} className="inline-flex items-center gap-1.5 rounded-md bg-red-600/20 px-2 py-0.5 text-[11px] font-semibold text-red-200 hover:bg-red-600/30">
            <span className="h-1.5 w-1.5 rounded-full bg-red-400 animate-pulse" aria-hidden="true" />
            {t('broadcast.onProgram')} · <LiveStats status={live.status} />
          </button>
        )}
        <span
          className={cn('inline-flex items-center gap-1 text-[11px]', receive.available ? 'text-emerald-300/80' : 'text-red-300')}
          title={receive.available ? (version ? t('ndiStudio.status.ready', { version }) : t('ndiStudio.status.readyShort')) : (receive.error ?? undefined)}
        >
          {receive.available ? <CircleCheck className="w-3.5 h-3.5" aria-hidden="true" /> : <TriangleAlert className="w-3.5 h-3.5" aria-hidden="true" />}
          {receive.available ? t('ndiStudio.status.readyShort') : t('ndiStudio.status.unavailable')}
        </span>
        <div className="ml-auto"><GoLiveButton openLive={openLive} closeLive={closeLive} openOutput={openOutput} /></div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {studioView ? (
          <StudioEditor
            devices={devices}
            receive={receive}
            status={statuses[NDI_STUDIO_OUTPUT_ID] ?? IDLE_NDI_STATUS}
            isOpen={studioOpen}
            onToggle={() => toggle(NDI_STUDIO_OUTPUT_ID)}
            scenes={<ScenesMenu onApply={applyScenario} missing={missing} />}
            onNotice={(text) => setNotice({ tone: 'warn', text })}
            ndiScan={ndiScan}
            phoneScan={phoneScan}
            onAddSlide={onAddLiveSlide ? (source, name) => {
              onAddLiveSlide(source, name);
              playSfx('forward');
              setNotice({ tone: 'ok', text: t('ndiStudio.sources.slideAdded', { name }) });
            } : undefined}
          />
        ) : view === 'switcher' ? (
          <AtemPanel />
        ) : (
          <LiveStreamPanel
            live={live}
            openOutput={openOutput}
            isOutputOpen={(id) => !!open[id]}
            preview={streamSource ? <StreamPreview outputId={streamSource} isOpen={!!open[streamSource]} /> : null}
          />
        )}
      </div>

      {notice && (
        <div role="status" className={cn('absolute bottom-4 left-1/2 z-30 flex max-w-[min(520px,calc(100%-32px))] -translate-x-1/2 items-center gap-2 rounded-lg border px-3 py-2 text-[12px] shadow-2xl backdrop-blur',
          notice.tone === 'ok' ? 'border-emerald-500/30 bg-emerald-950/80 text-emerald-100' : 'border-amber-500/30 bg-amber-950/80 text-amber-100')}>
          {notice.tone === 'ok' ? <CircleCheck className="w-4 h-4 shrink-0" aria-hidden="true" /> : <TriangleAlert className="w-4 h-4 shrink-0" aria-hidden="true" />}
          <span className="flex-1">{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="p-0.5 rounded hover:bg-white/10" aria-label={t('ndiStudio.dismiss')}><X className="w-3.5 h-3.5" /></button>
        </div>
      )}
    </div>
  );
}
