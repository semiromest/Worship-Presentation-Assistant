import { PreviewAssets } from './previewAssets';
import { supportAvailability, supportUrl } from '../shared/support';
import { mergeProjectorSnapshot, type ProjectorFrame } from '../shared/projectorSnapshot';
import type { ThumbSlideData } from '../shared/thumbnailConfig';
import type { Presentation } from '../shared/presentation';
import type { PreviewDeck, PreviewAssetResult } from '../shared/remotePreview';
import type { ProjectorUpdateMessage, RemoteDebugInfo, RemoteDebugResponse, RemoteNetCandidate } from '../shared/electronApi';
import { attachAppDialogs, appDialogsReady, showAppDialog } from './appDialogs';
import { applyPreviewUpdates } from './previewUpdates';
import { createDesktopService } from './desktopService';
import { systemMessageCopy } from './desktopDialogCopy';
import { recoverAtomicWrites, renameWithRetry, writeAtomicGeneratedDocument } from './atomicFile';
import { bundledFontCss, readUiWebFont } from './bundledFonts';
import { uiWebFontFile } from './uiWebFont';
import { observeServiceHealth, serviceRequest } from './serviceHealth';
import { installNativeDialogGate, nativeDialogBusy } from './nativeDialogGate';
import { inspectRemoteFirewall } from './remoteFirewallDiagnostics';
import type { FirewallDiagnostic } from '../shared/remoteDiagnostics';
import { launchMode, restricted, practiceProfile, systemTempRoot } from './isolatedLaunch';
import { restrictPracticeSession } from './practiceSession';
import { setPracticeControl } from './practicePolicy';
import { createProgressStore } from './practiceProgress';
import { createPracticeWorkspace, readPracticeSavedPreset } from './practiceWorkspace';
import { resetFile, recoverPracticeReset } from './practiceReset';
import { spawn } from 'node:child_process';
import { inspectTourProfile, isTourProfileSender } from './tourProfile';
import { resolvePosterSource } from './mediaPosterSource';
import { LazyService } from './lazyService';
import { checkMediaResources, cacheGoogleFont } from './preparationResources';
/**
 * Electron main process: presentation control, projector window,
 * remote (phone) control server, and .gpres file I/O.
 */

import {
  app,
  BrowserWindow,
  Menu,
  ipcMain,
  dialog,
  screen,
  desktopCapturer,
  shell,
  protocol,
  session,
  systemPreferences,
  net,
  clipboard,
  MessageChannelMain,
  utilityProcess,
} from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import { canvaService } from './canvaService';
import { createReadStream, readFileSync, type Stats } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { WebSocketServer, WebSocket as WsSocket, type RawData } from 'ws';
import { REMOTE_HTML_NEW } from './remote-html';
const driveService = new LazyService(async () => (await import('./driveService')).driveService, service => service.cancelSignIn());
const googleSlidesService = new LazyService(async () => (await import('./driveService')).googleSlidesService, service => service.cancelSignIn());
import { initUpdater } from './updater';
import {
  startPublicTunnel,
  stopPublicTunnel,
  getPublicTunnelStatus,
  disposePublicTunnel,
  setPublicTunnelStatusListener,
} from './cloudflareTunnelService';
import { initPerfMonitor, mainPerf, recordWs } from './perfMonitor';
import { McpService } from './mcp/mcpService';
import { ClientSetup } from './mcp/clientSetup';
import mcpBridgePowershell from './mcp/bridge.ps1?raw';
import mcpBridgePerl from './mcp/bridge.pl?raw';
import { MCP_CLIENT_IDS, MCP_PORT, type McpClientId, type McpClientResult } from '../shared/mcp';
import { installIpcSenderPolicy } from './ipcSenderPolicy';
import { hardenAppWindow, isAppDocument } from './windowSecurity';
import { NdiSender } from './output/ndiSender';
import { registerLiveStream } from './liveStreamIpc';
import { KEYED_OUTPUT_IDS, NDI_PROGRAM_OUTPUT_ID, NDI_STUDIO_OUTPUT_ID, NDI_OUTPUT_FPS, NDI_OUTPUT_HEIGHT, NDI_OUTPUT_WIDTH, NDI_SOURCE_NAMES, SILENT_OUTPUT_IDS, VIRTUAL_OUTPUT_IDS, isVirtualOutputId, type NdiStatus, type NdiStatusMap } from '../shared/virtualOutputs';
import { NdiReceiveHub, type ReceiverProcess } from './output/ndiReceiveHub';
import { RECEIVER_THREADPOOL_SIZE } from './output/ndiReceiverProtocol';
import { applyGain } from './output/frameScale';
import { DEFAULT_STUDIO_SCENE, normalizeNdiSource, normalizeStudioScene, studioAndroidNeeds, studioDshowNeeds, studioNdiNeeds, studioPhoneNeeds, type NdiPortTarget, type NdiSourceInfo, type StudioScene } from '../shared/ndiStudio';
import { PhoneHub } from './output/phoneHub';
import { DshowHub, type EncodedTarget } from './output/dshowHub';
import { DSHOW_KEY_PREFIX } from '../shared/dshowCapture';
import { AtemService } from './blackmagic/atemService';
import { PanelService } from './blackmagic/panelService';
import { cameraInputs, type PanelAction } from '../shared/blackmagic';
import { normalizeLiveSlideWatch, type LiveSlideWatch } from '../shared/liveSource';
import { AndroidScreenHub } from './output/androidScreenHub';
import { ANDROID_KEY_PREFIX, normalizeAndroidDevice } from '../shared/androidScreen';
import { bundledFfmpegPaths, locateFfmpeg } from './stream/ffmpegTools';
import type { PhoneVideoMessage } from '../shared/phoneLink';
import { normalizePhoneSource, phoneKey, type PhoneSourceInfo } from '../shared/phoneLink';
import { readWindowState, writeWindowState } from './windowState';
import { pathToFileURL } from 'node:url';
import { isRemoteAuthorized, loadOrCreateRemoteToken, readRemoteSettings, remoteAuthCookie, remoteTokenFromQuery, writeNewRemoteToken, writeRemoteSettings } from './remoteAuth';
import { createPresetStore, isLiveSavePresetName } from './presetStore';
import { describeDevice, diagnosePhoneAccess, RemoteAccessLog } from './remoteAccessLog';
import { localResourceUrlToPath, mediaRefToName } from '../shared/mediaTree';
import { getMediaLibrary } from './mediaLibrary';
import { registerGradientService } from './gradientService';
import { mediaStorageReport, removeUnusedMedia, updateMediaStorageSettings } from './mediaStorage';
import { createVideoSinks, libraryFileSize, optimizeLibraryImage } from './mediaOptimizer';
import { mapLimit } from './pptxFontFiles';
import { resolveSourcePath, translateLibraryImage } from './imageTranslate';
import { IMAGE_TRANSLATION_INDEX, isImageTranslateLang } from '../shared/imageTranslate';
import { getOrCreateThumbnail, thumbRefToPath, pruneThumbnailCache } from './mediaThumbnails';
import { heavyClient } from './heavyWorkerClient';
import { registerSttIpc, cleanupStt } from './sonioxService';
import {
  startShare,
  stopShare,
  isShareActive,
  publishShare,
  refreshShareHost,
  getShareStatus,
  handleShareHttp,
  handleShareImageHttp,
  registerShareImage,
  handleShareConnection,
  setClientCountListener,
  disposeShare,
} from './shareService';
import {
  startScreenShare,
  stopScreenShare,
  isScreenShareActive,
  publishScreenFrame,
  refreshScreenShareHost,
  getScreenShareStatus,
  handleScreenShareHttp,
  handleScreenShareConnection,
  setScreenShareClientCountListener,
  disposeScreenShare,
} from './screenShareService';
import type { ShareSnapshot, ScreenShareStatus } from '../shared/share';
import {
  chooseDefaultOutputDisplay,
  compareDisplays,
  type DisplayInfo,
  type ProjectorOutputStatus,
} from '../shared/displays';

// Paths

const DIST = path.join(__dirname, '../dist');
const ICON_PATH = path.join(__dirname, '../build', 'ico.png');
const VITE_PUBLIC = app.isPackaged ? DIST : path.join(DIST, '../public');
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.avif', '.svg']);
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.mkv', '.avi', '.m4v', '.wmv', '.flv', '.mpeg', '.mpg']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.flac', '.aac', '.m4a', '.wma']);

process.env.DIST = DIST;
process.env.VITE_PUBLIC = VITE_PUBLIC;

// Start profile inspection before any Chromium session/window is initialized.
const tourProfile = inspectTourProfile(app.getPath('userData'));
const progressStore = createProgressStore(practiceProfile);
const practiceWorkspace = createPracticeWorkspace(practiceProfile, progressStore);

// Fail-closed IPC sender gate — MUST run before any ipcMain handler is registered.
// Closures read `win` / `projectorWindows` lazily, only when a message arrives.
installIpcSenderPolicy({
  control: () => (win && !win.isDestroyed() ? win.webContents : null),
  projectors: () => [...projectorWindows.values()].filter(entry => !entry.window.isDestroyed()).map(entry => entry.window.webContents),
});

// Phase 0 perf monitor — MUST run before any ipcMain handler is registered.
initPerfMonitor();

// Window references

let win: BrowserWindow | null = null;
// CLI/open-file requests can arrive while this module is still evaluating.
// Initialize output state before desktop.enqueue can call hasOutputs().
const projectorWindows = new Map<string, ProjectorEntry>();
const desktop = createDesktopService(() => win, restricted, () => projectorWindows.size > 0);
installNativeDialogGate();
observeServiceHealth((name, ok) => desktop.service(name, ok, app.isReady() && !net.isOnline()));
if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
// Must match build.appId: the NSIS shortcuts carry it, so taskbar pinning, jump lists and
// notifications group under the installed app. Dev runs keep a separate identity.
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'com.worship-presentation-assistant' : process.execPath);
if (!restricted) {
  if (!app.requestSingleInstanceLock()) app.exit(0);
  app.on('second-instance', (_event, argv) => { for (const value of argv) desktop.enqueue(value); });
  app.on('open-file', (event, file) => { event.preventDefault(); desktop.enqueue(file); });
  for (const value of process.argv.slice(1)) desktop.enqueue(value);
}
function requireControl(event: Electron.IpcMainInvokeEvent): void {
  if (restricted || !win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error('Unauthorized control request');
}
async function routeNativeHistory(redo: boolean): Promise<void> {
  const target = BrowserWindow.getFocusedWindow();
  if (!target || target.isDestroyed() || nativeDialogBusy()) return;
  const editable = await target.webContents.executeJavaScript(`(() => { const e = document.activeElement; return !!e && (e.isContentEditable || ['INPUT','TEXTAREA'].includes(e.tagName)); })()`);
  if (target.isDestroyed()) return;
  if (editable) { if (redo) target.webContents.redo(); else target.webContents.undo(); }
  else if (target === win) target.webContents.send('desktop:history', redo ? 'redo' : 'undo');
}
function createMusicService() {
  return new LazyService(async () => { const { YouTubeMusicService } = await import('./youtubeMusicService'); return new YouTubeMusicService(); }, service => service.dispose());
}
let youtubeMusicService = createMusicService();
ipcMain.handle('optimization:flags', event => {
  requireControl(event);
  return { screenFrameCache: process.env.WPA_DISABLE_SCREEN_FRAME_CACHE !== '1' };
});
ipcMain.handle('support:availability', event => { requireControl(event); return supportAvailability(); });
ipcMain.handle('support:open', async (event, platform: unknown) => {
  requireControl(event);
  const url = supportUrl(platform);
  if (!url) return false;
  await shell.openExternal(url);
  return true;
});
ipcMain.handle('optimization:warm', async (event, service: unknown) => {
  requireControl(event);
  if (restricted || projectorWindows.size || nativeDialogBusy() || (service !== 'drive' && service !== 'youtube')) return;
  const started = performance.now();
  // Müzik: Innertube oturumu ve yerel ses sunucusu önceden kurulur; ilk arama/çalma bunları beklemez.
  if (service === 'drive') await driveService.get(); else (await youtubeMusicService.get()).warmup();
  mainPerf.push({ kind: 'startup', label: 'warm-' + service, ms: performance.now() - started, bytes: 0, t: Date.now() });
});
let closingPractice = false;
let practiceRendererReady=false;
let practiceClosePending=false;
let practiceWorkspaceReady=false;

/** Kontrol penceresine güvenli gönderim: yok edilmiş pencere/webContents'e yazmak fırlatır. */
function sendToControl(channel: string, ...args: unknown[]): void {
  const target = win;
  if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return;
  target.webContents.send(channel, ...args);
}

function dialogParent(): BrowserWindow | null {
  return win && !win.isDestroyed() ? win : BrowserWindow.getFocusedWindow();
}

/** Owned (modal) file dialogs: on Windows an unowned dialog can fall behind the maximized control window. */
function showOpenDialogOwned(options: Electron.OpenDialogOptions): Promise<Electron.OpenDialogReturnValue> {
  const parent = dialogParent();
  return parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options);
}

function showSaveDialogOwned(options: Electron.SaveDialogOptions): Promise<Electron.SaveDialogReturnValue> {
  const parent = dialogParent();
  return parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options);
}

/** Geçici dosya + rename: yazma yarıda kesilirse mevcut dosya bozulmaz. */
async function writeFileAtomic(filePath: string, data: string | Uint8Array): Promise<void> {
  const temp = `${filePath}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, data);
    await renameWithRetry(temp, filePath);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

type ProjectorEntry = {
  displayId: string;
  window: BrowserWindow;
  pendingPayload: ProjectorFrame | null;
  lastFrame?: ProjectorFrame;
  receiverToken?: string;
  ready: boolean;
  /** Offscreen output (NDI) with no physical display behind it. */
  virtual?: boolean;
};

/** Physical projector/stage windows only; virtual (NDI) outputs never count as a screen. */
function physicalOutputCount(): number {
  let count = 0;
  for (const entry of projectorWindows.values()) if (!entry.virtual) count++;
  return count;
}

/** One reusable projector renderer per output display. */

function getDisplayInfos(): DisplayInfo[] {
  if (!app.isReady()) return [];
  const primaryId = String(screen.getPrimaryDisplay().id);
  const infos: DisplayInfo[] = screen.getAllDisplays().map((display) => ({
    id: String(display.id),
    label: '',
    isPrimary: String(display.id) === primaryId,
    bounds: display.bounds,
    workArea: display.workArea,
    scaleFactor: display.scaleFactor,
  }));
  infos.sort(compareDisplays); // nesneler bir kez kurulur, karşılaştırma başına yeniden değil
  let secondary = 0;
  for (const info of infos) info.label = info.isPrimary ? 'Primary' : `Screen ${++secondary}`;
  return infos;
}

function getRawDisplay(displayId?: string): Electron.Display | undefined {
  const displays = screen.getAllDisplays();
  if (displayId) {
    return displays.find((display) => String(display.id) === displayId);
  }

  const infos = getDisplayInfos();
  const selected = chooseDefaultOutputDisplay(infos);
  return displays.find((display) => String(display.id) === selected?.id) ?? displays[0];
}

function getDefaultDisplayId(): string | undefined {
  return chooseDefaultOutputDisplay(getDisplayInfos())?.id;
}

function getProjectorOutputStatus(): ProjectorOutputStatus[] {
  return [...projectorWindows.values()].map((entry) => ({
    displayId: entry.displayId,
    isOpen: !entry.window.isDestroyed(),
    isReady: entry.ready,
  }));
}

function sendProjectorOutputStatus(): void {
  sendToControl('projector-output-status', getProjectorOutputStatus());
}

function sendDisplaySnapshot(): void {
  sendToControl('displays-changed', getDisplayInfos());
  sendProjectorOutputStatus();
}

function projectorBounds(display: Electron.Display): Electron.Rectangle {
  const isMac = process.platform === 'darwin';
  const { x, y, width, height } = display.bounds;
  return {
    x,
    y,
    width: isMac ? Math.min(Math.max(width * 0.92, 1280), width) : width,
    height: isMac ? Math.min(Math.max(height * 0.92, 720), height) : height,
  };
}

function refreshProjectorWindows(): void {
  // Hotplug önce yayımlanır: operatör bağlantısı kopan açık ekranı, bilerek kapatılandan ayırabilsin.
  sendDisplaySnapshot();
  for (const [displayId, entry] of projectorWindows) {
    if (entry.virtual) continue; // offscreen outputs survive display hotplug
    if (!getRawDisplay(displayId) && !entry.window.isDestroyed()) entry.window.close();
    // Fullscreen windows auto-position on their display — no reposition needed.
  }
}

// Çözünürlük değişiminde `display-metrics-changed` arka arkaya onlarca kez gelebilir.
let displayTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleDisplayRefresh(): void {
  if (displayTimer) clearTimeout(displayTimer);
  displayTimer = setTimeout(() => {
    displayTimer = null;
    refreshProjectorWindows();
  }, 150);
}

function attachDisplayWatch(): void {
  screen.on('display-added', scheduleDisplayRefresh);
  screen.on('display-removed', scheduleDisplayRefresh);
  screen.on('display-metrics-changed', scheduleDisplayRefresh);
}

// ─── Remote server ──────────────────────────────────────────────────────────

const MAX_CONTROL_BODY = 16 * 1024;
const WS_MAX_PAYLOAD = 64 * 1024; // yalnızca komut alınır
const HEARTBEAT_MS = 20_000;
const SOFT_BUFFER_BYTES = 1024 * 1024; // üstünde: ağır/ikincil mesajlar bu telefon için atlanır
const HARD_BUFFER_BYTES = 16 * 1024 * 1024; // üstünde: telefon ölü sayılır, bağlantı kesilir
const MAX_COMMANDS_PER_SECOND = 40;
const MAX_PREVIEW_CHARS = 4 * 1024 * 1024;
const MAX_SLIDE_PREVIEWS = 20_000;
const NETWORK_TTL_MS = 5_000;
const LOCAL_HOST_RE = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|[^.]+\.local)$/i;
const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
} as const;
const REMOTE_PAGE = Buffer.from(REMOTE_HTML_NEW, 'utf-8');
const REMOTE_UNAUTHORIZED_PAGE = '<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
  + '<title>Remote</title><body style="font-family:system-ui;background:#111;color:#eee;display:grid;place-items:center;min-height:90vh;text-align:center;padding:16px">'
  + '<p>This remote link is missing its access key or has expired.<br>Scan the QR code shown in the app again.</p></body>';

let remoteServer: http.Server | null = null;
/** LAN kumanda erişim anahtarı; sunucu başlarken userData'dan okunur ya da üretilir. */
let remoteToken: string | null = null;
let wss: WebSocketServer | null = null;
let remoteServerError: string | null = null;
/** Requests from other devices (the phone), for connection diagnostics. */
const remoteAccess = new RemoteAccessLog();
let localAddresses: { at: number; set: Set<string> } | null = null;
const isLocalAddress = (ip: string): boolean => {
  const now = Date.now();
  // Adapters change rarely; enumerating them on every request is wasted main-thread work.
  if (!localAddresses || now - localAddresses.at > 10_000) {
    localAddresses = { at: now, set: new Set(Object.values(os.networkInterfaces()).flatMap(list => (list ?? []).map(iface => iface.address))) };
  }
  return localAddresses.set.has(ip);
};
const recordRemoteAccess = (req: http.IncomingMessage, kind: Parameters<RemoteAccessLog['record']>[0]['kind'], detail?: string) => {
  const ip = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  // The diagnostics' own self-tests reach the server over this computer's LAN address: not a phone.
  if (isLocalAddress(ip)) return;
  remoteAccess.record({ ip, device: describeDevice(req.headers['user-agent']), kind, detail });
};

type SlideMeta = { partsMode: boolean; parts: string[] | null; title: string | null };
interface RemoteStatus {
  slideCount: number;
  currentIndex: number;
  isBlackout: boolean;
  isProjectorOpen: boolean;
  slideTransition: string;
  transitionDurationMs: number;
  activePart: number | null;
  partsCount: number | null;
  slideMeta: SlideMeta[] | null;
}

let remoteStatus: RemoteStatus = {
  slideCount: 0,
  currentIndex: 0,
  isBlackout: false,
  isProjectorOpen: false,
  slideTransition: 'fade',
  transitionDurationMs: 400,
  activePart: null,
  partsCount: null,
  slideMeta: null,
};

/** Her gezinmede giden küçük durum: slideMeta ayrı mesajla, yalnızca değişince yayımlanır. */
function publicStatus(): Omit<RemoteStatus, 'slideMeta'> {
  const { slideMeta: _slideMeta, ...rest } = remoteStatus;
  return rest;
}

/** Last captured slide preview, sent immediately to new clients. */
let lastPreviewDataUrl: string | null = null;
/** Renderer önizlemesi geldikten sonra pencere yakalaması onu asla ezmez. */
let rendererPreviewSeen = false;
let allSlidePreviews: string[] = [];
let previewDemandRevision = 0;
const previewAssets = new PreviewAssets(request => { if (wsClients.size) sendToControl('preview:request', request); });
function refreshRemotePreview() {
  const url = allSlidePreviews[remoteStatus.currentIndex];
  if (url?.startsWith('/preview/') && url !== lastPreviewDataUrl) {
    lastPreviewDataUrl = url; rendererPreviewSeen = true;
    broadcast({ type: 'preview', data: url }, 'preview');
  }
}
/** JSON snapshot of the last broadcast slideMeta, used to detect deck changes. */
let lastSlideMetaJson = '';

// ── WebSocket istemcileri ──
interface ClientState { alive: boolean; stale: boolean; windowStart: number; count: number }
const wsClients = new Map<WsSocket, ClientState>();
let clientsEverConnected = 0;
let lastClientConnectedAt = 0;

type Priority = 'normal' | 'preview' | 'bulk';

/**
 * normal: her zaman gider. preview: tampon doluysa atlanır (en yeni kare zaten sonra gelir).
 * bulk: tampon doluysa atlanır ve telefon "bayat" işaretlenir; boşalınca tam liste yeniden gönderilir.
 * Tampon HARD sınırı aşarsa telefon ölü sayılır.
 */
function broadcast(msg: object, priority: Priority = 'normal'): void {
  if (wsClients.size === 0) return; // dinleyen yoksa serileştirme yok
  const text = JSON.stringify(msg);
  recordWs(text.length);
  const isFullList = (msg as { type?: string }).type === 'allPreviews';
  for (const [client, state] of wsClients) {
    if (client.readyState !== WsSocket.OPEN) continue;
    const buffered = client.bufferedAmount;
    if (buffered > HARD_BUFFER_BYTES) {
      client.terminate();
      continue;
    }
    if (priority !== 'normal' && buffered > SOFT_BUFFER_BYTES) {
      if (priority === 'bulk') state.stale = true;
      continue;
    }
    try {
      if (state.stale && !isFullList && buffered < SOFT_BUFFER_BYTES / 4) {
        state.stale = false;
        client.send(JSON.stringify({ type: 'allPreviews', data: allSlidePreviews }));
      }
      client.send(text);
    } catch {
      client.terminate();
    }
  }
}

/** Notify renderer of connected client count. */
function broadcastClientCount(): void {
  sendToControl('remote-client-count', wsClients.size);
  sendToControl('preview:demand', { revision: ++previewDemandRevision, clients: wsClients.size });
}

let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
function startHeartbeat(): void {
  if (heartbeatTimer) return;
  // Uykuya geçen/ağdan düşen telefonlar sessizce kalır; pong gelmeyen bir sonraki turda kesilir.
  heartbeatTimer = setInterval(() => {
    for (const [client, state] of wsClients) {
      if (!state.alive) {
        client.terminate();
        continue;
      }
      state.alive = false;
      try { client.ping(); } catch { client.terminate(); }
    }
  }, HEARTBEAT_MS);
  heartbeatTimer.unref();
}

// ── İstek güvenliği ──
function hostnameOf(host: string | undefined): string {
  if (!host) return '';
  return (host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.split(':')[0]).toLowerCase();
}

/**
 * Cloudflare tüneli üzerinden (internetten) gelen istek mi? cloudflared yerel sunucuya 127.0.0.1'den bağlanır,
 * bu yüzden kaynak adrese bakılamaz. Tünel başlıkları ya da IP/localhost/.local dışı Host yeterli işarettir.
 */
function isTunneled(req: http.IncomingMessage): boolean {
  return 'cf-connecting-ip' in req.headers || 'cf-ray' in req.headers || !LOCAL_HOST_RE.test(hostnameOf(req.headers.host));
}

/** Tarayıcı kaynaklı istek yalnızca sunucunun kendi sayfasından gelebilir (CSRF / DNS rebinding). */
function isSameOrigin(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // tarayıcı dışı istemci veya aynı kaynaktan GET
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

function forwardRemoteAction(action: unknown, value: unknown): boolean {
  if (nativeDialogBusy()) return false;
  if (typeof action !== 'string' || action.length === 0 || action.length > 64) return false;
  if (value !== undefined) {
    try {
      if ((JSON.stringify(value)?.length ?? 0) > 4096) return false;
    } catch { return false; }
  }
  sendToControl('remote-action', { action, value });
  return true;
}

function readBody(req: http.IncomingMessage, limit = MAX_CONTROL_BODY): Promise<string> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();
      reject(new Error('Payload too large'));
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      total += chunk.length;
      if (total > limit) {
        done = true;
        chunks.length = 0;
        req.destroy();
        reject(new Error('Payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString('utf-8'));
    });
    req.on('error', (error) => {
      if (done) return;
      done = true;
      reject(error);
    });
  });
}

function rawToString(raw: RawData): string {
  if (Buffer.isBuffer(raw)) return raw.toString('utf-8');
  if (Array.isArray(raw)) return Buffer.concat(raw).toString('utf-8');
  return Buffer.from(raw).toString('utf-8');
}

// ── HTTP ──
function handleRemoteRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
  let pathname: string;
  try {
    pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  } catch {
    res.writeHead(400, NO_STORE_HEADERS);
    res.end('Bad Request');
    return;
  }

  // Served-page fonts (OFL files from resources/fonts, exact whitelist, no user input in
  // the path). Public like the pages' own markup, so /share and /screen work over the tunnel.
  const webFont = readUiWebFont(uiWebFontFile(pathname));
  if (webFont) {
    void webFont.then(bytes => {
      if (res.destroyed) return;
      res.writeHead(200, { 'Content-Type': 'font/ttf', 'Content-Length': bytes.length, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
      res.end(bytes);
    }, () => { if (!res.destroyed) { res.writeHead(404, NO_STORE_HEADERS); res.end(); } });
    return;
  }

  // Token korumalı paylaşım sayfaları: tünelden de erişilebilen tek yollar.
  if (pathname === '/share' && handleShareHttp(req, res)) return;
  if (pathname.startsWith('/share/img/') && handleShareImageHttp(req, res)) return;
  if (pathname === '/screen' && handleScreenShareHttp(req, res)) return;

  // Tünelden gelen istek kontrol arayüzüne, komutlara ve tanılamaya ulaşamaz.
  if (isTunneled(req)) {
    res.writeHead(404, NO_STORE_HEADERS);
    res.end('Not Found');
    return;
  }

  // Aynı ağdaki herkes kumandayı kullanamasın: QR/URL'deki token (ya da sayfanın bıraktığı çerez) zorunlu.
  if (!isRemoteAuthorized(req, remoteToken)) {
    if (pathname === '/' || pathname === '/remote' || pathname.startsWith('/api/')) recordRemoteAccess(req, 'unauthorized', pathname);
    res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', ...NO_STORE_HEADERS });
    res.end(REMOTE_UNAUTHORIZED_PAGE);
    return;
  }

  // Remote control web UI
  if (pathname === '/' || pathname === '/remote') {
    const headers: Record<string, string | number> = { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': REMOTE_PAGE.length, ...NO_STORE_HEADERS };
    if (remoteToken && remoteTokenFromQuery(req.url)) headers['Set-Cookie'] = remoteAuthCookie(remoteToken);
    recordRemoteAccess(req, 'page');
    res.writeHead(200, headers);
    res.end(REMOTE_PAGE);
    return;
  }

  // The phone page reports its own script errors (e.g. syntax an old iOS Safari cannot run).
  if (pathname === '/api/client-log' && req.method === 'POST') {
    if (!isSameOrigin(req)) { res.writeHead(403, NO_STORE_HEADERS); res.end(); return; }
    readBody(req, 2048)
      .then((body) => {
        const data = JSON.parse(body) as { message?: unknown } | null;
        if (typeof data?.message === 'string' && data.message) recordRemoteAccess(req, 'script-error', data.message);
        res.writeHead(204, NO_STORE_HEADERS); res.end();
      })
      .catch(() => { res.writeHead(400, NO_STORE_HEADERS); res.end(); });
    return;
  }

  if (pathname.startsWith('/preview/')) {
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    void previewAssets.read(pathname, controller.signal).then(asset => {
      if (res.destroyed) return;
      if (!asset) { res.writeHead(404, NO_STORE_HEADERS); res.end(); return; }
      res.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': asset.bytes.length, 'Cache-Control': IMMUTABLE_CACHE });
      res.end(asset.bytes);
    });
    return;
  }

  // Legacy REST: status
  if (pathname === '/api/status') {
    res.writeHead(200, { 'Content-Type': 'application/json', ...NO_STORE_HEADERS });
    res.end(JSON.stringify(remoteStatus));
    return;
  }

  // Legacy REST: command
  if (pathname === '/api/control' && req.method === 'POST') {
    if (!isSameOrigin(req)) {
      res.writeHead(403, NO_STORE_HEADERS);
      res.end('Forbidden');
      return;
    }
    readBody(req)
      .then((body) => {
        const data = JSON.parse(body) as { action?: unknown; value?: unknown } | null;
        if (!forwardRemoteAction(data?.action, data?.value)) throw new Error('Bad command');
        res.writeHead(200, { 'Content-Type': 'application/json', ...NO_STORE_HEADERS });
        res.end('{"ok":true}');
      })
      .catch((error: unknown) => {
        res.writeHead(error instanceof Error && error.message === 'Payload too large' ? 413 : 400, NO_STORE_HEADERS);
        res.end('Bad Request');
      });
    return;
  }

  if (pathname === '/api/diagnostics') {
    res.writeHead(200, { 'Content-Type': 'application/json', ...NO_STORE_HEADERS });
    res.end(JSON.stringify({ remoteServerUrl: currentRemoteUrl(), debug: remoteDebugInfo, timestamp: new Date().toISOString() }));
    return;
  }

  res.writeHead(404, NO_STORE_HEADERS);
  res.end('Not Found');
}

function welcomeMessage(): string {
  return JSON.stringify({
    type: 'welcome',
    data: { status: remoteStatus, preview: lastPreviewDataUrl, allPreviews: allSlidePreviews, slideMeta: remoteStatus.slideMeta },
  });
}

function handleRemoteConnection(client: WsSocket, req: http.IncomingMessage): void {
  // Phone captions clients connect to /share?token=… and are handled (and authenticated) by the share service.
  if (handleShareConnection(client, req)) return;
  // Phone live-screen clients connect to /screen?token=… (view-only frames).
  if (handleScreenShareConnection(client, req)) return;

  if (isTunneled(req) || !isSameOrigin(req) || !isRemoteAuthorized(req, remoteToken)) {
    if (!isTunneled(req)) recordRemoteAccess(req, 'socket-rejected', !isSameOrigin(req) ? `origin ${req.headers.origin ?? '?'} does not match` : 'missing or old access key');
    client.close(1008, 'Forbidden');
    return;
  }

  // Bağlantı tanılaması: istemci listesine girmez, hoş geldin mesajı (büyük önizleme listesi) gönderilmez.
  if (req.url?.startsWith('/diag')) {
    client.send('{"type":"diag-pong"}', () => client.close(1000));
    return;
  }

  recordRemoteAccess(req, 'socket');
  const state: ClientState = { alive: true, stale: false, windowStart: Date.now(), count: 0 };
  wsClients.set(client, state);
  clientsEverConnected++;
  lastClientConnectedAt = Date.now();
  broadcastClientCount();

  try { client.send(welcomeMessage()); } catch { /* ignore */ }

  client.on('pong', () => { state.alive = true; });
  client.on('message', (raw: RawData) => {
    state.alive = true;
    const now = Date.now();
    if (now - state.windowStart > 1000) {
      state.windowStart = now;
      state.count = 0;
    }
    if (++state.count > MAX_COMMANDS_PER_SECOND) return; // taşma: renderer'ı IPC ile boğmasın
    try {
      const msg = JSON.parse(rawToString(raw)) as { type?: unknown; action?: unknown; value?: unknown };
      if (msg?.type === 'command') forwardRemoteAction(msg.action, msg.value);
    } catch {
      /* invalid JSON, ignore */
    }
  });

  // Yalnızca soket gerçekten listedeyse bildirilir: `error` ardından `close` iki kez saymaz.
  const drop = () => {
    if (wsClients.delete(client)) broadcastClientCount();
  };
  client.on('close', drop);
  client.on('error', () => {
    try { client.terminate(); } catch { /* already closed */ }
    drop();
  });
}

function getRemotePort(): number {
  const address = remoteServer?.address();
  return address && typeof address === 'object' ? address.port : 0;
}

const remoteTokenFile = () => path.join(app.getPath('userData'), 'remote-control-token');
const remoteSettingsFile = () => path.join(app.getPath('userData'), 'remote-control.json');

/** Binds an HTTP server on all interfaces; resolves null if the port cannot be used. */
function bindRemoteServer(port: number): Promise<http.Server | null> {
  return new Promise((resolve) => {
    const server = http.createServer(handleRemoteRequest);
    const onError = (error: NodeJS.ErrnoException) => {
      remoteServerError = error.code ?? error.message;
      server.close();
      resolve(null);
    };
    server.once('error', onError);
    server.listen(port, '0.0.0.0', () => {
      server.off('error', onError);
      resolve(server);
    });
  });
}

let remoteServerStarting: Promise<number> | null = null;

/**
 * The phone server (remote control, caption share, screen share, tunnel) starts on first
 * use, not at launch, unless "start with the app" is on. It reuses the last port so a
 * bookmarked remote link keeps working; if that port is taken it picks a free one.
 * Resolves to the port, or 0 when it could not start (practice mode, bind failure).
 */
function ensureRemoteServer(): Promise<number> {
  if (restricted) return Promise.resolve(0);
  if (getRemotePort()) return Promise.resolve(getRemotePort());
  remoteServerStarting ??= (async () => {
    remoteToken ??= loadOrCreateRemoteToken(remoteTokenFile());
    const saved = readRemoteSettings(remoteSettingsFile()).port;
    const server = (saved ? await bindRemoteServer(saved) : null) ?? await bindRemoteServer(0);
    if (!server) {
      console.error('[REMOTE SERVER] could not listen:', remoteServerError);
      return 0;
    }
    remoteServer = server;
    remoteServerError = null;
    // Dinleme sonrası hatalar süreci düşürmesin; tanılamada gösterilir.
    server.on('error', (error: NodeJS.ErrnoException) => {
      remoteServerError = error.code ?? error.message;
      console.error('[REMOTE SERVER] error:', error);
    });
    wss = new WebSocketServer({ server, maxPayload: WS_MAX_PAYLOAD });
    wss.on('error', (error) => console.error('[REMOTE SERVER] websocket error:', error));
    wss.on('connection', handleRemoteConnection);
    startHeartbeat();

    const port = getRemotePort();
    if (port !== saved) writeRemoteSettings(remoteSettingsFile(), { port });
    const scanned = scanNetwork(true);
    remoteDebugInfo.port = port;
    announcedRemoteUrl = currentRemoteUrl();
    startNetworkWatch();
    sendToControl('remote-url-changed', { url: announcedRemoteUrl });
    console.info('[REMOTE SERVER] Listening on all interfaces, port', port);
    console.info('[REMOTE SERVER] Candidates:', scanned.candidates);
    return port;
  })().finally(() => { remoteServerStarting = null; });
  return remoteServerStarting;
}

/** New token: every paired phone is disconnected and must scan the new QR code. */
function resetRemotePairing(): string {
  remoteToken = writeNewRemoteToken(remoteTokenFile());
  for (const client of wsClients.keys()) {
    try { client.close(4001, 'Pairing reset'); } catch { client.terminate(); }
  }
  wsClients.clear();
  broadcastClientCount();
  announcedRemoteUrl = currentRemoteUrl();
  sendToControl('remote-url-changed', { url: announcedRemoteUrl });
  return announcedRemoteUrl;
}

// ─── Yerel IPv4 tespiti (puanlı, kısa ömürlü önbellek) ─────────────────────

type NetCandidate = RemoteNetCandidate;

let remoteDebugInfo: RemoteDebugInfo = {
  port: null,
  selectedAddress: '',
  candidates: [],
  timestamp: null,
};

const VIRTUAL_NAME_RE =
  /docker|vmware|virtual|vbox|hyper-?v|vethernet|wsl|default switch|loopback|tun|tap|hamachi|bridge|br-|virbr|utun|wg|wireguard|ppp|vpn|tailscale|zerotier|nordlynx|npcap/;

const isLinkLocalIPv4 = (address: string): boolean => /^169\.254\./.test(address);

/** Higher score = more likely to be the LAN interface the phone can reach. */
function scoreLocalIPv4Candidate(name: string, address: string): number {
  let score = 0;
  const normalized = name.toLowerCase();

  if (/wi[-_]?fi|wlan|wireless/.test(normalized)) score += 30;
  if (/eth|en\d|ethernet|lan/.test(normalized)) score += 20;
  if (/realtek|intel|qualcomm|broadcom|bcm|atheros|rtl|marvell/.test(normalized)) score += 10;
  if (VIRTUAL_NAME_RE.test(normalized)) score -= 100;

  if (isLinkLocalIPv4(address)) score -= 100;
  if (/^127\./.test(address) || /^0\./.test(address)) score -= 100;

  if (/^10\./.test(address)) score += 15;
  if (/^192\.168\./.test(address)) score += 15;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(address)) score += 15;

  if (!/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[0-1])\.|169\.254\.)/.test(address)) score += 5; // public/uncommon, maybe valid
  return score;
}

function listLocalIPv4Candidates(): NetCandidate[] {
  const candidates: NetCandidate[] = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const iface of addrs ?? []) {
      if (iface.family !== 'IPv4' && (iface.family as unknown) !== 4) continue; // eski Node sürümleri sayı döndürür
      candidates.push({
        name,
        address: iface.address,
        cidr: iface.cidr ?? null,
        mac: iface.mac,
        score: scoreLocalIPv4Candidate(name, iface.address),
        internal: iface.internal,
        virtual: VIRTUAL_NAME_RE.test(name.toLowerCase()) || isLinkLocalIPv4(iface.address),
      });
    }
  }
  return candidates.sort((a, b) => b.score - a.score);
}

let networkCache: { at: number; ip: string; candidates: NetCandidate[] } | null = null;

/** Önbellek 5 sn geçerli: kalıcı önbellek Wi-Fi değişince bayat URL üretiyordu. */
function scanNetwork(force = false): { ip: string; candidates: NetCandidate[] } {
  if (!force && networkCache && Date.now() - networkCache.at < NETWORK_TTL_MS) return networkCache;
  const candidates = listLocalIPv4Candidates();
  const best = candidates.find((c) => c.score > -50 && !isLinkLocalIPv4(c.address));
  const ip = best?.address ?? candidates[0]?.address ?? '127.0.0.1';
  networkCache = { at: Date.now(), ip, candidates };
  remoteDebugInfo = { ...remoteDebugInfo, selectedAddress: ip, candidates, timestamp: new Date().toISOString() };
  return networkCache;
}

const getLocalIPv4 = (): string => scanNetwork().ip;

function currentRemoteUrl(): string {
  const port = getRemotePort();
  return port && remoteToken ? `http://${getLocalIPv4()}:${port}/remote?token=${encodeURIComponent(remoteToken)}` : '';
}

// Ağ izleme: IP değişince (Wi-Fi yeniden bağlanma, kablo takma) uzak URL ve paylaşım URL'leri yenilenir.
let networkTimer: ReturnType<typeof setInterval> | null = null;
let announcedRemoteUrl = '';

function startNetworkWatch(): void {
  if (networkTimer) return;
  networkTimer = setInterval(() => {
    const { ip } = scanNetwork(true);
    const port = getRemotePort();

    const url = currentRemoteUrl();
    if (url !== announcedRemoteUrl) {
      announcedRemoteUrl = url;
      sendToControl('remote-url-changed', { url });
    }
    if (isShareActive() && refreshShareHost(ip, port)) {
      sendToControl('share:network-changed', { url: getShareStatus().url });
    }
    if (isScreenShareActive() && refreshScreenShareHost(ip, port)) {
      sendToControl('screen-share:network-changed', { url: getScreenShareStatus().url });
    }
  }, 10_000);
  networkTimer.unref();
}

// ─── Slide preview capture (debounced + rate-limited) ───────────────────────

const CAPTURE_MIN_INTERVAL = 100; // ms
let captureTimer: ReturnType<typeof setTimeout> | null = null;
let lastCaptureTime = 0;
let capturing = false;

/** Küçültülmüş görüntüde parlaklık örneği: tam çözünürlükte 8 MB'lık bitmap taramak gerekmez. */
function captureIsBlank(img: Electron.NativeImage): boolean {
  try {
    const { width, height } = img.getSize();
    if (!width || !height) return true;
    const bmp = img.toBitmap(); // BGRA
    let sum = 0;
    let samples = 0;
    for (let i = 0; i < bmp.length; i += 4) {
      sum += bmp[i] + bmp[i + 1] + bmp[i + 2];
      samples++;
    }
    return samples === 0 || sum / (samples * 3) < 6;
  } catch {
    return true;
  }
}

/**
 * Projektör/ana pencerenin küçültülmüş JPEG önizlemesini yayınlar. Yalnızca renderer kendi önizlemesini
 * göndermeden önceki yedektir; renderer önizlemesi geldikten sonra asla üzerine yazmaz.
 */
function scheduleSlideCapture(delayMs = 300): void {
  if (wsClients.size === 0) return; // dinleyen yok
  if (captureTimer) clearTimeout(captureTimer);
  captureTimer = setTimeout(() => {
    captureTimer = null;
    void captureSlide();
  }, delayMs);
}

async function captureSlide(): Promise<void> {
  if (capturing || rendererPreviewSeen || wsClients.size === 0) return;
  const wait = lastCaptureTime + CAPTURE_MIN_INTERVAL - Date.now();
  if (wait > 0) {
    scheduleSlideCapture(wait); // hız sınırı yakalamayı düşürmez, erteler
    return;
  }
  capturing = true;
  lastCaptureTime = Date.now();
  try {
    const outputs = [...projectorWindows.values()].filter((entry) => !entry.window.isDestroyed());
    const target = (outputs.find((entry) => !entry.virtual) ?? outputs[0])?.window ?? win;
    if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return;
    const full = await target.webContents.capturePage();
    if (full.isEmpty()) return;
    const small = full.resize({ width: 480, quality: 'good' });
    if (captureIsBlank(small)) return; // minimized/occluded window → skip
    if (rendererPreviewSeen) return; // yakalama sürerken renderer önizlemesi geldi
    lastPreviewDataUrl = `data:image/jpeg;base64,${small.toJPEG(65).toString('base64')}`;
    broadcast({ type: 'preview', data: lastPreviewDataUrl }, 'preview');
  } catch {
    /* window not ready yet */
  } finally {
    capturing = false;
  }
}

// Preset store (Phase 5): per-preset files under userData/presets/, see
// presetStore.ts for the migration + atomic-write logic.
const presetStore = createPresetStore(app.getPath('userData'), mainPerf);

// Persistent media library (Phase 6): userData/media/, see mediaLibrary.ts.
const mediaLibrary = getMediaLibrary();
registerGradientService(mediaLibrary, app.getPath('userData'));

// Media storage card (Settings → Autosave): usage, limit warning and approved removal of unused library files.
const mediaStorageDeps = { mediaDir: mediaLibrary.dir, userData: app.getPath('userData'), readPresets: () => presetStore.readPresets(0) };
ipcMain.handle('media-storage:report', (event, referenced: unknown) => { requireControl(event); return mediaStorageReport(mediaStorageDeps, referenced); });
ipcMain.handle('media-storage:remove', (event, names: unknown, referenced: unknown) => { requireControl(event); return removeUnusedMedia(mediaStorageDeps, names, referenced); });
ipcMain.handle('media-storage:settings', (event, patch: unknown) => {
  requireControl(event);
  const input = (patch && typeof patch === 'object' ? patch : {}) as Record<string, unknown>;
  const valid = (value: unknown) => value === null || (typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 2 ** 53);
  const clean: { limitBytes?: number | null; snoozeUntilBytes?: number | null } = {};
  if ('limitBytes' in input && valid(input.limitBytes)) clean.limitBytes = input.limitBytes as number | null;
  if ('snoozeUntilBytes' in input && valid(input.snoozeUntilBytes)) clean.snoozeUntilBytes = input.snoozeUntilBytes as number | null;
  return updateMediaStorageSettings(mediaStorageDeps, clean);
});

// One-click media optimizer: sharp image pass here, chunked sink for renderer-side video transcodes.
const videoSinks = createVideoSinks(mediaLibrary.dir);
void videoSinks.clean();
const refList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, 5000) : []);
ipcMain.handle('media-optimize:sizes', async (event, refs: unknown) => {
  requireControl(event);
  const list = refList(refs);
  // Up to 5000 stats: a few at a time instead of one after another (libraryFileSize never throws).
  const values = await mapLimit(list, 16, (ref) => libraryFileSize(mediaLibrary, ref));
  const sizes: Record<string, number> = {};
  list.forEach((ref, i) => { sizes[ref] = values[i]; });
  return sizes;
});
ipcMain.handle('media-optimize:image', (event, ref: unknown) => { requireControl(event); return optimizeLibraryImage(mediaLibrary, String(ref)); });
ipcMain.handle('media-optimize:video-begin', event => { requireControl(event); return videoSinks.begin(); });
ipcMain.handle('media-optimize:video-write', (event, id: unknown, position: unknown, bytes: unknown) => { requireControl(event); return videoSinks.write(String(id), Number(position), bytes); });
ipcMain.handle('media-optimize:video-finish', (event, id: unknown, ext: unknown) => { requireControl(event); return videoSinks.finish(String(id), String(ext)); });
ipcMain.handle('media-optimize:video-abort', (event, id: unknown) => { requireControl(event); return videoSinks.abort(String(id)); });
// Image text translation: OCR → translate → paint out → redraw; stored as a new library file.
const imageTranslateDeps = () => ({
  dir: mediaLibrary.dir,
  storeBytes: mediaLibrary.storeBytes,
  cacheDir: path.join(app.getPath('userData'), 'tesseract'),
  indexPath: path.join(app.getPath('userData'), IMAGE_TRANSLATION_INDEX),
});
ipcMain.handle('image-translate:run', (event, ref: unknown, source: unknown, target: unknown, options: unknown) => {
  requireControl(event);
  if (!isImageTranslateLang(target)) throw new Error('Unsupported target language');
  const cachedOnly = !!(options && typeof options === 'object' && (options as { cachedOnly?: unknown }).cachedOnly === true);
  return translateLibraryImage(imageTranslateDeps(), { ref: String(ref), source: isImageTranslateLang(source) ? source : 'auto', target, cachedOnly });
});

// Generic recursive file finder
// One directory walker, parametrized by a filter, replaces two near-identical
// walkers (XML files / media files). Recursion is parallel per-directory and
// results are flattened with the built-in `flat()` instead of manual pushes.

interface ScanFolderOptions {
  recursive?: boolean;
  includeImages?: boolean;
  includeVideos?: boolean;
}

const READDIR_CONCURRENCY = 8;
const MAX_WALK_DEPTH = 32;
let activeReaddirs = 0;
const readdirWaiters: Array<() => void> = [];

/** Aynı anda en fazla 8 `readdir`: büyük ağaçlarda `EMFILE` önlenir. Sonuç sırası değişmez. */
async function readdirLimited(dir: string) {
  if (activeReaddirs >= READDIR_CONCURRENCY) await new Promise<void>((resolve) => readdirWaiters.push(resolve));
  else activeReaddirs++;
  try {
    return await fs.readdir(dir, { withFileTypes: true });
  } finally {
    const next = readdirWaiters.shift();
    if (next) next(); // yuva beklemedeki işe devredilir
    else activeReaddirs--;
  }
}

async function walkFiles(
  dir: string,
  matches: (name: string, ext: string) => boolean,
  recursive = true,
  depth = 0
): Promise<string[]> {
  let entries;
  try {
    entries = await readdirLimited(dir);
  } catch (error) {
    if (depth === 0) throw error; // okunamayan KÖK klasör "eksik" sayılır
    return []; // okunamayan alt klasör (izin hatası) tüm taramayı düşürmesin
  }
  const tasks = entries.map(async (entry): Promise<string[]> => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return recursive && depth < MAX_WALK_DEPTH ? walkFiles(full, matches, true, depth + 1) : [];
    if (entry.isFile() && matches(entry.name, path.extname(full).toLowerCase())) return [full];
    return [];
  });
  return (await Promise.all(tasks)).flat();
}

const walkXmlFiles = (dir: string) => walkFiles(dir, (name) => name.toLowerCase().endsWith('.xml'));

const walkAudioFiles = (dir: string, recursive = true): Promise<string[]> =>
  walkFiles(dir, (_name, ext) => AUDIO_EXTS.has(ext), recursive);

const walkMediaFiles = (dir: string, opts: ScanFolderOptions = {}): Promise<string[]> => {
  const { recursive = true, includeImages = true, includeVideos = true } = opts;
  return walkFiles(
    dir,
    (_name, ext) => (includeImages && IMAGE_EXTS.has(ext)) || (includeVideos && VIDEO_EXTS.has(ext)),
    recursive
  );
};

// Window creation

const QUIT_CONFIRM_TEXTS: Record<string, { message: string; detail: string; cancel: string; confirm: string }> = {
  tr: {
    message: 'Çıkmak istediğinize emin misiniz?',
    detail: 'Çıkış yaparsanız canlı yayın durdurulur.',
    cancel: 'Vazgeç',
    confirm: 'Evet, Çık',
  },
  en: {
    message: 'Are you sure you want to quit?',
    detail: 'Live projection will stop if you quit.',
    cancel: 'Cancel',
    confirm: 'Yes, Quit',
  },
  es: {
    message: '¿Seguro que desea salir?',
    detail: 'La proyección en vivo se detendrá si sale.',
    cancel: 'Cancelar',
    confirm: 'Sí, salir',
  },
  de: {
    message: 'Möchten Sie wirklich beenden?',
    detail: 'Die Live-Projektion wird beendet, wenn Sie beenden.',
    cancel: 'Abbrechen',
    confirm: 'Ja, beenden',
  },
  ko: {
    message: '정말 종료하시겠습니까?',
    detail: '종료하면 라이브 프로젝션이 중지됩니다.',
    cancel: '취소',
    confirm: '예, 종료',
  },
};

let rendererLanguageCache = 'tr';

/** Best-effort read of the renderer's chosen language (localStorage persisted by i18next). */
async function readRendererLanguage(window: BrowserWindow): Promise<string> {
  try {
    if (window.isDestroyed() || window.webContents.isDestroyed()) return rendererLanguageCache;
    const value = await Promise.race([
      window.webContents.executeJavaScript(`localStorage.getItem('i18nextLng') || 'tr'`) as Promise<unknown>,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 500)),
    ]);
    rendererLanguageCache = String(value).split('-')[0] || 'tr';
  } catch {
    /* önbellekteki dil kalır */
  }
  return rendererLanguageCache;
}

/** Quit confirm: blocks window close until the user confirms in the themed app dialog. */
function attachQuitConfirm(window: BrowserWindow): void {
  let quitConfirmed = false;
  let dialogOpen = false;
  let responsive = true;
  window.on('unresponsive', () => { responsive = false; });
  window.on('responsive', () => { responsive = true; });

  window.on('close', (e) => {
    if (quitConfirmed) return;
    e.preventDefault();
    if (dialogOpen) return; // kapat tuşuna tekrar basınca ikinci diyalog açılmaz
    dialogOpen = true;
    void (async () => {
      try {
        const texts = QUIT_CONFIRM_TEXTS[await readRendererLanguage(window)] ?? QUIT_CONFIRM_TEXTS.en;
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
        // Recovery only: a broken renderer cannot display an app-owned prompt.
        if (!responsive || !appDialogsReady(window)) {
          const { response } = await dialog.showMessageBox(window, {
            type: 'warning', title: app.getName(), message: texts.message, detail: texts.detail,
            buttons: [texts.cancel, texts.confirm], defaultId: 0, cancelId: 0,
          });
          quitConfirmed = response === 1;
          return;
        }
        const response = await showAppDialog(window, {
          title: texts.message,
          message: texts.detail,
          tone: 'danger',
          choices: [
            { value: 'cancel', label: texts.cancel },
            { value: 'quit', label: texts.confirm, tone: 'danger' },
          ],
        });
        if (response === 'quit') quitConfirmed = true;
      } catch {
        // A failed or reloading renderer must never authorize closing.
        quitConfirmed = false;
      } finally {
        dialogOpen = false;
        if (quitConfirmed && !window.isDestroyed()) window.close();
      }
    })();
  });
}

/** The only document app windows may show: the Vite dev server or the packaged index.html. */
function appDocumentUrl(): string {
  return process.env.VITE_DEV_SERVER_URL || pathToFileURL(path.join(DIST, 'index.html')).href;
}

/**
 * Media permission (microphone for captions, desktop capture for screen slides) is granted only to the
 * app's own windows showing the app's own document — the control window and projector outputs, which
 * render live screen-capture slides. Iframes, foreign pages and any other webContents stay denied.
 */
function isAppMediaRequester(contents: Electron.WebContents | null, requestingUrl: string | undefined): boolean {
  if (!contents || contents.isDestroyed()) return false;
  const ownWindow = (win && !win.isDestroyed() && win.webContents.id === contents.id)
    || [...projectorWindows.values()].some(entry => !entry.window.isDestroyed() && entry.window.webContents.id === contents.id);
  if (!ownWindow) return false;
  const appUrl = appDocumentUrl();
  if (!isAppDocument(contents.getURL(), appUrl)) return false;
  // Chromium may report only the origin ("file:///") for file pages, so compare the scheme there.
  const requester = requestingUrl || contents.getURL();
  return requester.startsWith('file:') ? appUrl.startsWith('file:') : isAppDocument(requester, appUrl);
}

function createWindow(): void {
  youtubeMusicService.dispose();
  youtubeMusicService = createMusicService();
  const musicForWindow = youtubeMusicService;
  if(restricted){practiceRendererReady=false;practiceClosePending=false;practiceWorkspaceReady=false;}
  // Practice opens in a fixed, deterministic layout; the normal app reopens where the user left it.
  const stateFile = path.join(app.getPath('userData'), 'window-state.json');
  const savedState = restricted ? null : readWindowState(stateFile, screen.getAllDisplays().map(display => display.workArea));
  win = new BrowserWindow({
    icon: ICON_PATH,
    ...(savedState?.bounds ?? { width: 1200, height: 800 }),
    minWidth: 800,
    minHeight: 600,
    // Hidden until the first paint, on the app's own dark background: no white flash at launch.
    show: false,
    backgroundColor: '#0f0f11',
    fullscreenable: true,
    autoHideMenuBar: true,
    title: restricted ? 'Worship Presentation Assistant — PRACTICE' : 'Worship Presentation Assistant - Control Panel',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
    },
  });
  hardenAppWindow(win.webContents, appDocumentUrl);
  attachAppDialogs(win);
  const controlWindow = win;
  desktop.windowCreated(controlWindow);
  const clearPreviewAssets = () => { previewAssets.clear(); allSlidePreviews = []; lastPreviewDataUrl = null; };
  controlWindow.webContents.on('render-process-gone', clearPreviewAssets);
  controlWindow.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) clearPreviewAssets(); });
  controlWindow.once('closed', clearPreviewAssets);

  setPracticeControl(win.webContents);
  if (restricted) restrictPracticeSession(win.webContents, DIST);
  if(restricted)win.webContents.on('did-start-navigation',(_event,_url,inPlace,mainFrame)=>{if(mainFrame&&!inPlace){practiceRendererReady=false;practiceWorkspaceReady=false;}});
  if (restricted) win.on('page-title-updated', event => event.preventDefault());

  if (process.env.VITE_DEV_SERVER_URL) void win.loadURL(process.env.VITE_DEV_SERVER_URL);
  else void win.loadFile(path.join(DIST, 'index.html'));

  let shown = false;
  const reveal = () => {
    if (shown || controlWindow.isDestroyed()) return;
    shown = true;
    if (savedState?.maximized ?? true) controlWindow.maximize();
    controlWindow.show();
  };
  controlWindow.once('ready-to-show', reveal);
  // A stalled renderer must never leave the app invisible.
  setTimeout(reveal, 8000).unref?.();
  if (!restricted) controlWindow.on('close', () => {
    if (controlWindow.isDestroyed() || controlWindow.isMinimized() || controlWindow.isFullScreen()) return;
    writeWindowState(stateFile, { bounds: controlWindow.getNormalBounds(), maximized: controlWindow.isMaximized() });
  });

  if (restricted) win.on('close', event => { if(!closingPractice){event.preventDefault();if(practiceRendererReady)win?.webContents.send('practice:close-request');else practiceClosePending=true;} });
  else attachQuitConfirm(win);

  win.webContents.once('did-finish-load', () => void readRendererLanguage(controlWindow));

  controlWindow.once('closed', () => musicForWindow.dispose());
  if (restricted) controlWindow.webContents.on('render-process-gone', (_event, details) => {
    if (closingPractice || details.reason === 'clean-exit' || controlWindow.isDestroyed()) return;
    // Keep a window alive so window-all-closed cannot quit during recovery.
    createWindow();
    controlWindow.destroy();
  });
  if (!restricted) {
    // Kontrol penceresi çökerse beyaz ekranda kalmasın; döngüye girmesin diye dakikada en çok 3 deneme.
    const crashes: number[] = [];
    controlWindow.webContents.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit' || controlWindow.isDestroyed()) return;
      const now = Date.now();
      while (crashes.length && now - crashes[0] > 60_000) crashes.shift();
      crashes.push(now);
      if (crashes.length <= 3) controlWindow.webContents.reload();
    });
  }
  win.on('closed', () => {
    for (const entry of projectorWindows.values()) {
      if (!entry.window.isDestroyed()) entry.window.close();
    }
    if (win === controlWindow) win = null;
  });
}

const PROJECTOR_NAV_NEXT = new Set(['ArrowRight', 'ArrowDown', ' ', 'PageDown', 'j', 'J']);
const PROJECTOR_NAV_PREV = new Set(['ArrowLeft', 'ArrowUp', 'PageUp', 'k', 'K']);

/** Projector payloads arrive from the renderer over IPC: only plain objects are used. */
function projectorPayload(value: unknown): ProjectorUpdateMessage | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as ProjectorUpdateMessage) : null;
}

function createProjectorWindow(requestedDisplayId?: string, initialData?: unknown): boolean {
  if (restricted) return false;
  const initial = projectorPayload(initialData);
  const display = getRawDisplay(requestedDisplayId);
  if (!display) return false;

  const displayId = String(display.id);
  if (projectorWindows.has(displayId)) return true;

  const bounds = projectorBounds(display);
  const isPrimaryTarget = String(display.id) === String(screen.getPrimaryDisplay().id);
  const projectorWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    // True fullscreen only on EXTERNAL (secondary) displays — that is the
    // projection screen case. When the only available display is the primary
    // (nothing to broadcast to), keep the old windowed behavior so the control
    // panel stays reachable. `fullscreenable` keeps F11 as an opt-in toggle.
    fullscreen: !isPrimaryTarget,
    fullscreenable: true,
    frame: true,
    resizable: true,
    movable: true,
    autoHideMenuBar: true,
    show: false,
    backgroundColor: '#000000',
    title: 'Worship Presentation Assistant - Projection',
    webPreferences: {
      backgroundThrottling: false,
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
    },
  });
  hardenAppWindow(projectorWindow.webContents, appDocumentUrl);

  const entry: ProjectorEntry = {
    displayId,
    window: projectorWindow,
    pendingPayload: initial,
    lastFrame: initial?.fullPresentation ? initial : undefined,
    ready: false,
  };
  projectorWindows.set(displayId, entry);
  updateProgramLocalAudio();
  projectorWindow.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) { entry.ready = false; entry.pendingPayload = entry.lastFrame ?? null; entry.receiverToken = undefined; }
  });
  remoteStatus.isProjectorOpen = true;
  broadcast({ type: 'status', data: publicStatus() });

  // Çöken projektör renderer'ı yeniden yüklenir: ekran canlı yayında kara kalmasın.
  // Yeniden yüklenince 'projector-ready' tam durumu yeniden kurar. Döngüye girmesin diye dakikada en çok 3 deneme.
  const crashTimes: number[] = [];
  projectorWindow.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit' || projectorWindow.isDestroyed()) return;
    const now = Date.now();
    while (crashTimes.length && now - crashTimes[0] > 60_000) crashTimes.shift();
    crashTimes.push(now);
    entry.ready = false;
    sendProjectorOutputStatus();
    if (crashTimes.length <= 3) projectorWindow.webContents.reload();
  });

  // Projector windows on external displays open in true fullscreen (no window
  // chrome, no taskbar — the full display area is used). On the primary display
  // they open as a normal window so the control panel remains usable.
  projectorWindow.webContents.once('did-finish-load', () => {
    if (!projectorWindow.isDestroyed()) {
      projectorWindow.show();
      projectorWindow.focus();
    }
  });

  // The initial output mode rides the URL so the window renders the right
  // view from the very first paint (no projector flash in a stage window).
  // Mid-session mode switches are applied via projector-update → outputMode.
  const initialOutputMode =
    initial?.outputMode === 'stage' ? 'stage' : 'follow';
  const query = `mode=projector&displayId=${encodeURIComponent(displayId)}&outputMode=${encodeURIComponent(initialOutputMode)}`;
  if (process.env.VITE_DEV_SERVER_URL) void projectorWindow.loadURL(`${process.env.VITE_DEV_SERVER_URL}?${query}`);
  else void projectorWindow.loadFile(path.join(DIST, 'index.html'), {
    query: { mode: 'projector', displayId, outputMode: initialOutputMode },
  });

  // Keyboard bridge: the projector window frequently holds focus. Keep the
  // existing global navigation behavior so the normal single-screen workflow
  // remains unchanged.
  projectorWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isAutoRepeat) return;
    if (input.control || input.alt || input.meta) return;
    const sendRemote = (action: string, value?: unknown) => sendToControl('remote-action', { action, value });

    const key = input.key;
    let handled = false;
    if (PROJECTOR_NAV_NEXT.has(key)) {
      sendRemote('next');
      handled = true;
    } else if (PROJECTOR_NAV_PREV.has(key)) {
      sendRemote('prev');
      handled = true;
    } else if (key === 'Home') {
      sendRemote('goto', 0);
      handled = true;
    } else if (key === 'End') {
      sendRemote('goto', 2 ** 31 - 1);
      handled = true;
    } else if (key === 'b' || key === 'B') {
      sendRemote('blackout');
      handled = true;
    } else if (key === 'Escape') {
      handled = true;
      if (!projectorWindow.isDestroyed()) projectorWindow.close();
    }
    if (handled) event.preventDefault();
  });

  projectorWindow.on('closed', () => {
    if (projectorWindows.get(displayId)?.window === projectorWindow) {
      projectorWindows.delete(displayId);
    }
    sendToControl('projector-closed', { displayId });
    remoteStatus.isProjectorOpen = physicalOutputCount() > 0;
    broadcast({ type: 'status', data: publicStatus() });
    sendProjectorOutputStatus();
    scheduleSlideCapture(120);
    updateProgramLocalAudio();
  });

  sendProjectorOutputStatus();
  return true;
}

// ─── Virtual (offscreen) outputs: NDI program and lyrics ────────────────────

const ndiSenders = new Map<string, NdiSender>();
/** Live streaming to YouTube/Facebook/Instagram/RTMP: taps the same paints and program sound as NDI. */
const liveStream = registerLiveStream({
  outputWindow: (outputId) => projectorWindows.get(outputId)?.window,
  sendToControl: (channel, payload) => sendToControl(channel, payload),
  requireControl: (event) => requireControl(event),
  showOpenDialog: (options) => showOpenDialogOwned(options),
  inputSize: { width: NDI_OUTPUT_WIDTH, height: NDI_OUTPUT_HEIGHT },
});
/**
 * Whether the studio scene is also published as an NDI source (for OBS and other receivers). Off by
 * default: the studio renders, previews and streams without it.
 */
let studioNdiNetwork: boolean | null = null;
const studioOutputFile = () => path.join(app.getPath('userData'), 'studio-output.json');
async function loadStudioNdiNetwork(): Promise<boolean> {
  if (studioNdiNetwork === null) {
    const saved = await fs.readFile(studioOutputFile(), 'utf8').then((text) => JSON.parse(text) as { ndi?: unknown }).catch(() => null);
    if (studioNdiNetwork === null) {
      studioNdiNetwork = saved?.ndi === true;
      // A studio opened before the setting was read started unpublished.
      if (studioNdiNetwork) ndiSenders.get(NDI_STUDIO_OUTPUT_ID)?.setNetwork(true);
    }
  }
  return studioNdiNetwork;
}
void app.whenReady().then(() => loadStudioNdiNetwork());
/** Program sound for an output: the stream gets a copy first (the NDI sender takes the block). */
function pushOutputAudio(outputId: string, sender: NdiSender | undefined, source: string, block: Float32Array): void {
  liveStream.pushAudio(outputId, source, block);
  sender?.pushAudio(source, block);
}
let ndiStatus: NdiStatusMap = {};
function publishNdiStatus(outputId: string, status: NdiStatus): void {
  ndiStatus = { ...ndiStatus, [outputId]: status };
  sendToControl('output:ndi-status', ndiStatus);
}

/**
 * Renders the live presentation offscreen at a fixed 1920x1080 and sends it over NDI. The window
 * shares the projector renderer, snapshot store and ready handshake, so it shows exactly what an
 * audience screen would, independent of which physical displays are connected. The lyrics output
 * renders only the text layer on a transparent page and sends straight (non-premultiplied) alpha.
 */
function createVirtualOutputWindow(outputId: string, initialData?: unknown): boolean {
  if (restricted || !isVirtualOutputId(outputId)) return false;
  const initial = projectorPayload(initialData);
  // Key layers (lyrics, captions, studio) render on a transparent page and send straight alpha.
  const keyed = KEYED_OUTPUT_IDS.includes(outputId);
  const withAudio = !SILENT_OUTPUT_IDS.includes(outputId);
  if (projectorWindows.has(outputId)) return true;

  const outputWindow = new BrowserWindow({
    show: false,
    width: NDI_OUTPUT_WIDTH,
    height: NDI_OUTPUT_HEIGHT,
    useContentSize: true,
    // Without this the window is clipped to the work area (1040 px tall above a taskbar).
    enableLargerThanScreen: true,
    frame: false,
    ...(keyed ? { transparent: true, backgroundColor: '#00000000' } : { backgroundColor: '#000000' }),
    webPreferences: {
      offscreen: true,
      backgroundThrottling: false,
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
    },
  });
  outputWindow.setContentSize(NDI_OUTPUT_WIDTH, NDI_OUTPUT_HEIGHT);
  // The studio paints at 60 Hz so each camera frame is painted as soon as it is drawn, instead of
  // waiting for (and beating against) a 30 Hz paint clock; the sender coalesces paints to its rate.
  outputWindow.webContents.setFrameRate(outputId === NDI_STUDIO_OUTPUT_ID ? 60 : NDI_OUTPUT_FPS);
  // Local speakers: see updateProgramLocalAudio. Lyrics and captions layers are always silent.
  outputWindow.webContents.setAudioMuted(true);
  hardenAppWindow(outputWindow.webContents, appDocumentUrl);

  const entry: ProjectorEntry = {
    displayId: outputId,
    window: outputWindow,
    pendingPayload: initial,
    lastFrame: initial?.fullPresentation ? initial : undefined,
    ready: false,
    virtual: true,
  };
  projectorWindows.set(outputId, entry);
  outputWindow.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) { entry.ready = false; entry.pendingPayload = entry.lastFrame ?? null; entry.receiverToken = undefined; }
    // A reloaded page asks for its NDI port again; the old one belongs to the page that is gone.
    if (mainFrame && !inPlace) dropNdiPortConsumer(outputWindow.webContents);
  });

  const sender = new NdiSender({
    name: NDI_SOURCE_NAMES[outputId], fps: NDI_OUTPUT_FPS, straightAlpha: keyed, audio: withAudio, onStatus: (status) => publishNdiStatus(outputId, status),
    onNeedFrame: () => { if (!outputWindow.isDestroyed()) outputWindow.webContents.invalidate(); },
    // The studio relays cameras: frames keep their own cadence rather than a second 30 Hz clock. Paints
    // are only capped (12 ms) against bursts: a longer hold would drop camera frames that paint early.
    ...(outputId === NDI_STUDIO_OUTPUT_ID ? { pacing: 'follow' as const, minPushIntervalMs: 12, network: studioNdiNetwork === true } : {}),
    onPreview: (frame) => sendToControl('ndi:output-frame', { outputId, ...frame }),
  });
  ndiSenders.get(outputId)?.stop();
  ndiSenders.set(outputId, sender);
  sender.start();
  applyOutputPreview(outputId, sender);
  outputWindow.webContents.on('paint', (_event, _dirty, image) => { sender.pushImage(image); liveStream.pushImage(outputId, image); });

  // Same recovery rule as projector windows: reload a crashed renderer, at most 3 times a minute.
  const crashTimes: number[] = [];
  outputWindow.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit' || outputWindow.isDestroyed()) return;
    const now = Date.now();
    while (crashTimes.length && now - crashTimes[0] > 60_000) crashTimes.shift();
    crashTimes.push(now);
    entry.ready = false;
    sendProjectorOutputStatus();
    if (crashTimes.length <= 3) outputWindow.webContents.reload();
  });

  const query = { mode: 'projector', displayId: outputId, outputMode: 'follow' };
  if (process.env.VITE_DEV_SERVER_URL) void outputWindow.loadURL(`${process.env.VITE_DEV_SERVER_URL}?${new URLSearchParams(query)}`);
  else void outputWindow.loadFile(path.join(DIST, 'index.html'), { query });

  updateProgramLocalAudio();
  if (outputId === NDI_STUDIO_OUTPUT_ID) syncStudioNeeds();

  outputWindow.on('closed', () => {
    if (ndiSenders.get(outputId) === sender) { sender.stop(); ndiSenders.delete(outputId); }
    liveStream.sourceClosed(outputId);
    if (projectorWindows.get(outputId)?.window === outputWindow) projectorWindows.delete(outputId);
    if (outputId === NDI_STUDIO_OUTPUT_ID) syncStudioNeeds();
    sendToControl('projector-closed', { displayId: outputId });
    sendProjectorOutputStatus();
    updateProgramLocalAudio();
  });

  sendProjectorOutputStatus();
  return true;
}

/**
 * Video sound on the operator's speakers: an audience screen plays it; when NDI Program is the only
 * audience output (streaming without a projector), the program window plays it instead, so the room
 * still hears what the stream carries. The NDI audio itself is captured either way.
 */
function updateProgramLocalAudio(): void {
  const audienceScreen = [...projectorWindows.values()].some((entry) => !entry.virtual && !entry.window.isDestroyed() && entry.lastFrame?.outputMode !== 'stage');
  const program = projectorWindows.get(NDI_PROGRAM_OUTPUT_ID);
  const programLive = !!program && !program.window.isDestroyed();
  if (programLive) program.window.webContents.setAudioMuted(audienceScreen);
  // The studio scene plays its presentation videos locally only when it is the only audience output.
  // Its microphone never reaches the local speakers (no feedback loop).
  const studio = projectorWindows.get(NDI_STUDIO_OUTPUT_ID);
  if (studio && !studio.window.isDestroyed()) studio.window.webContents.setAudioMuted(audienceScreen || programLive);
}

const PROGRAM_AUDIO_MAX_SAMPLES = 2 * 4096;
const isWindowSender = (entry: ProjectorEntry | undefined, sender: Electron.WebContents) =>
  !!entry && !entry.window.isDestroyed() && sender === entry.window.webContents;
ipcMain.on('program-audio:pcm', (event, source: unknown, block: unknown) => {
  if (!(block instanceof Float32Array) || block.length === 0 || block.length > PROGRAM_AUDIO_MAX_SAMPLES || block.length % 2) return;
  const programSender = ndiSenders.get(NDI_PROGRAM_OUTPUT_ID);
  const studioSender = ndiSenders.get(NDI_STUDIO_OUTPUT_ID);
  // Each source may only come from its own window: video from an output window, music from control,
  // the microphone from the studio window. pushAudio transfers the block, so a second consumer gets a copy.
  if (source === 'video') {
    if (programSender && isWindowSender(projectorWindows.get(NDI_PROGRAM_OUTPUT_ID), event.sender)) pushOutputAudio(NDI_PROGRAM_OUTPUT_ID, programSender, 'video', block);
    else if (studioSender && studioScene.audio.program && isWindowSender(projectorWindows.get(NDI_STUDIO_OUTPUT_ID), event.sender)) pushOutputAudio(NDI_STUDIO_OUTPUT_ID, studioSender, 'video', block);
  } else if (source === 'music' && win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame) {
    if (studioSender && studioScene.audio.music) pushOutputAudio(NDI_STUDIO_OUTPUT_ID, studioSender, 'music', programSender ? block.slice() : block);
    if (programSender) pushOutputAudio(NDI_PROGRAM_OUTPUT_ID, programSender, 'music', block);
  } else if (source === 'mic' && studioSender && isWindowSender(projectorWindows.get(NDI_STUDIO_OUTPUT_ID), event.sender)) {
    pushOutputAudio(NDI_STUDIO_OUTPUT_ID, studioSender, 'mic', block);
  }
});

// ─── NDI Studio: received sources, scene, previews ───────────────────────────

let studioScene: StudioScene = DEFAULT_STUDIO_SCENE;
/**
 * Windows that get received NDI video straight from the receiver process (a utility process), so the
 * main thread never copies frames: the studio output window (full frames) and the control window
 * (thumbnails and the live studio monitor). Each asks with ndi:connect once its listener is ready.
 */
const ndiPortConsumers = new Map<NdiPortTarget, Electron.WebContents>();

/** Gives `target`'s window a fresh MessagePort to the receiver process, when one runs. */
function connectNdiPort(target: NdiPortTarget): void {
  const contents = ndiPortConsumers.get(target);
  if (!contents || contents.isDestroyed() || !ndiHub.running) return;
  const { port1, port2 } = new MessageChannelMain();
  if (!ndiHub.attach(target, port1)) { port1.close(); port2.close(); return; }
  contents.postMessage('ndi:port', target, [port2]);
}

/**
 * Windows that show live-source slides (projectors, NDI Program, the studio's presentation layer, the
 * control preview). Each gets its own port; the receiver process sends slide sources to all of them.
 */
const ndiSlidePorts = new Map<number, Electron.WebContents>();

function connectNdiSlidePort(contents: Electron.WebContents): void {
  if (contents.isDestroyed() || !ndiHub.running) return;
  const { port1, port2 } = new MessageChannelMain();
  if (!ndiHub.attach('slides', port1, contents.id)) { port1.close(); port2.close(); return; }
  contents.postMessage('ndi:port', 'slides', [port2]);
}

function dropNdiPortConsumer(contents: Electron.WebContents): void {
  for (const [target, consumer] of ndiPortConsumers) if (consumer === contents) ndiPortConsumers.delete(target);
}

ipcMain.handle('ndi:connect', (event, target: unknown) => {
  if (target === 'slides') {
    // Any output window (the sender policy admits only the control window and outputs).
    const contents = event.sender;
    if (!ndiSlidePorts.has(contents.id)) {
      ndiSlidePorts.set(contents.id, contents);
      const id = contents.id;
      contents.once('destroyed', () => { ndiSlidePorts.delete(id); ndiHub.detachSlides(id); });
    }
    connectNdiSlidePort(contents);
    return true;
  }
  if (target === 'control') requireControl(event);
  else if (target !== 'studio' || !isWindowSender(projectorWindows.get(NDI_STUDIO_OUTPUT_ID), event.sender)) throw new Error('Unauthorized NDI port request');
  const contents = event.sender;
  if (ndiPortConsumers.get(target) !== contents) {
    ndiPortConsumers.set(target, contents);
    contents.once('destroyed', () => { if (ndiPortConsumers.get(target) === contents) ndiPortConsumers.delete(target); });
  }
  connectNdiPort(target);
  return true;
});

function createNdiReceiverProcess(): ReceiverProcess {
  const child = utilityProcess.fork(path.join(__dirname, 'ndiReceiverWorker.js'), [], {
    serviceName: 'presenter-ndi-receiver',
    // Blocking receives (one per studio source) each hold a libuv pool thread while they wait.
    env: { ...process.env, UV_THREADPOOL_SIZE: String(RECEIVER_THREADPOOL_SIZE) },
  });
  return {
    postMessage: (message, ports) => child.postMessage(message, ports),
    on: (event: 'message' | 'exit', listener: (value: never) => void) => { child.on(event as 'message', listener as (message: unknown) => void); },
    kill: () => { child.kill(); },
  } as ReceiverProcess;
}

const NDI_AUDIO_CHUNK = 2048;
const ndiHub = new NdiReceiveHub({
  onState: (state) => sendToControl('ndi:receive-state', state),
  createProcess: createNdiReceiverProcess,
  // A new receiver process (first start, restart after a crash) needs the windows' ports again.
  onSpawn: () => {
    for (const target of ndiPortConsumers.keys()) connectNdiPort(target);
    for (const contents of ndiSlidePorts.values()) connectNdiSlidePort(contents);
  },
  onAudio: (source, block) => {
    const sender = ndiSenders.get(NDI_STUDIO_OUTPUT_ID);
    if (!sender || source !== studioScene.audio.ndiSource) return;
    applyGain(block, studioScene.audio.ndiGain);
    // The sender takes blocks of at most 4096 frames; a late tick can bring up to 100 ms.
    const frames = block.length / 2;
    for (let offset = 0; offset < frames; offset += NDI_AUDIO_CHUNK) {
      const n = Math.min(NDI_AUDIO_CHUNK, frames - offset);
      const chunk = new Float32Array(n * 2);
      chunk.set(block.subarray(offset, offset + n), 0);
      chunk.set(block.subarray(frames + offset, frames + offset + n), n);
      pushOutputAudio(NDI_STUDIO_OUTPUT_ID, sender, 'ndi', chunk);
    }
  },
});

/**
 * Phone cameras (Kadraj app): compressed video goes to the windows that show it, which decode it
 * themselves; the phone chosen as the studio's sound joins the studio mix like an NDI source.
 */
const knownPhonesFile = () => path.join(app.getPath('userData'), 'known-phones.json');
const phoneHub = new PhoneHub({
  // Phones found or added on this computer: only these are connected to (not addresses from a file).
  known: {
    load: () => {
      try {
        const value = JSON.parse(readFileSync(knownPhonesFile(), 'utf8')) as unknown;
        return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string' && key.length <= 300) : [];
      } catch { return []; }
    },
    save: (keys) => { void fs.writeFile(knownPhonesFile(), JSON.stringify(keys)).catch((error: unknown) => console.warn('[phone] could not save known phones:', error)); },
  },
  onState: (state) => sendToControl('phone:state', state),
  onVideo: (target, message) => routeEncodedVideo(target, message, phoneHub.wants(message.key)),
  onAudio: (block) => {
    const sender = ndiSenders.get(NDI_STUDIO_OUTPUT_ID);
    if (!sender) return;
    applyGain(block, studioScene.audio.ndiGain);
    pushOutputAudio(NDI_STUDIO_OUTPUT_ID, sender, 'ndi', block);
  },
});

/**
 * Compressed video (phone cameras, capture cards through ffmpeg) to the windows that decode it. A slide
 * window that already gets the source as the studio or the control window is skipped: one decoder per
 * source per window.
 */
function routeEncodedVideo(target: EncodedTarget, message: PhoneVideoMessage, wants: { studio: boolean; control: boolean }): void {
  const studio = projectorWindows.get(NDI_STUDIO_OUTPUT_ID);
  const studioContents = studio && !studio.window.isDestroyed() ? studio.window.webContents : null;
  if (target === 'studio') { studioContents?.send('phone:video', message); return; }
  if (target === 'control') { sendToControl('phone:video', message); return; }
  for (const [contents, watch] of liveSlideWatches) {
    if (contents.isDestroyed()) continue;
    if (wants.studio && contents === studioContents) continue;
    if (wants.control && win && contents === win.webContents) continue;
    const used = message.key.startsWith(DSHOW_KEY_PREFIX)
      ? watch.dshow.some((d) => DSHOW_KEY_PREFIX + d.name === message.key)
      : message.key.startsWith(ANDROID_KEY_PREFIX)
        ? watch.android.some((serial) => ANDROID_KEY_PREFIX + serial === message.key)
        : watch.phones.some((p) => phoneKey(p) === message.key);
    if (used) contents.send('phone:video', message);
  }
}

/** Capture cards through the bundled ffmpeg's DirectShow input (DeckLink and other WDM cards). */
const dshowHub = new DshowHub({
  locateFfmpeg: async () => {
    const appRoot = app.getAppPath().replace(/app\.asar$/, '');
    const found = await locateFfmpeg([
      ...bundledFfmpegPaths(app.isPackaged ? process.resourcesPath : undefined, app.isPackaged ? appRoot : app.getAppPath()),
      process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
    ]);
    return found?.path ?? null;
  },
  onVideo: (target, message) => routeEncodedVideo(target, message, dshowHub.wants(message.key)),
  onState: (state) => sendToControl('capture:state', state),
});
ipcMain.handle('capture:list', async (event) => { requireControl(event); return dshowHub.listDevices(); });
ipcMain.handle('capture:state', (event) => { requireControl(event); return dshowHub.getState(); });
ipcMain.handle('capture:set-previews', (event, names: unknown) => {
  requireControl(event);
  dshowHub.setPreviews(Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string' && n.length <= 256) : []);
  return true;
});

/** Blackmagic hardware: an ATEM switcher on the network (with camera control) and USB panels. */
const atemService = new AtemService({
  onState: (snapshot) => {
    sendToControl('atem:state', snapshot);
    panelService.setTally(snapshot);
  },
});
const panelService = new PanelService({
  onState: (state) => sendToControl('bm-panel:state', state),
  onAction: (action) => runPanelAction(action),
});
function runPanelAction(action: PanelAction): void {
  const quiet = (p: Promise<unknown>) => { p.catch((e: unknown) => console.warn('[atem] panel command failed:', e)); };
  switch (action.type) {
    case 'slide': forwardRemoteAction(action.direction, undefined); return;
    case 'blackout': forwardRemoteAction('blackout', undefined); return;
    case 'scene': if (!nativeDialogBusy()) sendToControl('bm-panel:action', action); return;
    case 'atem': quiet(atemService.command({ type: action.command, me: 0 })); return;
    case 'atem-input': {
      const input = cameraInputs(atemService.getState())[action.index];
      if (input) quiet(atemService.command({ type: action.bus, me: 0, input: input.id }));
      return;
    }
  }
}
ipcMain.handle('atem:state', (event) => { requireControl(event); return atemService.getState(); });
ipcMain.handle('atem:connect', (event, address: unknown) => { requireControl(event); return atemService.connect(address); });
ipcMain.handle('atem:disconnect', (event) => { requireControl(event); return atemService.disconnect(); });
ipcMain.handle('atem:command', (event, command: unknown) => { requireControl(event); return atemService.command(command); });
ipcMain.handle('atem:camera', (event, command: unknown) => { requireControl(event); return atemService.camera(command); });
ipcMain.handle('bm-panel:state', (event) => { requireControl(event); return panelService.getState(); });
ipcMain.handle('bm-panel:set-enabled', (event, enabled: unknown) => { requireControl(event); return panelService.setEnabled(enabled === true); });

/** What each window's live-source slides need from main (NDI, phones, ffmpeg captures). */
const liveSlideWatches = new Map<Electron.WebContents, LiveSlideWatch>();
function syncLiveSlideNeeds(): void {
  const ndi = new Map<string, NdiSourceInfo>();
  const phones = new Map<string, PhoneSourceInfo>();
  const dshow = new Map<string, LiveSlideWatch['dshow'][number]>();
  const android = new Set<string>();
  for (const [contents, watch] of liveSlideWatches) {
    if (contents.isDestroyed()) continue;
    for (const serial of watch.android) android.add(serial);
    for (const s of watch.ndi) ndi.set(s.name, s);
    for (const p of watch.phones) phones.set(phoneKey(p), p);
    for (const d of watch.dshow) if (!dshow.has(d.name) || d.format) dshow.set(d.name, d);
  }
  ndiHub.setSlideNeeds([...ndi.values()]);
  phoneHub.setSlideNeeds([...phones.values()]);
  dshowHub.setSlideNeeds([...dshow.values()]);
  androidHub.setSlideNeeds([...android]);
}
ipcMain.handle('live-slide:watch', (event, value: unknown) => {
  const contents = event.sender;
  const watch = normalizeLiveSlideWatch(value);
  const empty = !watch.ndi.length && !watch.phones.length && !watch.dshow.length && !watch.android.length;
  if (empty) liveSlideWatches.delete(contents);
  else {
    if (!liveSlideWatches.has(contents)) contents.once('destroyed', () => { liveSlideWatches.delete(contents); syncLiveSlideNeeds(); });
    liveSlideWatches.set(contents, watch);
  }
  syncLiveSlideNeeds();
  return true;
});
/** A window captured by title (a mirrored phone): its current desktop source id, or ''. */
ipcMain.handle('desktop:resolve-window', async (_event, name: unknown) => {
  if (typeof name !== 'string' || !name || name.length > 200) return '';
  try {
    const sources = await desktopCapturer.getSources({ types: ['window', 'screen'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
    return sources.find((s) => s.name === name)?.id ?? '';
  } catch { return ''; }
});

/**
 * Android phone screens over USB, built in (see output/androidScreenHub.ts): no adb.exe, no scrcpy
 * app. scrcpy-server ships in resources/scrcpy-server (scripts/fetch-scrcpy-server.cjs).
 */
const androidHub = new AndroidScreenHub({
  serverPath: app.isPackaged
    ? path.join(process.resourcesPath, 'scrcpy-server', 'scrcpy-server')
    : path.join(app.getAppPath(), 'resources', 'scrcpy-server', 'scrcpy-server'),
  keyFile: path.join(app.getPath('userData'), 'adbkey.pk8'),
  onVideo: (target, message) => routeEncodedVideo(target, message, androidHub.wants(message.key)),
  onState: (state) => sendToControl('android:state', state),
});
ipcMain.handle('android:state', (event) => { requireControl(event); return androidHub.getState(); });
ipcMain.handle('android:list', async (event) => { requireControl(event); return androidHub.list(); });
ipcMain.handle('android:set-previews', (event, serials: unknown) => {
  requireControl(event);
  const list = Array.isArray(serials) ? serials.map((serial) => normalizeAndroidDevice({ serial })?.serial).filter((x): x is string => !!x) : [];
  androidHub.setPreviews(list);
  return true;
});
ipcMain.handle('desktop:open-projection-settings', (event) => {
  requireControl(event);
  if (process.platform === 'win32') void shell.openExternal('ms-settings:project');
  return process.platform === 'win32';
});

const phoneSources = (value: unknown): PhoneSourceInfo[] =>
  (Array.isArray(value) ? value : []).map(normalizePhoneSource).filter((s): s is PhoneSourceInfo => !!s).slice(0, 16);

ipcMain.handle('phone:state', (event) => { requireControl(event); return phoneHub.getState(); });
ipcMain.handle('phone:set-discovery', (event, enabled: unknown) => { requireControl(event); phoneHub.setDiscovery(enabled === true); return true; });
ipcMain.handle('phone:set-previews', (event, sources: unknown) => { requireControl(event); phoneHub.setPreviews(phoneSources(sources)); return true; });
ipcMain.handle('phone:add', (event, source: unknown) => {
  requireControl(event);
  const phone = normalizePhoneSource(source);
  if (phone) phoneHub.addManual(phone);
  return !!phone;
});
ipcMain.handle('phone:control', (event, source: unknown, command: unknown) => {
  requireControl(event);
  const phone = normalizePhoneSource(source);
  const c = command && typeof command === 'object' ? command as Record<string, unknown> : null;
  if (!phone || !c || !['zoom', 'exposure', 'torch', 'focus', 'keyframe'].includes(String(c.cmd))) return false;
  phoneHub.sendControl(phoneKey(phone), c);
  return true;
});
// A window whose decoder has no keyframe yet (it just started, or it lost one) asks for one.
ipcMain.on('phone:keyframe', (event, key: unknown) => {
  if (typeof key !== 'string' || key.length > 300) return;
  // Only windows that decode phone/Android video: control, the studio, or one showing live-source slides.
  const contents = event.sender;
  const allowed = (win && !win.isDestroyed() && contents === win.webContents)
    || isWindowSender(projectorWindows.get(NDI_STUDIO_OUTPUT_ID), contents)
    || liveSlideWatches.has(contents);
  if (!allowed) return;
  if (key.startsWith(ANDROID_KEY_PREFIX)) androidHub.requestKeyframe(key);
  else phoneHub.requestKeyframe(key);
});

/** The studio window receives only while it is open; the scene says which sources it shows and hears. */
function syncStudioNeeds(): void {
  const studio = projectorWindows.get(NDI_STUDIO_OUTPUT_ID);
  if (!studio || studio.window.isDestroyed()) { ndiHub.setStudioNeeds([], null); phoneHub.setStudioNeeds([], null); dshowHub.setStudioNeeds([]); androidHub.setStudioNeeds([]); return; }
  dshowHub.setStudioNeeds(studioDshowNeeds(studioScene));
  androidHub.setStudioNeeds(studioAndroidNeeds(studioScene));
  const phones = studioPhoneNeeds(studioScene);
  phoneHub.setStudioNeeds(phones.video, phones.audio);
  const needs = studioNdiNeeds(studioScene);
  const resolve = (name: string): NdiSourceInfo => needs.sources.get(name) ?? { name };
  ndiHub.setStudioNeeds(needs.video.map(resolve), needs.audio ? resolve(needs.audio) : null);
}

ipcMain.handle('ndi-studio:get-scene', () => studioScene);
ipcMain.handle('ndi-studio:get-network', async (event) => { requireControl(event); return loadStudioNdiNetwork(); });
ipcMain.handle('ndi-studio:set-network', async (event, on: unknown) => {
  requireControl(event);
  if (typeof on !== 'boolean') throw new Error('Invalid value');
  studioNdiNetwork = on;
  ndiSenders.get(NDI_STUDIO_OUTPUT_ID)?.setNetwork(on);
  sendToControl('ndi-studio:network', on);
  await fs.writeFile(studioOutputFile(), JSON.stringify({ ndi: on }))
    .catch((error: unknown) => console.warn('[ndi-studio] could not save the network setting:', error));
  return on;
});
ipcMain.handle('ndi-studio:set-scene', (event, scene: unknown) => {
  requireControl(event);
  studioScene = normalizeStudioScene(scene);
  const studio = projectorWindows.get(NDI_STUDIO_OUTPUT_ID);
  if (studio && !studio.window.isDestroyed()) studio.window.webContents.send('ndi-studio:scene', studioScene);
  syncStudioNeeds();
  if (process.platform === 'darwin') {
    // macOS opens a camera/microphone only after OS consent; ask before the studio window needs it.
    if (studioScene.layers.some((layer) => layer.kind === 'camera') && systemPreferences.getMediaAccessStatus('camera') === 'not-determined') systemPreferences.askForMediaAccess('camera').catch(() => {});
    if (studioScene.audio.micDeviceId && systemPreferences.getMediaAccessStatus('microphone') === 'not-determined') systemPreferences.askForMediaAccess('microphone').catch(() => {});
  }
  return studioScene;
});
ipcMain.handle('ndi:receive-state', (event) => { requireControl(event); return ndiHub.getState(); });
ipcMain.handle('ndi:set-discovery', (event, enabled: unknown) => {
  requireControl(event);
  ndiHub.setDiscovery(enabled === true);
  return true;
});
ipcMain.handle('ndi:set-previews', (event, request: unknown) => {
  requireControl(event);
  // { sources, live }: `live` names the sources the studio monitor shows (every frame, not thumbnails).
  const { sources, live } = (Array.isArray(request) ? { sources: request, live: [] } : request ?? {}) as { sources?: unknown; live?: unknown };
  const list = Array.isArray(sources) ? sources.map(normalizeNdiSource).filter((s): s is NdiSourceInfo => !!s) : [];
  const liveNames = Array.isArray(live) ? live.filter((name): name is string => typeof name === 'string') : [];
  ndiHub.setPreviews(list, liveNames);
  return true;
});
ipcMain.handle('ndi:retry', (event) => { requireControl(event); ndiHub.retry(); return true; });

/**
 * Pictures of what each NDI output sends, for the NDI page (only while it is open). The sender
 * workers scale them from the frame they send, so the main thread neither resizes nor encodes; the
 * output the studio monitor shows gets every frame, the cards a few per second.
 */
let outputPreviews: { enabled: boolean; live: string | null } = { enabled: false, live: null };
function applyOutputPreview(outputId: string, sender = ndiSenders.get(outputId)): void {
  if (!sender) return;
  if (!outputPreviews.enabled) sender.setPreview(0);
  else if (outputPreviews.live === outputId) sender.setPreview(1000 / NDI_OUTPUT_FPS, 640, 360);
  else sender.setPreview(250, 384, 216);
}
ipcMain.handle('ndi:output-previews', (event, request: unknown) => {
  requireControl(event);
  const value = (typeof request === 'object' && request ? request : { enabled: request }) as { enabled?: unknown; live?: unknown };
  const wasEnabled = outputPreviews.enabled;
  outputPreviews = { enabled: value.enabled === true, live: typeof value.live === 'string' && isVirtualOutputId(value.live) ? value.live : null };
  for (const id of VIRTUAL_OUTPUT_IDS) applyOutputPreview(id);
  if (outputPreviews.enabled && !wasEnabled) {
    // Offscreen windows paint only on change: ask every output for a fresh frame.
    for (const id of VIRTUAL_OUTPUT_IDS) {
      const entry = projectorWindows.get(id);
      if (entry && !entry.window.isDestroyed()) entry.window.webContents.invalidate();
    }
  }
  return true;
});

ipcMain.on('projector-ready', (event, _displayId?: string, receiverToken?: unknown) => {
  const entry = [...projectorWindows.values()].find((candidate) => candidate.window.webContents.id === event.sender.id);
  if (!entry || entry.window.isDestroyed()) return;

  entry.ready = true;
  entry.receiverToken = typeof receiverToken === 'string' && receiverToken.length <= 100 ? receiverToken : undefined;
  const snapshot = entry.lastFrame ?? entry.pendingPayload;
  if (snapshot) {
    entry.window.webContents.send('projector-update', { ...snapshot, receiverToken: entry.receiverToken });
    entry.pendingPayload = null;
  }

  // Acknowledge the exact output so the control renderer can establish a
  // fresh full-snapshot base after every output open/reload.
  sendToControl('projector-ready-ack', { displayId: entry.displayId });
  sendProjectorOutputStatus();
});

// App lifecycle

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'local-resource',
    privileges: {
      bypassCSP: true,
      corsEnabled: true,
      secure: true,
      standard: true,
      stream: true,
      supportFetchAPI: true,
    },
  },
]);

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.wmv': 'video/x-ms-wmv',
  '.flv': 'video/x-flv',
  '.mpeg': 'video/mpeg',
  '.mpg': 'video/mpeg',
};

// ── Media file streaming over local-resource://mediafile/<base64url path> ───
// The renderer cannot load `file://` URLs when it is served over http (dev
// mode), which is why video thumbnails never appeared: the media library's
// in-renderer fallback (a <video src="file://..."> element) is silently
// blocked by webSecurity. This branch serves any *media* file the renderer
// asks for, with HTTP Range support so a <video> element can stream and seek
// (moov atom, target frame) without the main process or the renderer ever
// holding the whole file in memory. Restricted to media extensions so a
// compromised renderer cannot read arbitrary files (e.g. .env) through it.
const MEDIAFILE_REF_PREFIX = 'local-resource://mediafile/';
const MEDIAFILE_ALLOWED_EXTS = new Set([...IMAGE_EXTS, ...VIDEO_EXTS]);
const MEDIAFILE_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Range, Content-Type',
  'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Length, Content-Range, Content-Type',
};
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

async function serveMediaFile(url: string, request: Request, immutable = false): Promise<Response | null> {
  if (!url.startsWith(MEDIAFILE_REF_PREFIX)) return null;
  const encoded = url.slice(MEDIAFILE_REF_PREFIX.length);
  if (!encoded || encoded.length > 4096) return new Response('Bad request', { status: 400 });
  let filePath: string;
  try {
    filePath = decodeURIComponent(encoded);
  } catch {
    return new Response('Bad request', { status: 400 });
  }
  const resolved = path.resolve(filePath);
  const ext = path.extname(resolved).toLowerCase();
  if (!path.isAbsolute(resolved) || !MEDIAFILE_ALLOWED_EXTS.has(ext)) return new Response('Forbidden', { status: 403 });

  let stat: Stats;
  try {
    stat = await fs.stat(resolved);
  } catch {
    return new Response('Not found', { status: 404 });
  }
  if (!stat.isFile()) return new Response('Not found', { status: 404 }); // dizin: createReadStream EISDIR verir

  const headersBase = {
    ...MEDIAFILE_CORS_HEADERS,
    'Content-Type': MIME_BY_EXT[ext] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    ...(immutable ? { 'Cache-Control': IMMUTABLE_CACHE } : {}),
  };

  const open = (options?: { start: number; end: number }): ReadableStream => {
    const stream = createReadStream(resolved, options);
    // İstek iptal edilirse (video atlandı, sayfa kapandı) dosya tutamacı hemen bırakılır.
    request.signal.addEventListener('abort', () => stream.destroy(), { once: true });
    return Readable.toWeb(stream) as unknown as ReadableStream;
  };

  // Range support: video elements issue byte-range requests when seeking and
  // even for metadata (moov atom at the end of non-faststart files). Without
  // 206 responses Chromium falls back to a full download.
  const rangeHeader = request.headers.get('Range');
  if (rangeHeader) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (m) {
      let start = m[1] === '' ? null : parseInt(m[1], 10);
      let end = m[2] === '' ? null : parseInt(m[2], 10);
      if (start === null) {
        start = Math.max(0, stat.size - (end ?? 0)); // suffix range: son N bayt
        end = stat.size - 1;
      } else if (end === null) {
        end = stat.size - 1;
      }
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= stat.size) {
        return new Response('Range not satisfiable', { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
      }
      end = Math.min(end, stat.size - 1);
      return new Response(open({ start, end }), {
        status: 206,
        headers: {
          ...headersBase,
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Content-Length': String(end - start + 1),
        },
      });
    }
  }

  return new Response(open(), { headers: { ...headersBase, 'Content-Length': String(stat.size) } });
}

// Microphone / media permission handling.
//
// The renderer asks for the microphone via navigator.mediaDevices.getUserMedia
// and for screen capture via getUserMedia({ chromeMediaSource: 'desktop' })
// (the ScreenCaptureRenderer path). Without an explicit handler here,
// Chromium's default varies by platform — on macOS apps are denied by default.
// We grant the 'media' permission (microphone, the screen-capture flow and the
// NDI Studio cameras) and, on macOS, additionally request the
// OS consent via systemPreferences.askForMediaAccess so the mic actually opens.
function setupMediaPermissionHandlers(): void {
  if (restricted) return;
  const ses = session.defaultSession;

  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    // 'media' covers both getUserMedia microphone requests and the app's own
    // screen-capture stream, and NDI Studio cameras. Everything else (geolocation,
    // notifications, …) stays denied — and 'media' only for our own windows.
    callback(permission === 'media' && isAppMediaRequester(webContents, details.requestingUrl));
  });

  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    if (permission !== 'media') return false;
    // Check calls may arrive without webContents (e.g. device enumeration); fall back to the origin.
    if (!webContents) {
      const appUrl = appDocumentUrl();
      return requestingOrigin.startsWith('file:') ? appUrl.startsWith('file:') : isAppDocument(requestingOrigin, appUrl);
    }
    return isAppMediaRequester(webContents, undefined);
  });

  // macOS: getUserMedia inside Electron will not open the mic until the app
  // has OS-level consent. Ask for it up-front so the first Start is seamless.
  if (process.platform === 'darwin') {
    const status = systemPreferences.getMediaAccessStatus('microphone');
    if (status !== 'granted' && status !== 'denied') {
      systemPreferences.askForMediaAccess('microphone').catch(() => {});
    }
  }
}

app.whenReady().then(async () => {
  await recoverAtomicWrites(path.join(app.getPath('userData'), 'atomic-writes'));
  await desktop.init();
  if (process.platform === 'darwin') Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { label: 'Edit', submenu: [
      { label: 'Undo', accelerator: 'Command+Z', click: () => { void routeNativeHistory(false).catch(console.error); } },
      { label: 'Redo', accelerator: 'Command+Shift+Z', click: () => { void routeNativeHistory(true).catch(console.error); } },
      { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
    ] }, { role: 'windowMenu' },
  ]));
  if (restricted) await recoverPracticeReset(practiceProfile);
  await tourProfile;
  setupMediaPermissionHandlers();
  protocol.handle('local-resource', async (request) => {
    if (restricted) {
      try {
        const media = mediaRefToName(request.url);
        const target = thumbRefToPath(request.url) ?? (media ? path.join(mediaLibrary.dir, media) :
          request.url.startsWith(MEDIAFILE_REF_PREFIX) ? decodeURIComponent(request.url.slice(MEDIAFILE_REF_PREFIX.length)) : localResourceUrlToPath(request.url));
        const relative = path.relative(app.getPath('userData'), path.resolve(target));
        if (relative.startsWith('..') || path.isAbsolute(relative)) return new Response('Forbidden', { status: 403 });
      } catch { return new Response('Forbidden', { status: 403 }); }
    }
    let filePath: string;
    const thumbPath = thumbRefToPath(request.url);
    if (thumbPath) {
      filePath = thumbPath;
    } else {
      const mediaName = mediaRefToName(request.url);
      if (mediaName) {
        // Phase 6 media library: userData/media/<name>, name validated above. Içerik adresli: değişmez.
        filePath = path.join(mediaLibrary.dir, mediaName);
        const mediaResponse = await serveMediaFile(`${MEDIAFILE_REF_PREFIX}${encodeURIComponent(filePath)}`, request, true);
        if (mediaResponse) return mediaResponse;
      } else {
        // Arbitrary media files (folder-scanned images/videos) streamed with
        // Range support — see serveMediaFile. Works from http (dev) and
        // file:// (packaged) renderer origins alike.
        const mediaFileRes = await serveMediaFile(request.url, request);
        if (mediaFileRes) return mediaFileRes;
        try {
          filePath = localResourceUrlToPath(request.url);
        } catch (err) {
          console.error(`[local-resource] Bad URL: ${request.url}`, err);
          return new Response('Bad request', { status: 400 });
        }

        // Security: legacy refs only serve files inside our own <tmp>/presenter-*
        // dirs (path.resolve collapses any ".." traversal before the check).
        const resolved = path.resolve(filePath);
        const tmpRoot = path.resolve(os.tmpdir());
        const rel = path.relative(tmpRoot, resolved);
        const insideTmp = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
        const firstSegment = rel.split(path.sep)[0] ?? '';
        if (!insideTmp || !firstSegment.startsWith('presenter-')) {
          console.error(`[local-resource] Forbidden path: ${resolved}`);
          return new Response('Forbidden', { status: 403 });
        }
      }
    }

    try {
      const data = await fs.readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      return new Response(data, {
        headers: {
          'Content-Type': MIME_BY_EXT[ext] || 'application/octet-stream',
          'Access-Control-Allow-Origin': '*',
          // Küçük resim adı kaynak dosyanın boyut ve mtime'ını içerir: değişen kaynak yeni ad alır.
          'Cache-Control': thumbPath ? IMMUTABLE_CACHE : 'no-cache',
        },
      });
    } catch (err) {
      console.error(`[local-resource] Failed to serve ${filePath}:`, err);
      return new Response('Not found', { status: 404 });
    }
  });
  createWindow();
  if (win && !restricted) initUpdater(win, (value, success) => desktop.progress('update', value, success));
  if (restricted) ipcMain.handle('updater:get-info', () => ({ version: app.getVersion(), updaterActive: false }));
  attachDisplayWatch();
  // The phone server starts on first use; only "start with the app" opens it at launch.
  if (!restricted && readRemoteSettings(remoteSettingsFile()).autoStart) void ensureRemoteServer();
  if (!restricted) {
    void mcpService.init();
    mcpClients.refreshBridge();
  }
  setPublicTunnelStatusListener((next) => sendToControl('public-tunnel:status', next));
  setClientCountListener((count) => sendToControl('share:client-count', count));
  setScreenShareClientCountListener((count) => sendToControl('screen-share:client-count', count));
  if (!restricted) registerSttIpc(() => win);
  void pruneThumbnailCache();
  void cleanupTempDir(); // kapanışta bekletilmeden çağrılıyordu ve yarım kalabilirdi
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

app.on('will-quit', () => {
  void mcpService.dispose();
  desktop.dispose();
  driveService.dispose();
  googleSlidesService.dispose();
  youtubeMusicService.dispose();
  for (const timer of [captureTimer, displayTimer]) if (timer) clearTimeout(timer);
  for (const timer of [heartbeatTimer, networkTimer]) if (timer) clearInterval(timer);
  disposeShare();
  disposeScreenShare();
  disposePublicTunnel();
  for (const client of wsClients.keys()) client.terminate();
  wsClients.clear();
  wss?.close();
  remoteServer?.closeAllConnections(); // bekleyen keep-alive bağlantıları kapanışı geciktirmesin
  remoteServer?.close();
  cleanupStt();
  // Stop the network senders before their source windows go away.
  liveStream.dispose();
  for (const sender of ndiSenders.values()) sender.stop();
  ndiSenders.clear();
  ndiHub.dispose();
  phoneHub.dispose();
  dshowHub.dispose();
  void atemService.dispose();
  void panelService.dispose();
  androidHub.dispose();
  for (const entry of projectorWindows.values()) {
    if (!entry.window.isDestroyed()) entry.window.close();
  }
  projectorWindows.clear();
});

// .gpres (ZIP) helpers

/** Sweeps leftover temp dirs from pre-Phase-6 versions (presenter-*). */
async function cleanupTempDir(): Promise<void> {
  try {
    const tmp = os.tmpdir();
    const entries = await fs.readdir(tmp);
    await Promise.all(
      entries
        .filter((e) => e.startsWith('presenter-'))
        .map((e) => fs.rm(path.join(tmp, e), { recursive: true, force: true }))
    );
  } catch {
    /* nothing to clean */
  }
}

// IPC: file operations

// Electron ≥ 43 breaking change: dialogs without defaultPath now always open
// in the Downloads folder and the OS no longer remembers the last-used
// directory. Track it here so the previous UX ("open where I last was") is
// preserved across all file dialogs.
let lastDialogDir = app.getPath('documents');
function rememberDir(fromPath: string | undefined | null): void {
  if (!fromPath) return;
  try {
    const dir = path.dirname(fromPath);
    if (dir && dir !== fromPath) lastDialogDir = dir;
  } catch {
    /* ignore */
  }
}

ipcMain.handle('check-media-resources', async (_, urls: unknown) => {
  if (!Array.isArray(urls) || urls.some(url => typeof url !== 'string')) throw new Error('Invalid resources');
  return checkMediaResources(urls, mediaLibrary.dir);
});
ipcMain.handle('cache-google-font', async (_, family: unknown) => {
  if (typeof family !== 'string') throw new Error('Invalid font');
  const bundled = await bundledFontCss(family.split(',')[0].replace(/['"]/g, '').trim());
  if (bundled) return bundled;
  return cacheGoogleFont(family, path.join(app.getPath('userData'), 'fonts'));
});

async function readProjectWithRecovery(filePath: string): Promise<{ content: string; mediaCount: number }> {
  try { return await heavyClient.readGpresFile(filePath, mediaLibrary.dir); }
  catch (error) {
    const parent = dialogParent();
    if (!parent) throw error;
    const backup = filePath + '.bak';
    try { await heavyClient.validateGpres(backup, mediaLibrary.dir); } catch { throw error; }
    const copy = systemMessageCopy(desktop.getLanguage());
    const choice = await showAppDialog(parent, {
      title: copy.recoverTitle,
      message: copy.recoverMessage,
      detail: `${path.basename(filePath)}\n${String(error)}`,
      choices: [{ value: 'cancel', label: copy.cancel }, { value: 'recover', label: copy.openBackup, tone: 'primary' }],
    });
    if (choice !== 'recover') throw error;
    return heavyClient.readGpresFile(backup, mediaLibrary.dir);
  }
}

ipcMain.handle('save-file', async (event, content: unknown) => {
  requireControl(event);
  if (typeof content !== 'string') throw new Error('Invalid presentation data');
  const { filePath, canceled } = await showSaveDialogOwned({
    defaultPath: lastDialogDir,
    filters: [{ name: 'Worship Presentation Assistant Files', extensions: ['gpres'] }],
  });
  if (canceled || !filePath) return null;
  const target = /\.gpres$/i.test(filePath) ? filePath : `${filePath}.gpres`; // Linux iletişim kutusu uzantı eklemez
  rememberDir(target);

  try {
    await writeAtomicGeneratedDocument(target, path.join(app.getPath('userData'), 'atomic-writes'), async partial => {
      await heavyClient.writeGpres(content, partial, mediaLibrary.dir);
    }, { validatePrevious: file => heavyClient.validateGpres(file, mediaLibrary.dir) });
  } catch (error) {
    const parent = dialogParent();
    if (!parent) throw error;
    const copy = systemMessageCopy(desktop.getLanguage());
    await showAppDialog(parent, {
      title: copy.saveErrorTitle,
      message: copy.saveErrorMessage,
      detail: String(error).replace('GPRES_MISSING_MEDIA', copy.missingMedia),
      choices: [{ value: 'ok', label: copy.ok, tone: 'primary' }],
    });
    return null;
  }
  desktop.saved(target);

  console.info(`[save-file] Saved verified project ${target}`);
  return target;
});

ipcMain.handle('open-file', async (event, requestId?: unknown, confirmation?: import('../shared/fileOpen').OpenFileConfirmation) => {
  requireControl(event);
  if (requestId !== undefined) {
    if (typeof requestId !== 'string') throw new Error('Invalid open request');
    const filePath = desktop.take(requestId);
    const { content } = await readProjectWithRecovery(filePath);
    return { path: filePath, content, token: desktop.prepare(filePath, requestId) };
  }
  const { filePaths, canceled } = await showOpenDialogOwned({
    defaultPath: lastDialogDir,
    filters: [{ name: 'Worship Presentation Assistant Files', extensions: ['gpres'] }],
    properties: ['openFile'],
  });
  if (canceled || !filePaths?.length) return null;

  const filePath = filePaths[0];
  rememberDir(filePath);
  if (confirmation !== undefined) {
    if (!confirmation || ['title','message','detail','cancelLabel','openLabel'].some(key => typeof confirmation[key as keyof typeof confirmation] !== 'string' || confirmation[key as keyof typeof confirmation].length > 4000)) throw new Error('Invalid project confirmation');
    const parent = dialogParent();
    if (!parent) return null;
    const choice = await showAppDialog(parent, {
      title: confirmation.title, message: confirmation.message,
      detail: `${path.basename(filePath)}\n\n${confirmation.detail}`,
      choices: [{ value: 'cancel', label: confirmation.cancelLabel }, { value: 'open', label: confirmation.openLabel, tone: 'primary' }],
    });
    if (choice !== 'open') return null;
  }
  const { content } = await readProjectWithRecovery(filePath);
  return { path: filePath, content, token: desktop.prepare(filePath) };
});

// IPC: themed application dialogs (file pickers remain OS-owned).
ipcMain.handle('show-confirm-dialog', async (event, options: { message: string; title?: string; detail?: string; confirmLabel?: string; cancelLabel?: string }) => {
  const parent = dialogParent();
  if (!parent || event.sender !== parent.webContents || event.senderFrame !== parent.webContents.mainFrame) return false;
  return (await showAppDialog(parent, {
    title: options.title ?? options.message,
    message: options.title ? options.message : '',
    detail: options.detail,
    choices: [{ value: 'cancel', label: options.cancelLabel ?? 'Cancel' }, { value: 'confirm', label: options.confirmLabel ?? 'Confirm', tone: 'primary' }],
  })) === 'confirm';
});
ipcMain.handle('show-alert-dialog', async (event, options: { message: string; title?: string; detail?: string; okLabel?: string }) => {
  const parent = dialogParent();
  if (!parent || event.sender !== parent.webContents || event.senderFrame !== parent.webContents.mainFrame) return;
  await showAppDialog(parent, {
    title: options.title ?? options.message,
    message: options.title ? options.message : '',
    detail: options.detail,
    tone: 'info',
    choices: [{ value: 'ok', label: options.okLabel ?? 'OK', tone: 'primary' }],
  });
});

// IPC: preset CRUD

function requirePresetControl(event: Electron.IpcMainInvokeEvent): void {
  // Practice has its own profile and IPC allowlist; only its main frame can access that library.
  if (restricted) {
    if (!isTourProfileSender(event.sender, event.senderFrame, win?.webContents ?? null)) throw new Error('Unauthorized practice sender');
  } else requireControl(event);
}
ipcMain.handle('list-preset-entries', (event, retentionMs?: number) => { requirePresetControl(event); return presetStore.catalog.list(retentionMs); });
ipcMain.handle('get-preset-entry', (event, name: string) => { requirePresetControl(event); return presetStore.catalog.get(name); });
ipcMain.handle('get-preset-preview', (event, name: string, version: string) => { requirePresetControl(event); return presetStore.catalog.preview(name, version); });
ipcMain.handle('save-preset-entry', async (event, preset: { name: string; presentation: unknown; retentionMs?: number }) => {
  requirePresetControl(event);
  const sessionId = practiceWorkspace.sessionId();
  if (restricted && !isLiveSavePresetName(preset.name)) await practiceWorkspace.prepareSave(sessionId, preset);
  const change = await presetStore.catalog.save(preset);
  if (restricted && !isLiveSavePresetName(preset.name) && change.upsert) {
    const record = { name: preset.name, presentation: preset.presentation, createdAt: change.upsert.createdAt };
    const workspace = await practiceWorkspace.saved(preset.presentation, sessionId, record);
    if (workspace) sendToControl('practice:workspace-changed', { sessionId, workspace });
  }
  return change;
});
ipcMain.handle('delete-preset-entry', (event, name: string, retention?: number) => { requirePresetControl(event); return presetStore.catalog.remove(name, retention); });
ipcMain.handle('rename-preset-entry', (event, oldName: string, name: string, retention?: number) => { requirePresetControl(event); return presetStore.catalog.rename(oldName, name, retention); });

ipcMain.handle('load-presets', (_, retentionMs?: number) => presetStore.readPresets(retentionMs));

ipcMain.handle('save-preset', async (_, preset: { name: string; presentation: unknown; retentionMs?: number }) => {
  const practiceSessionId = practiceWorkspace.sessionId();
  if (restricted && !isLiveSavePresetName(preset.name)) await practiceWorkspace.prepareSave(practiceSessionId, preset);
  const saved = await presetStore.savePreset(preset);
  if (restricted && !isLiveSavePresetName(preset.name)) {
    const record = saved.find(item => item.name === preset.name);
    const workspace = await practiceWorkspace.saved(preset.presentation, practiceSessionId, record);
    if (workspace) sendToControl('practice:workspace-changed', { sessionId: practiceSessionId, workspace });
  }

  return saved;
});

ipcMain.handle('delete-preset', async (_, name: string, retentionMs?: number) => {
  return presetStore.deletePreset(name, retentionMs);
});

ipcMain.handle('rename-preset', async (_, oldName: string, newName: string, retentionMs?: number) => {
  return presetStore.renamePreset(oldName, newName, retentionMs);
});

// IPC: displays and projector outputs

for (const action of ['read', 'start', 'observe', 'pause', 'resume'] as const) {
  ipcMain.handle('practice:workspace:' + action, async(event, ...args) => {
    if (!restricted || !isTourProfileSender(event.sender, event.senderFrame, win?.webContents ?? null)) throw new Error('Unauthorized practice workspace');
    if (action === 'read') {
      let value=await practiceWorkspace.read(args[0]);
      if(value.guide.step==='save' && value.active?.saveIntent) {
        // A failed write may leave the normal store's cache ahead of disk.
        // Recovery reads the one atomic record without store cache or GC.
        const record=await readPracticeSavedPreset(app.getPath('userData'),value.active.saveIntent.name);
        value=await practiceWorkspace.recoverSaved(record?[record]:[]) ?? value;
      }
      if(event.sender===win?.webContents)practiceWorkspaceReady=true;return value;
    }
    if (action === 'start') return practiceWorkspace.start(args[0], args[1], args[2]);
    if (action === 'resume') return practiceWorkspace.resume(args[0], args[1]);
    if (action === 'observe') return practiceWorkspace.observe(args[0], args[1]);
    return practiceWorkspace.pause(args[0], args[1] === true);
  });
}
ipcMain.handle('practice:guide', (event, ...args) => {
  if (!restricted || !isTourProfileSender(event.sender, event.senderFrame, win?.webContents ?? null)) throw new Error('Unauthorized guide');
  return practiceWorkspace.guide(args[0], args[1], args[2], args[3], args[4], args[5]);
});
ipcMain.handle('practice:info', () => ({ mode: launchMode }));
ipcMain.handle('practice:ready',event=>{
  if(!restricted || !isTourProfileSender(event.sender,event.senderFrame,win?.webContents??null))throw new Error('Unauthorized readiness');
  practiceRendererReady=true;
  if(practiceClosePending){practiceClosePending=false;setImmediate(()=>win?.webContents.send('practice:close-request'));}
});
ipcMain.handle('practice:close', async(event,id?:string)=>{
  if(!restricted || !isTourProfileSender(event.sender,event.senderFrame,win?.webContents??null))throw new Error('Unauthorized practice close');
  if(id)await practiceWorkspace.closeReady(id);
  else if(practiceWorkspaceReady)throw new Error('Save the current practice before closing');
  closingPractice=true;setImmediate(()=>{win?.destroy();app.quit();});return {ok:true};
});
ipcMain.handle('practice:progress', async event => {
  if (!isTourProfileSender(event.sender, event.senderFrame, win?.webContents ?? null)) throw new Error('Unauthorized sender');
  const result = await progressStore.read();
  if (!result.ok) return result;
  try {
    try { await fs.access(resetFile(practiceProfile)); throw new Error('Restart pending'); }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    const summary=await practiceWorkspace.summaryRun();const confirm=await progressStore.read();
    if(!confirm.ok || confirm.progress.revision!==result.progress.revision || result.progress.runId!==summary.runId)throw new Error('Progress changed');
    try { await fs.access(resetFile(practiceProfile)); throw new Error('Restart pending'); }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    return { ...result, guide:summary.guide };
  }
  catch { return { ok: false, error: 'unreadable' }; }
});
ipcMain.handle('practice:open', async event => {
  if (restricted || !isTourProfileSender(event.sender, event.senderFrame, win?.webContents ?? null)) throw new Error('Unauthorized sender');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.TEMP = systemTempRoot;
  env.TMP = systemTempRoot;
  env.TMPDIR = systemTempRoot;
  if (app.isPackaged) delete env.VITE_DEV_SERVER_URL;
  const args = app.isPackaged ? ['--wpa-practice'] : [app.getAppPath(), '--wpa-practice'];
  const child = spawn(process.execPath, args, { env, stdio: 'ignore', windowsHide: true });
  await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  return { ok: true };
});
ipcMain.handle('practice:set-status', (event, task, status) => {
  if (!restricted || !isTourProfileSender(event.sender, event.senderFrame, win?.webContents ?? null)) throw new Error('Unauthorized sender');
  return progressStore.setStatus(task, status);
});
ipcMain.handle('tour:profile', event => {
  if (restricted) return { profileKind: 'existing' };
  if (!isTourProfileSender(event.sender, event.senderFrame, win?.webContents ?? null)) throw new Error('Unauthorized tour profile request');
  return tourProfile;
});

ipcMain.handle('get-displays', () => getDisplayInfos());
ipcMain.handle('get-projector-outputs', () => getProjectorOutputStatus());

ipcMain.handle('toggle-projector', (_, initialData?: unknown, requestedDisplayId?: string) => {
  const display = getRawDisplay(requestedDisplayId);
  if (!display) return false;
  const displayId = String(display.id);
  const current = projectorWindows.get(displayId);
  if (current) {
    if (!current.window.isDestroyed()) current.window.close();
    return false;
  }
  const opened = createProjectorWindow(displayId, initialData);
  return opened;
});

ipcMain.handle('open-projector', (_, displayId: string, initialData?: unknown) => {
  if (isVirtualOutputId(displayId)) return createVirtualOutputWindow(displayId, initialData);
  const display = getRawDisplay(displayId);
  if (!display) return false;
  const normalizedId = String(display.id);
  if (projectorWindows.has(normalizedId)) return true;
  return createProjectorWindow(normalizedId, initialData);
});

ipcMain.handle('close-projector', (_, displayId: string) => {
  const entry = projectorWindows.get(String(displayId));
  if (!entry) return false;
  if (!entry.window.isDestroyed()) entry.window.close();
  return true;
});

ipcMain.handle('update-projector', (_, data: unknown) => {
  if (!data || typeof data !== 'object') return false;
  const payload = data as ProjectorFrame;
  const outputs =
    payload.outputs && typeof payload.outputs === 'object' ? (payload.outputs as Record<string, Record<string, unknown> | undefined>) : null;

  for (const entry of projectorWindows.values()) {
    if (entry.window.isDestroyed()) continue;

    const output = outputs?.[entry.displayId];
    const { outputs: _outputs, ...base } = payload;
    const frame = {
      ...base,
      ...(output && typeof output === 'object'
        ? {
            liveIndex: output.slideIndex,
            liveSlideId: output.slideId,
            isBlackout: !!output.isBlackout,
            outputMode: output.mode,
            outputDisplayId: entry.displayId,
          }
        : { outputDisplayId: entry.displayId }),
    };

    entry.lastFrame = mergeProjectorSnapshot(entry.lastFrame, frame);
    if (!entry.ready) {
      // Replay a complete, current snapshot, including patches received while loading.
      entry.pendingPayload = entry.lastFrame ?? frame;
      continue;
    }
    entry.window.webContents.send('projector-update', { ...frame, receiverToken: entry.receiverToken });
  }
  updateProgramLocalAudio(); // a screen switched to/from stage mode
  return projectorWindows.size > 0;
});

// Kept for the existing single-output toolbar/status flow. It reflects the
// default secondary display, with a safe fallback to any open output.
ipcMain.handle('get-projector-status', () => {
  const defaultId = getDefaultDisplayId();
  return defaultId ? projectorWindows.has(defaultId) : physicalOutputCount() > 0;
});
ipcMain.handle('output:ndi-status', event => { requireControl(event); return ndiStatus; });
ipcMain.handle('cleanup-temp-dir', async () => {
  await cleanupTempDir();
  return true;
});

// IPC: remote control

// Reading the URL never starts the server ('' while it is off); opening Phone Control does.
ipcMain.handle('get-remote-url', () => currentRemoteUrl());
ipcMain.handle('remote:start', async (event) => {
  requireControl(event);
  await ensureRemoteServer();
  return currentRemoteUrl();
});
ipcMain.handle('remote:reset-pairing', async (event) => {
  requireControl(event);
  if (!(await ensureRemoteServer())) return '';
  return resetRemotePairing();
});
ipcMain.handle('remote:get-settings', () => ({ autoStart: readRemoteSettings(remoteSettingsFile()).autoStart }));
ipcMain.handle('remote:set-auto-start', (event, enabled: unknown) => {
  requireControl(event);
  if (typeof enabled !== 'boolean') throw new Error('Invalid setting');
  return { autoStart: writeRemoteSettings(remoteSettingsFile(), { autoStart: enabled }).autoStart };
});

// IPC: AI connection (MCP)

// Separate from the phone server: this one is only reachable from this computer.
const mcpService = new McpService({
  settingsFile: path.join(app.getPath('userData'), 'mcp-settings.json'),
  port: MCP_PORT,
  version: app.getVersion(),
  sendToControl: (request) => {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return false;
    sendToControl('mcp:request', request);
    return true;
  },
  isLive: () => projectorWindows.size > 0 || isShareActive() || isScreenShareActive(),
  onStatus: (status) => sendToControl('mcp:status', status),
});
ipcMain.handle('mcp:get-status', (event) => {
  requireControl(event);
  return mcpService.status();
});
ipcMain.handle('mcp:set-enabled', (event, enabled: unknown) => {
  requireControl(event);
  if (typeof enabled !== 'boolean') throw new Error('Invalid setting');
  return mcpService.setEnabled(enabled);
});
ipcMain.handle('mcp:respond', (event, id: unknown, result: unknown) => {
  requireControl(event);
  mcpService.respond(id, result);
});
const mcpClients = new ClientSetup({
  platform: process.platform,
  env: process.env,
  home: app.getPath('home'),
  url: mcpService.status().url,
  version: app.getVersion(),
  bridgeDir: path.join(app.getPath('userData'), 'mcp-bridge'),
  scripts: { powershell: mcpBridgePowershell, perl: mcpBridgePerl },
});
function requireMcpClient(id: unknown): McpClientId {
  const known = MCP_CLIENT_IDS.find((value) => value === id);
  if (!known) throw new Error('Unknown AI app');
  return known;
}
ipcMain.handle('mcp:list-clients', (event) => {
  requireControl(event);
  return mcpClients.list();
});
ipcMain.handle('mcp:connect-client', async (event, id: unknown): Promise<McpClientResult> => {
  requireControl(event);
  const client = requireMcpClient(id);
  // One click does everything: a connection is no use while the server is off.
  if (!(await mcpService.setEnabled(true)).running) return { ok: false, error: 'server-off' };
  return mcpClients.connect(client);
});
ipcMain.handle('mcp:disconnect-client', (event, id: unknown) => {
  requireControl(event);
  return mcpClients.disconnect(requireMcpClient(id));
});
ipcMain.handle('mcp:open-client', (event, id: unknown, what: unknown) => {
  requireControl(event);
  if (what !== 'sign-in' && what !== 'start') throw new Error('Unknown action');
  return mcpClients.open(requireMcpClient(id), what);
});

ipcMain.handle('public-tunnel:start', async () => {
  const port = await ensureRemoteServer();
  if (!port) return { active: false, url: '', state: 'error', error: 'server-not-ready' };
  return startPublicTunnel(port);
});
ipcMain.handle('public-tunnel:stop', () => stopPublicTunnel());
ipcMain.handle('public-tunnel:status', () => getPublicTunnelStatus());
ipcMain.handle('get-remote-debug', (): RemoteDebugResponse => ({ remoteServerUrl: currentRemoteUrl(), debug: remoteDebugInfo }));

// ─── Bağlantı tanılaması ────────────────────────────────────────────────────

interface DiagnosticCheck {
  label: string;
  pass: boolean;
  detail: string;
  /** Arayüz kırmızı/sarı/gri ayrımı için; eski arayüz yok sayabilir. */
  severity: 'info' | 'warning' | 'error';
  hint?: string;
}
interface ProbeResult { ok: boolean; ms: number; status?: number; error?: string }

/** Tek bir HTTP isteği; `json` verilirse gövdenin geçerli JSON olması da gerekir. */
function httpProbe(host: string, port: number, urlPath: string, json = false, timeoutMs = 3000): Promise<ProbeResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    const finish = (result: Omit<ProbeResult, 'ms'>) => {
      if (settled) return;
      settled = true;
      resolve({ ...result, ms: Date.now() - started });
    };
    const req = http.get({ host, port, path: urlPath, timeout: timeoutMs, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { if (json && body.length < 65536) body += chunk; });
      res.on('error', (error: NodeJS.ErrnoException) => finish({ ok: false, error: error.code ?? error.message }));
      res.on('end', () => {
        if (res.statusCode !== 200) return finish({ ok: false, status: res.statusCode, error: `http-${res.statusCode}` });
        if (json) {
          try { JSON.parse(body); } catch { return finish({ ok: false, status: 200, error: 'invalid-json' }); }
        }
        finish({ ok: true, status: 200 });
      });
    });
    req.on('timeout', () => { req.destroy(); finish({ ok: false, error: 'timeout' }); });
    req.on('error', (error: NodeJS.ErrnoException) => finish({ ok: false, error: error.code ?? error.message }));
  });
}

/** WebSocket el sıkışması + sunucudan ilk mesaj. /diag yolu istemci listesine girmez. */
function wsProbe(host: string, port: number, query = '', timeoutMs = 3000): Promise<ProbeResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const socket = new WsSocket(`ws://${host}:${port}/diag${query}`, { handshakeTimeout: timeoutMs });
    const finish = (result: Omit<ProbeResult, 'ms'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.terminate(); } catch { /* already closed */ }
      resolve({ ...result, ms: Date.now() - started });
    };
    timer = setTimeout(() => finish({ ok: false, error: 'timeout' }), timeoutMs);
    socket.on('message', () => finish({ ok: true }));
    socket.on('error', (error: NodeJS.ErrnoException) => finish({ ok: false, error: error.code ?? error.message }));
    socket.on('close', () => finish({ ok: false, error: 'closed' }));
  });
}

ipcMain.handle('get-remote-diagnostics', async () => {
  const port = await ensureRemoteServer();
  const listening = port > 0;
  const netInfo = scanNetwork(true);
  const ip = netInfo.ip;
  const selected = netInfo.candidates.find((c) => c.address === ip);
  const viable = netInfo.candidates.filter((c) => !c.internal && !c.virtual && c.score > -50);

  let loopback: ProbeResult | null = null;
  let lan: ProbeResult | null = null;
  let page: ProbeResult | null = null;
  let socket: ProbeResult | null = null;
  let firewall: FirewallDiagnostic | undefined;
  const authQuery = remoteToken ? `?token=${encodeURIComponent(remoteToken)}` : '';
  if (listening) {
    // Dört yol paralel: yerel döngü, LAN IP üzerinden HTTP, uzak sayfa, WebSocket; güvenlik duvarı sorgusu da aynı anda.
    [loopback, lan, page, socket, firewall] = await Promise.all([
      httpProbe('127.0.0.1', port, `/api/status${authQuery}`, true),
      httpProbe(ip, port, `/api/status${authQuery}`, true),
      httpProbe(ip, port, `/remote${authQuery}`),
      wsProbe(ip, port, authQuery),
      inspectRemoteFirewall(ip, port).catch(() => undefined),
    ]);
  }

  const checks: DiagnosticCheck[] = [];
  const add = (label: string, pass: boolean, detail: string, severity?: DiagnosticCheck['severity'], hint?: string) => {
    const level = severity ?? (pass ? 'info' : 'error');
    checks.push({
      label,
      // Eski arayüz yalnızca label/pass/detail okur: uyarı düzeyi kırmızı hata gibi görünmesin diye pass true yapılır.
      pass: pass || level === 'warning',
      // Öneri eski arayüzde de görünsün diye detail'e eklenir. Arayüz `hint` alanını okumaya başlayınca bu birleştirme kaldırılmalı.
      detail: hint ? `${detail} — ${hint}` : detail,
      severity: level,
      ...(hint ? { hint } : {}),
    });
  };

  add(
    'serverListening',
    listening,
    listening ? `Listening on port ${port}` : `Server could not start${remoteServerError ? ` (${remoteServerError})` : ''} — try restarting the app`
  );

  const hasGoodInterface = netInfo.candidates.some((c) => c.score > -50);
  add(
    'networkInterface',
    hasGoodInterface,
    hasGoodInterface
      ? `Active interface: ${selected?.name ?? '?'} (${ip})`
      : 'No suitable network interface found — check your Wi-Fi or Ethernet connection',
    undefined,
    hasGoodInterface ? undefined : 'Connect this computer to the same Wi-Fi or router as the phone.'
  );

  const isPrivateIP = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(ip);
  add(
    'privateSubnet',
    isPrivateIP,
    isPrivateIP
      ? `IP is on a local network (${ip}${selected?.cidr ? `, ${selected.cidr}` : ''})`
      : `IP (${ip}) does not appear to be on a local network — phone must be on the same network`,
    undefined,
    isLinkLocalIPv4(ip) ? 'A 169.254.x.x address means this computer received no address from the router (DHCP failure).' : undefined
  );

  if (netInfo.candidates.some((c) => c.virtual && !c.internal)) {
    add(
      'virtualAdapter',
      !selected?.virtual,
      selected?.virtual
        ? `Only a virtual/VPN adapter is available (${selected.name}) — the phone cannot reach it`
        : 'VPN or virtual adapters detected; they are ignored when choosing the address',
      selected?.virtual ? 'error' : 'info',
      selected?.virtual ? 'Disconnect the VPN or connect to Wi-Fi/Ethernet.' : undefined
    );
  }

  if (viable.length > 1) {
    add(
      'multipleNetworks',
      false,
      `${viable.length} usable networks found (${viable.map((c) => `${c.name} ${c.address}`).join(', ')}); the phone must be on the one using ${ip}`,
      'warning',
      'If the phone cannot connect, check which network it is on, or disable the unused adapter.'
    );
  }

  if (listening && loopback && lan && page && socket) {
    add(
      'loopbackConnect',
      loopback.ok,
      loopback.ok ? `Server answers locally (${loopback.ms} ms)` : `Server does not answer on 127.0.0.1 (${loopback.error ?? 'unknown'})`
    );

    const lanDetail = lan.ok
      ? `App can reach itself over the network address (${lan.ms} ms)`
      : lan.error === 'timeout'
        ? 'Self-connect timed out — firewall or antivirus may be blocking'
        : lan.error === 'ECONNREFUSED'
          ? 'Connection refused — firewall may be blocking the port'
          : `Self-test failed (${lan.error || 'unknown error'}) — check your firewall`;
    add(
      'selfConnect',
      lan.ok,
      lanDetail,
      undefined,
      !lan.ok && loopback.ok ? 'Works locally but not on the network address: a firewall, antivirus or security suite is likely filtering it.' : undefined
    );

    add(
      'remotePage',
      page.ok,
      page.ok ? 'Remote control page is served' : `Remote control page failed (${page.error ?? 'unknown'})`
    );

    add(
      'webSocket',
      socket.ok,
      socket.ok ? `Live connection works (${socket.ms} ms)` : `WebSocket failed (${socket.error ?? 'unknown'})`,
      undefined,
      !socket.ok && page.ok ? 'The page loads but live connections are blocked — usually a security suite or proxy filtering WebSocket traffic.' : undefined
    );
  }

  // What the phone itself did: did its request arrive, with a key, and did its page run?
  for (const finding of diagnosePhoneAccess(remoteAccess.entries())) {
    add(finding.label, finding.pass, finding.detail, finding.severity, finding.hint);
  }

  // Yerel testler geçse bile telefon bağlanamayabilir: bilgi amaçlı, ok'u etkilemez.
  add(
    'phoneConnections',
    true,
    wsClients.size > 0
      ? `${wsClients.size} phone(s) connected now`
      : clientsEverConnected > 0
        ? `No phone is connected now (last connection ${Math.round((Date.now() - lastClientConnectedAt) / 1000)} s ago)`
        : 'No phone has connected yet',
    'info',
    wsClients.size === 0 && clientsEverConnected === 0
      ? 'If every check above passes but the phone cannot open the page: it must be on the same Wi-Fi, and the router must not isolate clients ("AP/client isolation", guest networks).'
      : undefined
  );

  const tunnel = getPublicTunnelStatus();
  add('publicTunnel', true, `Public tunnel: ${tunnel.state}${tunnel.error ? ` (${tunnel.error})` : ''}`, 'info');

  // A local self-test cannot establish whether inbound LAN traffic is allowed.
  const firewallWarning = !!(
    listening &&
    (!lan?.ok || firewall?.status === 'blocked' || firewall?.status === 'missingPermission')
  );

  return {
    ok: !!(listening && lan?.ok && socket?.ok && hasGoodInterface && isPrivateIP && !firewallWarning),
    serverRunning: listening,
    serverUrl: currentRemoteUrl() || null,
    port: listening ? port : null,
    selectedAddress: ip,
    interfaces: netInfo.candidates.slice(0, 6).map((c) => ({ name: c.name, address: c.address, score: c.score, cidr: c.cidr, virtual: c.virtual })),
    selfConnectTest: { tried: listening, success: !!lan?.ok, ...(lan && !lan.ok && lan.error ? { error: lan.error } : {}) },
    loopbackTest: loopback ? { success: loopback.ok, ms: loopback.ms } : null,
    webSocketTest: socket ? { success: socket.ok, ms: socket.ms, ...(socket.error ? { error: socket.error } : {}) } : null,
    clientCount: wsClients.size,
    firewallWarning,
    ...(firewall ? { firewall } : {}),
    checks,
  };
});

// ─── Phone captions/translation share IPC ──────────────────────────────────
ipcMain.handle('share:start', async (_, _subdomain?: string) => {
  try {
    const port = await ensureRemoteServer();
    if (!port) return { ok: false, error: 'server-not-ready' };
    const result = startShare(getLocalIPv4(), port);
    if (!result) return { ok: false, error: 'already-active' };
    startNetworkWatch();
    if (process.platform === 'darwin') {
      return { ok: true, url: result.url, localOnly: true };
    }
    const tunnel = await startPublicTunnel(port);
    if (!tunnel.active || !tunnel.url) {
      stopShare();
      return { ok: false, error: tunnel.error ?? 'cloudflare-tunnel-start-failed' };
    }
    const token = new URL(result.url).searchParams.get('token');
    return { ok: true, url: `${tunnel.url}/share?token=${encodeURIComponent(token ?? '')}`, localOnly: false };
  } catch (error) {
    stopShare();
    console.error('[share:start] failed:', error);
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
});

ipcMain.handle('share:stop', async () => {
  stopShare();
  if (process.platform !== 'darwin') await stopPublicTunnel();
  return { ok: true };
});

// Slide pictures arrive as media refs: resolve each to a local file and swap in a token-protected
// /share/img/ path. Kept in order so a slow lookup never publishes an older snapshot last.
let sharePublishChain: Promise<void> = Promise.resolve();
async function withShareImageUrls(snapshot: ShareSnapshot): Promise<ShareSnapshot> {
  if (!Array.isArray(snapshot?.slideImages) || !snapshot.slideImages.length) return { ...snapshot, slideImages: [] };
  const url = async (ref: unknown) => {
    const file = typeof ref === 'string' ? await resolveSourcePath(ref, mediaLibrary.dir) : null;
    return file ? registerShareImage(file) : null;
  };
  const slideImages = [];
  for (const image of snapshot.slideImages.slice(0, 4)) {
    const original = await url(image?.original);
    if (!original) continue;
    const translations: Record<string, string> = {};
    for (const [lang, ref] of Object.entries(image.translations ?? {})) {
      const translated = isImageTranslateLang(lang) ? await url(ref) : null;
      if (translated) translations[lang] = translated;
    }
    // A picture with no translated copy (no readable text) is never shown on phones.
    if (Object.keys(translations).length) slideImages.push({ original, translations });
  }
  return { ...snapshot, slideImages };
}
ipcMain.on('share:publish', (_event, snapshot: ShareSnapshot) => {
  sharePublishChain = sharePublishChain.then(async () => publishShare(await withShareImageUrls(snapshot))).catch(() => undefined);
});

ipcMain.handle('share:get-status', () => {
  const status = getShareStatus();
  if (process.platform === 'darwin') return status;
  const tunnel = getPublicTunnelStatus();
  if (!status.active || !tunnel.active || !tunnel.url) return status;
  const token = new URL(status.url).searchParams.get('token');
  return { ...status, url: `${tunnel.url}/share?token=${encodeURIComponent(token ?? '')}` };
});

// ─── Live-screen phone broadcast IPC ────────────────────────────────────────
ipcMain.handle('screen-share:start', async () => {
  const port = await ensureRemoteServer();
  if (!port) return { ok: false, error: 'server-not-ready' };
  const result = startScreenShare(getLocalIPv4(), port);
  if (!result) return { ok: false, error: 'already-active' };
  startNetworkWatch();
  return { ok: true, url: result.url };
});

ipcMain.handle('screen-share:stop', () => {
  stopScreenShare();
  return { ok: true };
});

ipcMain.on('screen-share:frame', (_event, frame: string) => {
  if (typeof frame !== 'string' || !frame) return;
  publishScreenFrame(frame);
});

ipcMain.handle('screen-share:get-status', (): ScreenShareStatus => getScreenShareStatus());

ipcMain.handle('quit-app', () => {
  app.quit();
  return true;
});

ipcMain.handle('preview:demand', event => {
  requireControl(event);
  return { revision: previewDemandRevision, clients: wsClients.size };
});
ipcMain.handle('preview:configure', (event, deck: PreviewDeck) => {
  requireControl(event);
  const previous = allSlidePreviews;
  const next = previewAssets.configure(deck);
  allSlidePreviews = next;
  if (previous.length !== next.length) broadcast({ type: 'allPreviews', data: next }, 'bulk');
  else {
    const updates = next.flatMap((url, i) => previous[i] === url ? [] : [{ i, url }]);
    if (updates.length) broadcast({ type: 'previewsDelta', data: updates }, 'bulk');
  }
  refreshRemotePreview();
  return true;
});
ipcMain.handle('preview:publish', (event, value: PreviewAssetResult) => {
  requireControl(event); return previewAssets.publish(value);
});
ipcMain.handle('preview:diagnostics', event => { requireControl(event); return previewAssets.snapshot(); });

ipcMain.handle('update-all-slide-previews', (_, previews: unknown) => {
  // Küçük resmi henüz üretilmemiş slaytlar için renderer null gönderir; bu girdiler geçerlidir.
  // (Telefona JSON'da null olarak gider, uygulamanın önceki davranışıyla aynı.)
  if (!Array.isArray(previews) || previews.length > MAX_SLIDE_PREVIEWS || !previews.every((p) => p == null || typeof p === 'string')) return false;
  allSlidePreviews = previews as string[];
  broadcast({ type: 'allPreviews', data: allSlidePreviews }, 'bulk');
  return true;
});

// Phase 3: renderer sends only the thumbnails that actually changed as
// {index, url} pairs. Main patches its snapshot array in place and forwards
// the tiny delta, so a single-slide edit no longer rebroadcasts the whole
// list (~23 KB instead of ~117 MB at 5000 slides).
ipcMain.handle('update-slide-previews-delta', (_, updates: { i: number; url: string }[]) => {
  if (!Array.isArray(updates) || updates.length === 0) return false;
  const applied = applyPreviewUpdates(allSlidePreviews, updates);
  if (applied.length > 0) broadcast({ type: 'previewsDelta', data: applied }, 'bulk');
  return true;
});

/**
 * Thumbnail generation via UtilityProcess (Phase 7).
 * Renderer sends slide data → heavy worker renders via @napi-rs/canvas →
 * returns base64 WebP data URI. Offloads CPU-intensive canvas work from
 * the renderer main thread.
 */
ipcMain.handle('generate-thumbnail', async (_event, slide: ThumbSlideData) => {
  try {
    return await heavyClient.generateThumbnail(slide);
  } catch (err) {
    console.error('[main] generate-thumbnail failed:', err);
    return null;
  }
});

/**
 * Renderer hook on slide change / blackout / etc: broadcasts status to
 * phones, then schedules a throttled preview capture after the transition.
 */
ipcMain.handle('update-remote-status', (_, input: unknown) => {
  if (!input || typeof input !== 'object') return false;
  const status = input as Record<string, unknown>;
  const num = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
  const previews = Array.isArray(status.slidePreviews) && status.slidePreviews.length <= MAX_SLIDE_PREVIEWS
    ? (status.slidePreviews as SlideMeta[])
    : null;

  remoteStatus = {
    slideCount: num(status.slideCount, remoteStatus.slideCount),
    currentIndex: num(status.currentIndex, remoteStatus.currentIndex),
    isBlackout: !!status.isBlackout,
    isProjectorOpen: !!status.isProjectorOpen,
    slideTransition: typeof status.slideTransition === 'string' ? status.slideTransition.slice(0, 32) : remoteStatus.slideTransition,
    transitionDurationMs: num(status.transitionDurationMs, remoteStatus.transitionDurationMs),
    // partsMode fields — null when live slide is not a partsMode slide
    activePart: typeof status.activePart === 'number' ? status.activePart : null,
    partsCount: typeof status.partsCount === 'number' ? status.partsCount : null,
    slideMeta: previews ?? remoteStatus.slideMeta,
  };

  // slideMeta rides its own message (broadcast only when it changes), so it is
  // stripped from the per-navigation status payload to keep traffic minimal.
  broadcast({ type: 'status', data: publicStatus() });

  // Per-slide metadata (partsMode flags + part texts) changes only when the
  // deck changes; it arrives only in those calls, so skip serialization otherwise.
  if (previews) {
    const json = JSON.stringify(previews);
    if (json !== lastSlideMetaJson) {
      lastSlideMetaJson = json;
      broadcast({ type: 'slideMeta', data: previews });
    }
  }

  const duration = Math.max(0, remoteStatus.transitionDurationMs || 0);
  const transitionDelay = remoteStatus.slideTransition !== 'none' && duration > 0 ? Math.max(300, duration + 120) : 300;

  // Renderer thumbnails (send-slide-preview) are the accurate preview source;
  // the window capture is only a fallback until the first renderer preview arrives,
  // so it can never race and overwrite a fresh part preview with a stale or black frame.
  if (!rendererPreviewSeen) scheduleSlideCapture(transitionDelay);
  refreshRemotePreview();
  return true;
});

/**
 * Optional: renderer captures its own canvas as base64 and sends it here.
 * More accurate and cheaper than capturePage(). Renderer usage:
 *   await window.electronAPI.sendSlidePreview(canvas.toDataURL('image/jpeg', 0.8));
 */
ipcMain.handle('send-slide-preview', (_, dataUrl: unknown) => {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/') || dataUrl.length > MAX_PREVIEW_CHARS) return false;
  lastPreviewDataUrl = dataUrl;
  rendererPreviewSeen = true;
  broadcast({ type: 'preview', data: dataUrl }, 'preview');
  return true;
});

/**
 * Broadcast a short transient notice to connected phones (e.g. the result of a
 * quick-verse command). Text is capped so a malformed renderer call cannot be
 * used to push an oversized frame to every client.
 */
// Plain-text copy (e.g. ChordPro export). The session denies the web clipboard
// permission, so the renderer writes through the main process instead.
const MAX_CLIPBOARD_TEXT = 1024 * 1024;
ipcMain.handle('write-clipboard-text', (event, text: unknown) => {
  if (!win || win.isDestroyed() || event.sender !== win.webContents) return false;
  if (typeof text !== 'string' || !text || text.length > MAX_CLIPBOARD_TEXT) return false;
  clipboard.writeText(text);
  return true;
});

ipcMain.handle('send-remote-notice', (_, notice: { text?: string; tone?: 'ok' | 'error' | 'progress' }) => {
  const text = typeof notice?.text === 'string' ? notice.text.slice(0, 160) : '';
  if (!text) return false;
  const tone = notice?.tone === 'error' ? 'error' : notice?.tone === 'progress' ? 'progress' : 'ok';
  broadcast({ type: 'notice', data: { text, tone } });
  return true;
});

// Phone quick search: results computed in the control window, broadcast to
// phones. Each phone keeps only the reply to its own requestId.
const REMOTE_SEARCH_KINDS = new Set(['scripture', 'hymn', 'media', 'setLink']);
const clip = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : undefined);
ipcMain.handle('send-remote-search-results', (_, payload: { requestId?: unknown; query?: unknown; results?: unknown; noBible?: unknown }) => {
  const requestId = clip(payload?.requestId, 64);
  if (!requestId) return false;
  const results = (Array.isArray(payload?.results) ? payload.results : [])
    .slice(0, 12)
    .filter((item: unknown): item is Record<string, unknown> & { id: string } => !!item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string' && REMOTE_SEARCH_KINDS.has(String((item as { kind?: unknown }).kind)))
    .map((item) => ({
      id: item.id.slice(0, 200),
      kind: item.kind,
      title: clip(item.title, 200) ?? '',
      subtitle: clip(item.subtitle, 240),
      mediaType: item.mediaType === 'video' || item.mediaType === 'image' ? item.mediaType : undefined,
      hasChords: item.hasChords === true || undefined,
      songCount: Number.isInteger(item.songCount) ? Math.min(item.songCount as number, 500) : undefined,
      error: item.error === 'set-id-only' ? item.error : undefined,
    }));
  broadcast({
    type: 'searchResults',
    data: { requestId, query: clip(payload?.query, 2000) ?? '', results, noBible: payload?.noBible === true },
  });
  return true;
});

// IPC: media / import

const MAX_BIBLE_XML_BYTES = 64 * 1024 * 1024;

ipcMain.handle('import-bible-xml', async (_, filePath?: string) => {
  if (restricted) {
    if (filePath && path.resolve(filePath) !== path.join(app.getPath('userData'), 'practice-assets', 'practice-bible.xml')) throw new Error('Only the practice sample is available');
    return practiceWorkspace.sampleBible(!filePath);
  }
  // Kayıtlı yol renderer'dan gelir: yalnızca makul boyutta bir .xml dosyası okunur, rastgele dosya okunamaz.
  let selected = typeof filePath === 'string' && filePath.length < 4096 && /\.xml$/i.test(filePath) ? path.resolve(filePath) : undefined;
  if (selected) {
    try {
      const stat = await fs.stat(selected);
      if (!stat.isFile() || stat.size > MAX_BIBLE_XML_BYTES) selected = undefined;
    } catch {
      selected = undefined;
    }
  }
  if (!selected) {
    const { filePaths } = await showOpenDialogOwned({
      defaultPath: lastDialogDir,
      filters: [{ name: 'Zefania XML Bible', extensions: ['xml'] }],
      properties: ['openFile'],
    });
    selected = filePaths?.[0];
  }
  if (!selected) return null;
  rememberDir(selected);
  return { content: await fs.readFile(selected, 'utf-8'), path: selected };
});

// IPC: downloaded (API) Bibles — persisted as JSON under userData so they
// survive app restarts exactly like locally imported XML files do.

function getBiblesDir(): string {
  return path.join(app.getPath('userData'), 'bibles');
}

ipcMain.handle('save-bible-data', async (_, id: unknown, data: unknown) => {
  try {
    const dir = getBiblesDir();
    await fs.mkdir(dir, { recursive: true });
    const safeName =
      String(id)
        .replace(/[^a-zA-Z0-9_.-]/g, '_')
        .replace(/\.\./g, '_') || 'bible';
    const filePath = path.join(dir, `${safeName}.json`);
    await writeFileAtomic(filePath, JSON.stringify(data));
    return filePath;
  } catch (error) {
    console.error('[save-bible-data] failed:', error);
    return null;
  }
});

ipcMain.handle('read-bible-data', async (_, filePath: string) => {
  try {
    const resolved = path.resolve(filePath);
    const root = path.resolve(getBiblesDir()) + path.sep;
    if (!resolved.startsWith(root)) {
      console.warn('[read-bible-data] Forbidden path:', resolved);
      return null;
    }
    return { content: await fs.readFile(resolved, 'utf-8') };
  } catch (error) {
    console.error('[read-bible-data] failed:', error);
    return null;
  }
});

ipcMain.handle('delete-bible-data', async (_, filePath: string) => {
  try {
    const resolved = path.resolve(filePath);
    const root = path.resolve(getBiblesDir()) + path.sep;
    if (!resolved.startsWith(root)) return null;
    await fs.unlink(resolved);
    return true;
  } catch {
    return null;
  }
});

ipcMain.handle('select-media-file', async (_, type: 'image' | 'video') => {
  if (restricted) return type === 'image' ? practiceWorkspace.sampleMedia() : null;
  const filters =
    type === 'image'
      ? [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp'] }]
      : [{ name: 'Videos', extensions: ['mp4', 'webm', 'ogg', 'mov'] }];
  const { filePaths } = await showOpenDialogOwned({ defaultPath: lastDialogDir, filters, properties: ['openFile'] });
  rememberDir(filePaths?.[0]);
  return filePaths?.[0] ?? null;
});

// Multi-select picker for the media library (images or videos). The extension
// lists mirror the renderer's IMAGE_EXTS / VIDEO_EXTS in MediaLoopTab.tsx.
ipcMain.handle('select-media-files', async (_, type: 'image' | 'video') => {
  if (restricted) return type === 'image' ? [await practiceWorkspace.sampleMedia()] : null;
  const filters =
    type === 'image'
      ? [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'svg'] }]
      : [{ name: 'Videos', extensions: ['mp4', 'webm', 'mov', 'mkv', 'm4v', 'avi', 'ogg'] }];
  const { filePaths } = await showOpenDialogOwned({
    defaultPath: lastDialogDir,
    filters,
    properties: ['openFile', 'multiSelections'],
  });
  if (filePaths?.length) rememberDir(filePaths[0]);
  return filePaths?.length ? filePaths : null;
});

ipcMain.handle('select-media-files-all', async () => {
  if (restricted) return [await practiceWorkspace.sampleMedia()];
  const filters = [
    { name: 'Media', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'mp4', 'webm', 'mov', 'mkv', 'avi'] },
  ];
  const { filePaths } = await showOpenDialogOwned({
    defaultPath: lastDialogDir,
    filters,
    properties: ['openFile', 'multiSelections'],
  });
  if (filePaths?.length) rememberDir(filePaths[0]);
  return filePaths?.length ? filePaths : null;
});

ipcMain.handle('select-media-folder', async () => {
  const result = await showOpenDialogOwned({
    defaultPath: lastDialogDir,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  lastDialogDir = result.filePaths[0]; // the selection IS a directory
  return result.filePaths[0];
});

function isMusicControl(event: Electron.IpcMainInvokeEvent): boolean {
  return !restricted && !!win && !win.isDestroyed() && event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame;
}
ipcMain.handle('soniox:open-website', async event => {
  if (!isMusicControl(event)) return { ok: false };
  await shell.openExternal('https://soniox.com/');
  return { ok: true };
});
ipcMain.handle('app:open-legal', async (event, what: unknown) => {
  if (!isMusicControl(event)) return { ok: false };
  if (what === 'ffmpeg-source') { await shell.openExternal('https://ffmpeg.org/download.html'); return { ok: true }; }
  if (what !== 'notices') return { ok: false };
  const file = app.isPackaged
    ? path.join(process.resourcesPath, 'licenses', 'THIRD_PARTY_NOTICES.txt')
    : path.join(app.getAppPath(), 'build', 'third-party', 'THIRD_PARTY_NOTICES.txt');
  // openPath resolves to an error message, empty on success (a missing file in a dev checkout before `npm run notices`).
  return { ok: (await shell.openPath(file)) === '' };
});
ipcMain.handle('youtube-music:search', (event, query: unknown, cursor?: unknown) => isMusicControl(event)
  ? serviceRequest('music', async () => (await youtubeMusicService.get()).search(query, cursor)) : { ok: false, error: 'unavailable' });
ipcMain.handle('youtube-music:play', (event, id: unknown) => isMusicControl(event)
  ? serviceRequest('music', async () => (await youtubeMusicService.get()).play(id)) : { ok: false, error: 'unavailable' });
ipcMain.handle('youtube-music:prepare', async (event, id: unknown) => isMusicControl(event)
  ? (await youtubeMusicService.get()).prepare(id) : { ok: false });
ipcMain.handle('youtube-music:offline-status', async (event, id: unknown) => isMusicControl(event)
  ? (await youtubeMusicService.get()).offlineStatus(id) : { state: 'error', error: 'unavailable' });
ipcMain.handle('youtube-music:download', async (event, id: unknown) => {
  if (!isMusicControl(event)) return { state: 'error', error: 'unavailable' };
  const task = 'music-' + randomUUID(); desktop.progress(task, 2); let successful = false;
  try { const result = await (await youtubeMusicService.get()).download(id); successful = result.state === 'ready'; desktop.service('music', successful, !net.isOnline()); return result; }
  finally { desktop.progress(task, null, successful); }
});
ipcMain.handle('youtube-music:cancel-download', (event, id: unknown) => {
  if (isMusicControl(event)) youtubeMusicService.peek()?.cancelDownload(id);
});
ipcMain.handle('youtube-music:stop', (event, streamId?: unknown) => {
  if (isMusicControl(event) && (streamId === undefined || typeof streamId === 'string'))
    { const service = youtubeMusicService.peek(); if (service) service.stop(streamId); else youtubeMusicService.dispose(); }
});

ipcMain.handle('select-audio-folder', async () => {
  const result = await showOpenDialogOwned({
    defaultPath: lastDialogDir,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  lastDialogDir = result.filePaths[0];
  return result.filePaths[0];
});

ipcMain.handle('read-audio-folder', async (_, folderPath: string, recursive = true) => {
  try {
    await fs.stat(folderPath);
    return { paths: await walkAudioFiles(folderPath, recursive), missing: false };
  } catch (error) {
    console.error('read-audio-folder error:', error);
    return { paths: [], missing: true };
  }
});

ipcMain.handle('select-audio-file', async () => {
  const { filePaths } = await showOpenDialogOwned({
    defaultPath: lastDialogDir,
    filters: [{ name: 'Audio Files', extensions: ['mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a', 'wma'] }],
    properties: ['openFile'],
  });
  rememberDir(filePaths?.[0]);
  return filePaths?.[0] ?? null;
});

ipcMain.handle('read-media-folder', async (_event, folderPath: string, options?: ScanFolderOptions) => {
  try {
    await fs.stat(folderPath);
    const paths = await walkMediaFiles(folderPath, options);
    return { paths, missing: false };
  } catch (error) {
    console.error('read-media-folder error:', error);
    return { paths: [], missing: true };
  }
});

ipcMain.handle('media:getThumbnail', async (_evt, filePath: string, maxEdge: number) => {
  try {
    const resolved = resolvePosterSource(filePath, mediaLibrary.dir);
    if (!resolved) return null;
    if (restricted && path.resolve(resolved) !== practiceWorkspace.mediaPath) throw new Error('Only the practice image is available');
    return await getOrCreateThumbnail(resolved, { maxEdge });
  } catch {
    return null;
  }
});

// IPC: PowerPoint

ipcMain.handle('select-pptx-file', async () => {
  const { filePaths } = await showOpenDialogOwned({
    defaultPath: lastDialogDir,
    filters: [{ name: 'PowerPoint Presentations', extensions: ['pptx', 'pptm'] }],
    properties: ['openFile'],
  });
  rememberDir(filePaths?.[0]);
  return filePaths?.[0] ?? null;
});

// IPC: PDF → image slides. The renderer rasterizes pages with pdf.js; main
// only hands out the bytes of a file the user picked and stores each page.
const MAX_PDF_BYTES = 300 * 1024 * 1024;
const MAX_PDF_PAGE_BYTES = 40 * 1024 * 1024;
const approvedPdfPaths = new Set<string>();

ipcMain.handle('select-pdf-file', async (event) => {
  requireControl(event);
  const { filePaths } = await showOpenDialogOwned({
    defaultPath: lastDialogDir,
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
    properties: ['openFile'],
  });
  const picked = filePaths?.[0];
  rememberDir(picked);
  if (!picked) return null;
  approvedPdfPaths.add(picked);
  return picked;
});

ipcMain.handle('pdf:read', async (event, filePath: unknown) => {
  requireControl(event);
  if (typeof filePath !== 'string' || !approvedPdfPaths.has(filePath)) throw new Error('PDF was not selected by the user');
  const stats = await fs.stat(filePath);
  if (stats.size > MAX_PDF_BYTES) throw new Error('PDF is too large');
  return new Uint8Array(await fs.readFile(filePath));
});

ipcMain.handle('pdf:store-page', async (event, bytes: unknown, ext: unknown) => {
  requireControl(event);
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > MAX_PDF_PAGE_BYTES) return null;
  if (ext !== 'jpg' && ext !== 'png') return null;
  return mediaLibrary.storeBytes(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), ext);
});

async function importPowerPoint(event: Electron.IpcMainInvokeEvent, filePath: string) {
  const task = 'pptx-import-' + randomUUID();
  desktop.progress(task, 2);
  let successful = false;
  // Phase 7: conversion (resvg warm-up + per-slide CPU) runs in the heavy
  // UtilityProcess; the main event loop stays responsive throughout.
  try { const result = await heavyClient.importPptx(filePath, mediaLibrary.dir, (current, total) => {
    desktop.progress(task, total ? current / total : 2);
    event.sender.send('pptx-import-progress', { current, total });
  }); successful = true; return result; }
  finally { desktop.progress(task, null, successful); }
}

ipcMain.handle('import-pptx', (event, filePath: string) => {
  requireControl(event);
  return importPowerPoint(event, filePath);
});

ipcMain.handle('export-pptx', async (event, content: string) => {
  requireControl(event);
  let data: Presentation;
  try {
    data = JSON.parse(content) as Presentation;
  } catch {
    return { success: false, error: 'Invalid presentation data' };
  }

  const baseName =
    String(data?.name || 'presentation')
      .replace(/[\\/:*?"<>|]/g, '_')
      .trim() || 'presentation';

  const { filePath, canceled } = await showSaveDialogOwned({
    title: 'Export PowerPoint',
    defaultPath: `${baseName}.pptx`,
    filters: [{ name: 'PowerPoint Presentations', extensions: ['pptx'] }],
  });
  if (canceled || !filePath) return { success: false, canceled: true };
  rememberDir(filePath);

  // Phase 7: PptxGenJS rendering runs in the heavy UtilityProcess.
  const task = 'pptx-export-' + randomUUID(); desktop.progress(task, 2); let successful = false;
  try { const result = await heavyClient.exportPptx(content, filePath, mediaLibrary.dir, (current, total) => {
    desktop.progress(task, total ? current / total : 2);
    event.sender.send('pptx-export-progress', { current, total });
  }); successful = result.success; if (successful) desktop.output(filePath); return result; }
  finally { desktop.progress(task, null, successful); }
});

ipcMain.handle('import-hymn-archive', async (_, dirPath?: string) => {
  let selected = dirPath;
  if (selected) {
    try {
      if (!(await fs.stat(selected)).isDirectory()) selected = undefined;
    } catch {
      selected = undefined;
    }
  }
  if (!selected) {
    const { filePaths } = await showOpenDialogOwned({ defaultPath: lastDialogDir, properties: ['openDirectory'] });
    selected = filePaths?.[0];
    if (selected) lastDialogDir = selected;
  }
  if (!selected) return null;

  const xmlPaths = await walkXmlFiles(selected);
  const contents: Array<{ name: string; content: string }> = [];

  // Read in bounded-size chunks to avoid an OOM spike on huge archives.
  const CHUNK_SIZE = 50;
  for (let i = 0; i < xmlPaths.length; i += CHUNK_SIZE) {
    const chunk = xmlPaths.slice(i, i + CHUNK_SIZE);
    const results = await Promise.all(
      chunk.map((fp) => fs.readFile(fp, 'utf-8').then((content) => ({ name: path.basename(fp), content })))
    );
    contents.push(...results);
  }

  return { results: contents, path: selected };
});

// IPC: screen capture

ipcMain.handle('get-screen-sources', async () => {
  try {
    const sources = await desktopCapturer.getSources({
      types: ['window', 'screen'],
      thumbnailSize: { width: 320, height: 180 },
      fetchWindowIcons: false,
    });
    return sources.map((source) => ({
      id: source.id,
      name: source.name,
      // Seçici küçük resimleri için JPEG, PNG'den çok daha küçük
      thumbnail: `data:image/jpeg;base64,${source.thumbnail.toJPEG(75).toString('base64')}`,
      display_id: source.display_id,
    }));
  } catch (error) {
    console.error('Error getting screen sources:', error);
    return [];
  }
});

ipcMain.handle('capture-screen-source', async (_, sourceId: unknown) => {
  if (typeof sourceId !== 'string') return null;
  try {
    // Kimliğin öneki türü verir: tüm pencereleri 1920×1080 yakalamak yerine yalnızca ilgili tür.
    const types: Array<'window' | 'screen'> = sourceId.startsWith('screen:')
      ? ['screen']
      : sourceId.startsWith('window:')
        ? ['window']
        : ['window', 'screen'];
    const sources = await desktopCapturer.getSources({ types, thumbnailSize: { width: 1920, height: 1080 }, fetchWindowIcons: false });
    return sources.find((s) => s.id === sourceId)?.thumbnail.toDataURL() ?? null;
  } catch (error) {
    console.error('Error capturing screen source:', error);
    return null;
  }
});

// IPC: Google Drive

ipcMain.handle('google-slides-status', async event => {
  requireControl(event);
  const service = await googleSlidesService.get();
  return service.canListSlides() ? service.getStatus() : { signedIn: false, email: null };
});

ipcMain.handle('google-slides-connect', async event => {
  requireControl(event);
  const service = await googleSlidesService.get();
  try { return await service.signIn(); }
  catch (error) {
    if (error instanceof Error && error.message === 'cancelled') return { signedIn: false, email: null };
    throw error;
  }
});

ipcMain.handle('google-slides-cancel', event => {
  requireControl(event);
  googleSlidesService.dispose();
});

ipcMain.handle('google-slides-sign-out', async event => {
  requireControl(event);
  const service = await googleSlidesService.get();
  service.cancelSignIn();
  service.signOut();
});

ipcMain.handle('google-slides-list', async (event, query: unknown, pageToken: unknown) => {
  requireControl(event);
  if (typeof query !== 'string' || query.length > 200 ||
      (pageToken !== undefined && (typeof pageToken !== 'string' || pageToken.length > 4096))) throw new Error('Invalid search');
  const service = await googleSlidesService.get();
  if (!service.canListSlides()) throw new Error('Google Slides access is required');
  return service.listSlides(query.trim(), pageToken);
});

ipcMain.handle('google-slides-import', async (event, fileId: unknown) => {
  requireControl(event);
  if (typeof fileId !== 'string' || !/^[\w-]{1,200}$/.test(fileId)) throw new Error('Invalid presentation');
  const service = await googleSlidesService.get();
  if (!service.canListSlides()) throw new Error('Google Slides access is required');
  const directory = await fs.mkdtemp(path.join(app.getPath('temp'), 'wpa-google-slides-'));
  const target = path.join(directory, 'slides.pptx');
  try {
    await service.exportSlides(fileId, target);
    return await importPowerPoint(event, target);
  } finally {
    await fs.unlink(target).catch(() => {});
    await fs.rmdir(directory).catch(() => {});
  }
});

ipcMain.handle('canva-available', event => { requireControl(event); return canvaService.available(); });
ipcMain.handle('canva-status', event => { requireControl(event); return canvaService.status(); });
ipcMain.handle('canva-connect', event => { requireControl(event); return canvaService.connect(); });
ipcMain.handle('canva-cancel', event => { requireControl(event); canvaService.cancel(); });
ipcMain.handle('canva-sign-out', event => { requireControl(event); canvaService.signOut(); });
ipcMain.handle('canva-list', (event, query: unknown, cursor: unknown) => {
  requireControl(event);
  if (typeof query !== 'string' || query.length > 200 ||
      (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 4096))) throw new Error('Invalid Canva search');
  return canvaService.list(query.trim(), cursor);
});
ipcMain.handle('canva-import', async (event, id: unknown) => {
  requireControl(event);
  if (typeof id !== 'string' || !/^[\w-]{1,200}$/.test(id)) throw new Error('Invalid Canva presentation');
  const directory = await fs.mkdtemp(path.join(app.getPath('temp'), 'wpa-canva-'));
  const target = path.join(directory, 'slides.pptx');
  try {
    await canvaService.export(id, target);
    return await importPowerPoint(event, target);
  } finally {
    await fs.unlink(target).catch(() => {});
    await fs.rmdir(directory).catch(() => {});
  }
});

ipcMain.handle('drive-sign-in', async () => {
  try {
    return await (await driveService.get()).signIn();
  } catch (error) {
    console.error('Drive sign-in error:', error);
    return { signedIn: false, email: null };
  }
});

ipcMain.handle('drive-sign-in-cancel', () => {
  driveService.dispose();
});

ipcMain.handle('drive-sign-out', async () => {
  driveService.peek()?.cancelSignIn();
  (await driveService.get()).signOut();
});
ipcMain.handle('drive-status', async () => (await driveService.get()).getStatus());

ipcMain.handle('drive-list-files', async () => {
  try {
    return await (await driveService.get()).listFiles();
  } catch (error) {
    console.error('Drive list error:', error);
    return [];
  }
});

ipcMain.handle('drive-upload', async (_, name: unknown, content: unknown) => {
  if (typeof name !== 'string' || typeof content !== 'string') return { ok: false, error: 'Invalid upload' };
  try {
    const id = await (await driveService.get()).uploadFile(name, content);
    return { ok: true, id };
  } catch (error) {
    console.error('Drive upload error:', error);
    return { ok: false, error: String(error) };
  }
});

ipcMain.handle('drive-download', async (event, fileId: string) => {
  requireControl(event);
  if (typeof fileId !== 'string' || fileId.length > 200) throw new Error('Invalid Drive file');
  const directory = await fs.mkdtemp(path.join(app.getPath('temp'), 'wpa-drive-'));
  const target = path.join(directory, 'download.gpres');
  try {
    await (await driveService.get()).downloadToFile(fileId, target);
    const { content } = await heavyClient.readGpresFile(target, mediaLibrary.dir);
    return { ok: true, data: content };
  } catch (error) {
    console.error('Drive download error:', error);
    return { ok: false, error: String(error) };
  } finally {
    await fs.unlink(target).catch(() => {});
    await fs.rmdir(directory).catch(() => {});
  }
});

ipcMain.handle('drive-delete-file', async (_, fileId: string) => {
  try {
    await (await driveService.get()).deleteFile(fileId);
    return { ok: true };
  } catch (error) {
    console.error('Drive delete error:', error);
    return { ok: false, error: String(error) };
  }
});

ipcMain.handle('drive-save-presentation', async (event, content: unknown, customName?: string) => {
  requireControl(event);
  if (typeof content !== 'string') return { ok: false, error: 'Invalid presentation data' };
  try {
    const data = JSON.parse(content);

    const trimmed = (customName ?? '').trim();
    if (trimmed) data.name = trimmed;

    // Phase 7: zip build (deflate CPU) runs in the heavy UtilityProcess. Yeniden serileştirme yalnızca ad değiştiyse gerekir.
    const payload = trimmed ? JSON.stringify(data) : content;

    // Strip characters invalid in filenames / Drive names.
    const baseName =
      String(data.name || 'presentation')
        .replace(/[\\/:*?"<>|]/g, '_')
        .trim() || 'presentation';
    const name = `${baseName}.gpres`;

    const directory = await fs.mkdtemp(path.join(app.getPath('temp'), 'wpa-drive-save-'));
    const file = path.join(directory, 'upload.gpres');
    try {
      await heavyClient.writeGpres(payload, file, mediaLibrary.dir);
      const id = await (await driveService.get()).uploadProjectFile(name, file);
      return { ok: true, id };
    } finally { await fs.unlink(file).catch(() => {}); await fs.rmdir(directory).catch(() => {}); }
  } catch (error) {
    console.error('[drive-save-presentation] Error:', error);
    return { ok: false, error: String(error) };
  }
});
