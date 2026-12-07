import { useEffect, useState } from 'react';
import { phoneKey, webCodecsCodec, type PhoneLinkState, type PhoneSourceInfo, type PhoneVideoMessage } from '../../shared/phoneLink';

/**
 * Phone camera video in a window: main forwards the phone's compressed packets, this decodes them
 * with WebCodecs (the GPU's hardware decoder) and hands each VideoFrame to the canvases showing that
 * phone. One decoder per phone per window, however many layers show it.
 *
 * A decoder can only start on a keyframe. Until it has one (first packets, a lost packet, falling
 * behind) it drops what comes and asks the phone for a keyframe, which arrives within a frame or two.
 */

type FrameListener = (frame: VideoFrame) => void;

const KEYFRAME_ASK_INTERVAL = 400;
/** Packets waiting in the decoder before it counts as behind (it then skips to the next keyframe). */
const MAX_DECODE_QUEUE = 4;

class PhoneDecoder {
  readonly listeners = new Set<FrameListener>();
  private decoder: VideoDecoder | null = null;
  private codec = '';
  /** Picture size the phone announced ('1920x1080'); a shared screen changes it when the phone turns. */
  private size = '';
  private needKey = true;
  private lastAsk = 0;
  /** Newest decoded frame, kept for a listener that joins (or redraws) between frames. */
  last: VideoFrame | null = null;

  constructor(private readonly key: string) {}

  feed(message: PhoneVideoMessage): void {
    if (message.keyframe) {
      const codec = webCodecsCodec(message.codec, message.data);
      const size = `${message.width}x${message.height}`;
      // A new size starts on a fresh decoder: not every hardware decoder follows an in-band SPS change.
      if (!this.decoder || this.decoder.state === 'closed' || codec !== this.codec || size !== this.size) this.configure(codec);
      this.size = size;
    }
    const decoder = this.decoder;
    if (!decoder || decoder.state !== 'configured' || (this.needKey && !message.keyframe)) { this.askKey(); return; }
    if (!message.keyframe && decoder.decodeQueueSize > MAX_DECODE_QUEUE) {
      this.needKey = true;
      this.askKey();
      return;
    }
    try {
      decoder.decode(new EncodedVideoChunk({ type: message.keyframe ? 'key' : 'delta', timestamp: message.pts, data: message.data }));
      this.needKey = false;
    } catch (error) {
      console.warn('[phone] decode failed', error);
      this.reset();
    }
  }

  private configure(codec: string): void {
    this.closeDecoder();
    this.codec = codec;
    try {
      const decoder = new VideoDecoder({
        output: (frame) => this.emit(frame),
        error: (error) => {
          console.warn('[phone] decoder error', error);
          if (this.decoder === decoder) { this.decoder = null; this.needKey = true; this.askKey(); }
        },
      });
      decoder.configure({ codec, hardwareAcceleration: 'prefer-hardware', optimizeForLatency: true });
      this.decoder = decoder;
      this.needKey = true;
    } catch (error) {
      console.warn('[phone] decoder unavailable', codec, error);
      this.decoder = null;
    }
  }

  private emit(frame: VideoFrame): void {
    for (const fn of this.listeners) {
      try { fn(frame); } catch { /* one broken canvas must not stop the others */ }
    }
    this.last?.close();
    this.last = frame;
  }

  private askKey(): void {
    const now = performance.now();
    if (now - this.lastAsk < KEYFRAME_ASK_INTERVAL) return;
    this.lastAsk = now;
    window.electronAPI?.phoneKeyframe?.(this.key);
  }

  private reset(): void {
    this.closeDecoder();
    this.needKey = true;
    this.askKey();
  }

  private closeDecoder(): void {
    try { if (this.decoder && this.decoder.state !== 'closed') this.decoder.close(); } catch { /* already closed */ }
    this.decoder = null;
  }

  dispose(): void {
    this.closeDecoder();
    this.last?.close();
    this.last = null;
  }
}

const decoders = new Map<string, PhoneDecoder>();
let unsubscribeIpc: (() => void) | null = null;

/** Calls `listener` with every decoded frame of `source`. The frame is only valid during the call. */
export function subscribePhoneVideo(source: Pick<PhoneSourceInfo, 'host' | 'port'>, listener: FrameListener): () => void {
  return subscribeEncodedVideo(phoneKey(source), listener);
}

/**
 * Any H.264/HEVC source main forwards on the phone channel, by key: phones ('host:port') and capture
 * cards read through ffmpeg ('dshow:<device>').
 */
export function subscribeEncodedVideo(key: string, listener: FrameListener): () => void {
  unsubscribeIpc ??= window.electronAPI?.onPhoneVideo?.((message) => decoders.get(message.key)?.feed(message)) ?? null;
  let decoder = decoders.get(key);
  if (!decoder) { decoder = new PhoneDecoder(key); decoders.set(key, decoder); }
  decoder.listeners.add(listener);
  if (decoder.last) listener(decoder.last);
  else window.electronAPI?.phoneKeyframe?.(key);
  return () => {
    const d = decoders.get(key);
    if (!d) return;
    d.listeners.delete(listener);
    if (d.listeners.size === 0) { d.dispose(); decoders.delete(key); }
  };
}

/** The newest frame of a phone, for redrawing after a settings change on a still picture. */
export function lastPhoneFrame(source: Pick<PhoneSourceInfo, 'host' | 'port'>): VideoFrame | null {
  return lastEncodedFrame(phoneKey(source));
}

export function lastEncodedFrame(key: string): VideoFrame | null {
  return decoders.get(key)?.last ?? null;
}

const IDLE: PhoneLinkState = { discovering: false, sources: [], statuses: {} };

/** Phones found on the network and the state of each connection. */
export function usePhoneLink(): PhoneLinkState {
  const [state, setState] = useState<PhoneLinkState>(IDLE);
  useEffect(() => {
    let alive = true;
    void window.electronAPI?.phoneGetState?.().then((value) => { if (alive && value) setState(value); }).catch(() => {});
    const off = window.electronAPI?.onPhoneState?.((value) => setState(value));
    return () => { alive = false; off?.(); };
  }, []);
  return state;
}

/** Keeps connections to the phones the page shows; `discover` also looks for new ones on the network. */
export function usePhonePreviews(sources: PhoneSourceInfo[], active: boolean, discover: boolean): void {
  useEffect(() => {
    if (!active || !discover) return;
    void window.electronAPI?.phoneSetDiscovery?.(true).catch(() => {});
    return () => { void window.electronAPI?.phoneSetDiscovery?.(false).catch(() => {}); };
  }, [active, discover]);
  useEffect(() => {
    if (!active) return;
    return () => { void window.electronAPI?.phoneSetPreviews?.([]).catch(() => {}); };
  }, [active]);
  const key = JSON.stringify(active ? sources.map((s) => [s.name, s.host, s.port]) : []);
  useEffect(() => {
    const list = (JSON.parse(key) as Array<[string, string, number]>).map(([name, host, port]) => ({ name, host, port }));
    void window.electronAPI?.phoneSetPreviews?.(list).catch(() => {});
  }, [key]);
}
