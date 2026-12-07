/**
 * Live streaming to YouTube, Facebook, Instagram or any RTMP server: the quick controls in the
 * Broadcast popover (start/stop, which destinations) and the full panel on the Broadcast page
 * (destinations, keys, picture, encoder). Keys are typed here once and kept by the main
 * process; the renderer only ever sees whether a destination has one and its last four characters.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, EyeOff, ExternalLink, Film, Globe, Pencil, Plus, Radio, Settings2, Trash2, Zap } from 'lucide-react';
import {
  LIVE_AUDIO_KBPS, LIVE_PLATFORM_INFO, LIVE_PLATFORMS, LIVE_QUALITIES, LIVE_QUALITY_INFO, LIVE_SOURCES, LIVE_VERTICAL_LAYOUTS, MAX_LIVE_DESTINATIONS, MAX_VIDEO_KBPS, MIN_VIDEO_KBPS,
  defaultVertical, validKey, validServer, verticalSize, videoKbpsOf,
  type LiveDestination, type LiveDestinationStatus, type LiveEncoderChoice, type LivePlatform, type LiveStreamSettings, type LiveStreamStatus, type LiveTestResult, type LiveVerticalLayout,
} from '../../shared/liveStream';
import { Panel, Segmented } from '../ndi/controls';
import { cn } from '../utils';
import type { LiveStreamApi } from '../hooks/useLiveStream';

const api = () => window.electronAPI;


function formatUptime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h > 0 ? `${h}:` : ''}${String(m).padStart(h > 0 ? 2 : 1, '0')}:${String(sec).padStart(2, '0')}`;
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

function StateChip({ status }: { status?: LiveDestinationStatus }) {
  const { t } = useTranslation();
  const now = useNow(status?.state === 'reconnecting');
  if (!status || status.state === 'idle') return null;
  const style = {
    connecting: 'bg-amber-500/20 text-amber-200',
    live: 'bg-red-600/30 text-red-100',
    reconnecting: 'bg-amber-500/20 text-amber-200',
    error: 'bg-red-900/40 text-red-200',
  }[status.state];
  const wait = status.retryAt ? Math.max(0, Math.ceil((status.retryAt - now) / 1000)) : 0;
  return (
    <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${style}`}>
      {status.state === 'reconnecting' && wait > 0 ? t('liveStream.state.retryIn', { seconds: wait }) : t(`liveStream.state.${status.state}`)}
    </span>
  );
}

const PLATFORM_DOT: Record<LivePlatform, string> = {
  youtube: 'bg-red-500', facebook: 'bg-blue-500', instagram: 'bg-pink-500', twitch: 'bg-purple-500', kick: 'bg-lime-400', tiktok: 'bg-cyan-400', vimeo: 'bg-sky-500', custom: 'bg-white/50',
};

function destinationLabel(d: LiveDestination, t: (k: string) => string): string {
  return d.name || t(`liveStream.platform.${d.platform}`);
}

/** Start (opening the source output first), stop with a confirming second click, and destination switches. */
function useLiveControls(live: LiveStreamApi, openOutput: (displayId: string) => Promise<void>, isOutputOpen: (displayId: string) => boolean) {
  const { settings, status } = live;
  const [busy, setBusy] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  useEffect(() => {
    if (!confirmStop) return;
    const id = setTimeout(() => setConfirmStop(false), 4000);
    return () => clearTimeout(id);
  }, [confirmStop]);
  const onAir = status.active || status.starting;
  const enabled = settings?.destinations.filter((d) => d.enabled) ?? [];
  const start = async () => {
    if (!settings) return;
    setBusy(true);
    try {
      // The stream takes its picture from an offscreen output: open it first (it also feeds NDI).
      if (!isOutputOpen(settings.source)) await openOutput(settings.source);
      await api()?.liveStart?.();
    } finally { setBusy(false); }
  };
  const stop = async () => {
    if (!confirmStop) { setConfirmStop(true); return; }
    setConfirmStop(false);
    setBusy(true);
    try { await api()?.liveStop?.(); } finally { setBusy(false); }
  };
  const toggleDestination = async (d: LiveDestination) => {
    await api()?.liveSaveDestination?.({ id: d.id, platform: d.platform, name: d.name, server: d.server, enabled: !d.enabled, vertical: d.vertical });
    await live.reload();
  };
  return { busy, confirmStop, onAir, enabled, start, stop, toggleDestination };
}

/** The big start/stop button. */
export function LiveStartButton({ controls, status, className }: { controls: ReturnType<typeof useLiveControls>; status: LiveStreamStatus; className?: string }) {
  const { t } = useTranslation();
  const { busy, confirmStop, onAir, enabled, start, stop } = controls;
  return onAir ? (
    <button type="button" disabled={busy} onClick={() => void stop()} data-testid="live-stream-stop"
      className={cn('inline-flex items-center justify-center gap-1.5 rounded-lg bg-red-600 px-3 text-xs font-bold text-white hover:bg-red-500 disabled:opacity-50', className)}>
      <span className="h-2 w-2 rounded-sm bg-white" aria-hidden="true" />
      {confirmStop ? t('liveStream.confirmStop') : status.starting ? t('liveStream.starting') : t('liveStream.stop')}
    </button>
  ) : (
    <button type="button" disabled={busy || enabled.length === 0} onClick={() => void start()} data-testid="live-stream-start"
      className={cn('inline-flex items-center justify-center gap-1.5 rounded-lg bg-red-600/85 px-3 text-xs font-bold text-white hover:bg-red-600 disabled:opacity-40', className)}>
      <Radio className="w-3.5 h-3.5" aria-hidden="true" />
      {enabled.length > 1 ? t('liveStream.startMany', { n: enabled.length }) : t('liveStream.start')}
    </button>
  );
}

/** "12:34 · 1920×1080 · 6.1 Mbps" while live. */
export function LiveStats({ status }: { status: LiveStreamStatus }) {
  const now = useNow(status.active);
  if (!status.active || !status.startedAt) return null;
  const sizes = [status.width ? `${status.width}×${status.height}` : '', status.verticalWidth ? `${status.verticalWidth}×${status.verticalHeight}` : ''].filter(Boolean).join(' + ');
  return <span className="font-mono tabular-nums">{formatUptime(now - status.startedAt)} · {sizes} · {Math.round(status.kbps / 100) / 10} Mbps</span>;
}

function LiveErrors({ live }: { live: LiveStreamApi }) {
  const { t } = useTranslation();
  const { settings, status } = live;
  if (!settings) return null;
  return (
    <>
      {Object.entries(status.destinations).map(([id, s]) => s.error && s.state !== 'live' ? (
        <p key={id} className="text-[11px] text-red-300" role="alert">
          {destinationLabel(settings.destinations.find((d) => d.id === id) ?? { name: '', platform: 'custom' } as LiveDestination, t)}: {t(`liveStream.errors.${s.error}`)}
          {s.detail && <span className="block text-white/55 font-mono truncate" title={s.detail}>{s.detail}</span>}
        </p>
      ) : null)}
      {status.active && status.speed > 0 && status.speed < 0.95 && <p className="text-[11px] text-amber-300">{t('liveStream.slowEncoder')}</p>}
      {status.error && (
        <p className="text-[11px] text-red-300" role="alert">
          {t(`liveStream.errors.${status.error}`)}
          {status.detail && <span className="block text-white/55 font-mono truncate" title={status.detail}>{status.detail}</span>}
        </p>
      )}
    </>
  );
}

/** Quick controls for the Broadcast popover: start/stop and which destinations take part. */
export function LiveStreamSection({ live, openOutput, isOutputOpen, onOpenSettings }: {
  live: LiveStreamApi;
  openOutput: (displayId: string) => Promise<void>;
  isOutputOpen: (displayId: string) => boolean;
  onOpenSettings: () => void;
}) {
  const { t } = useTranslation();
  const { settings, status } = live;
  const controls = useLiveControls(live, openOutput, isOutputOpen);
  if (!live.supported || !settings) return null;

  return (
    <section className="rounded-lg border border-red-500/25 bg-red-500/[0.06] p-2.5 space-y-2" aria-label={t('liveStream.title')} data-testid="live-stream-section">
      <div className="flex items-center gap-2">
        <Radio className={`w-4 h-4 ${status.active ? 'text-red-400 animate-pulse' : 'text-red-300/70'}`} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold">{t('liveStream.title')}</p>
          {status.active && <p className="text-[11px] text-white/55"><LiveStats status={status} /></p>}
        </div>
        <button type="button" onClick={onOpenSettings} aria-label={t('liveStream.settings')} title={t('liveStream.settings')} data-testid="live-stream-settings"
          className="p-1.5 rounded-md text-white/60 hover:text-white hover:bg-white/10">
          <Settings2 className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {settings.destinations.length === 0 ? (
        <button type="button" onClick={onOpenSettings} className="w-full rounded-md border border-dashed border-white/20 px-2 py-2 text-[11px] text-white/70 hover:bg-white/5">
          {t('liveStream.addFirst')}
        </button>
      ) : (
        <ul className="space-y-1">
          {settings.destinations.map((d) => {
            const s = status.destinations[d.id];
            return (
              <li key={d.id} className="flex items-center gap-2 text-[11px]">
                <input type="checkbox" checked={d.enabled} disabled={controls.onAir} onChange={() => void controls.toggleDestination(d)} aria-label={destinationLabel(d, t)} className="accent-red-500" />
                <span aria-hidden="true" className={`w-2 h-2 rounded-full ${PLATFORM_DOT[d.platform]}`} />
                <span className={`min-w-0 flex-1 truncate ${d.enabled ? 'text-white/85' : 'text-white/50'}`}>{destinationLabel(d, t)}</span>
                {d.vertical && <span className="shrink-0 rounded border border-pink-400/40 px-1 text-[10px] font-bold text-pink-200" title={t('liveStream.verticalBadgeHint')}>9:16</span>}
                {!d.hasKey && <span className="text-amber-300">{t('liveStream.noKeyShort')}</span>}
                <StateChip status={s} />
              </li>
            );
          })}
        </ul>
      )}
      <LiveErrors live={live} />
      {settings.destinations.length > 0 && <LiveStartButton controls={controls} status={status} className="w-full py-1.5" />}
    </section>
  );
}

/** A tiny 9:16 frame showing where the 16:9 picture goes. */
function LayoutPreview({ layout }: { layout: LiveVerticalLayout }) {
  return (
    <span aria-hidden="true" className="relative block h-12 w-[27px] overflow-hidden rounded-sm border border-white/30 bg-black">
      {layout === 'blur' && <span className="absolute inset-0 bg-gradient-to-b from-sky-700/60 via-indigo-600/50 to-sky-700/60 blur-[2px]" />}
      {layout === 'crop'
        ? <span className="absolute inset-0 bg-gradient-to-r from-sky-500 via-indigo-400 to-sky-500" />
        : <span className="absolute left-0 right-0 top-1/2 h-[15px] -translate-y-1/2 bg-gradient-to-r from-sky-500 via-indigo-400 to-sky-500" />}
    </span>
  );
}

// ─── Settings dialog ───────────────────────────────────────────────────────

interface Draft { id?: string; platform: LivePlatform; name: string; server: string; key: string; enabled: boolean; vertical: boolean; hasKey: boolean }

function DestinationEditor({ draft, onCancel, onSaved }: { draft: Draft; onCancel: () => void; onSaved: () => void }) {
  const { t } = useTranslation();
  const [d, setD] = useState(draft);
  const [showKey, setShowKey] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const info = LIVE_PLATFORM_INFO[d.platform];
  const serverOk = !!validServer(d.platform, d.server);
  const keyOk = d.key.trim() ? !!validKey(d.key) : d.hasKey;

  const setPlatform = (platform: LivePlatform) => {
    // Switching platform replaces a server that was the previous platform's default.
    const wasDefault = !d.server || d.server === LIVE_PLATFORM_INFO[d.platform].server;
    // Orientation follows the platform unless the user changed it (Instagram: 9:16, others: 16:9).
    const verticalWasDefault = d.vertical === defaultVertical(d.platform);
    setD({ ...d, platform, server: wasDefault ? LIVE_PLATFORM_INFO[platform].server : d.server, vertical: verticalWasDefault ? defaultVertical(platform) : d.vertical });
  };
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await api()?.liveSaveDestination?.({ id: d.id, platform: d.platform, name: d.name, server: d.server.trim(), enabled: d.enabled, vertical: d.vertical, ...(d.key.trim() ? { key: d.key.trim() } : {}) });
      onSaved();
    } catch {
      setError(t('liveStream.saveFailed'));
    } finally { setSaving(false); }
  };

  return (
    <div className="rounded-lg border border-white/15 bg-white/[0.04] p-3 space-y-2.5" data-testid="live-destination-editor">
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t('liveStream.platformLabel')}>
        {LIVE_PLATFORMS.map((p) => (
          <button key={p} type="button" role="radio" aria-checked={d.platform === p} onClick={() => setPlatform(p)}
            className={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-semibold ${d.platform === p ? 'border-white/40 bg-white/15 text-white' : 'border-white/10 text-white/60 hover:bg-white/5'}`}>
            <span aria-hidden="true" className={`w-2 h-2 rounded-full ${PLATFORM_DOT[p]}`} />{t(`liveStream.platform.${p}`)}
          </button>
        ))}
      </div>
      <p className="text-[11px] text-white/55">{t(`liveStream.platformHint.${d.platform}`)}</p>
      <label className="block text-[11px] text-white/60">{t('liveStream.name')}
        <input value={d.name} maxLength={60} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder={t(`liveStream.platform.${d.platform}`)}
          className="mt-1 w-full rounded-md border border-white/15 bg-black/30 px-2 py-1.5 text-xs text-white" />
      </label>
      <label className="block text-[11px] text-white/60">{t('liveStream.server')}
        <input value={d.server} onChange={(e) => setD({ ...d, server: e.target.value })} placeholder="rtmp://…" spellCheck={false}
          aria-invalid={!serverOk} className="mt-1 w-full rounded-md border border-white/15 bg-black/30 px-2 py-1.5 text-xs font-mono text-white aria-[invalid=true]:border-red-500/60" />
      </label>
      {!serverOk && d.server && <p className="text-[11px] text-red-300">{info.rtmpsOnly ? t('liveStream.serverRtmps') : t('liveStream.serverInvalid')}</p>}
      <label className="block text-[11px] text-white/60">{t('liveStream.key')}
        <span className="mt-1 flex gap-1">
          <input type={showKey ? 'text' : 'password'} value={d.key} onChange={(e) => setD({ ...d, key: e.target.value })} autoComplete="off" spellCheck={false}
            placeholder={d.hasKey ? t('liveStream.keyKeep') : t('liveStream.keyPlaceholder')} data-testid="live-key-input"
            className="min-w-0 flex-1 rounded-md border border-white/15 bg-black/30 px-2 py-1.5 text-xs font-mono text-white" />
          <button type="button" onClick={() => setShowKey(!showKey)} aria-label={showKey ? t('liveStream.hideKey') : t('liveStream.showKey')}
            className="rounded-md border border-white/15 px-2 text-white/60 hover:bg-white/10">
            {showKey ? <EyeOff className="w-3.5 h-3.5" aria-hidden="true" /> : <Eye className="w-3.5 h-3.5" aria-hidden="true" />}
          </button>
        </span>
      </label>
      {d.key.trim() && !validKey(d.key) && <p className="text-[11px] text-red-300">{t('liveStream.keyInvalid')}</p>}
      <label className="flex items-start gap-2 text-[11px] text-white/75">
        <input type="checkbox" checked={d.vertical} onChange={(e) => setD({ ...d, vertical: e.target.checked })} className="mt-0.5 accent-pink-500" data-testid="live-vertical-toggle" />
        <span>
          <span className="block font-semibold">{t('liveStream.vertical')}</span>
          <span className="block text-white/50">{t(d.platform === 'instagram' ? 'liveStream.verticalHintInstagram' : 'liveStream.verticalHint')}</span>
        </span>
      </label>
      {d.platform === 'instagram' && !d.vertical && <p className="text-[11px] text-amber-300">{t('liveStream.instagramLandscape')}</p>}
      {info.keyPage && (
        <a href={info.keyPage} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] text-blue-300 hover:underline">
          <ExternalLink className="w-3 h-3" aria-hidden="true" />{t('liveStream.whereKey')}
        </a>
      )}
      {error && <p className="text-[11px] text-red-300" role="alert">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-md px-3 py-1.5 text-xs text-white/70 hover:bg-white/10">{t('liveStream.cancel')}</button>
        <button type="button" disabled={!serverOk || !keyOk || saving} onClick={() => void save()} data-testid="live-destination-save"
          className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-500 disabled:opacity-40">{t('liveStream.save')}</button>
      </div>
    </div>
  );
}

const field = 'mt-1 w-full rounded-md border border-white/10 bg-black/30 px-2 h-8 text-xs text-white outline-none focus:border-blue-500/70 disabled:opacity-50';

/**
 * The Broadcast page's live view: what is being streamed (`preview`), start/stop, destinations,
 * picture settings and the encoder.
 */
export function LiveStreamPanel({ live, openOutput, isOutputOpen, preview }: {
  live: LiveStreamApi;
  openOutput: (displayId: string) => Promise<void>;
  isOutputOpen: (displayId: string) => boolean;
  /** The source output's picture. */
  preview: ReactNode;
}) {
  const { t } = useTranslation();
  const { settings, status, info } = live;
  const controls = useLiveControls(live, openOutput, isOutputOpen);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [tests, setTests] = useState<Record<string, LiveTestResult | 'running'>>({});
  const onAir = controls.onAir;

  useEffect(() => {
    void live.reload();
    if (!live.info) void live.probe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // ffmpeg is not chosen by hand any more: a path picked in an older version goes back to the default.
  const customFfmpeg = !!live.settings?.ffmpegPath;
  useEffect(() => {
    if (!customFfmpeg) return;
    void api()?.liveUpdateSettings?.({ ffmpegPath: '' }).then((next) => { if (next) live.setSettings(next); return live.probe(true); }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customFfmpeg]);

  const update = async (patch: Parameters<NonNullable<ReturnType<typeof api>>['liveUpdateSettings'] & {}>[0]) => {
    const next = await api()?.liveUpdateSettings?.(patch);
    if (next) live.setSettings(next);
  };
  const remove = async (d: LiveDestination) => {
    if (!window.confirm(t('liveStream.removeConfirm', { name: destinationLabel(d, t) }))) return;
    const next = await api()?.liveRemoveDestination?.(d.id);
    if (next) live.setSettings(next);
  };
  const test = async (d: LiveDestination) => {
    setTests((m) => ({ ...m, [d.id]: 'running' }));
    const result = await api()?.liveTest?.(d.id).catch(() => ({ ok: false, error: 'unknown' as const }));
    setTests((m) => ({ ...m, [d.id]: result ?? { ok: false, error: 'unknown' } }));
  };

  const upload = useMemo(() => {
    if (!settings) return 0;
    const count = settings.destinations.filter((d) => d.enabled).length;
    return ((videoKbpsOf(settings) + LIVE_AUDIO_KBPS) * count) / 1000;
  }, [settings]);

  if (!live.supported) return null;
  if (!settings && live.loadFailed) {
    return (
      <div className="py-8 text-center text-xs text-white/65" role="alert">
        <p>{t('liveStream.loadFailed')}</p>
        <button type="button" onClick={() => void live.reload()}
          className="mt-3 rounded-lg border border-white/15 px-3 py-1.5 font-semibold text-white/85 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
          {t('liveStream.retryLoad')}
        </button>
      </div>
    );
  }
  if (!settings) return <p className="py-8 text-center text-xs text-white/55" role="status">{t('liveStream.starting')}</p>;
  const encoderOptions: LiveEncoderChoice[] = ['auto', ...(info?.encoders ?? [])];
  if (settings.encoder !== 'auto' && !encoderOptions.includes(settings.encoder)) encoderOptions.push(settings.encoder);

  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(300px,360px)]" data-testid="live-stream-panel">
      <aside className="order-first min-w-0 lg:order-last">
        <div className="space-y-3 lg:sticky lg:top-0">
          <section className={cn('overflow-hidden rounded-xl border', status.active ? 'border-red-500/50' : 'border-white/[0.08]')}>
            <div className="relative aspect-video bg-black">{preview}</div>
            <div className="space-y-2 bg-white/[0.025] px-3 py-2.5">
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-white/50">{t('liveStream.source')}</span>
                <Segmented
                  label={t('liveStream.source')}
                  value={settings.source}
                  onChange={(source) => { if (!onAir) void update({ source }); }}
                  options={LIVE_SOURCES.map((value) => ({
                    value,
                    label: t(value === 'virtual:program' ? 'ndiStudio.outputs.program.title' : 'ndiStudio.views.studio'),
                    title: t(value === 'virtual:program' ? 'liveStream.sourceProgram' : 'liveStream.sourceStudio'),
                    icon: value === 'virtual:program' ? <Film className="w-3 h-3" aria-hidden="true" /> : <Radio className="w-3 h-3" aria-hidden="true" />,
                  }))}
                />
              </div>
              {(status.active || status.starting) && (
                <p className="truncate text-[11px] text-white/55">{status.active ? <LiveStats status={status} /> : t('liveStream.starting')}</p>
              )}
              <LiveStartButton controls={controls} status={status} className="h-9 w-full" />
            </div>
            {(status.error || Object.values(status.destinations).some((d) => d.error && d.state !== 'live') || (status.active && status.speed > 0 && status.speed < 0.95)) && (
              <div className="space-y-1 border-t border-white/[0.06] px-3 py-2"><LiveErrors live={live} /></div>
            )}
          </section>
        </div>
      </aside>

      <div className="min-w-0 space-y-3">
        <Panel title={t('liveStream.destinations')} icon={<Globe className="w-4 h-4" />}
          actions={upload > 0 ? <span className="text-[11px] tabular-nums text-white/55" title={t('liveStream.uploadHint')}>{t('liveStream.upload', { mbps: upload.toFixed(1) })}</span> : null}>
          <ul className="space-y-1.5">
            {settings.destinations.map((d) => {
              const r = tests[d.id];
              return (
                <li key={d.id} className="rounded-lg border border-white/10 bg-black/20 px-2.5 py-1.5">
                  <div className="flex items-center gap-2 text-xs">
                    <input type="checkbox" checked={d.enabled} disabled={onAir} onChange={() => void controls.toggleDestination(d)} aria-label={destinationLabel(d, t)} className="accent-red-500" />
                    <span aria-hidden="true" className={`w-2 h-2 rounded-full ${PLATFORM_DOT[d.platform]}`} />
                    <span className={cn('min-w-0 flex-1 truncate font-semibold', !d.enabled && 'text-white/45')}>{destinationLabel(d, t)}</span>
                    {d.vertical && <span className="shrink-0 rounded border border-pink-400/40 px-1 text-[10px] font-bold text-pink-200" title={t('liveStream.verticalBadgeHint')}>9:16</span>}
                    <StateChip status={status.destinations[d.id]} />
                    <span className="font-mono text-[11px] text-white/55" title={t('liveStream.keysPrivate')}>{d.hasKey ? `••••${d.keyHint ?? ''}` : t('liveStream.noKeyShort')}</span>
                    <button type="button" disabled={onAir || !d.hasKey || r === 'running'} onClick={() => void test(d)} title={t('liveStream.testHint')}
                      className="flex items-center gap-1 rounded-md border border-white/15 px-1.5 py-0.5 text-[11px] text-white/75 hover:bg-white/10 disabled:opacity-40">
                      <Zap className="w-3 h-3" aria-hidden="true" />{r === 'running' ? t('liveStream.testing') : t('liveStream.test')}
                    </button>
                    <button type="button" disabled={onAir} onClick={() => setEditing({ ...d, key: '' })} aria-label={t('liveStream.edit')} title={t('liveStream.edit')} className="p-1 rounded text-white/60 hover:bg-white/10 disabled:opacity-40"><Pencil className="w-3.5 h-3.5" aria-hidden="true" /></button>
                    <button type="button" disabled={onAir} onClick={() => void remove(d)} aria-label={t('liveStream.remove')} title={t('liveStream.remove')} className="p-1 rounded text-white/60 hover:bg-white/10 hover:text-red-300 disabled:opacity-40"><Trash2 className="w-3.5 h-3.5" aria-hidden="true" /></button>
                  </div>
                  {r && r !== 'running' && (
                    <p className={`mt-1 text-[11px] ${r.ok ? 'text-emerald-300' : 'text-red-300'}`} role="status">
                      {r.ok ? t('liveStream.testOk') : t(`liveStream.errors.${r.error ?? 'unknown'}`)}
                      {!r.ok && r.detail && <span className="block font-mono text-white/55 truncate" title={r.detail}>{r.detail}</span>}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          {editing ? (
            <div className="mt-2">
              <DestinationEditor key={editing.id ?? 'new'} draft={editing} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); void live.reload(); }} />
            </div>
          ) : (
            <button type="button" disabled={onAir || settings.destinations.length >= MAX_LIVE_DESTINATIONS} data-testid="live-add-destination"
              onClick={() => setEditing({ platform: 'youtube', name: '', server: LIVE_PLATFORM_INFO.youtube.server, key: '', enabled: true, vertical: defaultVertical('youtube'), hasKey: false })}
              className={cn('flex items-center gap-1.5 rounded-md border border-dashed border-white/20 px-2.5 py-1.5 text-xs text-white/75 hover:bg-white/5 disabled:opacity-40', settings.destinations.length > 0 && 'mt-2')}>
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />{t('liveStream.addDestination')}
            </button>
          )}
          {!live.persistsKeys && <p className="mt-2 text-[11px] text-amber-300">{t('liveStream.keysSessionOnly')}</p>}
        </Panel>

        <Panel title={t('liveStream.picture')} icon={<Film className="w-4 h-4" />}>
          <div className="grid grid-cols-2 gap-2 xl:grid-cols-3">
            <label className="text-[11px] text-white/60">{t('liveStream.quality')}
              <select value={settings.quality} disabled={onAir} onChange={(e) => void update({ quality: e.target.value as LiveStreamSettings['quality'], videoKbps: 0 })} className={field}>
                {LIVE_QUALITIES.map((q) => <option key={q} value={q}>{`${LIVE_QUALITY_INFO[q].height}p ${LIVE_QUALITY_INFO[q].fps} fps`}</option>)}
              </select>
            </label>
            <label className="text-[11px] text-white/60">{t('liveStream.bitrate')}
              <input type="number" min={MIN_VIDEO_KBPS} max={MAX_VIDEO_KBPS} step={500} disabled={onAir} value={videoKbpsOf(settings)}
                onChange={(e) => void update({ videoKbps: Number(e.target.value) })} className={cn(field, 'font-mono')} />
            </label>
            <label className="col-span-2 text-[11px] text-white/60 xl:col-span-1">{t('liveStream.encoder')}
              <select value={settings.encoder} disabled={onAir} onChange={(e) => void update({ encoder: e.target.value as LiveEncoderChoice })} className={field}>
                {encoderOptions.map((e) => <option key={e} value={e}>{e === 'auto' ? t('liveStream.encoderAuto', { name: info?.encoders[0] ? t(`liveStream.encoders.${info.encoders[0]}`) : '—' }) : t(`liveStream.encoders.${e}`)}</option>)}
              </select>
            </label>
          </div>
          {settings.destinations.some((d) => d.vertical) && (
            <div className="mt-3">
              <p className="text-[11px] text-white/60 mb-1">{t('liveStream.verticalLayout', { size: `${verticalSize(settings.quality).width}×${verticalSize(settings.quality).height}` })}</p>
              <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label={t('liveStream.verticalLayout', { size: '' })}>
                {LIVE_VERTICAL_LAYOUTS.map((layout) => (
                  <button key={layout} type="button" role="radio" aria-checked={settings.verticalLayout === layout} disabled={onAir}
                    onClick={() => void update({ verticalLayout: layout })} data-testid={`live-layout-${layout}`} title={t(`liveStream.layoutHints.${layout}`)}
                    className={`flex flex-col items-center gap-1 rounded-lg border p-1.5 text-[11px] disabled:opacity-40 ${settings.verticalLayout === layout ? 'border-pink-400/60 bg-pink-500/10 text-white' : 'border-white/10 text-white/60 hover:bg-white/5'}`}>
                    <LayoutPreview layout={layout} />
                    <span className="font-semibold">{t(`liveStream.layouts.${layout}`)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
