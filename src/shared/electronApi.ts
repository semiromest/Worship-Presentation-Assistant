import type { SttConfig, SttStatus } from './stt';
import type { DisplayInfo, ProjectorOutputStatus } from './displays';
import type { DriveFile, DriveStatus } from './presentation';
import type { PerfSnapshot, MainPerfSnapshot } from './perf';
type MediaKind = 'image' | 'video';

/** A local network adapter considered for the phone-remote URL. */
export interface RemoteNetCandidate {
  name: string;
  address: string;
  cidr: string | null;
  mac: string;
  score: number;
  internal: boolean;
  /** VPN / virtual / link-local adapters a phone cannot reach. */
  virtual: boolean;
}

/**
 * Projector snapshot pushed to output windows. Still loosely typed: it mirrors the control
 * store and is merged field by field (see mergeProjectorSnapshot). TODO: model it explicitly.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ProjectorUpdateMessage = Record<string, any>;

/** A phone-remote command forwarded from the main process to the control window. */
export interface RemoteActionMessage {
  action: string;
  value?: unknown;
}

export interface RemoteDebugInfo {
  port: number | null;
  selectedAddress: string;
  candidates: RemoteNetCandidate[];
  timestamp: string | null;
}

export interface RemoteDebugResponse {
  remoteServerUrl: string;
  debug: RemoteDebugInfo;
}

/** Quick-search results the control window sends to phone remotes. */
export interface RemoteSearchResultsPayload {
  requestId: string;
  query: string;
  results: Array<{
    id: string;
    kind: 'scripture' | 'hymn' | 'media' | 'setLink';
    title: string;
    subtitle?: string;
    mediaType?: MediaKind;
    hasChords?: boolean;
    songCount?: number;
    error?: 'set-id-only';
  }>;
  noBible?: boolean;
}

/** The preload capability surface shared by the bridge and renderer. */
export interface ElectronAPI {
  getSupportAvailability: () => Promise<import('./support').SupportAvailability>;
  openSupport: (platform: import('./support').SupportPlatform) => Promise<boolean>;
  getOptimizationFlags: () => Promise<{ screenFrameCache: boolean }>;
  warmOptionalService: (service: 'drive' | 'youtube') => Promise<void>;
  getScreenSources: () => Promise<{ id: string; name: string; thumbnail: string; display_id?: string }[]>;
  captureScreenSource: (sourceId: string) => Promise<string | null>;
  getMediaThumbnail: (source: string, maxEdge: number) => Promise<string | null>;
  cleanupTempDir: () => Promise<boolean>;
  getMainPerfSnapshot: () => Promise<MainPerfSnapshot>;
  resetMainPerf: () => Promise<boolean>;
  getPreloadPerfSnapshot: () => PerfSnapshot;
  getPerfSnapshot: () => PerfSnapshot;
  resetPerf: () => void;
  generateGradient: (
    recipe: import('./generatedBackground').GeneratedBackground,
    regions: import('./gradientContrast').ContrastRegion[]
  ) => Promise<import('./gradientDraft').GradientDraft>;
  saveGradient: (token: string) => Promise<string>;
  discardGradient: () => Promise<void>;
  listGradientLibrary: () => Promise<import('./gradientLibrary').GradientLibraryEntry[]>;
  saveGradientLibrary: (input: import('./gradientLibrary').SaveGradientLibraryInput) => Promise<import('./gradientLibrary').GradientLibraryEntry[]>;
  deleteGradientLibrary: (id: string) => Promise<import('./gradientLibrary').GradientLibraryEntry[]>;
  /** `referenced`: stored media names the renderer's own state refers to (see src/renderer/mediaStorage.ts). */
  mediaStorageReport?: (referenced: string[]) => Promise<import('./mediaStorage').MediaStorageReport>;
  mediaStorageRemove?: (names: string[], referenced: string[]) => Promise<{ count: number; bytes: number }>;
  mediaStorageSettings?: (patch: import('./mediaStorage').MediaStorageSettings) => Promise<void>;
  /** Desktop only: one-click media optimizer (see src/renderer/mediaOptimize.ts). */
  mediaOptimizeSizes?: (refs: string[]) => Promise<Record<string, number>>;
  mediaOptimizeImage?: (ref: string) => Promise<import('./mediaOptimize').ImageOptimizeResult | null>;
  mediaOptimizeVideoBegin?: () => Promise<string>;
  mediaOptimizeVideoWrite?: (id: string, position: number, bytes: Uint8Array) => Promise<void>;
  mediaOptimizeVideoFinish?: (id: string, ext: string) => Promise<{ ref: string; bytes: number } | null>;
  mediaOptimizeVideoAbort?: (id: string) => Promise<void>;
  /** Desktop only: translate the text baked into a library image (see src/main/imageTranslate.ts). */
  imageTranslate?: (ref: string, source: import('./imageTranslate').ImageTranslateLang | 'auto', target: import('./imageTranslate').ImageTranslateLang, options?: { cachedOnly?: boolean }) => Promise<import('./imageTranslate').ImageTranslateResult>;
  /** Web only: asks the browser not to evict stored media. */
  mediaStorageRequestPersistence?: () => Promise<boolean | null>;
  /** Web only: downloads the Windows policy file that lets the output open fullscreen without a click. */
  downloadFullscreenSetup?: () => Promise<boolean>;
  /** Web only: new media was stored. */
  onMediaStorageChanged?: (callback: () => void) => () => void;
  onPracticeWorkspaceChanged: (
    callback: (value: { sessionId: string; workspace: import('./practice').PracticeWorkspace }) => void
  ) => () => void;
  controlPracticeGuide: (
    id: string,
    step: import('./practice').GuideStep,
    action: string,
    input: import('./practice').GuideObservation,
    label: string,
    destination?: import('./practice').GuideStep
  ) => Promise<import('./practice').PracticeWorkspace>;
  resumePracticeExercise: (id: string, deck: unknown) => Promise<import('./practice').PracticeWorkspace>;
  readPracticeWorkspace: (deck: unknown) => Promise<import('./practice').PracticeWorkspace>;
  closePractice: (id?: string) => Promise<{ ok: true }>;
  onPracticeCloseRequested: (callback: () => void) => () => void;
  startPracticeExercise: (
    exercise: string,
    deck: unknown,
    label: string
  ) => Promise<import('./practice').PracticeWorkspace>;
  observePracticeWorkspace: (id: string | null, deck: unknown) => Promise<import('./practice').PracticeWorkspace>;
  pausePracticeExercise: (id: string, skip?: boolean) => Promise<import('./practice').PracticeWorkspace>;
  getPracticeInfo: () => Promise<{ mode: 'normal' | 'practice' | 'smoke' }>;
  getPracticeProgress: () => Promise<import('./practice').ProgressRead>;
  openPractice: () => Promise<{ ok: boolean }>;
  getTourProfileInfo: () => Promise<{ profileKind: 'new' | 'existing' | 'unknown' }>;
  saveFile: (content: string) => Promise<string>;
  openFile: (requestId?: string, confirmation?: import('./fileOpen').OpenFileConfirmation) => Promise<{ content: string; path: string; token?: string } | null>;
  desktopReady: () => Promise<import('./desktop').DesktopStatus>;
  desktopDefaultApps: () => Promise<boolean>;
  desktopSettings: (input: import('./desktop').DesktopPreferences) => Promise<import('./desktop').DesktopStatus>;
  desktopBlock: (blocked: boolean) => Promise<void>;
  desktopDocument: (dirty: boolean, path: string | null) => Promise<void>;
  desktopCommitOpen: (token: string) => Promise<void>;
  desktopReplaceChoice: () => Promise<'save' | 'discard' | 'cancel'>;
  desktopRejectOpen: (id: string) => Promise<void>;
  desktopDragOutput: (file: string) => Promise<void>;
  desktopLanguage: (language: string) => Promise<void>;
  onDesktopOpenRequests: (callback: (requests: import('./desktop').OpenDocumentRequest[]) => void) => () => void;
  onDesktopStatus: (callback: (status: import('./desktop').DesktopStatus) => void) => () => void;
  onDesktopCommand: (callback: (command: import('./desktop').DesktopCommand) => void) => () => void;
  onDesktopHistory: (callback: (command: 'undo' | 'redo') => void) => () => void;
  loadPresets: (retentionMs?: number) => Promise<import('./presentation').Preset[]>;
  listPresetEntries: (retentionMs?: number) => Promise<import('./presentation').Preset[]>;
  getPresetEntry: (name: string) => Promise<import('./presentation').Preset | null>;
  getPresetPreview: (name: string, version: string) => Promise<import('./presentation').Slide | null>;
  savePresetEntry: (preset: { name: string; presentation: unknown; retentionMs?: number }) => Promise<import('./presetCatalog').PresetChange>;
  deletePresetEntry: (name: string, retentionMs?: number) => Promise<import('./presetCatalog').PresetChange>;
  renamePresetEntry: (oldName: string, newName: string, retentionMs?: number) => Promise<import('./presetCatalog').PresetChange>;
  savePreset: (preset: { name: string; presentation: unknown; retentionMs?: number }) => Promise<import('./presentation').Preset[]>;
  deletePreset: (name: string, retentionMs?: number) => Promise<import('./presentation').Preset[]>;
  renamePreset: (oldName: string, newName: string, retentionMs?: number) => Promise<import('./presentation').Preset[]>;
  getDisplays: () => Promise<DisplayInfo[]>;
  getProjectorOutputs: () => Promise<ProjectorOutputStatus[]>;
  toggleProjector: (initialData?: unknown, displayId?: string) => Promise<boolean>;
  openProjector: (displayId: string, initialData?: unknown) => Promise<boolean>;
  closeProjector: (displayId: string) => Promise<boolean>;
  updateProjector: (data: unknown) => Promise<boolean>;
  checkMediaResources: (urls: string[]) => Promise<Record<string, boolean>>;
  cacheGoogleFont: (family: string) => Promise<string>;
  getProjectorStatus: () => Promise<boolean>;
  importBibleXml: (filePath?: string) => Promise<{ content: string; path: string } | null>;
  saveBibleData: (id: string, data: unknown) => Promise<string | null>;
  readBibleData: (filePath: string) => Promise<{ content: string } | null>;
  deleteBibleData: (filePath: string) => Promise<boolean | null>;
  selectMediaFile: (type: MediaKind) => Promise<string | null>;
  getDroppedImagePath: (file: File) => Promise<string | null>;
  getDroppedFilePath?: (file: File) => Promise<string | null>;
  selectMediaFiles?: (type: MediaKind) => Promise<string[] | null>;
  selectMediaFilesAll?: () => Promise<string[] | null>;
  importHymnArchive: (dirPath?: string) => Promise<{ results: Array<{ name: string; content: string }>; path: string } | null>;
  selectPptxFile: () => Promise<string | null>;
  importPptx: (filePath: string) => Promise<import('./pptxImport').PptxImportResult>;
  selectPdfFile?: () => Promise<string | null>;
  pdfRead?: (filePath: string) => Promise<Uint8Array>;
  /** Stores one rasterized PDF page in the media library; returns its ref. */
  pdfStorePage?: (bytes: Uint8Array, ext: 'jpg' | 'png') => Promise<string | null>;
  googleSlidesStatus: () => Promise<DriveStatus>;
  googleSlidesConnect: () => Promise<DriveStatus>;
  googleSlidesCancel: () => Promise<void>;
  googleSlidesSignOut: () => Promise<void>;
  googleSlidesList: (query: string, pageToken?: string) => Promise<{ files: { id: string; name: string }[]; nextPageToken?: string }>;
  googleSlidesImport: (id: string) => Promise<import('./pptxImport').PptxImportResult>;
  canvaAvailable: () => Promise<boolean>;
  canvaStatus: () => Promise<DriveStatus>;
  canvaConnect: () => Promise<DriveStatus>;
  canvaCancel: () => Promise<void>;
  canvaSignOut: () => Promise<void>;
  canvaList: ElectronAPI['googleSlidesList'];
  canvaImport: ElectronAPI['googleSlidesImport'];
  exportPptx: (content: string) => Promise<{
    success: boolean;
    filePath?: string;
    slideCount?: number;
    warnings?: string[];
    error?: string;
    canceled?: boolean;
  }>;
  getPreviewDemand: () => Promise<import('./remotePreview').PreviewDemand>;
  onPreviewDemand: (callback: (demand: import('./remotePreview').PreviewDemand) => void) => () => void;
  onPreviewAssetRequest: (callback: (request: import('./remotePreview').PreviewAssetRequest) => void) => () => void;
  configurePreviewDeck: (deck: import('./remotePreview').PreviewDeck) => Promise<boolean>;
  publishPreviewAsset: (asset: import('./remotePreview').PreviewAssetResult) => Promise<boolean>;
  getPreviewAssetDiagnostics: () => Promise<{ entries: number; bytes: number; slots: number; waiting: number }>;
  /** '' while the phone server is not running; reading never starts it. */
  getRemoteUrl: () => Promise<string>;
  /** Starts the phone server if needed (Phone Control opened) and returns the remote URL. */
  remoteStart?: () => Promise<string>;
  /** New access key: every paired phone is disconnected. Returns the new remote URL. */
  remoteResetPairing?: () => Promise<string>;
  remoteGetSettings?: () => Promise<{ autoStart: boolean }>;
  remoteSetAutoStart?: (enabled: boolean) => Promise<{ autoStart: boolean }>;
  // AI connection (MCP), desktop only. Off until the user turns it on.
  mcpGetStatus?: () => Promise<import('./mcp').McpStatus>;
  mcpSetEnabled?: (enabled: boolean) => Promise<import('./mcp').McpStatus>;
  mcpListClients?: () => Promise<import('./mcp').McpClientState[]>;
  /** Turns the MCP server on if needed, then adds this app to the AI app's settings. */
  mcpConnectClient?: (id: import('./mcp').McpClientId) => Promise<import('./mcp').McpClientResult>;
  mcpDisconnectClient?: (id: import('./mcp').McpClientId) => Promise<import('./mcp').McpClientResult>;
  /** Opens the official sign-in, or the tool itself, in a terminal window. */
  mcpOpenClient?: (id: import('./mcp').McpClientId, what: 'sign-in' | 'start') => Promise<import('./mcp').McpClientResult>;
  respondMcp?: (id: string, result: import('./mcp').McpToolResult) => Promise<void>;
  onMcpRequest?: (callback: (request: import('./mcp').McpToolRequest) => void) => () => void;
  onMcpStatus?: (callback: (status: import('./mcp').McpStatus) => void) => () => void;
  publicTunnelStart: () => Promise<{ active: boolean; url: string; state: string; error?: string }>;
  publicTunnelStop: () => Promise<{ active: boolean; url: string; state: string; error?: string }>;
  publicTunnelStatus: () => Promise<{ active: boolean; url: string; state: string; error?: string }>;
  onPublicTunnelStatus: (
    callback: (status: { active: boolean; url: string; state: string; error?: string }) => void
  ) => () => void;
  getRemoteDebug: () => Promise<RemoteDebugResponse>;
  getRemoteDiagnostics: () => Promise<{
    ok: boolean;
    serverRunning: boolean;
    serverUrl: string | null;
    port: number | null;
    selectedAddress: string;
    interfaces: Array<{ name: string; address: string; score: number }>;
    selfConnectTest: { tried: boolean; success: boolean; error?: string };
    firewallWarning: boolean;
    firewall?: import('./remoteDiagnostics').FirewallDiagnostic;
    checks: Array<{ label: string; pass: boolean; detail: string }>;
  }>;
  updateRemoteStatus: (status: unknown) => Promise<void>;
  quitApp: () => Promise<boolean>;
  updateAllSlidePreviews: (previews: (string | null)[]) => Promise<void>;
  updateSlidePreviewsDelta: (updates: { i: number; url: string }[]) => Promise<void>;
  sendSlidePreview: (dataUrl: string) => Promise<void>;
  sendRemoteNotice: (notice: { text: string; tone?: 'ok' | 'error' | 'progress' }) => Promise<boolean>;
  sendRemoteSearchResults: (payload: RemoteSearchResultsPayload) => Promise<boolean>;
  /** Writes plain text to the system clipboard (control window only). */
  writeClipboardText: (text: string) => Promise<boolean>;
  generateThumbnail: (slide: unknown) => Promise<string | null>;
  onAppDialog: (callback: (request: import('./appDialog').AppDialogRequest) => void) => () => void;
  appDialogsReady: () => void;
  respondAppDialog: (id: string, value: string | null) => void;
  showConfirmDialog: (options: {
    message: string;
    title?: string;
    detail?: string;
    confirmLabel?: string;
    cancelLabel?: string;
  }) => Promise<boolean>;
  showAlertDialog: (options: { message: string; title?: string; detail?: string; okLabel?: string }) => Promise<void>;
  notifyProjectorReady: (displayId?: string, receiverToken?: string) => void;
  onRemoteAction: (callback: (data: RemoteActionMessage) => void) => () => void;
  onProjectorUpdate: (callback: (data: ProjectorUpdateMessage) => void) => () => void;
  onProjectorClosed: (callback: (data?: { displayId?: string }) => void) => () => void;
  onProjectorReady: (callback: (data?: { displayId?: string }) => void) => () => void;
  onDisplaysChanged: (callback: (displays: DisplayInfo[]) => void) => () => void;
  onProjectorOutputStatus: (callback: (outputs: ProjectorOutputStatus[]) => void) => () => void;
  // NDI outputs (desktop only; the web bridge leaves these undefined so the UI hides NDI).
  // Open/close goes through openProjector/closeProjector with the virtual output ids.
  getNdiStatus?: () => Promise<import('./virtualOutputs').NdiStatusMap>;
  onNdiStatus?: (callback: (status: import('./virtualOutputs').NdiStatusMap) => void) => () => void;
  /** 20 ms planar stereo 48 kHz block for the NDI Program audio (fire-and-forget). */
  programAudioPcm?: (source: 'video' | 'music' | 'mic', block: Float32Array) => void;
  // NDI Studio: the composed scene, received NDI sources and output thumbnails (desktop only).
  ndiStudioGetScene?: () => Promise<import('./ndiStudio').StudioScene>;
  ndiStudioSetScene?: (scene: import('./ndiStudio').StudioScene) => Promise<import('./ndiStudio').StudioScene>;
  onNdiStudioScene?: (callback: (scene: import('./ndiStudio').StudioScene) => void) => () => void;
  /** Whether the studio scene is also published as an NDI source (off: it only renders, previews and streams). */
  ndiStudioGetNetwork?: () => Promise<boolean>;
  ndiStudioSetNetwork?: (on: boolean) => Promise<boolean>;
  onNdiStudioNetwork?: (callback: (on: boolean) => void) => () => void;
  /**
   * Asks for a MessagePort to the NDI receiver process; it arrives as a window message
   * { wpaNdiPort: target } carrying the port (see renderer/ndi/ndiPort.ts).
   */
  ndiConnect?: (target: import('./ndiStudio').NdiPortTarget) => Promise<boolean>;
  ndiGetReceiveState?: () => Promise<import('./ndiStudio').NdiReceiveState>;
  onNdiReceiveState?: (callback: (state: import('./ndiStudio').NdiReceiveState) => void) => () => void;
  /** Discovery and thumbnails run only while the NDI page is open. */
  ndiSetDiscovery?: (enabled: boolean) => Promise<boolean>;
  /** Thumbnails for these sources; the ones named in `live` get every frame (studio monitor). */
  ndiSetPreviews?: (sources: import('./ndiStudio').NdiSourceInfo[], live?: string[]) => Promise<boolean>;
  ndiRetry?: () => Promise<boolean>;
  phoneGetState?: () => Promise<import('./phoneLink').PhoneLinkState>;
  onPhoneState?: (callback: (state: import('./phoneLink').PhoneLinkState) => void) => () => void;
  phoneSetDiscovery?: (enabled: boolean) => Promise<boolean>;
  phoneSetPreviews?: (sources: import('./phoneLink').PhoneSourceInfo[]) => Promise<boolean>;
  phoneAdd?: (source: import('./phoneLink').PhoneSourceInfo) => Promise<boolean>;
  phoneControl?: (source: import('./phoneLink').PhoneSourceInfo, command: Record<string, unknown>) => Promise<boolean>;
  phoneKeyframe?: (key: string) => void;
  onPhoneVideo?: (callback: (message: import('./phoneLink').PhoneVideoMessage) => void) => () => void;
  // ── Live sources: capture cards through ffmpeg (DirectShow), live-source slides, phone screens ──
  /** Lists DirectShow video inputs (finds ffmpeg the first time). */
  captureList?: () => Promise<import('./dshowCapture').DshowState>;
  captureGetState?: () => Promise<import('./dshowCapture').DshowState>;
  /** Pictures of these DirectShow inputs for the control window. */
  captureSetPreviews?: (names: string[]) => Promise<boolean>;
  onCaptureState?: (callback: (state: import('./dshowCapture').DshowState) => void) => () => void;
  /** What this window's live-source slides need main to receive (NDI, phones, ffmpeg captures). */
  liveSlideWatch?: (watch: import('./liveSource').LiveSlideWatch) => Promise<boolean>;
  /** Current desktop source id of a window found by its title, or ''. */
  resolveWindowSource?: (name: string) => Promise<string>;
  /** Windows "Projecting to this PC" (Miracast receiver) settings; false elsewhere. */
  openProjectionSettings?: () => Promise<boolean>;
  androidGetState?: () => Promise<import('./androidScreen').AndroidScreenState>;
  androidList?: () => Promise<import('./androidScreen').AndroidScreenState>;
  androidSetPreviews?: (serials: string[]) => Promise<boolean>;
  onAndroidState?: (callback: (state: import('./androidScreen').AndroidScreenState) => void) => () => void;
  // ── Blackmagic hardware: ATEM switcher on the network, camera control through it, USB panels ──
  atemGetState?: () => Promise<import('./blackmagic').AtemSnapshot>;
  /** Connects to the switcher at this address (IPv4 or host name); the state then follows on onAtemState. */
  atemConnect?: (address: string) => Promise<import('./blackmagic').AtemSnapshot>;
  atemDisconnect?: () => Promise<import('./blackmagic').AtemSnapshot>;
  /** Cut / auto / fade to black / program or preview input; false when not valid for the connected switcher. */
  atemCommand?: (command: import('./blackmagic').AtemCommand) => Promise<boolean>;
  /** Blackmagic camera control (iris, focus, white balance, gain) through the switcher. */
  atemCamera?: (command: import('./blackmagic').CameraCommand) => Promise<boolean>;
  onAtemState?: (callback: (snapshot: import('./blackmagic').AtemSnapshot) => void) => () => void;
  panelGetState?: () => Promise<import('./blackmagic').BlackmagicPanelState>;
  /** Speed Editor / ATEM Micro Panel over USB as slide, scene and switcher buttons. */
  panelSetEnabled?: (enabled: boolean) => Promise<import('./blackmagic').BlackmagicPanelState>;
  onPanelState?: (callback: (state: import('./blackmagic').BlackmagicPanelState) => void) => () => void;
  /** Panel buttons the control window carries out itself (studio scene takes). */
  onPanelAction?: (callback: (action: import('./blackmagic').PanelAction) => void) => () => void;
  /** Pictures of what the NDI outputs send; `live` gets every frame (the studio monitor), the rest a few per second. */
  ndiSetOutputPreviews?: (enabled: boolean, live?: string | null) => Promise<boolean>;
  onNdiOutputFrame?: (callback: (frame: import('./ndiStudio').NdiOutputFrameMessage) => void) => () => void;
  // ── Live streaming to platforms (keys go in, never come back out) ──
  liveGetSettings?: () => Promise<{ settings: import('./liveStream').LiveStreamSettings; persistsKeys: boolean }>;
  liveUpdateSettings?: (patch: Partial<Pick<import('./liveStream').LiveStreamSettings, 'source' | 'quality' | 'encoder' | 'videoKbps' | 'ffmpegPath' | 'verticalLayout'>>) => Promise<import('./liveStream').LiveStreamSettings>;
  liveSaveDestination?: (input: import('./liveStream').LiveDestinationInput) => Promise<import('./liveStream').LiveDestination>;
  liveRemoveDestination?: (id: string) => Promise<import('./liveStream').LiveStreamSettings>;
  liveFfmpegInfo?: (refresh?: boolean) => Promise<import('./liveStream').LiveFfmpegInfo>;
  liveChooseFfmpeg?: () => Promise<import('./liveStream').LiveFfmpegInfo | null>;
  liveGetStatus?: () => Promise<import('./liveStream').LiveStreamStatus>;
  liveStart?: () => Promise<import('./liveStream').LiveStreamStatus>;
  liveStop?: () => Promise<import('./liveStream').LiveStreamStatus>;
  /** Tries one destination again after it stopped with an error, while the stream runs. */
  liveRetryDestination?: (id: string) => Promise<boolean>;
  liveTest?: (id: string) => Promise<import('./liveStream').LiveTestResult>;
  onLiveStatus?: (callback: (status: import('./liveStream').LiveStreamStatus) => void) => () => void;
  onPptxImportProgress: (callback: (data: { current: number; total: number }) => void) => () => void;
  onPptxExportProgress: (callback: (data: { current: number; total: number }) => void) => () => void;

  selectMediaFolder?: () => Promise<string | null>;
  readMediaFolder?: (
    folderPath: string,
    options?: { recursive?: boolean; includeImages?: boolean; includeVideos?: boolean }
  ) => Promise<{ paths: string[]; missing: boolean } | null>;

  // Google Drive API
  driveSignIn: () => Promise<DriveStatus>;
  driveSignInCancel: () => Promise<void>;
  driveSignOut: () => Promise<void>;
  driveStatus: () => Promise<DriveStatus>;
  driveListFiles: () => Promise<DriveFile[]>;
  driveUpload: (name: string, content: string) => Promise<{ ok: boolean; id?: string; error?: string }>;
  driveSavePresentation: (content: string, name?: string) => Promise<{ ok: boolean; id?: string; error?: string }>;
  driveDownload: (fileId: string) => Promise<{ ok: boolean; data?: string; error?: string }>;
  driveDeleteFile: (fileId: string) => Promise<{ ok: boolean; error?: string }>;

  // Updater API
  getUpdaterInfo: () => Promise<{ version: string; updaterActive: boolean }>;
  checkForUpdates: () => Promise<{ ok: boolean; error?: string }>;
  downloadUpdate: () => Promise<{ ok: boolean; error?: string }>;
  installUpdate: () => Promise<boolean>;
  onUpdaterEvent: (callback: (event: import('./updaterEvents').UpdaterEvent) => void) => () => void;

  // Soniox real-time STT + translation
  sttGetStatus: () => Promise<SttStatus>;
  sttDeleteApiKey: () => Promise<{ ok: boolean; code?: string }>;
  openSonioxWebsite: () => Promise<{ ok: boolean }>;
  /** Opens the shipped third-party notices file, or the FFmpeg source download page. */
  openLegal: (what: 'notices' | 'ffmpeg-source') => Promise<{ ok: boolean }>;
  sttSetApiKey: (key: string) => Promise<{ ok: boolean; code?: string; message?: string }>;
  sttStart: (config: SttConfig) => Promise<{ ok: boolean; code?: string; message?: string }>;
  sttSendAudio: (chunk: ArrayBuffer | Uint8Array) => void;
  sttStop: () => Promise<{ ok: boolean }>;
  sttClear: () => Promise<void>;
  onSttEvent: (callback: (event: import('./stt').SttEvent) => void) => () => void;

  // Phone captions/translation share (LAN broadcast to phone browsers)
  shareStart: (subdomain?: string) => Promise<{ ok: boolean; url?: string; error?: string; localOnly?: boolean }>;
  shareStop: () => Promise<{ ok: boolean }>;
  sharePublish: (snapshot: import('./share').ShareSnapshot) => void;
  shareGetStatus: () => Promise<{ active: boolean; url: string; clientCount: number }>;
  onShareClientCount: (callback: (count: number) => void) => () => void;
  onShareNetworkChanged: (callback: (data: { url: string }) => void) => () => void;
  onRemoteUrlChanged: (callback: (data: { url: string }) => void) => () => void;

  selectAudioFolder: () => Promise<string | null>;
  youtubeMusicSearch: (query: string, cursor?: string) => Promise<import('./youtubeMusic').YouTubeSearchResponse>;
  youtubeMusicPlay: (id: string) => Promise<import('./youtubeMusic').YouTubePlayResponse>;
  youtubeMusicPrepare: (id: string) => Promise<{ ok: boolean }>;
  youtubeMusicOfflineStatus: (id: string) => Promise<import('./youtubeMusic').OfflineMusicStatus>;
  youtubeMusicDownload: (id: string) => Promise<import('./youtubeMusic').OfflineMusicStatus>;
  youtubeMusicCancelDownload: (id: string) => Promise<void>;
  youtubeMusicStop: (streamId?: string) => Promise<void>;
  readAudioFolder: (folderPath: string, recursive?: boolean) => Promise<{ paths: string[]; missing: boolean } | null>;
  selectAudioFile: () => Promise<string | null>;

  // Live-screen phone broadcast (view the live screen fullscreen on a phone)
  screenShareStart: () => Promise<{ ok: boolean; url?: string; error?: string }>;
  screenShareStop: () => Promise<{ ok: boolean }>;
  screenShareFrame: (frame: string) => void;
  screenShareGetStatus: () => Promise<{ active: boolean; url: string; clientCount: number }>;
  onScreenShareClientCount: (callback: (count: number) => void) => () => void;
  onScreenShareNetworkChanged: (callback: (data: { url: string }) => void) => () => void;
}
