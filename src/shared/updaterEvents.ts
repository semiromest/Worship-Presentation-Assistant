/** Events the main process forwards to the renderer over 'updater-event'. */
export type UpdaterEvent =
  | { type: 'checking-for-update'; payload?: undefined }
  | { type: 'update-available'; payload: { version: string } }
  | { type: 'update-not-available'; payload?: undefined }
  | {
      type: 'download-progress';
      payload: { percent: number; transferred: number; total: number; bytesPerSecond?: number };
    }
  | { type: 'update-downloaded'; payload: { version: string } }
  | { type: 'update-cancelled'; payload?: undefined }
  | { type: 'error'; payload: { message: string } };

export type UpdaterEventType = UpdaterEvent['type'];
