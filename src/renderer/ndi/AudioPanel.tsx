import { useTranslation } from 'react-i18next';
import { Headphones, Mic, Music, Network, Video } from 'lucide-react';
import { MAX_GAIN, type NdiReceiveState, type StudioScene } from '../../shared/ndiStudio';
import type { NdiStatus } from '../../shared/virtualOutputs';
import { useStudioStore } from './studioStore';
import { useInputLevel } from './ndiHooks';
import { Badge, LevelMeter, Panel, SelectRow, SliderRow, Toggle } from './controls';
import { isOwnStudioSource, splitNdiName } from './layerMeta';
import { usePhoneLink } from './phoneVideo';
import { PHONE_AUDIO_PREFIX, phoneAudioId, phoneKey } from '../../shared/phoneLink';

const db = (gain: number) => (gain <= 0 ? '−∞ dB' : `${(20 * Math.log10(gain)).toFixed(1)} dB`);

export default function AudioPanel({ scene, microphones, receive, status, active }: {
  scene: StudioScene; microphones: MediaDeviceInfo[]; receive: NdiReceiveState; status: NdiStatus | null; active: boolean;
}) {
  const { t } = useTranslation();
  const setAudio = useStudioStore((s) => s.setAudio);
  const { audio } = scene;
  const micLevel = useInputLevel(audio.micDeviceId, audio.micGain, active);
  const ndiSources = receive.sources.filter((s) => !isOwnStudioSource(s.name));
  if (audio.ndiSource && !audio.ndiSource.startsWith(PHONE_AUDIO_PREFIX) && !ndiSources.some((s) => s.name === audio.ndiSource)) ndiSources.unshift({ name: audio.ndiSource });
  const phoneLink = usePhoneLink();
  // Phones in the scene first, then any found on the network.
  const phones = [...scene.layers.flatMap((l) => (l.kind === 'phone' && l.phone ? [l.phone] : [])), ...phoneLink.sources]
    .filter((p, i, all) => all.findIndex((q) => phoneKey(q) === phoneKey(p)) === i);
  const phoneAudio = audio.ndiSource.startsWith(PHONE_AUDIO_PREFIX);
  const phoneStatus = phoneAudio ? phoneLink.statuses[audio.ndiSource.slice(PHONE_AUDIO_PREFIX.length)] : undefined;
  const ndiStatus = audio.ndiSource && !phoneAudio ? receive.statuses[audio.ndiSource] : undefined;
  const live = status?.audio ?? {};
  const flowing = (id: string) => !!live[id]?.primed;

  return (
    <div className="space-y-3">

      <Panel title={t('ndiStudio.audio.presentation')} icon={<Video className="w-4 h-4" />}
        actions={flowing('video') || flowing('music') ? <Badge tone="ok">{t('ndiStudio.audio.flowing')}</Badge> : null}>
        <Toggle checked={audio.program} onChange={(program) => setAudio({ program })} label={t('ndiStudio.audio.videos')} hint={t('ndiStudio.audio.videosHint')} />
        <Toggle checked={audio.music} onChange={(music) => setAudio({ music })} label={<span className="inline-flex items-center gap-1.5"><Music className="w-3.5 h-3.5" aria-hidden="true" />{t('ndiStudio.audio.music')}</span>} hint={t('ndiStudio.audio.musicHint')} />
      </Panel>

      <Panel title={t('ndiStudio.audio.microphone')} icon={<Mic className="w-4 h-4" />}
        actions={flowing('mic') ? <Badge tone="ok">{t('ndiStudio.audio.flowing')}</Badge> : null}>
        <SelectRow label={t('ndiStudio.audio.input')} value={audio.micDeviceId} onChange={(micDeviceId) => setAudio({ micDeviceId })}>
          <option value="">{t('ndiStudio.audio.none')}</option>
          {microphones.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `${t('ndiStudio.audio.microphone')} ${i + 1}`}</option>)}
        </SelectRow>
        {audio.micDeviceId && (
          <>
            <div className="py-1.5"><LevelMeter level={micLevel} label={t('ndiStudio.audio.level')} /></div>
            <SliderRow label={t('ndiStudio.audio.gain')} value={audio.micGain} min={0} max={MAX_GAIN} onChange={(micGain) => setAudio({ micGain })} format={db} resetTo={1} />
          </>
        )}
        <p className="text-[11px] text-white/45 flex gap-1.5"><Headphones className="w-3.5 h-3.5 shrink-0 mt-px" aria-hidden="true" />{t('ndiStudio.audio.micHint')}</p>
      </Panel>

      <Panel title={t('ndiStudio.audio.ndi')} icon={<Network className="w-4 h-4" />}
        actions={flowing('ndi') ? <Badge tone="ok">{t('ndiStudio.audio.flowing')}</Badge> : null}>
        <SelectRow label={t('ndiStudio.audio.ndiSource')} value={audio.ndiSource} onChange={(ndiSource) => setAudio({ ndiSource })}>
          <option value="">{t('ndiStudio.audio.none')}</option>
          {ndiSources.map((s) => { const p = splitNdiName(s.name); return <option key={s.name} value={s.name}>{p.name}{p.machine ? ` — ${p.machine}` : ''}</option>; })}
          {phones.length > 0 && (
            <optgroup label={t('ndiStudio.phones.title')}>
              {phones.map((p) => <option key={phoneKey(p)} value={phoneAudioId(p)}>{p.name}</option>)}
            </optgroup>
          )}
        </SelectRow>
        {audio.ndiSource && (
          <>
            <p className="text-[11px] text-white/50 py-1">
              {phoneAudio
                ? (phoneStatus?.audio ? t('ndiStudio.audio.ndiFormat', { rate: '48.0', channels: 1 }) : t('ndiStudio.audio.ndiNoAudio'))
                : ndiStatus?.audio
                ? t('ndiStudio.audio.ndiFormat', { rate: (ndiStatus.audio.sampleRate / 1000).toFixed(1), channels: ndiStatus.audio.channels })
                : t('ndiStudio.audio.ndiNoAudio')}
            </p>
            <SliderRow label={t('ndiStudio.audio.gain')} value={audio.ndiGain} min={0} max={MAX_GAIN} onChange={(ndiGain) => setAudio({ ndiGain })} format={db} resetTo={1} />
          </>
        )}
      </Panel>

      <p className="text-[11px] leading-relaxed text-white/55 px-0.5">{t('ndiStudio.audio.syncHint')}</p>
    </div>
  );
}
