/**
 * How the worker paces video. 'clock': a steady fps tick that repeats the latest frame (slides).
 * 'follow': new frames go out on an even beat at their own measured rate (at most fps), half a frame
 * behind, which absorbs the jitter of offscreen paints; the last frame is repeated only when nothing
 * new came for 3 periods (a still scene). A camera relayed through the studio keeps its own cadence
 * instead of beating against a second 30 Hz clock (a repeat and a skip every few seconds, or
 * constantly for 25 fps sources).
 */
export type NdiPacing = 'clock' | 'follow';

/** Messages between main (ndiSender.ts) and the NDI worker thread (ndiWorker.ts). */
export type ToNdiWorker =
  /** network false: no NDI source on the network; frames only feed the monitor previews. */
  | { type: 'start'; name: string; fps: number; straightAlpha: boolean; audio: boolean; pacing?: NdiPacing; network?: boolean }
  /** Scaled RGBA copies of what is sent, for the page's monitors; intervalMs 0 turns them off. */
  | { type: 'preview'; intervalMs: number; maxWidth: number; maxHeight: number }
  /** 20 ms planar stereo Float32 block at 48 kHz from one program audio source. */
  | { type: 'audio'; source: string; data: ArrayBuffer }
  | { type: 'frame'; data: ArrayBuffer; width: number; height: number; stride: number }
  | { type: 'stop' };

export type FromNdiWorker =
  | { type: 'frame-accepted' }
  /** Straight-alpha RGBA, tightly packed. */
  | { type: 'preview'; data: ArrayBuffer; width: number; height: number }
  | { type: 'started'; sourceName: string; ndiVersion: string }
  | { type: 'stats'; connections: number; onProgram: boolean; onPreview: boolean; sent: number; dropped: number; repeated: number;
      audio?: Record<string, { levelMs: number; primed: boolean; corrections: number; underruns: number }> }
  | { type: 'error'; message: string; fatal: boolean };
