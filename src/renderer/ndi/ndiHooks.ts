import { useEffect, useRef, useState } from 'react';
import type { NdiOutputFrameMessage, NdiReceiveState, NdiSourceInfo, NdiVideoFrameMessage } from '../../shared/ndiStudio';
import { subscribeNdiPort } from './ndiPort';
import type { NdiStatusMap } from '../../shared/virtualOutputs';

const IDLE_RECEIVE: NdiReceiveState = { available: true, ndiVersion: null, discovering: false, sources: [], statuses: {}, error: null };

/** NDI output status (senders). Null on platforms without NDI. */
export function useNdiOutputStatus(): NdiStatusMap | null {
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

/** Whether the studio scene is also sent as an NDI source, and its switch. Null where the API is missing. */
export function useStudioNdiNetwork(): { on: boolean; set: (on: boolean) => void } | null {
  const supported = typeof window.electronAPI?.ndiStudioSetNetwork === 'function';
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!supported) return;
    let alive = true;
    void window.electronAPI?.ndiStudioGetNetwork?.().then((value) => { if (alive) setOn(value === true); }).catch(() => {});
    const off = window.electronAPI?.onNdiStudioNetwork?.((value) => setOn(value === true));
    return () => { alive = false; off?.(); };
  }, [supported]);
  if (!supported) return null;
  return { on, set: (next) => { setOn(next); void window.electronAPI?.ndiStudioSetNetwork?.(next).catch(() => {}); } };
}

/** Receive state; `discover` keeps the receiver looking for sources (found ones stay listed when it stops). */
export function useNdiReceive(discover: boolean): NdiReceiveState {
  const [state, setState] = useState<NdiReceiveState>(IDLE_RECEIVE);
  useEffect(() => {
    let alive = true;
    void window.electronAPI?.ndiGetReceiveState?.().then((value) => { if (alive && value) setState(value); }).catch(() => {});
    const off = window.electronAPI?.onNdiReceiveState?.((value) => setState(value));
    return () => { alive = false; off?.(); };
  }, []);
  useEffect(() => {
    if (!discover) return;
    void window.electronAPI?.ndiSetDiscovery?.(true).catch(() => {});
    return () => { void window.electronAPI?.ndiSetDiscovery?.(false).catch(() => {}); };
  }, [discover]);
  // Leaving the page stops every picture.
  useEffect(() => () => { void window.electronAPI?.ndiSetPreviews?.([]).catch(() => {}); }, []);
  return state;
}

// ─── Source pictures: thumbnails (≈5 fps, ≤320x180) or live (every frame, ≤640x360), RGBA ─────
// They come over the control window's own port from the receiver process, not through main.

type PreviewListener = (frame: NdiVideoFrameMessage) => void;
const previewListeners = new Map<string, Set<PreviewListener>>();
let previewSubscription: (() => void) | null = null;
const lastPreview = new Map<string, NdiVideoFrameMessage>();

export function subscribeSourcePreview(source: string, listener: PreviewListener): () => void {
  previewSubscription ??= subscribeNdiPort('control', (message) => {
    if (message.type !== 'preview' || message.format !== 'rgba') return;
    lastPreview.set(message.source, message);
    for (const fn of previewListeners.get(message.source) ?? []) fn(message);
  });
  let set = previewListeners.get(source);
  if (!set) { set = new Set(); previewListeners.set(source, set); }
  set.add(listener);
  const last = lastPreview.get(source);
  if (last) listener(last);
  return () => { set!.delete(listener); };
}

/** Tells main which sources the page shows pictures of; `live` ones get every frame (studio monitor). */
export function useSourcePreviews(sources: NdiSourceInfo[], active: boolean, live: string[] = []): void {
  const key = JSON.stringify(active ? [sources.map((s) => [s.name, s.urlAddress ?? '']), live] : [[], []]);
  useEffect(() => {
    const [list, liveNames] = JSON.parse(key) as [Array<[string, string]>, string[]];
    void window.electronAPI?.ndiSetPreviews?.(list.map(([name, urlAddress]) => (urlAddress ? { name, urlAddress } : { name })), liveNames).catch(() => {});
  }, [key]);
}

// ─── Output pictures (what OBS receives), scaled in the sender workers ───────────────────────

type OutputListener = (frame: NdiOutputFrameMessage) => void;
const outputListeners = new Map<string, Set<OutputListener>>();
let outputSubscription: (() => void) | null = null;
const lastOutputFrame = new Map<string, NdiOutputFrameMessage>();

export function subscribeOutputFrames(outputId: string, listener: OutputListener): () => void {
  outputSubscription ??= window.electronAPI?.onNdiOutputFrame?.((frame) => {
    const data = frame.data instanceof Uint8Array ? frame.data : new Uint8Array(frame.data as ArrayBufferLike);
    if (data.byteLength !== frame.width * frame.height * 4) return;
    const message = { ...frame, data };
    lastOutputFrame.set(frame.outputId, message);
    for (const fn of outputListeners.get(frame.outputId) ?? []) fn(message);
  }) ?? null;
  let set = outputListeners.get(outputId);
  if (!set) { set = new Set(); outputListeners.set(outputId, set); }
  set.add(listener);
  const last = lastOutputFrame.get(outputId);
  if (last) listener(last);
  return () => { set!.delete(listener); };
}

/** Output pictures while the page is open; `live` (the output the studio monitor shows) gets every frame. */
export function useOutputPreviews(active: boolean, live: string | null): void {
  useEffect(() => {
    if (!active) return;
    void window.electronAPI?.ndiSetOutputPreviews?.(true, live).catch(() => {});
  }, [active, live]);
  useEffect(() => {
    if (!active) return;
    return () => { void window.electronAPI?.ndiSetOutputPreviews?.(false).catch(() => {}); };
  }, [active]);
}

/** True once a picture of `outputId` has arrived (since the output was opened). */
export function useOutputFrameReady(outputId: string, active: boolean): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!active) { setReady(false); lastOutputFrame.delete(outputId); return; }
    return subscribeOutputFrames(outputId, () => setReady(true));
  }, [outputId, active]);
  return ready;
}

// ─── Cameras and microphones ─────────────────────────────────────────────────

export interface MediaDeviceLists {
  cameras: MediaDeviceInfo[];
  microphones: MediaDeviceInfo[];
  /** Device names are hidden until the user has allowed camera/microphone access once. */
  labelled: boolean;
  requestAccess: () => Promise<void>;
  refresh: () => void;
}

/**
 * OBS's own virtual camera (installed with OBS) only carries OBS's output; the studio sends to OBS, so
 * it would only loop the picture back. Hidden from the camera list.
 */
const VIRTUAL_CAMERA_RE = /\bOBS[- ]?(Virtual )?Cam(era)?\b/i;

export function useMediaDevices(): MediaDeviceLists {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const refresh = () => {
    void navigator.mediaDevices?.enumerateDevices?.().then(setDevices).catch(() => {});
  };
  useEffect(() => {
    refresh();
    const media = navigator.mediaDevices;
    media?.addEventListener?.('devicechange', refresh);
    return () => media?.removeEventListener?.('devicechange', refresh);
  }, []);
  const requestAccess = async () => {
    for (const constraints of [{ video: true, audio: true }, { video: true }, { audio: true }] as MediaStreamConstraints[]) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        stream.getTracks().forEach((track) => track.stop());
        break;
      } catch { /* try the next combination (no camera, or no microphone) */ }
    }
    refresh();
  };
  const cameras = devices.filter((d) => d.kind === 'videoinput' && d.deviceId && !VIRTUAL_CAMERA_RE.test(d.label));
  const microphones = devices.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'communications');
  return { cameras, microphones, labelled: devices.some((d) => !!d.label), requestAccess, refresh };
}

/** Live level (0..1, RMS with fast attack / slow release) of an input device, for the audio meters. */
export function useInputLevel(deviceId: string, gain: number, active: boolean): number {
  const [level, setLevel] = useState(0);
  const gainRef = useRef(gain);
  gainRef.current = gain;
  useEffect(() => {
    if (!active || !deviceId || !navigator.mediaDevices?.getUserMedia) { setLevel(0); return; }
    let stopped = false;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    void navigator.mediaDevices.getUserMedia({
      audio: { deviceId: deviceId === 'default' ? undefined : { exact: deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    }).then((media) => {
      if (stopped) { media.getTracks().forEach((t) => t.stop()); return; }
      stream = media;
      ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      ctx.createMediaStreamSource(media).connect(analyser);
      const buffer = new Float32Array(analyser.fftSize);
      let smoothed = 0;
      timer = setInterval(() => {
        analyser.getFloatTimeDomainData(buffer);
        let sum = 0;
        for (const v of buffer) sum += v * v;
        const rms = Math.min(1, Math.sqrt(sum / buffer.length) * gainRef.current * 2.5);
        smoothed = rms > smoothed ? rms : smoothed * 0.85 + rms * 0.15;
        setLevel(smoothed);
      }, 66);
    }).catch(() => setLevel(0));
    return () => {
      stopped = true;
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close().catch(() => {});
    };
  }, [deviceId, active]);
  return level;
}
