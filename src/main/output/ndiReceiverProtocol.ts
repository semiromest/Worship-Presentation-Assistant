import type { NdiPortTarget, NdiReceiveStatus, NdiSourceInfo } from '../../shared/ndiStudio';

/** Thumbnails a few times a second for source lists, or every frame for the studio monitor. */
export type NdiPreviewMode = 'thumb' | 'live';

/** One received source and what it is needed for. */
export interface NdiWatch {
  source: NdiSourceInfo;
  /** Full-quality frames for the studio scene (every source frame, as it arrives). */
  full: boolean;
  /** Pictures for the control window. */
  preview: NdiPreviewMode | null;
  /** 48 kHz planar stereo audio for the studio mix. */
  audio: boolean;
  /** Full-quality frames for the windows showing a live-source slide of this source. */
  slides?: boolean;
}

/** Messages between main (ndiReceiveHub.ts) and the NDI receiver process (ndiReceiverWorker.ts). */
export type ToNdiReceiver =
  /** Declarative: the process creates, changes and destroys receivers to match. */
  | { type: 'configure'; discover: boolean; watches: NdiWatch[] }
  /**
   * Carries a MessagePort: frames for `target` go straight to that window from now on. 'slides' may
   * have several windows at once, told apart by `id` (the window's webContents id).
   */
  | { type: 'attach'; target: NdiPortTarget; id?: number }
  | { type: 'detach'; target: 'slides'; id: number }
  | { type: 'stop' };

export type FromNdiReceiver =
  | { type: 'ready'; ndiVersion: string }
  | { type: 'sources'; sources: NdiSourceInfo[] }
  /** Planar stereo Float32 at 48 kHz; the only media that still goes through main (to the NDI sender). */
  | { type: 'audio'; source: string; data: ArrayBuffer }
  | { type: 'status'; statuses: Record<string, NdiReceiveStatus> }
  | { type: 'error'; message: string; fatal: boolean };

export const THUMB_MAX_WIDTH = 320;
export const THUMB_MAX_HEIGHT = 180;
export const THUMB_INTERVAL_MS = 200;
export const LIVE_PREVIEW_MAX_WIDTH = 640;
export const LIVE_PREVIEW_MAX_HEIGHT = 360;
/** Largest received frame forwarded to the studio window; bigger sources are scaled down. */
export const FULL_MAX_WIDTH = 1920;
export const FULL_MAX_HEIGHT = 1080;
/** Thumbnail and audio polling (full frames are not polled: they are taken as they arrive). */
export const TICK_MS = 20;
/**
 * libuv pool threads for the receiver process: each blocking receive (one per studio source) holds
 * one while it waits for the next frame, and the default of 4 would starve the other native calls.
 */
export const RECEIVER_THREADPOOL_SIZE = 16;
/** An unanswered frame is assumed lost after this long, so a reloaded window cannot stall a source. */
export const PORT_ACK_TIMEOUT_MS = 1000;
