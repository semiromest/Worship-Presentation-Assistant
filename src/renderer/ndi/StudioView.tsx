import { useEffect, useLayoutEffect, useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from 'react';
import { DEFAULT_STUDIO_SCENE, captionsRegion, normalizeStudioScene, pagePlacement, regionClip, type StudioAudio, type StudioLayer, type StudioRect, type StudioScene } from '../../shared/ndiStudio';
import type { NdiVideoFrameMessage } from '../../shared/ndiStudio';
import { SourceRenderer, type DrawParams } from './glKeyer';
import { subscribeNdiPort } from './ndiPort';
import { lastEncodedFrame, lastPhoneFrame, subscribeEncodedVideo, subscribePhoneVideo } from './phoneVideo';
import { cameraVideoConstraints } from '../../shared/captureDevices';
import { dshowKey } from '../../shared/dshowCapture';
import { androidKey } from '../../shared/androidScreen';
import { keepOpen, openWindowStream } from '../live/liveCapture';
import LyricsView from '../components/LyricsView';
import { LiveCaptions } from '../components/CaptionOverlay';
import { useCaptionOverlayStore } from '../state/useCaptionOverlayStore';
import { StreamAudioTap } from '../audio/programAudioTap';
import StudioTextView from './StudioText';

const PAGE_W = 1920;
const PAGE_H = 1080;

// ─── Received NDI frames: one port from the receiver process, fanned out to layers by source ──

type FrameListener = (frame: NdiVideoFrameMessage) => void;
const frameListeners = new Map<string, Set<FrameListener>>();
let frameSubscription: (() => void) | null = null;
/** Last frame per source, so a layer added (or re-shown) later draws immediately. */
const lastFrames = new Map<string, NdiVideoFrameMessage>();

function subscribeFrames(source: string, listener: FrameListener): () => void {
  // Drawn synchronously in the handler; the port then acknowledges and the next frame comes.
  frameSubscription ??= subscribeNdiPort('studio', (message) => {
    if (message.type !== 'frame') return;
    lastFrames.set(message.source, message);
    for (const fn of frameListeners.get(message.source) ?? []) fn(message);
  });
  let set = frameListeners.get(source);
  if (!set) { set = new Set(); frameListeners.set(source, set); }
  set.add(listener);
  const last = lastFrames.get(source);
  if (last) listener(last);
  return () => { set!.delete(listener); };
}

function drawParams(layer: StudioLayer): DrawParams {
  return { crop: layer.crop, mirror: layer.mirror, brightness: layer.brightness, contrast: layer.contrast, saturation: layer.saturation, chroma: layer.chroma };
}

/** Always-current ref so draw loops read the latest layer settings without restarting. */
function useLatest<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => { ref.current = value; });
  return ref;
}

const canvasStyle = (fit: StudioLayer['fit']): CSSProperties => ({
  width: '100%', height: '100%', display: 'block', objectFit: fit === 'stretch' ? 'fill' : fit,
});

function CameraSource({ layer }: { layer: StudioLayer }) {
  // Cards Chromium shows black (DeckLink…) come through ffmpeg as H.264, decoded like a phone.
  if (layer.dshow) return <EncodedSource layer={layer} sourceKey={dshowKey(layer.dshow)} />;
  return <ChromiumCameraSource layer={layer} />;
}

function ChromiumCameraSource({ layer }: { layer: StudioLayer }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const params = useLatest(drawParams(layer));
  const deviceId = layer.deviceId ?? '';
  const format = layer.format ? `${layer.format.width}x${layer.format.height}@${layer.format.fps}` : '';

  useEffect(() => {
    const canvas = canvasRef.current, video = videoRef.current;
    if (!canvas || !video || !navigator.mediaDevices?.getUserMedia) return;
    let stopped = false;
    let stream: MediaStream | null = null;
    let frameHandle = 0;
    const renderer = new SourceRenderer(canvas);
    const draw = () => {
      if (stopped) return;
      if (video.readyState >= 2 && video.videoWidth) {
        renderer.draw({ kind: 'element', element: video, width: video.videoWidth, height: video.videoHeight }, params.current);
      }
      schedule();
    };
    // Animation frames follow the output's 30 fps paint clock, which a live camera drives anyway.
    const schedule = () => { frameHandle = requestAnimationFrame(draw); };
    const [, w, h, fps] = /^(d+)x(d+)@(d+)$/.exec(format) ?? [];
    void navigator.mediaDevices.getUserMedia({
      audio: false,
      video: cameraVideoConstraints(deviceId, w ? { width: Number(w), height: Number(h), fps: Number(fps) } : undefined),
    }).then((media) => {
      if (stopped) { media.getTracks().forEach((t) => t.stop()); return; }
      stream = media;
      video.srcObject = media;
      void video.play().catch(() => {});
      schedule();
    }).catch((error: unknown) => console.warn('[studio] camera unavailable', error));
    return () => {
      stopped = true;
      cancelAnimationFrame(frameHandle);
      stream?.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
      renderer.dispose();
    };
  }, [deviceId, format, params]);

  return (
    <>
      {/* Kept in the render tree (not display:none) so Chromium keeps decoding the camera. */}
      <video ref={videoRef} data-studio-source muted playsInline autoPlay style={{ position: 'absolute', width: 2, height: 2, opacity: 0, pointerEvents: 'none' }} />
      <canvas ref={canvasRef} style={canvasStyle(layer.fit)} />
    </>
  );
}

function NdiSource({ layer }: { layer: StudioLayer }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const params = useLatest(drawParams(layer));
  const name = layer.source?.name ?? '';
  const lastRef = useRef<NdiVideoFrameMessage | null>(null);
  const rendererRef = useRef<SourceRenderer | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !name) return;
    const renderer = new SourceRenderer(canvas);
    rendererRef.current = renderer;
    const off = subscribeFrames(name, (frame) => {
      lastRef.current = frame;
      renderer.draw({ kind: 'pixels', format: frame.format, data: frame.data, width: frame.width, height: frame.height }, params.current);
    });
    return () => { off(); renderer.dispose(); rendererRef.current = null; };
  }, [name, params]);

  // Settings changed on a still source (a paused camera, a slide): redraw the last frame.
  const signature = JSON.stringify(drawParams(layer));
  useEffect(() => {
    const frame = lastRef.current, renderer = rendererRef.current;
    if (frame && renderer) renderer.draw({ kind: 'pixels', format: frame.format, data: frame.data, width: frame.width, height: frame.height }, params.current);
  }, [signature, params]);

  return <canvas ref={canvasRef} style={canvasStyle(layer.fit)} />;
}

/** A phone camera (Kadraj app): hardware-decoded frames drawn as they arrive. */
function PhoneSource({ layer }: { layer: StudioLayer }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const params = useLatest(drawParams(layer));
  const rendererRef = useRef<SourceRenderer | null>(null);
  const host = layer.phone?.host ?? '';
  const port = layer.phone?.port ?? 0;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !host) return;
    const renderer = new SourceRenderer(canvas);
    rendererRef.current = renderer;
    const off = subscribePhoneVideo({ host, port }, (frame) => {
      renderer.draw({ kind: 'element', element: frame, width: frame.displayWidth, height: frame.displayHeight }, params.current);
    });
    return () => { off(); renderer.dispose(); rendererRef.current = null; };
  }, [host, port, params]);

  const signature = JSON.stringify(drawParams(layer));
  useEffect(() => {
    const frame = host ? lastPhoneFrame({ host, port }) : null;
    const renderer = rendererRef.current;
    if (frame && renderer) renderer.draw({ kind: 'element', element: frame, width: frame.displayWidth, height: frame.displayHeight }, params.current);
  }, [signature, params, host, port]);

  return <canvas ref={canvasRef} style={canvasStyle(layer.fit)} />;
}

/** H.264 forwarded by main (a capture card read through ffmpeg), decoded with WebCodecs. */
function EncodedSource({ layer, sourceKey }: { layer: StudioLayer; sourceKey: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const params = useLatest(drawParams(layer));
  const rendererRef = useRef<SourceRenderer | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = new SourceRenderer(canvas);
    rendererRef.current = renderer;
    const off = subscribeEncodedVideo(sourceKey, (frame) => {
      renderer.draw({ kind: 'element', element: frame, width: frame.displayWidth, height: frame.displayHeight }, params.current);
    });
    return () => { off(); renderer.dispose(); rendererRef.current = null; };
  }, [sourceKey, params]);
  const signature = JSON.stringify(drawParams(layer));
  useEffect(() => {
    const frame = lastEncodedFrame(sourceKey), renderer = rendererRef.current;
    if (frame && renderer) renderer.draw({ kind: 'element', element: frame, width: frame.displayWidth, height: frame.displayHeight }, params.current);
  }, [signature, params, sourceKey]);
  return <canvas ref={canvasRef} style={canvasStyle(layer.fit)} />;
}

/** A window or display of this computer (a wireless display receiver), found again by its title. */
function ScreenSource({ layer }: { layer: StudioLayer }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const params = useLatest(drawParams(layer));
  const id = layer.window?.id ?? '';
  const name = layer.window?.name ?? '';
  useEffect(() => {
    const canvas = canvasRef.current, video = videoRef.current;
    if (!canvas || !video || (!id && !name)) return;
    const renderer = new SourceRenderer(canvas);
    let frameHandle = 0;
    let stopped = false;
    const draw = () => {
      if (stopped) return;
      if (video.readyState >= 2 && video.videoWidth) renderer.draw({ kind: 'element', element: video, width: video.videoWidth, height: video.videoHeight }, params.current);
      frameHandle = requestAnimationFrame(draw);
    };
    const stop = keepOpen(() => openWindowStream({ id, name }), (media) => {
      video.srcObject = media;
      void video.play().catch(() => {});
      cancelAnimationFrame(frameHandle);
      frameHandle = requestAnimationFrame(draw);
    }, (error) => console.warn('[studio] window unavailable', error));
    return () => { stopped = true; cancelAnimationFrame(frameHandle); stop(); video.srcObject = null; renderer.dispose(); };
  }, [id, name, params]);
  return (
    <>
      <video ref={videoRef} data-studio-source muted playsInline autoPlay style={{ position: 'absolute', width: 2, height: 2, opacity: 0, pointerEvents: 'none' }} />
      <canvas ref={canvasRef} style={canvasStyle(layer.fit)} />
    </>
  );
}

/** Renders a 1920x1080 page (presentation, lyrics, captions) so that the layer's region of it fills the box. */
function ScaledPage({ layer, region = layer.region, children }: { layer: StudioLayer; region?: StudioRect; children: ReactNode }) {
  const boxW = layer.rect.w * PAGE_W;
  const boxH = layer.rect.h * PAGE_H;
  const placed = pagePlacement(layer, region ?? undefined);
  return (
    <div
      style={{
        position: 'absolute', left: 0, top: 0, width: PAGE_W, height: PAGE_H,
        // The transform also makes this box the containing block of the page's fixed elements.
        transform: `translate(${placed.x * boxW}px, ${placed.y * boxH}px) scale(${(placed.w * boxW) / PAGE_W}, ${(placed.h * boxH) / PAGE_H})`,
        transformOrigin: '0 0',
        overflow: 'hidden',
        clipPath: regionClip(region),
      }}
    >
      {children}
    </div>
  );
}

function LayerBox({ layer, Presentation }: { layer: StudioLayer; Presentation: ComponentType }) {
  const captionsTop = useCaptionOverlayStore((s) => s.config.position === 'top');
  const style: CSSProperties = {
    position: 'absolute',
    left: `${layer.rect.x * 100}%`,
    top: `${layer.rect.y * 100}%`,
    width: `${layer.rect.w * 100}%`,
    height: `${layer.rect.h * 100}%`,
    opacity: layer.opacity,
    borderRadius: layer.radius,
    overflow: 'hidden',
    // Hidden layers stay mounted, so a camera does not restart when it is shown again.
    visibility: layer.visible ? 'visible' : 'hidden',
  };
  let content: ReactNode = null;
  switch (layer.kind) {
    case 'camera': content = <CameraSource layer={layer} />; break;
    case 'ndi': content = <NdiSource layer={layer} />; break;
    case 'phone': content = <PhoneSource layer={layer} />; break;
    case 'screen': content = layer.android ? <EncodedSource layer={layer} sourceKey={androidKey(layer.android.serial)} /> : <ScreenSource layer={layer} />; break;
    case 'presentation': content = <ScaledPage layer={layer}><Presentation /></ScaledPage>; break;
    case 'lyrics': content = <ScaledPage layer={layer}><LyricsView captions={false} /></ScaledPage>; break;
    case 'captions': content = <ScaledPage layer={layer} region={captionsRegion(layer.region, captionsTop)}><div className="absolute inset-0"><LiveCaptions /></div></ScaledPage>; break;
    case 'image': content = layer.src ? (
      <img
        src={layer.src}
        alt=""
        draggable={false}
        style={{
          ...canvasStyle(layer.fit),
          filter: `brightness(${layer.brightness}) contrast(${layer.contrast}) saturate(${layer.saturation})`,
          transform: layer.mirror ? 'scaleX(-1)' : undefined,
        }}
      />
    ) : null; break;
    case 'video': content = layer.src ? (
      <video
        src={layer.src}
        muted
        loop
        autoPlay
        playsInline
        style={{
          ...canvasStyle(layer.fit),
          filter: `brightness(${layer.brightness}) contrast(${layer.contrast}) saturate(${layer.saturation})`,
          transform: layer.mirror ? 'scaleX(-1)' : undefined,
        }}
      />
    ) : null; break;
    case 'text': content = <StudioTextView text={layer.text} height={layer.rect.h * PAGE_H} />; break;
    case 'color': content = <div style={{ position: 'absolute', inset: 0, background: layer.color ?? '#000000' }} />; break;
  }
  return <div style={style} data-studio-layer={layer.kind}>{content}</div>;
}

function useStudioScene(): StudioScene {
  const [scene, setScene] = useState<StudioScene>(DEFAULT_STUDIO_SCENE);
  useEffect(() => {
    let alive = true;
    void window.electronAPI?.ndiStudioGetScene?.().then((value) => { if (alive && value) setScene(normalizeStudioScene(value)); }).catch(() => {});
    const off = window.electronAPI?.onNdiStudioScene?.((value) => setScene(normalizeStudioScene(value)));
    return () => { alive = false; off?.(); };
  }, []);
  return scene;
}

/** The studio microphone (or audio interface) joins the studio audio mix; it is never played locally. */
function useStudioMicrophone(audio: StudioAudio): void {
  const tapRef = useRef<StreamAudioTap | null>(null);
  const gain = useLatest(audio.micGain);
  useEffect(() => {
    if (!audio.micDeviceId || !navigator.mediaDevices?.getUserMedia || !window.electronAPI?.programAudioPcm) return;
    let stopped = false;
    let stream: MediaStream | null = null;
    const tap = new StreamAudioTap('mic', (source, block) => window.electronAPI?.programAudioPcm?.(source, block));
    tapRef.current = tap;
    void navigator.mediaDevices.getUserMedia({
      video: false,
      audio: {
        deviceId: audio.micDeviceId === 'default' ? undefined : { exact: audio.micDeviceId },
        // Broadcast sound: no voice-call processing on a mixed or instrument signal.
        echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 },
      },
    }).then((media) => {
      if (stopped) { media.getTracks().forEach((t) => t.stop()); return; }
      stream = media;
      return tap.start(media, gain.current);
    }).catch((error: unknown) => console.warn('[studio] microphone unavailable', error));
    return () => {
      stopped = true;
      tap.stop();
      if (tapRef.current === tap) tapRef.current = null;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [audio.micDeviceId, gain]);
  useEffect(() => { tapRef.current?.setGain(audio.micGain); }, [audio.micGain]);
}

/**
 * NDI Studio output page (offscreen, 1920x1080, transparent). Layers are drawn bottom to top; the
 * background colour (or nothing, for a key layer) shows wherever no layer covers the frame.
 */
export default function StudioView({ Presentation }: { Presentation: ComponentType }) {
  const scene = useStudioScene();
  useStudioMicrophone(scene.audio);
  const leaving = useLeavingScene(scene);
  const fill = (s: StudioScene) => (s.background.kind === 'color' ? s.background.color : 'transparent');
  return (
    <div className="fixed inset-0 overflow-hidden" data-studio-output style={{ background: fill(scene) }}>
      {scene.layers.map((layer) => <LayerBox key={layer.id} layer={layer} Presentation={Presentation} />)}
      {leaving && (
        // The scene that was on air, fading out over the one just taken. Layers that stay keep their
        // element below (same key), so a camera that is in both scenes never restarts.
        <div
          key={leaving.key}
          // A transition the operator chose: exempt from the reduced-motion rules, like slide transitions.
          data-slide-transition=""
          style={{ position: 'absolute', inset: 0, background: fill(leaving.scene), animation: `wpa-studio-fade-out ${leaving.fadeMs}ms linear forwards` }}
        >
          <style>{'@keyframes wpa-studio-fade-out { from { opacity: 1 } to { opacity: 0 } }'}</style>
          {leaving.scene.layers.map((layer) => <LayerBox key={layer.id} layer={layer} Presentation={Presentation} />)}
        </div>
      )}
    </div>
  );
}

/** The previous scene while a transition runs (a take with fadeMs > 0). */
function useLeavingScene(scene: StudioScene): { scene: StudioScene; key: number; fadeMs: number } | null {
  const previous = useRef(scene);
  const [leaving, setLeaving] = useState<{ scene: StudioScene; key: number; fadeMs: number } | null>(null);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = scene;
    const take = scene.take;
    // A stored take (the page just loaded, or a restart) is not a transition.
    if (!take || take.id === before.take?.id || take.fadeMs <= 0 || before === scene || before === DEFAULT_STUDIO_SCENE || Date.now() - take.id > 5000) return;
    setLeaving({ scene: before, key: take.id, fadeMs: take.fadeMs });
    const timer = setTimeout(() => setLeaving((current) => (current?.key === take.id ? null : current)), take.fadeMs + 50);
    return () => clearTimeout(timer);
  }, [scene]);
  return leaving;
}

/** NDI Captions output: live captions alone on a transparent page. */
export function CaptionsOutputView() {
  return (
    <div className="fixed inset-0 overflow-hidden" style={{ background: 'transparent' }} data-captions-output>
      <LiveCaptions />
    </div>
  );
}
