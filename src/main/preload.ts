import type { ElectronAPI, RemoteSearchResultsPayload } from '../shared/electronApi';
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import { PerfBuffer, estimatePayloadBytes, defaultPerfEnabled } from '../shared/perf';
import type { SttConfig } from '../shared/stt';
import type { SaveGradientLibraryInput } from '../shared/gradientLibrary';

// ─── Phase 0 perf instrumentation ───────────────────────────────────────────
// Times every invoke round-trip from the renderer's point of view and
// estimates request + response payload sizes (dev-only).

const preloadPerf = new PerfBuffer('preload');
preloadPerf.enabled = defaultPerfEnabled() || import.meta.env?.VITE_RELIABILITY_DIAGNOSTICS === '1';

type AnyFn = (...args: never[]) => unknown;
type PerfMethods = Pick<ElectronAPI, 'getPerfSnapshot' | 'getPreloadPerfSnapshot' | 'resetPerf'>;

/** Promise döndürmeyen, `send` ile çalışan sık/ateşle-unut çağrılar: ölçülmez, sarılmaz. */
const FIRE_AND_FORGET: ReadonlySet<string> = new Set(['sttSendAudio', 'sharePublish', 'screenShareFrame', 'notifyProjectorReady', 'programAudioPcm']);
/** Abonelik fonksiyonları (`onXxx`) bir iptal fonksiyonu döndürür, Promise değil. */
const IS_SUBSCRIPTION = /^on[A-Z]/;
const DROPPABLE_IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp)$/i;

function wrapApi<T extends Record<string, AnyFn>>(api: T): T & PerfMethods {
  const snapshot = () => ({ ...preloadPerf.snapshot(), ...(preloadPerf.enabled ? {
    listeners: { channels: ipcRenderer.eventNames().length, total: ipcRenderer.eventNames().reduce((sum, event) => sum + ipcRenderer.listenerCount(event), 0) },
  } : {}) });
  const perfMethods: PerfMethods = {
    getPreloadPerfSnapshot: snapshot,
    getPerfSnapshot: snapshot,
    resetPerf: () => preloadPerf.reset(),
  };
  // Ölçüm kapalıyken (üretim) hiçbir çağrı sarılmaz: ek maliyet yok.
  if (!preloadPerf.enabled) return { ...api, ...perfMethods };

  const wrapped: Record<string, AnyFn> = {};
  for (const [name, fn] of Object.entries(api)) {
    if (IS_SUBSCRIPTION.test(name) || FIRE_AND_FORGET.has(name)) {
      wrapped[name] = fn;
      continue;
    }
    const call = fn as (...args: unknown[]) => unknown;
    wrapped[name] = async (...args: unknown[]) => {
      const requestBytes = estimatePayloadBytes(args);
      const started = performance.now();
      let result: unknown;
      try {
        result = await call(...args);
        return result;
      } finally {
        // Hata yolunda yalnızca istek boyutu sayılır (result tanımsız kalır).
        preloadPerf.push({
          kind: 'ipc-invoke',
          label: name,
          ms: performance.now() - started,
          bytes: requestBytes + (result === undefined ? 0 : estimatePayloadBytes(result)),
          t: Date.now(),
        });
      }
    };
  }
  return Object.assign(wrapped, perfMethods) as T & PerfMethods;
}

/** `ipcRenderer.on` aboneliği: geri çağırma yalnızca veriyi alır (Electron olayı renderer'a sızmaz). */
// NDI video comes from the receiver process over a MessagePort (see ndi:connect). Ports cannot cross
// the context bridge, so the port is handed to the page with window.postMessage, Electron's
// documented way to reach the main world of a context-isolated page. Only pages that ask listen.
let ndiPortsListening = false;
function listenForNdiPorts(): void {
  if (ndiPortsListening) return;
  ndiPortsListening = true;
  ipcRenderer.on('ndi:port', (event, target: unknown) => {
    if ((target === 'studio' || target === 'control' || target === 'slides') && event.ports.length === 1) window.postMessage({ wpaNdiPort: target }, '*', event.ports);
  });
}

function subscribe<T>(channel: string) {
  return (callback: (data: T) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, data: T) => callback(data);
    ipcRenderer.on(channel, listener);
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  };
}

const api = {
  onAppDialog: subscribe<import('../shared/appDialog').AppDialogRequest>('app-dialog:request'),
  appDialogsReady: () => ipcRenderer.send('app-dialog:ready'),
  respondAppDialog: (id: string, value: string | null) => ipcRenderer.send('app-dialog:respond', id, value),
  // ── Perf ──
  getMainPerfSnapshot: () => ipcRenderer.invoke('perf:snapshot'),
  resetMainPerf: () => ipcRenderer.invoke('perf:reset'),

  // ── Gradient ──
  generateGradient: (recipe: unknown, regions: unknown) => ipcRenderer.invoke('gradient:generate', recipe, regions),
  saveGradient: (token: string) => ipcRenderer.invoke('gradient:save', token),
  discardGradient: () => ipcRenderer.invoke('gradient:discard'),
  listGradientLibrary: () => ipcRenderer.invoke('gradient-library:list'),
  saveGradientLibrary: (input: SaveGradientLibraryInput) => ipcRenderer.invoke('gradient-library:save', input),
  deleteGradientLibrary: (id: string) => ipcRenderer.invoke('gradient-library:remove', id),

  // ── Media storage ──
  mediaStorageReport: (referenced: string[]) => ipcRenderer.invoke('media-storage:report', referenced),
  mediaStorageRemove: (names: string[], referenced: string[]) => ipcRenderer.invoke('media-storage:remove', names, referenced),
  mediaStorageSettings: (patch: unknown) => ipcRenderer.invoke('media-storage:settings', patch),

  // ── Media optimizer ──
  mediaOptimizeSizes: (refs: string[]) => ipcRenderer.invoke('media-optimize:sizes', refs),
  mediaOptimizeImage: (ref: string) => ipcRenderer.invoke('media-optimize:image', ref),
  mediaOptimizeVideoBegin: () => ipcRenderer.invoke('media-optimize:video-begin'),
  mediaOptimizeVideoWrite: (id: string, position: number, bytes: Uint8Array) => ipcRenderer.invoke('media-optimize:video-write', id, position, bytes),
  mediaOptimizeVideoFinish: (id: string, ext: string) => ipcRenderer.invoke('media-optimize:video-finish', id, ext),
  mediaOptimizeVideoAbort: (id: string) => ipcRenderer.invoke('media-optimize:video-abort', id),

  // ── Image text translation ──
  imageTranslate: (ref: string, source: string, target: string, options?: { cachedOnly?: boolean }) => ipcRenderer.invoke('image-translate:run', ref, source, target, options),

  // ── Practice / tour ──
  onPracticeWorkspaceChanged: subscribe<Parameters<Parameters<ElectronAPI['onPracticeWorkspaceChanged']>[0]>[0]>('practice:workspace-changed'),
  controlPracticeGuide: (id: string, step: string, action: string, input: unknown, label: string, destination?: string) =>
    ipcRenderer.invoke('practice:guide', id, step, action, input, label, destination),
  resumePracticeExercise: (id: string, deck: unknown) => ipcRenderer.invoke('practice:workspace:resume', id, deck),
  readPracticeWorkspace: (deck: unknown) => ipcRenderer.invoke('practice:workspace:read', deck),
  startPracticeExercise: (exercise: string, deck: unknown, label: string) =>
    ipcRenderer.invoke('practice:workspace:start', exercise, deck, label),
  observePracticeWorkspace: (id: string | null, deck: unknown) => ipcRenderer.invoke('practice:workspace:observe', id, deck),
  pausePracticeExercise: (id: string, skip = false) => ipcRenderer.invoke('practice:workspace:pause', id, skip),
  getPracticeInfo: () => ipcRenderer.invoke('practice:info'),
  getPracticeProgress: () => ipcRenderer.invoke('practice:progress'),
  openPractice: () => ipcRenderer.invoke('practice:open'),
  closePractice: (id?: string) => ipcRenderer.invoke('practice:close', id),
  onPracticeCloseRequested: (callback: () => void) => {
    const unsubscribe = subscribe<void>('practice:close-request')(callback);
    // Ana süreç, kapatma isteğini ancak renderer hazır olduğunu bildirdikten sonra iletir. Normal modda yetkisiz sayılır; hata yutulur.
    void ipcRenderer.invoke('practice:ready').catch(() => {});
    return unsubscribe;
  },
  getTourProfileInfo: () => ipcRenderer.invoke('tour:profile'),

  // ── Files / presets ──
  saveFile: (content: string) => ipcRenderer.invoke('save-file', content),
  openFile: (requestId?: string, confirmation?: import('../shared/fileOpen').OpenFileConfirmation) => ipcRenderer.invoke('open-file', requestId, confirmation),
  desktopReady: () => ipcRenderer.invoke('desktop:ready'),
  desktopDefaultApps: () => ipcRenderer.invoke('desktop:default-apps'),
  desktopSettings: (input: import('../shared/desktop').DesktopPreferences) => ipcRenderer.invoke('desktop:settings', input),
  desktopBlock: (blocked: boolean) => ipcRenderer.invoke('desktop:block', blocked),
  desktopDocument: (dirty: boolean, path: string | null) => ipcRenderer.invoke('desktop:document', { dirty, path }),
  desktopCommitOpen: (token: string) => ipcRenderer.invoke('desktop:commit-open', token),
  desktopReplaceChoice: () => ipcRenderer.invoke('desktop:replace-choice'),
  desktopRejectOpen: (id: string) => ipcRenderer.invoke('desktop:reject-open', id),
  desktopDragOutput: (file: string) => ipcRenderer.invoke('desktop:drag-output', file),
  desktopLanguage: (language: string) => ipcRenderer.invoke('desktop:language', language),
  onDesktopOpenRequests: subscribe<import('../shared/desktop').OpenDocumentRequest[]>('desktop:open-requests'),
  onDesktopStatus: subscribe<import('../shared/desktop').DesktopStatus>('desktop:status'),
  onDesktopCommand: subscribe<import('../shared/desktop').DesktopCommand>('desktop:command'),
  onDesktopHistory: subscribe<'undo' | 'redo'>('desktop:history'),
  loadPresets: (retentionMs?: number) => ipcRenderer.invoke('load-presets', retentionMs),
  getSupportAvailability: () => ipcRenderer.invoke('support:availability'),
  openSupport: (platform: import('../shared/support').SupportPlatform) => ipcRenderer.invoke('support:open', platform),
  listPresetEntries: (retentionMs?: number) => ipcRenderer.invoke('list-preset-entries', retentionMs),
  getPresetEntry: (name: string) => ipcRenderer.invoke('get-preset-entry', name),
  getPresetPreview: (name: string, version: string) => ipcRenderer.invoke('get-preset-preview', name, version),
  savePresetEntry: (preset) => ipcRenderer.invoke('save-preset-entry', preset),
  deletePresetEntry: (name: string, retentionMs?: number) => ipcRenderer.invoke('delete-preset-entry', name, retentionMs),
  renamePresetEntry: (oldName: string, name: string, retentionMs?: number) => ipcRenderer.invoke('rename-preset-entry', oldName, name, retentionMs),
  savePreset: (preset) => ipcRenderer.invoke('save-preset', preset),
  deletePreset: (name: string, retentionMs?: number) => ipcRenderer.invoke('delete-preset', name, retentionMs),
  renamePreset: (oldName: string, newName: string, retentionMs?: number) =>
    ipcRenderer.invoke('rename-preset', oldName, newName, retentionMs),

  // ── Displays / projector ──
  getDisplays: () => ipcRenderer.invoke('get-displays'),
  getProjectorOutputs: () => ipcRenderer.invoke('get-projector-outputs'),
  toggleProjector: (initialData, displayId) => ipcRenderer.invoke('toggle-projector', initialData, displayId),
  openProjector: (displayId, initialData) => ipcRenderer.invoke('open-projector', displayId, initialData),
  closeProjector: (displayId: string) => ipcRenderer.invoke('close-projector', displayId),
  updateProjector: (data) => ipcRenderer.invoke('update-projector', data),
  getProjectorStatus: () => ipcRenderer.invoke('get-projector-status'),
  notifyProjectorReady: (displayId?: string, receiverToken?: string) => ipcRenderer.send('projector-ready', displayId, receiverToken),

  // ── Media / import / export ──
  checkMediaResources: (urls: string[]) => ipcRenderer.invoke('check-media-resources', urls),
  cacheGoogleFont: (family: string) => ipcRenderer.invoke('cache-google-font', family),
  importBibleXml: (filePath?: string) => ipcRenderer.invoke('import-bible-xml', filePath),
  saveBibleData: (id: string, data: unknown) => ipcRenderer.invoke('save-bible-data', id, data),
  readBibleData: (filePath: string) => ipcRenderer.invoke('read-bible-data', filePath),
  deleteBibleData: (filePath: string) => ipcRenderer.invoke('delete-bible-data', filePath),
  selectMediaFile: (type: 'image' | 'video') => ipcRenderer.invoke('select-media-file', type),
  getDroppedImagePath: async (file: File) => {
    try {
      const filePath = webUtils.getPathForFile(file);
      return DROPPABLE_IMAGE_RE.test(filePath) ? filePath : null;
    } catch {
      return null; // File olmayan nesne ya da diskte karşılığı olmayan dosya
    }
  },
  // Any dropped file's disk path; the media library filters by extension itself.
  getDroppedFilePath: async (file: File) => {
    try {
      return webUtils.getPathForFile(file) || null;
    } catch {
      return null;
    }
  },
  selectMediaFiles: (type: 'image' | 'video') => ipcRenderer.invoke('select-media-files', type),
  selectMediaFilesAll: () => ipcRenderer.invoke('select-media-files-all'),
  importHymnArchive: (dirPath?: string) => ipcRenderer.invoke('import-hymn-archive', dirPath),
  selectPptxFile: () => ipcRenderer.invoke('select-pptx-file'),
  importPptx: (filePath: string) => ipcRenderer.invoke('import-pptx', filePath),
  selectPdfFile: () => ipcRenderer.invoke('select-pdf-file'),
  pdfRead: (filePath: string) => ipcRenderer.invoke('pdf:read', filePath),
  pdfStorePage: (bytes: Uint8Array, ext: 'jpg' | 'png') => ipcRenderer.invoke('pdf:store-page', bytes, ext),
  googleSlidesStatus: () => ipcRenderer.invoke('google-slides-status'),
  googleSlidesConnect: () => ipcRenderer.invoke('google-slides-connect'),
  googleSlidesCancel: () => ipcRenderer.invoke('google-slides-cancel'),
  googleSlidesSignOut: () => ipcRenderer.invoke('google-slides-sign-out'),
  googleSlidesList: (query: string, pageToken?: string) => ipcRenderer.invoke('google-slides-list', query, pageToken),
  googleSlidesImport: (id: string) => ipcRenderer.invoke('google-slides-import', id),
  canvaAvailable: () => ipcRenderer.invoke('canva-available'),
  canvaStatus: () => ipcRenderer.invoke('canva-status'),
  canvaConnect: () => ipcRenderer.invoke('canva-connect'),
  canvaCancel: () => ipcRenderer.invoke('canva-cancel'),
  canvaSignOut: () => ipcRenderer.invoke('canva-sign-out'),
  canvaList: (query: string, pageToken?: string) => ipcRenderer.invoke('canva-list', query, pageToken),
  canvaImport: (id: string) => ipcRenderer.invoke('canva-import', id),
  exportPptx: (content: string) => ipcRenderer.invoke('export-pptx', content),
  selectMediaFolder: () => ipcRenderer.invoke('select-media-folder'),
  readMediaFolder: (folderPath: string, options?: { recursive?: boolean; includeImages?: boolean; includeVideos?: boolean }) =>
    ipcRenderer.invoke('read-media-folder', folderPath, options),
  getMediaThumbnail: (filePath: string, maxEdge: number) => ipcRenderer.invoke('media:getThumbnail', filePath, maxEdge),
  getScreenSources: () => ipcRenderer.invoke('get-screen-sources'),
  captureScreenSource: (sourceId: string) => ipcRenderer.invoke('capture-screen-source', sourceId),
  selectAudioFolder: () => ipcRenderer.invoke('select-audio-folder'),
  readAudioFolder: (folderPath: string, recursive = true) => ipcRenderer.invoke('read-audio-folder', folderPath, recursive),
  selectAudioFile: () => ipcRenderer.invoke('select-audio-file'),
  cleanupTempDir: () => ipcRenderer.invoke('cleanup-temp-dir'),
  generateThumbnail: (slide) => ipcRenderer.invoke('generate-thumbnail', slide),

  // ── Remote control / previews / tunnel / diagnostics ──
  getPreviewDemand: () => ipcRenderer.invoke('preview:demand'),
  onPreviewDemand: subscribe<import('../shared/remotePreview').PreviewDemand>('preview:demand'),
  onPreviewAssetRequest: subscribe<import('../shared/remotePreview').PreviewAssetRequest>('preview:request'),
  configurePreviewDeck: (deck: import('../shared/remotePreview').PreviewDeck) => ipcRenderer.invoke('preview:configure', deck),
  publishPreviewAsset: (asset: import('../shared/remotePreview').PreviewAssetResult) => ipcRenderer.invoke('preview:publish', asset),
  getPreviewAssetDiagnostics: () => ipcRenderer.invoke('preview:diagnostics'),
  getRemoteUrl: () => ipcRenderer.invoke('get-remote-url'),
  remoteStart: () => ipcRenderer.invoke('remote:start'),
  remoteResetPairing: () => ipcRenderer.invoke('remote:reset-pairing'),
  remoteGetSettings: () => ipcRenderer.invoke('remote:get-settings'),
  remoteSetAutoStart: (enabled: boolean) => ipcRenderer.invoke('remote:set-auto-start', enabled),
  publicTunnelStart: () => ipcRenderer.invoke('public-tunnel:start'),
  publicTunnelStop: () => ipcRenderer.invoke('public-tunnel:stop'),
  publicTunnelStatus: () => ipcRenderer.invoke('public-tunnel:status'),
  getRemoteDebug: () => ipcRenderer.invoke('get-remote-debug'),
  getRemoteDiagnostics: () => ipcRenderer.invoke('get-remote-diagnostics'),
  updateRemoteStatus: (status) => ipcRenderer.invoke('update-remote-status', status),
  updateAllSlidePreviews: (previews) => ipcRenderer.invoke('update-all-slide-previews', previews),
  updateSlidePreviewsDelta: (updates) => ipcRenderer.invoke('update-slide-previews-delta', updates),
  sendSlidePreview: (dataUrl: string) => ipcRenderer.invoke('send-slide-preview', dataUrl),
  sendRemoteNotice: (notice: { text: string; tone?: 'ok' | 'error' | 'progress' }) => ipcRenderer.invoke('send-remote-notice', notice),
  sendRemoteSearchResults: (payload: RemoteSearchResultsPayload) => ipcRenderer.invoke('send-remote-search-results', payload),
  writeClipboardText: (text: string) => ipcRenderer.invoke('write-clipboard-text', text),

  // ── App / dialogs ──
  quitApp: () => ipcRenderer.invoke('quit-app'),
  showConfirmDialog: (options: { message: string; title?: string; detail?: string; confirmLabel?: string; cancelLabel?: string }) =>
    ipcRenderer.invoke('show-confirm-dialog', options),
  showAlertDialog: (options: { message: string; title?: string; detail?: string; okLabel?: string }) =>
    ipcRenderer.invoke('show-alert-dialog', options),

  // ── YouTube music ──
  youtubeMusicSearch: (query: string, cursor?: string) => ipcRenderer.invoke('youtube-music:search', query, cursor),
  youtubeMusicPlay: (id: string) => ipcRenderer.invoke('youtube-music:play', id),
  youtubeMusicPrepare: (id: string) => ipcRenderer.invoke('youtube-music:prepare', id),
  youtubeMusicOfflineStatus: (id: string) => ipcRenderer.invoke('youtube-music:offline-status', id),
  youtubeMusicDownload: (id: string) => ipcRenderer.invoke('youtube-music:download', id),
  youtubeMusicCancelDownload: (id: string) => ipcRenderer.invoke('youtube-music:cancel-download', id),
  youtubeMusicStop: (streamId?: string) => ipcRenderer.invoke('youtube-music:stop', streamId),

  // ── Events from the main process ──
  onRemoteAction: subscribe<import('../shared/electronApi').RemoteActionMessage>('remote-action'),
  onProjectorUpdate: subscribe<import('../shared/electronApi').ProjectorUpdateMessage>('projector-update'),
  onProjectorClosed: subscribe<{ displayId?: string } | undefined>('projector-closed'),
  onProjectorReady: subscribe<{ displayId?: string } | undefined>('projector-ready-ack'),
  onDisplaysChanged: subscribe<import('../shared/displays').DisplayInfo[]>('displays-changed'),
  onProjectorOutputStatus: subscribe<import('../shared/displays').ProjectorOutputStatus[]>('projector-output-status'),
  getNdiStatus: () => ipcRenderer.invoke('output:ndi-status'),
  programAudioPcm: (source: 'video' | 'music' | 'mic', block: Float32Array) => ipcRenderer.send('program-audio:pcm', source, block),
  onNdiStatus: subscribe<import('../shared/virtualOutputs').NdiStatusMap>('output:ndi-status'),
  // ── NDI Studio ──
  ndiStudioGetScene: () => ipcRenderer.invoke('ndi-studio:get-scene'),
  ndiStudioSetScene: (scene: import('../shared/ndiStudio').StudioScene) => ipcRenderer.invoke('ndi-studio:set-scene', scene),
  onNdiStudioScene: subscribe<import('../shared/ndiStudio').StudioScene>('ndi-studio:scene'),
  ndiStudioGetNetwork: () => ipcRenderer.invoke('ndi-studio:get-network'),
  ndiStudioSetNetwork: (on: boolean) => ipcRenderer.invoke('ndi-studio:set-network', on),
  onNdiStudioNetwork: subscribe<boolean>('ndi-studio:network'),
  ndiConnect: (target: import('../shared/ndiStudio').NdiPortTarget) => { listenForNdiPorts(); return ipcRenderer.invoke('ndi:connect', target); },
  ndiGetReceiveState: () => ipcRenderer.invoke('ndi:receive-state'),
  onNdiReceiveState: subscribe<import('../shared/ndiStudio').NdiReceiveState>('ndi:receive-state'),
  ndiSetDiscovery: (enabled: boolean) => ipcRenderer.invoke('ndi:set-discovery', enabled),
  ndiSetPreviews: (sources: import('../shared/ndiStudio').NdiSourceInfo[], live: string[] = []) => ipcRenderer.invoke('ndi:set-previews', { sources, live }),
  ndiRetry: () => ipcRenderer.invoke('ndi:retry'),
  // ── Phone cameras (Kadraj app) ──
  phoneGetState: () => ipcRenderer.invoke('phone:state'),
  onPhoneState: subscribe<import('../shared/phoneLink').PhoneLinkState>('phone:state'),
  phoneSetDiscovery: (enabled: boolean) => ipcRenderer.invoke('phone:set-discovery', enabled),
  phoneSetPreviews: (sources: import('../shared/phoneLink').PhoneSourceInfo[]) => ipcRenderer.invoke('phone:set-previews', sources),
  phoneAdd: (source: import('../shared/phoneLink').PhoneSourceInfo) => ipcRenderer.invoke('phone:add', source),
  phoneControl: (source: import('../shared/phoneLink').PhoneSourceInfo, command: Record<string, unknown>) => ipcRenderer.invoke('phone:control', source, command),
  phoneKeyframe: (key: string) => ipcRenderer.send('phone:keyframe', key),
  onPhoneVideo: subscribe<import('../shared/phoneLink').PhoneVideoMessage>('phone:video'),
  // ── Live sources: capture cards (ffmpeg/DirectShow), live-source slides, phone screen mirroring ──
  captureList: () => ipcRenderer.invoke('capture:list') as Promise<import('../shared/dshowCapture').DshowState>,
  captureGetState: () => ipcRenderer.invoke('capture:state') as Promise<import('../shared/dshowCapture').DshowState>,
  captureSetPreviews: (names: string[]) => ipcRenderer.invoke('capture:set-previews', names),
  onCaptureState: subscribe<import('../shared/dshowCapture').DshowState>('capture:state'),
  liveSlideWatch: (watch: import('../shared/liveSource').LiveSlideWatch) => ipcRenderer.invoke('live-slide:watch', watch),
  resolveWindowSource: (name: string) => ipcRenderer.invoke('desktop:resolve-window', name) as Promise<string>,
  openProjectionSettings: () => ipcRenderer.invoke('desktop:open-projection-settings') as Promise<boolean>,
  androidGetState: () => ipcRenderer.invoke('android:state') as Promise<import('../shared/androidScreen').AndroidScreenState>,
  androidList: () => ipcRenderer.invoke('android:list') as Promise<import('../shared/androidScreen').AndroidScreenState>,
  androidSetPreviews: (serials: string[]) => ipcRenderer.invoke('android:set-previews', serials) as Promise<boolean>,
  onAndroidState: subscribe<import('../shared/androidScreen').AndroidScreenState>('android:state'),
  // ── Blackmagic hardware: ATEM switcher, camera control through it, USB panels ──
  atemGetState: () => ipcRenderer.invoke('atem:state') as Promise<import('../shared/blackmagic').AtemSnapshot>,
  atemConnect: (address: string) => ipcRenderer.invoke('atem:connect', address) as Promise<import('../shared/blackmagic').AtemSnapshot>,
  atemDisconnect: () => ipcRenderer.invoke('atem:disconnect') as Promise<import('../shared/blackmagic').AtemSnapshot>,
  atemCommand: (command: import('../shared/blackmagic').AtemCommand) => ipcRenderer.invoke('atem:command', command) as Promise<boolean>,
  atemCamera: (command: import('../shared/blackmagic').CameraCommand) => ipcRenderer.invoke('atem:camera', command) as Promise<boolean>,
  onAtemState: subscribe<import('../shared/blackmagic').AtemSnapshot>('atem:state'),
  panelGetState: () => ipcRenderer.invoke('bm-panel:state') as Promise<import('../shared/blackmagic').BlackmagicPanelState>,
  panelSetEnabled: (enabled: boolean) => ipcRenderer.invoke('bm-panel:set-enabled', enabled) as Promise<import('../shared/blackmagic').BlackmagicPanelState>,
  onPanelState: subscribe<import('../shared/blackmagic').BlackmagicPanelState>('bm-panel:state'),
  onPanelAction: subscribe<import('../shared/blackmagic').PanelAction>('bm-panel:action'),
  ndiSetOutputPreviews: (enabled: boolean, live: string | null = null) => ipcRenderer.invoke('ndi:output-previews', { enabled, live }),
  onNdiOutputFrame: subscribe<import('../shared/ndiStudio').NdiOutputFrameMessage>('ndi:output-frame'),
  // ── Live streaming ──
  liveGetSettings: () => ipcRenderer.invoke('live:get-settings'),
  liveUpdateSettings: (patch: Record<string, unknown>) => ipcRenderer.invoke('live:update-settings', patch),
  liveSaveDestination: (input: import('../shared/liveStream').LiveDestinationInput) => ipcRenderer.invoke('live:save-destination', input),
  liveRemoveDestination: (id: string) => ipcRenderer.invoke('live:remove-destination', id),
  liveFfmpegInfo: (refresh = false) => ipcRenderer.invoke('live:ffmpeg-info', refresh),
  liveChooseFfmpeg: () => ipcRenderer.invoke('live:choose-ffmpeg'),
  liveGetStatus: () => ipcRenderer.invoke('live:status'),
  liveStart: () => ipcRenderer.invoke('live:start'),
  liveStop: () => ipcRenderer.invoke('live:stop'),
  liveRetryDestination: (id: string) => ipcRenderer.invoke('live:retry-destination', id),
  liveTest: (id: string) => ipcRenderer.invoke('live:test', id),
  onLiveStatus: subscribe<import('../shared/liveStream').LiveStreamStatus>('live:status'),
  onPublicTunnelStatus: subscribe<Parameters<Parameters<ElectronAPI['onPublicTunnelStatus']>[0]>[0]>('public-tunnel:status'),
  onRemoteUrlChanged: subscribe<{ url: string }>('remote-url-changed'),
  onPptxImportProgress: subscribe<{ current: number; total: number }>('pptx-import-progress'),
  onPptxExportProgress: subscribe<{ current: number; total: number }>('pptx-export-progress'),

  // ── AI connection (MCP) ──
  mcpGetStatus: () => ipcRenderer.invoke('mcp:get-status'),
  mcpSetEnabled: (enabled: boolean) => ipcRenderer.invoke('mcp:set-enabled', enabled),
  mcpListClients: () => ipcRenderer.invoke('mcp:list-clients'),
  mcpConnectClient: (id: import('../shared/mcp').McpClientId) => ipcRenderer.invoke('mcp:connect-client', id),
  mcpDisconnectClient: (id: import('../shared/mcp').McpClientId) => ipcRenderer.invoke('mcp:disconnect-client', id),
  mcpOpenClient: (id: import('../shared/mcp').McpClientId, what: 'sign-in' | 'start') => ipcRenderer.invoke('mcp:open-client', id, what),
  respondMcp: (id: string, result: import('../shared/mcp').McpToolResult) => ipcRenderer.invoke('mcp:respond', id, result),
  onMcpRequest: subscribe<import('../shared/mcp').McpToolRequest>('mcp:request'),
  onMcpStatus: subscribe<import('../shared/mcp').McpStatus>('mcp:status'),

  // ── Google Drive ──
  driveSignIn: () => ipcRenderer.invoke('drive-sign-in'),
  driveSignInCancel: () => ipcRenderer.invoke('drive-sign-in-cancel'),
  driveSignOut: () => ipcRenderer.invoke('drive-sign-out'),
  driveStatus: () => ipcRenderer.invoke('drive-status'),
  driveListFiles: () => ipcRenderer.invoke('drive-list-files'),
  driveUpload: (name: string, content: string) => ipcRenderer.invoke('drive-upload', name, content),
  driveSavePresentation: (content: string, name?: string) => ipcRenderer.invoke('drive-save-presentation', content, name),
  driveDownload: (fileId: string) => ipcRenderer.invoke('drive-download', fileId),
  driveDeleteFile: (fileId: string) => ipcRenderer.invoke('drive-delete-file', fileId),

  // ── Updater ──
  getUpdaterInfo: () => ipcRenderer.invoke('updater:get-info'),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  onUpdaterEvent: subscribe<import('../shared/updaterEvents').UpdaterEvent>('updater-event'),

  // ── Soniox real-time STT + translation ──
  sttGetStatus: () => ipcRenderer.invoke('stt:get-status'),
  sttDeleteApiKey: () => ipcRenderer.invoke('stt:delete-api-key'),
  openSonioxWebsite: () => ipcRenderer.invoke('soniox:open-website'),
  openLegal: (what: 'notices' | 'ffmpeg-source') => ipcRenderer.invoke('app:open-legal', what),
  sttSetApiKey: (key: string) => ipcRenderer.invoke('stt:set-api-key', key),
  sttStart: (config: SttConfig) => ipcRenderer.invoke('stt:start', config),
  sttSendAudio: (chunk: ArrayBuffer | Uint8Array) => ipcRenderer.send('stt:audio', chunk),
  sttStop: () => ipcRenderer.invoke('stt:stop'),
  sttClear: () => ipcRenderer.invoke('stt:clear'),
  onSttEvent: subscribe<import('../shared/stt').SttEvent>('stt:event'),

  // ── Phone captions/translation share ──
  shareStart: (subdomain?: string) => ipcRenderer.invoke('share:start', subdomain),
  shareStop: () => ipcRenderer.invoke('share:stop'),
  sharePublish: (snapshot) => ipcRenderer.send('share:publish', snapshot),
  shareGetStatus: () => ipcRenderer.invoke('share:get-status'),
  onShareClientCount: subscribe<number>('share:client-count'),
  onShareNetworkChanged: subscribe<{ url: string }>('share:network-changed'),

  // ── Live-screen phone broadcast ──
  getOptimizationFlags: () => ipcRenderer.invoke('optimization:flags'),
  warmOptionalService: (service: 'drive' | 'youtube') => ipcRenderer.invoke('optimization:warm', service),
  screenShareStart: () => ipcRenderer.invoke('screen-share:start'),
  screenShareStop: () => ipcRenderer.invoke('screen-share:stop'),
  screenShareFrame: (frame: string) => ipcRenderer.send('screen-share:frame', frame),
  screenShareGetStatus: () => ipcRenderer.invoke('screen-share:get-status'),
  onScreenShareClientCount: subscribe<number>('screen-share:client-count'),
  onScreenShareNetworkChanged: subscribe<{ url: string }>('screen-share:network-changed'),
} satisfies Omit<ElectronAPI, keyof PerfMethods>;

contextBridge.exposeInMainWorld('electronAPI', wrapApi(api));

