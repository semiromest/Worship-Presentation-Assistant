/**
 * Auto-update via GitHub Releases (electron-updater).
 * autoUpdater events are forwarded to the renderer over 'updater-event'.
 */

import { autoUpdater } from 'electron-updater';
import { app, BrowserWindow, ipcMain } from 'electron';

import type { UpdaterEvent } from '../shared/updaterEvents';

export type { UpdaterEvent, UpdaterEventType } from '../shared/updaterEvents';

let mainWindow: BrowserWindow | null = null;

function sendEvent(event: UpdaterEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('updater-event', event);
  }
}

export function initUpdater(win: BrowserWindow, progress: (fraction: number | null, successful?: boolean) => void = () => {}): void {
  mainWindow = win;

  if (process.env.FORCE_DEV_UPDATE) {
    autoUpdater.forceDevUpdateConfig = true; // reads dev-app-update.yml in dev
  }

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.disableWebInstaller = true;

  autoUpdater.on('checking-for-update', () => sendEvent({ type: 'checking-for-update' }));
  autoUpdater.on('update-available', (info) => sendEvent({ type: 'update-available', payload: { version: info.version } }));
  autoUpdater.on('update-not-available', () => sendEvent({ type: 'update-not-available' }));
  autoUpdater.on('download-progress', (p) => {
    progress(p.percent / 100);
    sendEvent({ type: 'download-progress', payload: {
      percent: Math.round(p.percent * 10) / 10,
      transferred: p.transferred,
      total: p.total,
      bytesPerSecond: p.bytesPerSecond,
    } }); });
  autoUpdater.on('update-downloaded', (info) => { progress(null, true); sendEvent({ type: 'update-downloaded', payload: { version: info.version } }); });
  autoUpdater.on('update-cancelled', () => { progress(null); sendEvent({ type: 'update-cancelled' }); });
  autoUpdater.on('error', (err) => { progress(null); sendEvent({ type: 'error', payload: { message: err?.message ?? String(err) } }); });

  ipcMain.handle('updater:get-info', () => ({
    version: app.getVersion(),
    updaterActive: app.isPackaged || !!process.env.FORCE_DEV_UPDATE,
  }));

  ipcMain.handle('updater:check', async () => {
    try {
      await autoUpdater.checkForUpdates();
      return { ok: true };
    } catch (err) {
      const errorMsg = (err as Error)?.message ?? String(err);
      console.error('❌ Updater check failed:', errorMsg);
      return { ok: false, error: errorMsg };
    }
  });

  ipcMain.handle('updater:download', async () => {
    progress(2);
    try {
      await autoUpdater.downloadUpdate();
      return { ok: true };
    } catch (err) {
      const errorMsg = (err as Error)?.message ?? String(err);
      console.error('❌ Updater download failed:', errorMsg);
      return { ok: false, error: errorMsg };
    }
  });

  ipcMain.handle('updater:install', () => {
    autoUpdater.quitAndInstall(true, true);
    return true;
  });

  // silent startup check — no user notification; UI badge lives in the renderer
  win.webContents.once('did-finish-load', () => {
    if (app.isPackaged || process.env.FORCE_DEV_UPDATE) {
      autoUpdater.checkForUpdates().catch(() => { /* non-fatal */ });
    }
  });
}
