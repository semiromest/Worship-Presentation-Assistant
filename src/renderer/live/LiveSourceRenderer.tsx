import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Camera, MonitorSmartphone, Network, Smartphone } from 'lucide-react';
import { DEFAULT_CHROMA, NO_CROP, type NdiVideoFrameMessage } from '../../shared/ndiStudio';
import { liveSourceName, type LiveSlideSource } from '../../shared/liveSource';
import { dshowKey } from '../../shared/dshowCapture';
import { androidKey } from '../../shared/androidScreen';
import { phoneKey } from '../../shared/phoneLink';
import { SourceRenderer, type DrawParams } from '../ndi/glKeyer';
import { subscribeNdiPort } from '../ndi/ndiPort';
import { subscribeEncodedVideo } from '../ndi/phoneVideo';
import { keepOpen, openCameraStream, openWindowStream } from './liveCapture';
import { addLiveSlideNeed } from './liveSlideNeeds';

/**
 * A live-source slide on an output (projector, NDI Program, the studio's presentation layer) or in the
 * control preview: a camera or capture card, an NDI source, a phone camera or a mirrored phone screen.
 */

const NEUTRAL: DrawParams = { crop: NO_CROP, mirror: false, brightness: 1, contrast: 1, saturation: 1, chroma: DEFAULT_CHROMA };
type Fit = 'cover' | 'contain' | 'fill';

// NDI frames for slides arrive on this window's 'slides' port, fanned out here by source name.
const ndiListeners = new Map<string, Set<(frame: NdiVideoFrameMessage) => void>>();
let ndiSubscription: (() => void) | null = null;
function subscribeSlideNdi(source: string, listener: (frame: NdiVideoFrameMessage) => void): () => void {
  ndiSubscription ??= subscribeNdiPort('slides', (message) => {
    if (message.type === 'frame') for (const fn of ndiListeners.get(message.source) ?? []) fn(message);
  });
  let set = ndiListeners.get(source);
  if (!set) { set = new Set(); ndiListeners.set(source, set); }
  set.add(listener);
  return () => { set!.delete(listener); };
}

const mediaStyle = (fit: Fit): CSSProperties => ({ width: '100%', height: '100%', display: 'block', objectFit: fit });

/** Sources Chromium opens itself: cameras / capture cards, and windows. */
function StreamView({ source, fit, muted, volume, onLive }: { source: LiveSlideSource; fit: Fit; muted: boolean; volume: number; onLive: (live: boolean) => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const deps = JSON.stringify(source);
  useEffect(() => {
    const video = ref.current;
    if (!video || !navigator.mediaDevices?.getUserMedia) return;
    const s = JSON.parse(deps) as LiveSlideSource;
    const open = s.kind === 'window'
      ? () => openWindowStream(s.window)
      : s.kind === 'camera' ? () => openCameraStream(s.deviceId, s.format, s.audioDeviceId) : null;
    if (!open) return;
    const stop = keepOpen(open, (media) => {
      video.srcObject = media;
      void video.play().catch(() => {});
      onLive(true);
    }, (error) => { console.warn('[live-slide] source unavailable', error); onLive(false); });
    return () => { stop(); video.srcObject = null; onLive(false); };
  }, [deps, onLive]);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.muted = muted;
    video.volume = Math.max(0, Math.min(1, volume));
  }, [muted, volume]);
  return <video ref={ref} muted={muted} playsInline autoPlay disablePictureInPicture style={mediaStyle(fit)} />;
}

/** Sources main receives for this window: NDI (raw frames), phones, Android screens and ffmpeg captures (H.264). */
function ReceivedView({ source, fit, onLive }: { source: LiveSlideSource; fit: Fit; onLive: (live: boolean) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const deps = JSON.stringify(source);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const s = JSON.parse(deps) as LiveSlideSource;
    const renderer = new SourceRenderer(canvas);
    let live = false;
    const seen = () => { if (!live) { live = true; onLive(true); } };
    const offs: Array<() => void> = [];
    if (s.kind === 'ndi') {
      offs.push(addLiveSlideNeed({ kind: 'ndi', source: s.source }));
      offs.push(subscribeSlideNdi(s.source.name, (frame) => {
        renderer.draw({ kind: 'pixels', format: frame.format, data: frame.data, width: frame.width, height: frame.height }, NEUTRAL);
        seen();
      }));
    } else if (s.kind === 'phone' || s.kind === 'android' || (s.kind === 'camera' && s.dshow)) {
      const key = s.kind === 'phone' ? phoneKey(s.phone) : s.kind === 'android' ? androidKey(s.android.serial) : dshowKey(s.dshow!);
      offs.push(s.kind === 'phone'
        ? addLiveSlideNeed({ kind: 'phone', phone: s.phone })
        : s.kind === 'android'
          ? addLiveSlideNeed({ kind: 'android', serial: s.android.serial })
          : addLiveSlideNeed({ kind: 'dshow', name: s.dshow!, ...(s.format ? { format: s.format } : {}) }));
      offs.push(subscribeEncodedVideo(key, (frame) => {
        renderer.draw({ kind: 'element', element: frame, width: frame.displayWidth, height: frame.displayHeight }, NEUTRAL);
        seen();
      }));
    }
    return () => { for (const off of offs) off(); renderer.dispose(); onLive(false); };
  }, [deps, onLive]);
  return <canvas ref={ref} style={mediaStyle(fit)} />;
}

const ICONS = { camera: Camera, ndi: Network, phone: Smartphone, android: MonitorSmartphone, window: MonitorSmartphone } as const;

export default function LiveSourceRenderer({ source, fit = 'contain', muted = true, volume = 1 }: {
  source: LiveSlideSource;
  fit?: Fit;
  muted?: boolean;
  volume?: number;
}) {
  const { t } = useTranslation();
  const [live, setLive] = useState(false);
  const received = source.kind === 'ndi' || source.kind === 'phone' || source.kind === 'android' || (source.kind === 'camera' && !!source.dshow);
  const Icon = ICONS[source.kind];
  return (
    <div className="relative h-full w-full overflow-hidden bg-black" data-live-source={source.kind}>
      {received
        ? <ReceivedView source={source} fit={fit} onLive={setLive} />
        : <StreamView source={source} fit={fit} muted={muted} volume={volume} onLive={setLive} />}
      {!live && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 text-white/55">
          <Icon className="h-12 w-12 animate-pulse" aria-hidden="true" />
          <span className="text-sm">{liveSourceName(source)}</span>
          <span className="text-xs text-white/40">{t('liveSource.waiting')}</span>
        </div>
      )}
    </div>
  );
}
