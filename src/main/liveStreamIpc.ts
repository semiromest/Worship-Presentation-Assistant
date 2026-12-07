/**
 * IPC for live streaming (control window only). Keys go in through `live:save-destination` and never
 * come back out: every reply carries LiveDestination, which has only `hasKey` and the last 4 characters.
 */
import path from 'node:path';
import { app, ipcMain, safeStorage, type BrowserWindow } from 'electron';
import { LIVE_SOURCES, type LiveDestinationInput, type LiveSource, type LiveStreamStatus } from '../shared/liveStream';
import { bundledFfmpegPaths } from './stream/ffmpegTools';
import { LiveStreamService } from './stream/liveStreamService';
import { LiveStreamStore, type LiveSettingsPatch } from './stream/liveStreamStore';

export interface LiveStreamDeps {
  /** The offscreen window of an output, when open. */
  outputWindow(outputId: string): BrowserWindow | undefined;
  sendToControl(channel: string, payload: unknown): void;
  requireControl(event: Electron.IpcMainInvokeEvent): void;
  showOpenDialog(options: Electron.OpenDialogOptions): Promise<Electron.OpenDialogReturnValue>;
  inputSize: { width: number; height: number };
}

export function registerLiveStream(deps: LiveStreamDeps): LiveStreamService {
  const store = new LiveStreamStore(path.join(app.getPath('userData'), 'live-stream.json'), {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (text) => safeStorage.encryptString(text),
    decrypt: (data) => safeStorage.decryptString(data),
  });
  const appRoot = app.getAppPath().replace(/app\.asar$/, '');
  const service = new LiveStreamService({
    store,
    inputSize: deps.inputSize,
    ffmpegCandidates: (custom) => [
      ...(custom ? [custom] : []),
      ...bundledFfmpegPaths(app.isPackaged ? process.resourcesPath : undefined, app.isPackaged ? appRoot : app.getAppPath()),
      process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
    ],
    onStatus: (status: LiveStreamStatus) => deps.sendToControl('live:status', status),
    // The control window opens the source output (it owns the output list); here we only check it.
    ensureSource: async (source) => {
      const w = deps.outputWindow(source);
      return !!w && !w.isDestroyed();
    },
    requestFrame: (source) => {
      const w = deps.outputWindow(source);
      if (w && !w.isDestroyed()) w.webContents.invalidate();
    },
  });
  void store.load();

  const isSource = (value: unknown): value is LiveSource => (LIVE_SOURCES as readonly unknown[]).includes(value);

  ipcMain.handle('live:get-settings', async (event) => {
    deps.requireControl(event);
    await store.load();
    return { settings: store.get(), persistsKeys: store.persistsKeys };
  });
  ipcMain.handle('live:update-settings', async (event, patch: unknown) => {
    deps.requireControl(event);
    const p = (patch && typeof patch === 'object' ? patch : {}) as Record<string, unknown>;
    const clean: LiveSettingsPatch = {};
    if (isSource(p.source)) clean.source = p.source;
    if (typeof p.quality === 'string') clean.quality = p.quality as LiveSettingsPatch['quality'];
    if (typeof p.encoder === 'string') clean.encoder = p.encoder as LiveSettingsPatch['encoder'];
    if (typeof p.videoKbps === 'number') clean.videoKbps = p.videoKbps;
    // Only a reset: a custom ffmpeg (a program main will run) is chosen in the file dialog (live:choose-ffmpeg).
    if (p.ffmpegPath === '') clean.ffmpegPath = '';
    if (typeof p.verticalLayout === 'string') clean.verticalLayout = p.verticalLayout as LiveSettingsPatch['verticalLayout'];
    return store.update(clean);
  });
  ipcMain.handle('live:save-destination', async (event, input: unknown) => {
    deps.requireControl(event);
    return store.saveDestination(input as LiveDestinationInput);
  });
  ipcMain.handle('live:remove-destination', async (event, id: unknown) => {
    deps.requireControl(event);
    if (typeof id === 'string') await store.removeDestination(id);
    return store.get();
  });
  ipcMain.handle('live:ffmpeg-info', async (event, refresh: unknown) => {
    deps.requireControl(event);
    await store.load();
    return service.ffmpegInfo(refresh === true);
  });
  ipcMain.handle('live:choose-ffmpeg', async (event) => {
    deps.requireControl(event);
    const result = await deps.showOpenDialog({
      properties: ['openFile'],
      filters: process.platform === 'win32' ? [{ name: 'ffmpeg', extensions: ['exe'] }] : [],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    await store.update({ ffmpegPath: result.filePaths[0] });
    return service.ffmpegInfo(true);
  });
  ipcMain.handle('live:status', (event) => { deps.requireControl(event); return service.current; });
  ipcMain.handle('live:start', async (event) => {
    deps.requireControl(event);
    await store.load();
    return service.start();
  });
  ipcMain.handle('live:stop', (event) => { deps.requireControl(event); service.stop(); return service.current; });
  ipcMain.handle('live:retry-destination', (event, id: unknown) => {
    deps.requireControl(event);
    return typeof id === 'string' && service.retryDestination(id);
  });
  ipcMain.handle('live:test', async (event, id: unknown) => {
    deps.requireControl(event);
    if (typeof id !== 'string') return { ok: false, error: 'no-key' };
    if (service.current.active || service.current.starting) return { ok: false, error: 'unknown', detail: 'live' };
    await store.load();
    return service.test(id);
  });

  return service;
}
