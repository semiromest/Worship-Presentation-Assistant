/** Messages between the live stream service (main thread) and its encoder worker thread. */

export type ToStreamWorker =
  /** `outputs`: encoded pictures, read from pipe:1 and (second) pipe:4. */
  | { type: 'start'; ffmpeg: string; args: string[]; width: number; height: number; fps: number; outputs: number }
  /** One offscreen paint, BGRA. */
  | { type: 'frame'; data: ArrayBuffer; width: number; height: number; stride: number }
  /** One planar stereo 48 kHz block from a program audio source. */
  | { type: 'audio'; source: string; data: ArrayBuffer }
  | { type: 'stop' };

export type FromStreamWorker =
  | { type: 'started' }
  | { type: 'frame-accepted' }
  /** Encoder output (FLV bytes) of picture `track` (0 = pipe:1, 1 = pipe:4). */
  | { type: 'flv'; track: number; data: ArrayBuffer }
  | { type: 'progress'; fps: number; kbps: number; speed: number; skipped: number }
  /** The encoder exited; `errors` is its stderr tail (no secrets: the encoder never sees a key). */
  | { type: 'exit'; code: number | null; errors: string; stopping: boolean }
  | { type: 'error'; message: string };
