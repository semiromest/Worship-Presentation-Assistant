import { broadcastAudioConstraints, cameraVideoConstraints, type CaptureFormat } from '../../shared/captureDevices';
import type { WindowSourceInfo } from '../../shared/ndiStudio';

/**
 * Opening the live sources a window captures itself (Chromium does the work): cameras and capture
 * cards by device id, and windows / displays of this computer (a mirrored phone) by title.
 */

/** A camera or capture card, optionally with an audio input (the card's embedded sound). */
export async function openCameraStream(deviceId: string, format?: CaptureFormat, audioDeviceId?: string): Promise<MediaStream> {
  const video = cameraVideoConstraints(deviceId, format);
  if (!audioDeviceId) return navigator.mediaDevices.getUserMedia({ audio: false, video });
  try {
    return await navigator.mediaDevices.getUserMedia({ video, audio: broadcastAudioConstraints(audioDeviceId) });
  } catch {
    // The audio input is gone or busy: the picture still matters more.
    return navigator.mediaDevices.getUserMedia({ audio: false, video });
  }
}

/**
 * A window or display. Its desktop source id changes whenever the window reopens,
 * so it is looked up by title first; the stored id is the fallback.
 */
export async function openWindowStream(source: WindowSourceInfo, fps = 60): Promise<MediaStream> {
  const fresh = source.name ? await window.electronAPI?.resolveWindowSource?.(source.name).catch(() => '') : '';
  const id = fresh || source.id;
  if (!id) throw new Error('Window not found');
  // Electron desktop capture uses Chrome's legacy `mandatory` constraints, which lib.dom does not model.
  const constraints = {
    audio: false,
    video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: id, minFrameRate: 15, maxFrameRate: fps, maxWidth: 1920, maxHeight: 1920 } },
  } as unknown as MediaStreamConstraints;
  return navigator.mediaDevices.getUserMedia(constraints);
}

/** Retries a stream opener until it works (a window not open yet, a card without signal). */
export function keepOpen(open: () => Promise<MediaStream>, onStream: (stream: MediaStream) => void, onError: (error: unknown) => void, retryMs = 3000): () => void {
  let stopped = false;
  let stream: MediaStream | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const attempt = () => {
    void open().then((media) => {
      if (stopped) { media.getTracks().forEach((t) => t.stop()); return; }
      stream = media;
      // A window that closes (or a card that is unplugged) ends its track: try again.
      media.getVideoTracks()[0]?.addEventListener('ended', () => { if (!stopped) { stream = null; timer = setTimeout(attempt, retryMs); } }, { once: true });
      onStream(media);
    }).catch((error: unknown) => {
      if (stopped) return;
      onError(error);
      timer = setTimeout(attempt, retryMs);
    });
  };
  attempt();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    stream?.getTracks().forEach((t) => t.stop());
  };
}
