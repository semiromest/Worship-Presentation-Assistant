import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Aperture, Camera, Focus, Gamepad2, Link2, Link2Off, Loader2, SunMedium, TriangleAlert, Usb } from 'lucide-react';
import { CAMERA_LIMITS, cameraInputs, normalizeAtemAddress, type AtemCameraView, type AtemInput, type AtemMixEffectView } from '../../shared/blackmagic';
import { Badge, Panel, Segmented, SliderRow, Toggle } from './controls';
import { loadAtemSettings, saveAtemSettings, useAtem, useCameraSender, usePanels } from './blackmagic';
import { playSfx } from '../sfx';
import { cn } from '../utils';

/**
 * Broadcast page → Switcher: an ATEM on the network (program/preview, cut, auto, fade to black),
 * Blackmagic cameras through the ATEM's camera control, and Blackmagic USB panels.
 */
export default function AtemPanel() {
  const { t } = useTranslation();
  const atem = useAtem();
  const { snapshot } = atem;
  const [settings, setSettings] = useState(loadAtemSettings);
  const [address, setAddress] = useState(settings.address || snapshot.address);
  const [me, setMe] = useState(0);
  useEffect(() => { if (snapshot.address && !address) setAddress(snapshot.address); }, [snapshot.address, address]);

  const connected = snapshot.status === 'connected';
  const idle = snapshot.status === 'disconnected';
  const validAddress = normalizeAtemAddress(address) !== null;
  const mix = snapshot.mixEffects.find((m) => m.index === me) ?? snapshot.mixEffects[0];

  const updateSettings = (patch: Partial<typeof settings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveAtemSettings(next);
  };

  const connect = async () => {
    if (!validAddress) return;
    updateSettings({ address: address.trim() });
    playSfx('open');
    await atem.connect(address);
  };

  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]" data-testid="atem-panel">
      <div className="min-w-0 space-y-3">
        <Panel
          title={t('ndiStudio.atem.switcher')}
          icon={<Link2 className="w-3.5 h-3.5" />}
          actions={<StatusBadge status={snapshot.status} />}
        >
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => { e.preventDefault(); if (idle) void connect(); }}
          >
            <label className="sr-only" htmlFor="atem-address">{t('ndiStudio.atem.address')}</label>
            <input
              id="atem-address"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              disabled={!idle}
              placeholder="192.168.10.240"
              spellCheck={false}
              className={cn('h-8 w-48 rounded-md border bg-black/30 px-2 font-mono text-[12px] text-white/90 outline-none focus:border-blue-500/70 disabled:opacity-60',
                address && !validAddress ? 'border-red-500/60' : 'border-white/10')}
            />
            {idle ? (
              <button type="submit" disabled={!validAddress} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-blue-600 px-3 text-[12px] font-semibold text-white hover:bg-blue-500 disabled:opacity-40">
                <Link2 className="w-3.5 h-3.5" aria-hidden="true" />{t('ndiStudio.atem.connect')}
              </button>
            ) : (
              <button type="button" onClick={() => { playSfx('close'); void atem.disconnect(); }} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-white/10 px-3 text-[12px] font-semibold text-white/85 hover:bg-white/15">
                <Link2Off className="w-3.5 h-3.5" aria-hidden="true" />{t('ndiStudio.atem.disconnect')}
              </button>
            )}
            {snapshot.model && <span className="text-[12px] text-white/60">{snapshot.model}</span>}
          </form>
          {address && !validAddress && <p className="mt-1 text-[11px] text-red-300">{t('ndiStudio.atem.invalidAddress')}</p>}
          {snapshot.error && (
            <p className="mt-1.5 flex items-start gap-1.5 text-[11px] text-amber-200">
              <TriangleAlert className="mt-px w-3.5 h-3.5 shrink-0" aria-hidden="true" />{snapshot.error}
            </p>
          )}
          <Toggle checked={settings.autoConnect} onChange={(v) => updateSettings({ autoConnect: v, address: address.trim() || settings.address })} label={t('ndiStudio.atem.autoConnect')} hint={t('ndiStudio.atem.autoConnectHint')} />
          {!connected && <p className="text-[11px] leading-snug text-white/45">{t('ndiStudio.atem.usbHint')}</p>}
        </Panel>

        {connected && mix && (
          <Panel
            title={t('ndiStudio.atem.buses')}
            actions={snapshot.mixEffects.length > 1 ? (
              <Segmented<string>
                label={t('ndiStudio.atem.mixEffect')}
                value={String(mix.index)}
                onChange={(v) => setMe(Number(v))}
                options={snapshot.mixEffects.map((m) => ({ value: String(m.index), label: `M/E ${m.index + 1}` }))}
              />
            ) : undefined}
          >
            <Bus label={t('ndiStudio.atem.program')} tone="program" inputs={snapshot.inputs} active={mix.program} onPick={(input) => void atem.command({ type: 'program', me: mix.index, input })} />
            <Bus label={t('ndiStudio.atem.preview')} tone="preview" inputs={snapshot.inputs} active={mix.preview} onPick={(input) => void atem.command({ type: 'preview', me: mix.index, input })} />
            <Transition mix={mix} onRun={(type) => { playSfx('forward'); void atem.command({ type, me: mix.index }); }} />
          </Panel>
        )}

        {connected && <CameraControl cameras={snapshot.cameras} inputs={cameraInputs(snapshot)} available={snapshot.cameraControl} />}
      </div>

      <PanelsCard />
    </div>
  );
}

function StatusBadge({ status }: { status: 'disconnected' | 'connecting' | 'connected' }) {
  const { t } = useTranslation();
  if (status === 'connected') return <Badge tone="ok">{t('ndiStudio.atem.status.connected')}</Badge>;
  if (status === 'connecting') return <Badge tone="warn"><Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />{t('ndiStudio.atem.status.connecting')}</Badge>;
  return <Badge>{t('ndiStudio.atem.status.disconnected')}</Badge>;
}

function Bus({ label, tone, inputs, active, onPick }: { label: string; tone: 'program' | 'preview'; inputs: AtemInput[]; active: number; onPick: (input: number) => void }) {
  return (
    <div className="py-1.5">
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-white/50">{label}</div>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
        {inputs.map((input) => {
          const on = input.id === active;
          return (
            <button
              key={input.id}
              type="button"
              role="radio"
              aria-checked={on}
              title={input.longName}
              onClick={() => onPick(input.id)}
              className={cn('h-9 min-w-[52px] rounded-md border px-2 text-[12px] font-bold transition-colors',
                on
                  ? (tone === 'program' ? 'border-red-400 bg-red-600 text-white' : 'border-emerald-400 bg-emerald-600 text-white')
                  : 'border-white/10 bg-white/[0.06] text-white/80 hover:bg-white/[0.12]')}
            >
              {input.shortName}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Transition({ mix, onRun }: { mix: AtemMixEffectView; onRun: (type: 'cut' | 'auto' | 'ftb') => void }) {
  const { t } = useTranslation();
  const base = 'h-10 min-w-[84px] rounded-md px-3 text-[12px] font-bold uppercase tracking-wide transition-colors';
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-2.5">
      <button type="button" onClick={() => onRun('cut')} className={cn(base, 'bg-white/[0.1] text-white hover:bg-white/[0.18]')}>{t('ndiStudio.atem.cut')}</button>
      <button type="button" onClick={() => onRun('auto')} className={cn(base, mix.inTransition ? 'bg-amber-500 text-black' : 'bg-white/[0.1] text-white hover:bg-white/[0.18]')}>{t('ndiStudio.atem.auto')}</button>
      <button type="button" onClick={() => onRun('ftb')} aria-pressed={mix.fadeToBlack} className={cn(base, 'ms-auto', mix.fadeToBlack ? 'bg-red-600 text-white animate-pulse' : 'bg-white/[0.06] text-white/70 hover:bg-white/[0.14]')}>{t('ndiStudio.atem.ftb')}</button>
    </div>
  );
}

interface CameraDraft { iris: number; focus: number; kelvin: number; tint: number; gainDb: number }

function CameraControl({ cameras, inputs, available }: { cameras: AtemCameraView[]; inputs: AtemInput[]; available: boolean }) {
  const { t } = useTranslation();
  const send = useCameraSender();
  const [selected, setSelected] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<Record<number, CameraDraft>>({});
  const cameraId = selected !== null && inputs.some((i) => i.id === selected) ? selected : inputs[0]?.id ?? null;
  const reported = useMemo(() => cameras.find((c) => c.id === cameraId), [cameras, cameraId]);

  // What the camera reports wins over what the sliders last sent (the operator may use ATEM Software Control too).
  const { id: rId, focus: rFocus, kelvin: rKelvin, tint: rTint, gainDb: rGain } = reported ?? {};
  useEffect(() => {
    if (rId === undefined || rFocus === undefined || rKelvin === undefined || rTint === undefined || rGain === undefined) return;
    setDrafts((d) => ({ ...d, [rId]: { iris: d[rId]?.iris ?? 0.5, focus: rFocus, kelvin: rKelvin, tint: rTint, gainDb: rGain } }));
  }, [rId, rFocus, rKelvin, rTint, rGain]);

  if (!available) {
    return <Panel title={t('ndiStudio.atem.cameras')} icon={<Camera className="w-3.5 h-3.5" />}><p className="text-[11px] text-white/45">{t('ndiStudio.atem.noCameraControl')}</p></Panel>;
  }
  if (cameraId === null) return null;
  const draft: CameraDraft = drafts[cameraId] ?? { iris: 0.5, focus: 0.5, kelvin: CAMERA_LIMITS.kelvin.default, tint: CAMERA_LIMITS.tint.default, gainDb: CAMERA_LIMITS.gainDb.default };
  const change = (patch: Partial<CameraDraft>) => setDrafts((d) => ({ ...d, [cameraId]: { ...draft, ...patch } }));
  const autoButton = (label: string, onClick: () => void) => (
    <button type="button" onClick={onClick} className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-blue-200 bg-blue-500/15 hover:bg-blue-500/25">{label}</button>
  );

  return (
    <Panel
      title={t('ndiStudio.atem.cameras')}
      icon={<Camera className="w-3.5 h-3.5" />}
      actions={(
        <select
          aria-label={t('ndiStudio.atem.camera')}
          value={cameraId}
          onChange={(e) => setSelected(Number(e.target.value))}
          className="h-7 rounded-md border border-white/10 bg-black/30 px-1.5 text-[12px] text-white/90"
        >
          {inputs.map((i) => <option key={i.id} value={i.id}>{t('ndiStudio.atem.cameraN', { n: i.id, name: i.longName })}</option>)}
        </select>
      )}
    >
      {!reported && <p className="pb-1 text-[11px] text-white/45">{t('ndiStudio.atem.cameraSilent')}</p>}
      <div className="grid gap-x-4 sm:grid-cols-2">
        <div>
          <div className="flex items-center justify-between pt-1"><span className="inline-flex items-center gap-1 text-[11px] font-semibold text-white/70"><Aperture className="w-3 h-3" aria-hidden="true" />{t('ndiStudio.atem.iris')}{reported?.fNumber ? ` · f/${reported.fNumber}` : ''}</span>{autoButton(t('ndiStudio.atem.autoIris'), () => send({ type: 'autoIris', camera: cameraId }))}</div>
          <SliderRow label={t('ndiStudio.atem.irisOpen')} value={draft.iris} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => { change({ iris: v }); send({ type: 'iris', camera: cameraId, value: v }); }} />
          <div className="flex items-center justify-between pt-1"><span className="inline-flex items-center gap-1 text-[11px] font-semibold text-white/70"><Focus className="w-3 h-3" aria-hidden="true" />{t('ndiStudio.atem.focus')}</span>{autoButton(t('ndiStudio.atem.autoFocus'), () => send({ type: 'autoFocus', camera: cameraId }))}</div>
          <SliderRow label={t('ndiStudio.atem.focusNearFar')} value={draft.focus} min={0} max={1} step={0.005} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => { change({ focus: v }); send({ type: 'focus', camera: cameraId, value: v }); }} />
        </div>
        <div>
          <div className="flex items-center justify-between pt-1"><span className="inline-flex items-center gap-1 text-[11px] font-semibold text-white/70"><SunMedium className="w-3 h-3" aria-hidden="true" />{t('ndiStudio.atem.whiteBalance')}</span>{autoButton(t('ndiStudio.atem.autoWhiteBalance'), () => send({ type: 'autoWhiteBalance', camera: cameraId }))}</div>
          <SliderRow label={t('ndiStudio.atem.kelvin')} value={draft.kelvin} min={CAMERA_LIMITS.kelvin.min} max={CAMERA_LIMITS.kelvin.max} step={CAMERA_LIMITS.kelvin.step} resetTo={CAMERA_LIMITS.kelvin.default} format={(v) => `${v} K`}
            onChange={(v) => { change({ kelvin: v }); send({ type: 'whiteBalance', camera: cameraId, kelvin: v, tint: draft.tint }); }} />
          <SliderRow label={t('ndiStudio.atem.tint')} value={draft.tint} min={CAMERA_LIMITS.tint.min} max={CAMERA_LIMITS.tint.max} step={1} resetTo={0} format={(v) => (v > 0 ? `+${v}` : String(v))}
            onChange={(v) => { change({ tint: v }); send({ type: 'whiteBalance', camera: cameraId, kelvin: draft.kelvin, tint: v }); }} />
          <SliderRow label={t('ndiStudio.atem.gain')} value={draft.gainDb} min={CAMERA_LIMITS.gainDb.min} max={CAMERA_LIMITS.gainDb.max} step={CAMERA_LIMITS.gainDb.step} resetTo={0} format={(v) => `${v > 0 ? '+' : ''}${v} dB`}
            onChange={(v) => { change({ gainDb: v }); send({ type: 'gain', camera: cameraId, db: v }); }} />
        </div>
      </div>
    </Panel>
  );
}

function PanelsCard() {
  const { t } = useTranslation();
  const panels = usePanels();
  if (!panels.supported) return null;
  const { state } = panels;
  return (
    <Panel title={t('ndiStudio.atem.panels.title')} icon={<Usb className="w-3.5 h-3.5" />} className="self-start">
      <Toggle checked={state.enabled} onChange={(v) => void panels.setEnabled(v)} label={t('ndiStudio.atem.panels.enable')} hint={t('ndiStudio.atem.panels.hint')} />
      {state.enabled && (
        <div className="mt-1 space-y-1">
          {state.devices.length === 0 && state.available && <p className="text-[11px] text-white/45">{t('ndiStudio.atem.panels.none')}</p>}
          {state.devices.map((d) => (
            <div key={d.id} className="flex items-center gap-2 rounded-md bg-white/[0.04] px-2 py-1.5 text-[12px] text-white/85">
              <Gamepad2 className="w-3.5 h-3.5 text-emerald-300" aria-hidden="true" />{d.name}
            </div>
          ))}
          {!state.available && <p className="text-[11px] text-red-300">{t('ndiStudio.atem.panels.unavailable')}</p>}
          {state.error && <p className="text-[11px] text-amber-200">{state.error}</p>}
        </div>
      )}
      <dl className="mt-2 space-y-2 border-t border-white/[0.06] pt-2 text-[11px] leading-snug">
        <div>
          <dt className="font-semibold text-white/70">{t('ndiStudio.atem.panels.speedEditor')}</dt>
          <dd className="text-white/50">{t('ndiStudio.atem.panels.speedEditorMap')}</dd>
        </div>
        <div>
          <dt className="font-semibold text-white/70">{t('ndiStudio.atem.panels.microPanel')}</dt>
          <dd className="text-white/50">{t('ndiStudio.atem.panels.microPanelMap')}</dd>
        </div>
      </dl>
    </Panel>
  );
}
