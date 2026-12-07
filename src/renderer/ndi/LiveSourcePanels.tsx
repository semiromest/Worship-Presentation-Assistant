import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Cable, Camera, Eye, EyeOff, ExternalLink, MonitorSmartphone, RefreshCw, Smartphone, Wifi, Usb, Presentation } from 'lucide-react';
import { androidKey, type AndroidScreenState } from '../../shared/androidScreen';
import { captureKind, matchCaptureAudio, type CaptureKind } from '../../shared/captureDevices';
import { dshowKey, type DshowState } from '../../shared/dshowCapture';
import { liveSourceName, type LiveSlideSource } from '../../shared/liveSource';
import type { WindowSourceInfo } from '../../shared/ndiStudio';
import { useStudioStore } from './studioStore';
import { Badge, CameraThumb, EncodedThumb, Panel } from './controls';
import type { MediaDeviceLists } from './ndiHooks';
import { cn } from '../utils';

export type AddLiveSlide = (source: LiveSlideSource, name: string) => void;

/** Adds the source as a live slide at the end of the open presentation. */
export function SlideButton({ source, onAddSlide, disabled }: { source: LiveSlideSource | null; onAddSlide?: AddLiveSlide; disabled?: boolean }) {
  const { t } = useTranslation();
  if (!onAddSlide) return null;
  const label = t('ndiStudio.sources.addSlide');
  return (
    <button type="button" disabled={disabled || !source} onClick={() => source && onAddSlide(source, liveSourceName(source))} aria-label={label} title={label}
      data-testid="ndi-add-slide"
      className="shrink-0 grid place-items-center h-7 w-7 rounded-md border border-white/15 text-white/70 hover:bg-white/10 hover:text-white disabled:opacity-30">
      <Presentation className="w-3.5 h-3.5" aria-hidden="true" />
    </button>
  );
}

function SceneButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  const { t } = useTranslation();
  const label = t('ndiStudio.sources.add');
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-label={label} title={label}
      className="shrink-0 grid place-items-center h-7 w-7 rounded-md bg-blue-600/80 text-white text-sm font-bold hover:bg-blue-500 disabled:opacity-30">+</button>
  );
}

const KIND_TONE: Record<CaptureKind, 'live' | 'info' | 'ok'> = { sdi: 'live', hdmi: 'info', capture: 'ok' };
function CaptureBadge({ kind }: { kind: CaptureKind }) {
  const { t } = useTranslation();
  return <Badge tone={KIND_TONE[kind]}>{t(`ndiStudio.capture.kind.${kind}`)}</Badge>;
}

/** Capture-device state from main (DirectShow inputs through ffmpeg). */
function useCaptureState(): DshowState | null {
  const [state, setState] = useState<DshowState | null>(null);
  useEffect(() => {
    let alive = true;
    void window.electronAPI?.captureGetState?.().then((value) => { if (alive && value) setState(value); }).catch(() => {});
    const off = window.electronAPI?.onCaptureState?.((value) => setState(value));
    return () => { alive = false; off?.(); };
  }, []);
  return state;
}

/**
 * Cameras and capture cards. Capture cards (SDI / HDMI) are listed first with their connector; when
 * one is added and the studio has no sound source yet, the card's own audio input becomes it.
 * Cards Chromium cannot open (DeckLink and other WDM drivers often show black) can be read through
 * the bundled ffmpeg instead ("DirectShow" list).
 */
export function CapturePanel({ devices, full, onAddSlide, onNotice }: { devices: MediaDeviceLists; full: boolean; onAddSlide?: AddLiveSlide; onNotice: (text: string) => void }) {
  const { t } = useTranslation();
  const addLayer = useStudioStore((s) => s.addLayer);
  const setAudio = useStudioStore((s) => s.setAudio);
  const capture = useCaptureState();
  const [listing, setListing] = useState(false);
  const [listed, setListed] = useState(false);
  const [previewing, setPreviewing] = useState<string[]>([]);
  useEffect(() => {
    void window.electronAPI?.captureSetPreviews?.(previewing).catch(() => {});
  }, [previewing]);
  useEffect(() => () => { void window.electronAPI?.captureSetPreviews?.([]).catch(() => {}); }, []);

  const sorted = [...devices.cameras].sort((a, b) => Number(!!captureKind(b.label)) - Number(!!captureKind(a.label)));
  const addCamera = (camera: MediaDeviceInfo) => {
    if (!addLayer('camera', { deviceId: camera.deviceId })) { onNotice(t('ndiStudio.layers.full')); return; }
    if (!captureKind(camera.label)) return;
    const audioId = matchCaptureAudio(camera.label, devices.microphones);
    if (audioId && !useStudioStore.getState().scene.audio.micDeviceId) {
      setAudio({ micDeviceId: audioId });
      onNotice(t('ndiStudio.capture.audioPaired', { name: devices.microphones.find((m) => m.deviceId === audioId)?.label ?? '' }));
    }
  };
  const list = async () => {
    setListing(true);
    try { await window.electronAPI?.captureList?.(); } finally { setListing(false); setListed(true); }
  };
  const dshowDevices = [...(capture?.devices ?? [])].sort((a, b) => Number(!!captureKind(b)) - Number(!!captureKind(a)));

  return (
    <Panel title={t('ndiStudio.capture.title')} icon={<Camera className="w-4 h-4" />}
      actions={<button type="button" onClick={devices.refresh} className="p-1 rounded text-white/40 hover:text-white hover:bg-white/10" aria-label={t('ndiStudio.sources.refresh')} title={t('ndiStudio.sources.refresh')}><RefreshCw className="w-3.5 h-3.5" /></button>}>
      {!devices.labelled && (
        <button type="button" onClick={() => void devices.requestAccess()} className="mb-2 w-full rounded-md border border-blue-500/40 bg-blue-500/10 px-2 py-1.5 text-[11px] font-semibold text-blue-200 hover:bg-blue-500/20">
          {t('ndiStudio.sources.allowDevices')}
        </button>
      )}
      {sorted.length === 0 ? (
        <p className="text-[11px] text-white/55">{t('ndiStudio.sources.noCameras')}</p>
      ) : (
        <ul className="space-y-2">
          {sorted.map((camera, i) => {
            const kind = captureKind(camera.label);
            const name = camera.label || `${t('ndiStudio.kind.camera')} ${i + 1}`;
            return (
              <li key={camera.deviceId} className="flex items-center gap-2">
                {devices.labelled ? <CameraThumb deviceId={camera.deviceId} className="w-16 shrink-0" /> : <div className="w-16 aspect-video rounded-md bg-black/40 grid place-items-center shrink-0"><Camera className="w-4 h-4 text-white/30" /></div>}
                <span className="flex-1 min-w-0">
                  <span className="block text-[12px] text-white/80 line-clamp-2" title={camera.label}>{name}</span>
                  {kind && <CaptureBadge kind={kind} />}
                </span>
                <SlideButton source={{ kind: 'camera', deviceId: camera.deviceId, label: name }} onAddSlide={onAddSlide} />
                <SceneButton disabled={full} onClick={() => addCamera(camera)} />
              </li>
            );
          })}
        </ul>
      )}

      {window.electronAPI?.captureList && navigator.userAgent.includes('Windows') && (
        <div className="mt-3 border-t border-white/[0.06] pt-2">
          <div className="flex items-center gap-1.5">
            <Cable className="w-3.5 h-3.5 text-white/45" aria-hidden="true" />
            <span className="flex-1 text-[11px] font-semibold text-white/70">{t('ndiStudio.capture.dshowTitle')}</span>
            <button type="button" onClick={() => void list()} disabled={listing}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold text-white/55 hover:bg-white/10 hover:text-white disabled:opacity-40">
              <RefreshCw className={cn('w-3 h-3', listing && 'animate-spin')} aria-hidden="true" />{t('ndiStudio.capture.dshowList')}
            </button>
          </div>
          <p className="mt-1 text-[10px] leading-snug text-white/45">{t('ndiStudio.capture.dshowHint')}</p>
          {listed && !listing && capture && !capture.available && (
            <p className="mt-1 text-[10px] text-amber-300/80">{t('ndiStudio.capture.noFfmpeg')}</p>
          )}
          {dshowDevices.length > 0 && (
            <ul className="mt-2 space-y-2">
              {dshowDevices.map((name) => {
                const kind = captureKind(name);
                const status = capture?.statuses[name];
                const shown = previewing.includes(name);
                return (
                  <li key={name} className="flex items-center gap-2">
                    {shown ? <EncodedThumb sourceKey={dshowKey(name)} className="w-16 shrink-0" />
                      : <div className="w-16 aspect-video rounded-md bg-black/40 grid place-items-center shrink-0"><Cable className="w-4 h-4 text-white/30" /></div>}
                    <span className="flex-1 min-w-0">
                      <span className="block text-[12px] text-white/80 truncate" title={name}>{name}</span>
                      <span className="flex items-center gap-1 text-[10px] text-white/50">
                        {kind && <CaptureBadge kind={kind} />}
                        {status?.running && <span className="tabular-nums">{status.fps} fps · {status.encoder}</span>}
                        {status && !status.running && status.error && <span className="truncate text-amber-300/80" title={status.error}>{status.error}</span>}
                      </span>
                    </span>
                    <button type="button" onClick={() => setPreviewing((p) => (shown ? p.filter((n) => n !== name) : [...p, name].slice(-2)))}
                      aria-pressed={shown} aria-label={t('ndiStudio.capture.preview')} title={t('ndiStudio.capture.preview')}
                      className="shrink-0 grid place-items-center h-7 w-7 rounded-md text-white/55 hover:bg-white/10 hover:text-white">
                      {shown ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                    <SlideButton source={{ kind: 'camera', deviceId: '', dshow: name, label: name }} onAddSlide={onAddSlide} />
                    <SceneButton disabled={full} onClick={() => { if (!addLayer('camera', { deviceId: '', dshow: name })) onNotice(t('ndiStudio.layers.full')); }} />
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </Panel>
  );
}

type ScreenSource = Awaited<ReturnType<NonNullable<Window['electronAPI']['getScreenSources']>>>[number];

/** Android phones on USB and the state of each screen session (main starts watching USB on first call). */
function useAndroidState(): AndroidScreenState | null {
  const [state, setState] = useState<AndroidScreenState | null>(null);
  useEffect(() => {
    let alive = true;
    void window.electronAPI?.androidList?.().then((value) => { if (alive && value) setState(value); }).catch(() => {});
    const off = window.electronAPI?.onAndroidState?.((value) => setState(value));
    return () => { alive = false; off?.(); };
  }, []);
  return state;
}

/**
 * A phone's screen. Phone browsers cannot share their screen, so it comes another way:
 *  - Android over USB, built in: the app speaks ADB itself and runs the bundled scrcpy-server on the
 *    phone (nothing to install; USB debugging on, "Allow" once);
 *  - a wireless display receiver (Miracast "Projecting to this PC", an AirPlay receiver app): its
 *    window or the whole display is captured;
 *  - an NDI screen-capture app on the phone appears under NDI sources; an HDMI adapter into a capture
 *    card appears under capture cards.
 */
export function PhoneScreenPanel({ full, onAddSlide, onNotice }: { full: boolean; onAddSlide?: AddLiveSlide; onNotice: (text: string) => void }) {
  const { t } = useTranslation();
  const addLayer = useStudioStore((s) => s.addLayer);
  const layers = useStudioStore((s) => s.scene.layers);
  const android = useAndroidState();
  const [previewing, setPreviewing] = useState<string[]>([]);
  const [windows, setWindows] = useState<ScreenSource[] | null>(null);
  // Phones this window decodes: the ones previewed here and the ones the scene shows (draft pictures).
  const sceneSerials = useMemo(() => layers.flatMap((l) => (l.kind === 'screen' && l.android ? [l.android.serial] : [])), [layers]);
  const watched = JSON.stringify([...new Set([...previewing, ...sceneSerials])]);
  useEffect(() => { void window.electronAPI?.androidSetPreviews?.(JSON.parse(watched) as string[]).catch(() => {}); }, [watched]);
  useEffect(() => () => { void window.electronAPI?.androidSetPreviews?.([]).catch(() => {}); }, []);

  const addWindow = (source: WindowSourceInfo) => { if (!addLayer('screen', { window: source })) onNotice(t('ndiStudio.layers.full')); };
  const loadWindows = async () => {
    const list = await window.electronAPI?.getScreenSources?.().catch(() => []) ?? [];
    setWindows(list.filter((s) => s.name && !/^Worship Presentation/i.test(s.name)));
  };
  const unavailable = android && !android.available ? t(android.reason === 'server' ? 'ndiStudio.phoneScreen.errors.server' : 'ndiStudio.phoneScreen.errors.usb') : null;
  const devices = android?.devices ?? [];

  return (
    <Panel title={t('ndiStudio.phoneScreen.title')} icon={<MonitorSmartphone className="w-4 h-4" />}>
      <div className="space-y-2">
        <p className="text-[10px] leading-snug text-white/45">{t('ndiStudio.phoneScreen.intro')}</p>

        {window.electronAPI?.androidList && (
          <div className="rounded-lg border border-white/[0.06] p-2 space-y-1.5" data-testid="android-screen">
            <div className="flex items-center gap-1.5">
              <Usb className="w-3.5 h-3.5 text-white/45" aria-hidden="true" />
              <span className="flex-1 text-[11px] font-semibold text-white/75">{t('ndiStudio.phoneScreen.usbTitle')}</span>
              <button type="button" onClick={() => void window.electronAPI?.androidList?.()} className="p-1 rounded text-white/45 hover:bg-white/10 hover:text-white" aria-label={t('ndiStudio.sources.refresh')} title={t('ndiStudio.sources.refresh')}>
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
            {unavailable ? <p className="text-[10px] text-amber-300/85">{unavailable}</p> : devices.length === 0 ? (
              <>
                <p className="text-[10px] text-white/55">{t('ndiStudio.phoneScreen.noPhones')}</p>
                <ol className="list-decimal ps-4 space-y-0.5 text-[10px] leading-snug text-white/50">
                  <li>{t('ndiStudio.phoneScreen.step1')}</li>
                  <li>{t('ndiStudio.phoneScreen.step2')}</li>
                  <li>{t('ndiStudio.phoneScreen.step3')}</li>
                </ol>
              </>
            ) : (
              <ul className="space-y-2">
                {devices.map((device) => {
                  const status = android?.statuses[device.serial];
                  const shown = previewing.includes(device.serial);
                  const decoding = shown || sceneSerials.includes(device.serial);
                  const error = status?.error
                    ? `${t(`ndiStudio.phoneScreen.errors.${status.error}`)}${status.error === 'failed' && status.detail ? ` ${status.detail}` : ''}`
                    : null;
                  return (
                    <li key={device.serial} className="space-y-1">
                      <div className="flex items-start gap-2.5">
                        {decoding ? <EncodedThumb sourceKey={androidKey(device.serial)} className="w-16 shrink-0" />
                          : <div className="w-16 aspect-video rounded-md bg-black/40 grid place-items-center shrink-0"><Smartphone className="w-4 h-4 text-white/30" /></div>}
                        <div className="flex-1 min-w-0">
                          {/* The whole name, on two lines if needed: a cut-off model code ("24…") tells the operator nothing. */}
                          <span className="block text-[12px] font-medium leading-snug text-white/85 break-words line-clamp-2" title={`${device.name} · ${device.serial}`}>{device.name}</span>
                          <span className="block text-[10px] text-white/50 tabular-nums">
                            {status?.running
                              ? `${status.width}×${status.height}${status.fps > 0 ? ` · ${status.fps} fps` : ''}`
                              : status && !status.error ? t('ndiStudio.phoneScreen.connecting') : null}
                          </span>
                          <div className="mt-1.5 flex items-center gap-1.5">
                        <button type="button" onClick={() => setPreviewing((p) => (shown ? p.filter((n) => n !== device.serial) : [...p, device.serial].slice(-2)))}
                          aria-pressed={shown} aria-label={t('ndiStudio.phoneScreen.preview')} title={t('ndiStudio.phoneScreen.preview')}
                          className="shrink-0 grid place-items-center h-7 w-7 rounded-md text-white/55 hover:bg-white/10 hover:text-white">
                          {shown ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                        <SlideButton source={{ kind: 'android', android: device }} onAddSlide={onAddSlide} />
                        <SceneButton disabled={full} onClick={() => { if (!addLayer('screen', { android: device, fitBox: true })) onNotice(t('ndiStudio.layers.full')); }} />
                          </div>
                        </div>
                      </div>
                      {error && <p className={cn('text-[10px] leading-snug', status?.error === 'authorize' ? 'text-sky-300/90' : 'text-amber-300/85')} title={status?.detail}>{error}</p>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}

        <div className="rounded-lg border border-white/[0.06] p-2 space-y-1.5">
          <div className="flex items-center gap-1.5">
            <Wifi className="w-3.5 h-3.5 text-white/45" aria-hidden="true" />
            <span className="flex-1 text-[11px] font-semibold text-white/75">{t('ndiStudio.phoneScreen.wirelessTitle')}</span>
          </div>
          <p className="text-[10px] leading-snug text-white/45">{t('ndiStudio.phoneScreen.wirelessHint')}</p>
          <div className="flex flex-wrap gap-1.5">
            {navigator.userAgent.includes('Windows') && (
              <button type="button" onClick={() => void window.electronAPI?.openProjectionSettings?.()} className="inline-flex items-center gap-1 rounded-md border border-white/15 px-2 py-1 text-[11px] text-white/80 hover:bg-white/10">
                <ExternalLink className="w-3 h-3" aria-hidden="true" />{t('ndiStudio.phoneScreen.projectionSettings')}
              </button>
            )}
            <button type="button" onClick={() => void loadWindows()} className="inline-flex items-center gap-1 rounded-md border border-white/15 px-2 py-1 text-[11px] text-white/80 hover:bg-white/10">
              <RefreshCw className="w-3 h-3" aria-hidden="true" />{t('ndiStudio.phoneScreen.chooseWindow')}
            </button>
          </div>
          {windows && (windows.length === 0 ? <p className="text-[10px] text-white/50">{t('ndiStudio.phoneScreen.noWindows')}</p> : (
            <ul className="max-h-48 space-y-1.5 overflow-y-auto">
              {windows.map((w) => {
                const source: WindowSourceInfo = { id: w.id, name: w.name };
                return (
                  <li key={w.id} className="flex items-center gap-2">
                    <img src={w.thumbnail} alt="" className="w-16 aspect-video shrink-0 rounded-md bg-black object-contain" />
                    <span className="flex-1 min-w-0 text-[11px] text-white/75 line-clamp-2" title={w.name}>{w.name}</span>
                    <SlideButton source={{ kind: 'window', window: source }} onAddSlide={onAddSlide} />
                    <SceneButton disabled={full} onClick={() => addWindow(source)} />
                  </li>
                );
              })}
            </ul>
          ))}
        </div>

        <p className="text-[10px] leading-snug text-white/45">{t('ndiStudio.phoneScreen.otherWays')}</p>
      </div>
    </Panel>
  );
}
