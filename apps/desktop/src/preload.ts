import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";
import type {
  BrowserAnnotationEvent,
  BrowserUseOpenPanelRequest,
  DesktopAgentCursorStyle,
  DesktopBridge,
  DesktopComputerPreviewFrame,
  DesktopDiagnosticActivity,
  DesktopPointAskEvent,
  DesktopPointAskLayout,
  DesktopSurfaceZoomAction,
  PointAskShortcut,
  DesktopWindowTranslucency,
  ProductAnalyticsInput,
} from "@synara/contracts";
import { normalizeDesktopWsUrl, resolveDesktopWsUrlFromEnv } from "./desktopWsBridge";
import { DESKTOP_IPC_CHANNELS } from "./ipcChannels";
import {
  createContextMenuIconWireSender,
  createNotificationIconWireSender,
  encodeClipboardPngForIpc,
  encodeVoiceTranscriptionForIpc,
  type BrowserPreviewWireResult,
} from "./ipcWireCodec";
import {
  parseQuitConfirmationReference,
  parseQuitConfirmationResponse,
} from "./runningChatsQuitGuard";
import { createRendererIdleMemoryReclamation } from "./rendererIdleMemoryReclamation";

const IPC = DESKTOP_IPC_CHANNELS;
const contextMenuIconWireSender = createContextMenuIconWireSender();
const notificationIconWireSender = createNotificationIconWireSender();
const MAX_BROWSER_PREVIEW_CACHE_ENTRIES = 16;
type PreviewFrame = { readonly hash: string; readonly url: string };
const browserPreviewCache = new Map<string, { frame: PreviewFrame | undefined }>();

function clearBrowserPreviewCacheForTab(key: string): void {
  const existing = browserPreviewCache.get(key);
  if (existing?.frame) URL.revokeObjectURL(existing.frame.url);
  browserPreviewCache.delete(key);
}

function clearBrowserPreviewCacheForThread(threadId: string): void {
  const prefix = `${threadId}:`;
  for (const key of Array.from(browserPreviewCache.keys())) {
    if (key.startsWith(prefix)) {
      clearBrowserPreviewCacheForTab(key);
    }
  }
}

function clearAllBrowserPreviewCache(): void {
  for (const entry of browserPreviewCache.values()) {
    if (entry.frame) URL.revokeObjectURL(entry.frame.url);
  }
  browserPreviewCache.clear();
}

function beginBrowserPreviewCapture(key: string) {
  // Reserve a slot even for the first capture. A close, eviction or newer
  // request invalidates this exact slot while the IPC reply is in flight.
  const entry = { frame: browserPreviewCache.get(key)?.frame };
  browserPreviewCache.delete(key);
  while (browserPreviewCache.size >= MAX_BROWSER_PREVIEW_CACHE_ENTRIES) {
    const oldestKey = browserPreviewCache.keys().next();
    if (oldestKey.done) break;
    clearBrowserPreviewCacheForTab(oldestKey.value);
  }
  browserPreviewCache.set(key, entry);
  return entry;
}

ipcRenderer.on(IPC.browser.state, (_event, rawState: unknown) => {
  if (typeof rawState !== "object" || rawState === null) return;
  const state = rawState as {
    readonly threadId?: unknown;
    readonly open?: unknown;
    readonly tabs?: unknown;
  };
  if (typeof state.threadId !== "string") return;
  if (state.open === false) {
    clearBrowserPreviewCacheForThread(state.threadId);
    return;
  }
  if (!Array.isArray(state.tabs)) return;
  const activeTabIds = new Set<string>();
  for (const tab of state.tabs) {
    if (
      typeof tab === "object" &&
      tab !== null &&
      typeof (tab as { id?: unknown }).id === "string"
    ) {
      activeTabIds.add((tab as { id: string }).id);
    }
  }
  const prefix = `${state.threadId}:`;
  for (const key of Array.from(browserPreviewCache.keys())) {
    if (key.startsWith(prefix) && !activeTabIds.has(key.slice(prefix.length))) {
      clearBrowserPreviewCacheForTab(key);
    }
  }
});

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", clearAllBrowserPreviewCache);
}

async function captureBrowserPreviewViaIpc(input: {
  readonly threadId: string;
  readonly tabId: string;
}): Promise<string | null> {
  const key = `${input.threadId}:${input.tabId}`;
  const entry = beginBrowserPreviewCapture(key);
  const cached = entry.frame;
  const result = (await ipcRenderer.invoke(IPC.browser.capturePreview, {
    ...input,
    ...(cached ? { lastHash: cached.hash } : {}),
  })) as BrowserPreviewWireResult | string | null;
  if (browserPreviewCache.get(key) !== entry) return null;
  if (result === null) {
    clearBrowserPreviewCacheForTab(key);
    return null;
  }
  if (typeof result === "string") {
    return result;
  }
  if (result.kind === "unchanged") {
    return cached?.url ?? null;
  }
  const bytes = new Uint8Array(result.jpeg);
  const url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
  if (cached) URL.revokeObjectURL(cached.url);
  entry.frame = { hash: result.hash, url };
  return url;
}
// Live computerPreview.onFrame listeners in this renderer.
let computerPreviewListenerCount = 0;

interface PreloadBootConfig {
  readonly windowTranslucency: DesktopWindowTranslucency | null;
  readonly betaDiagnosticsEnabled: boolean;
  readonly hasStorageMigrationSnapshot: boolean;
  readonly rendererIdleMemoryReclamationEnabled: boolean;
}

function readPreloadBootConfig(): PreloadBootConfig | null {
  try {
    const prefix = "--synara-boot-config=";
    const rawArg = process.argv.find((arg) => arg.startsWith(prefix));
    if (!rawArg) return null;
    const base64 = rawArg.slice(prefix.length).replaceAll("-", "+").replaceAll("_", "/");
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
    const parsed = JSON.parse(atob(padded)) as Record<string, unknown>;
    const translucency =
      parsed.windowTranslucency === "native" || parsed.windowTranslucency === "compositor"
        ? parsed.windowTranslucency
        : null;
    return {
      windowTranslucency: translucency,
      betaDiagnosticsEnabled: parsed.betaDiagnosticsEnabled === true,
      hasStorageMigrationSnapshot: parsed.hasStorageMigrationSnapshot === true,
      rendererIdleMemoryReclamationEnabled: parsed.rendererIdleMemoryReclamationEnabled !== false,
    };
  } catch {
    return null;
  }
}

const preloadBootConfig = readPreloadBootConfig();
// The backend URL carries its auth token, so it is never a process argument.
// Read it once over IPC, then keep it current from the main process's pushes
// whenever it reserves a new backend endpoint (e.g. after a backend restart).
let cachedDesktopWsUrl: string | null = null;
ipcRenderer.on(IPC.wsUrl, (_event, nextUrl: unknown) => {
  cachedDesktopWsUrl = normalizeDesktopWsUrl(nextUrl);
});

function getDesktopWsUrl(): string | null {
  if (cachedDesktopWsUrl !== null) {
    return cachedDesktopWsUrl;
  }
  try {
    const ipcWsUrl = normalizeDesktopWsUrl(ipcRenderer.sendSync(IPC.wsUrl));
    if (ipcWsUrl !== null) {
      cachedDesktopWsUrl = ipcWsUrl;
      return ipcWsUrl;
    }
    return resolveDesktopWsUrlFromEnv(process.env);
  } catch {
    return resolveDesktopWsUrlFromEnv(process.env);
  }
}

function getWindowTranslucency(): DesktopWindowTranslucency | undefined {
  if (preloadBootConfig !== null) {
    return preloadBootConfig.windowTranslucency ?? undefined;
  }
  try {
    const value: unknown = ipcRenderer.sendSync(IPC.windowTranslucency);
    return value === "native" || value === "compositor" ? value : undefined;
  } catch {
    return undefined;
  }
}

const windowTranslucency = getWindowTranslucency();

function getBetaDiagnosticsBridge(): DesktopBridge["betaDiagnostics"] {
  try {
    const enabled =
      preloadBootConfig !== null
        ? preloadBootConfig.betaDiagnosticsEnabled
        : ipcRenderer.sendSync(IPC.betaDiagnostics.enabled) === true;
    if (!enabled) return undefined;
    return {
      rendererReady: () => ipcRenderer.send(IPC.betaDiagnostics.rendererReady),
      reportError: (error) => ipcRenderer.send(IPC.betaDiagnostics.reportError, error),
      reportIssue: (issue) => ipcRenderer.invoke(IPC.betaDiagnostics.reportIssue, issue),
      getReportStatus: (id) => ipcRenderer.invoke(IPC.betaDiagnostics.getReportStatus, id),
      recordActivity: (breadcrumb) =>
        ipcRenderer.send(IPC.betaDiagnostics.recordActivity, breadcrumb),
    };
  } catch {
    return undefined;
  }
}

function parseBrowserOpenPanelRequest(payload: unknown): BrowserUseOpenPanelRequest | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const threadId = (payload as { readonly threadId?: unknown }).threadId;
  if (typeof threadId !== "string" || threadId.trim().length === 0) {
    return null;
  }
  return { threadId: threadId as BrowserUseOpenPanelRequest["threadId"] };
}

// Structured clone delivers a Node Buffer as Uint8Array; the JSON-era
// {type:"Buffer",data:[...]} shape is normalized too so the listener always
// receives a plain Uint8Array.
function computerPreviewFrameBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (
    value !== null &&
    typeof value === "object" &&
    (value as { readonly type?: unknown }).type === "Buffer" &&
    Array.isArray((value as { readonly data?: unknown }).data)
  ) {
    return Uint8Array.from((value as { readonly data: readonly number[] }).data);
  }
  return null;
}

function parseComputerPreviewFrame(payload: unknown): DesktopComputerPreviewFrame | null {
  if (!payload || typeof payload !== "object") return null;
  const frame = payload as Record<string, unknown>;
  if (typeof frame.windowId !== "number" || !Number.isFinite(frame.windowId)) return null;
  if (typeof frame.seq !== "number" || !Number.isFinite(frame.seq)) return null;
  const jpeg = computerPreviewFrameBytes(frame.jpeg);
  if (!jpeg || jpeg.byteLength === 0) return null;
  return { windowId: frame.windowId, seq: frame.seq, jpeg };
}

function parseBrowserAnnotationEvent(payload: unknown): BrowserAnnotationEvent | null {
  if (!payload || typeof payload !== "object") return null;
  const event = payload as Record<string, unknown>;
  if (
    !["started", "cancelled", "document-changed", "markers-synced", "committed"].includes(
      String(event.kind),
    ) ||
    typeof event.threadId !== "string" ||
    typeof event.tabId !== "string" ||
    !event.document ||
    typeof event.document !== "object" ||
    !event.source ||
    typeof event.source !== "object"
  ) {
    return null;
  }
  const document = event.document as Record<string, unknown>;
  const source = event.source as Record<string, unknown>;
  if (
    typeof document.token !== "string" ||
    typeof document.key !== "string" ||
    typeof document.url !== "string" ||
    typeof source.url !== "string" ||
    typeof source.pageTitle !== "string"
  ) {
    return null;
  }
  return payload as BrowserAnnotationEvent;
}

const betaDiagnosticsBridge = getBetaDiagnosticsBridge();
const productAnalyticsBridge: DesktopBridge["productAnalytics"] = {
  getState: () => ipcRenderer.invoke(IPC.productAnalytics.getState),
  setEnabled: (enabled) => ipcRenderer.invoke(IPC.productAnalytics.setEnabled, enabled),
  track: (input: ProductAnalyticsInput) => ipcRenderer.send(IPC.productAnalytics.track, input),
};
let lastBrowserResize = -Infinity;
function recordBrowserActivity(activity: DesktopDiagnosticActivity): void {
  try {
    if (!betaDiagnosticsBridge?.recordActivity) return;
    if (activity === "browser.resize") {
      const now = Date.now();
      if (now - lastBrowserResize < 1_000) return;
      lastBrowserResize = now;
    }
    betaDiagnosticsBridge.recordActivity({ activity, phase: "started" });
  } catch {
    /* best effort */
  }
}

/** Subscribes a listener to one quit-confirmation channel and returns its teardown. */
function subscribeQuitConfirmation(
  channel: string,
  listener: (reference: { readonly requestId: string }) => void,
): () => void {
  const wrappedListener = (_event: Electron.IpcRendererEvent, payload: unknown) => {
    const reference = parseQuitConfirmationReference(payload);
    if (reference) listener(reference);
  };

  ipcRenderer.on(channel, wrappedListener);
  return () => {
    ipcRenderer.removeListener(channel, wrappedListener);
  };
}

interface ChromiumPerformanceMemory {
  readonly usedJSHeapSize: number;
  readonly totalJSHeapSize: number;
}

function sampleRendererMemory() {
  let jsHeapUsedBytes = 0;
  let jsHeapTotalBytes = 0;
  try {
    const perfMemory = (
      performance as Performance & { readonly memory?: ChromiumPerformanceMemory }
    ).memory;
    if (perfMemory) {
      jsHeapUsedBytes = perfMemory.usedJSHeapSize;
      jsHeapTotalBytes = perfMemory.totalJSHeapSize;
    }
  } catch {
    // ignore
  }
  let blinkTotalBytes = 0;
  try {
    const blinkInfo = (
      process as NodeJS.Process & {
        readonly getBlinkMemoryInfo?: () => { readonly total: number };
      }
    ).getBlinkMemoryInfo?.();
    if (blinkInfo && Number.isFinite(blinkInfo.total)) {
      blinkTotalBytes = Math.max(0, blinkInfo.total * 1024);
    }
  } catch {
    // ignore
  }
  let reclaimableWebCacheBytes = 0;
  try {
    const usage = webFrame.getResourceUsage();
    for (const bucket of Object.values(usage)) {
      if (bucket && typeof bucket.size === "number" && typeof bucket.liveSize === "number") {
        reclaimableWebCacheBytes += Math.max(0, bucket.size - bucket.liveSize);
      }
    }
  } catch {
    // ignore
  }
  return {
    jsHeapUsedBytes,
    jsHeapTotalBytes,
    blinkTotalBytes,
    reclaimableWebCacheBytes,
  };
}

const exposedGc =
  typeof (globalThis as { readonly gc?: unknown }).gc === "function"
    ? () => {
        (globalThis as unknown as { gc: () => void }).gc();
      }
    : null;

const rendererIdleReclamation = createRendererIdleMemoryReclamation({
  enabled: preloadBootConfig?.rendererIdleMemoryReclamationEnabled ?? true,
  sampleMemory: sampleRendererMemory,
  clearCache: () => webFrame.clearCache(),
  collectGarbage: exposedGc,
  scheduleIdle: (run) => {
    if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(() => run(), { timeout: 2_000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = setTimeout(run, 0);
    return () => clearTimeout(timer);
  },
});

const memoryReclamationBridge: NonNullable<DesktopBridge["memoryReclamation"]> = {
  notifyCandidate: () => rendererIdleReclamation.notifyCandidate(),
  setBusy: (busy) => rendererIdleReclamation.setBusy(busy),
};

contextBridge.exposeInMainWorld("desktopBridge", {
  productAnalytics: productAnalyticsBridge,
  ...(betaDiagnosticsBridge ? { betaDiagnostics: betaDiagnosticsBridge } : {}),
  memoryReclamation: memoryReclamationBridge,
  getWsUrl: getDesktopWsUrl,
  whenBackendReady: () => ipcRenderer.invoke(IPC.backendReady),
  remoteResourceUrl: (hostId, reference) =>
    ipcRenderer.sendSync(IPC.remoteResourceUrl, hostId, reference),
  // Absolute path for OS-dropped File objects (folders with spaces/parens, etc.).
  getPathForFile: (file: File) => {
    try {
      const path = webUtils.getPathForFile(file);
      return typeof path === "string" && path.trim().length > 0 ? path : null;
    } catch {
      return null;
    }
  },
  pickFolder: () => ipcRenderer.invoke(IPC.pickFolder),
  saveFile: (input) => ipcRenderer.invoke(IPC.saveFile, input),
  confirm: (message) => ipcRenderer.invoke(IPC.confirm, message),
  setTheme: (theme) => ipcRenderer.invoke(IPC.setTheme, theme),
  setWindowMaterial: (input) => ipcRenderer.invoke(IPC.setWindowMaterial, input),
  ...(windowTranslucency ? { windowTranslucency } : {}),
  getAppIcon: () => ipcRenderer.invoke(IPC.getAppIcon),
  setAppIcon: (icon) => ipcRenderer.invoke(IPC.setAppIcon, icon),
  showContextMenu: (items, position) =>
    ipcRenderer.invoke(IPC.contextMenu, contextMenuIconWireSender.encode(items), position),
  openExternal: (url: string) => ipcRenderer.invoke(IPC.openExternal, url),
  safariAccess: {
    getInfo: () => ipcRenderer.invoke(IPC.safariAccess.getInfo),
    openSettings: () => ipcRenderer.invoke(IPC.safariAccess.openSettings),
    revealApp: () => ipcRenderer.invoke(IPC.safariAccess.revealApp),
  },
  showInFolder: (path: string) => ipcRenderer.invoke(IPC.showInFolder, path),
  shell: {
    showInFolder: (path: string) => ipcRenderer.invoke(IPC.showInFolder, path),
  },
  clipboard: {
    writeImagePngDataUrl: (dataUrl: string) =>
      ipcRenderer.invoke(IPC.clipboardWriteImage, encodeClipboardPngForIpc(dataUrl)),
  },
  windowControls: {
    minimize: () => ipcRenderer.invoke(IPC.windowMinimize),
    toggleMaximize: () => ipcRenderer.invoke(IPC.windowToggleMaximize),
    close: () => ipcRenderer.invoke(IPC.windowClose),
    getState: () => ipcRenderer.invoke(IPC.windowGetState),
    onState: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => {
        if (typeof state !== "object" || state === null) return;
        listener(state as Parameters<typeof listener>[0]);
      };

      ipcRenderer.on(IPC.windowState, wrappedListener);
      return () => {
        ipcRenderer.removeListener(IPC.windowState, wrappedListener);
      };
    },
  },
  customTitleBar: {
    getState: () => ipcRenderer.invoke(IPC.customTitleBarGetState),
    setPreference: (enabled) => ipcRenderer.invoke(IPC.customTitleBarSetPreference, enabled),
    setRoundedCorners: (enabled) =>
      ipcRenderer.invoke(IPC.customTitleBarSetRoundedCorners, enabled),
    relaunch: () => ipcRenderer.invoke(IPC.customTitleBarRelaunch),
  },
  keepAwake: {
    getState: () => ipcRenderer.invoke(IPC.keepAwake.getState),
    setEnabled: (enabled) => ipcRenderer.invoke(IPC.keepAwake.setEnabled, enabled),
    setRemoteAccessAllowed: (allowed) =>
      ipcRenderer.invoke(IPC.keepAwake.setRemoteAccessAllowed, allowed),
  },
  computerPreview: {
    onFrame: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        const frame = parseComputerPreviewFrame(payload);
        if (frame) listener(frame);
      };

      ipcRenderer.on(IPC.computerPreviewFrame, wrappedListener);
      // A frame listener is the preview's demand signal: the main process runs
      // the native capture helper only while this window has one.
      computerPreviewListenerCount += 1;
      if (computerPreviewListenerCount === 1) ipcRenderer.send(IPC.computerPreviewSubscribe);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        ipcRenderer.removeListener(IPC.computerPreviewFrame, wrappedListener);
        computerPreviewListenerCount -= 1;
        if (computerPreviewListenerCount === 0) ipcRenderer.send(IPC.computerPreviewUnsubscribe);
      };
    },
  },
  // The renderer mirrors the agent cursor colors on change; the main process
  // owns persistence and the live push to a running driver generation.
  computer: {
    setCursorStyle: (style: DesktopAgentCursorStyle | null) =>
      ipcRenderer.invoke(IPC.computerSetCursorStyle, style),
  },
  audioLevel: {
    setSource: (source, microphoneId) =>
      ipcRenderer.invoke(IPC.audioLevel.setSource, source, microphoneId ?? null),
    listMicrophones: () => ipcRenderer.invoke(IPC.audioLevel.listMicrophones),
    onLevel: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, level: unknown) => {
        if (typeof level !== "number" || !Number.isFinite(level)) return;
        listener(level);
      };

      ipcRenderer.on(IPC.audioLevel.level, wrappedListener);
      return () => {
        ipcRenderer.removeListener(IPC.audioLevel.level, wrappedListener);
      };
    },
  },
  onMenuAction: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, action: unknown) => {
      if (typeof action !== "string") return;
      listener(action);
    };

    ipcRenderer.on(IPC.menuAction, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IPC.menuAction, wrappedListener);
    };
  },
  setMenuShortcuts: (shortcuts) => ipcRenderer.invoke(IPC.setMenuShortcuts, shortcuts),
  setAttentionBadgeCount: (count) => ipcRenderer.send(IPC.setAttentionBadgeCount, count),
  onQuitConfirmationRequest: (listener) =>
    subscribeQuitConfirmation(IPC.quitConfirmationRequest, listener),
  replyQuitConfirmation: (response) => {
    const parsed = parseQuitConfirmationResponse(response);
    if (!parsed) return;
    ipcRenderer.send(IPC.quitConfirmationResponse, parsed);
  },
  beginQuitConfirmation: (reference) => {
    const parsed = parseQuitConfirmationReference(reference);
    if (!parsed) return Promise.resolve(false);
    return ipcRenderer.invoke(IPC.quitConfirmationBegin, parsed);
  },
  onQuitConfirmationRepeat: (listener) =>
    subscribeQuitConfirmation(IPC.quitConfirmationRepeat, listener),
  onQuitConfirmationWithdrawn: (listener) =>
    subscribeQuitConfirmation(IPC.quitConfirmationWithdrawn, listener),
  getZoomFactor: () => {
    const factor = webFrame.getZoomFactor();
    return typeof factor === "number" && Number.isFinite(factor) && factor > 0 ? factor : 1;
  },
  onZoomFactorChange: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, factor: unknown) => {
      if (typeof factor !== "number" || !Number.isFinite(factor) || factor <= 0) return;
      listener(factor);
    };

    ipcRenderer.on(IPC.zoomFactorChanged, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IPC.zoomFactorChanged, wrappedListener);
    };
  },
  getUpdateState: () => ipcRenderer.invoke(IPC.updateGetState),
  checkForUpdates: () => ipcRenderer.invoke(IPC.updateCheck),
  downloadUpdate: () => ipcRenderer.invoke(IPC.updateDownload),
  installUpdate: () => ipcRenderer.invoke(IPC.updateInstall),
  onUpdateState: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => {
      if (typeof state !== "object" || state === null) return;
      listener(state as Parameters<typeof listener>[0]);
    };

    ipcRenderer.on(IPC.updateState, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IPC.updateState, wrappedListener);
    };
  },
  // Point and ask leans on the macOS AppSnap helper; other platforms do not offer it.
  ...(process.platform === "darwin"
    ? {
        pointAsk: {
          setEnabled: (enabled: boolean, shortcut: PointAskShortcut) =>
            ipcRenderer.invoke(IPC.pointAsk.setEnabled, enabled, shortcut),
          onEvent: (listener: (event: DesktopPointAskEvent) => void) => {
            const wrappedListener = (_event: Electron.IpcRendererEvent, event: unknown) => {
              if (typeof event !== "object" || event === null) return;
              listener(event as DesktopPointAskEvent);
            };
            ipcRenderer.on(IPC.pointAsk.event, wrappedListener);
            return () => ipcRenderer.removeListener(IPC.pointAsk.event, wrappedListener);
          },
          present: (input: DesktopPointAskLayout) =>
            ipcRenderer.invoke(IPC.pointAsk.present, input),
          select: (requestId: string) => ipcRenderer.invoke(IPC.pointAsk.select, requestId),
          dismiss: (requestId: string) => ipcRenderer.invoke(IPC.pointAsk.dismiss, requestId),
          openSynara: () => ipcRenderer.invoke(IPC.pointAsk.openSynara),
        },
      }
    : {}),
  surfaces: {
    prepare: (surfaceId: string, onTop: boolean) =>
      ipcRenderer.invoke(IPC.surfaces.prepare, surfaceId, onTop),
    setAlwaysOnTop: (surfaceId: string, onTop: boolean) =>
      ipcRenderer.invoke(IPC.surfaces.setAlwaysOnTop, surfaceId, onTop),
    showMain: () => ipcRenderer.invoke(IPC.surfaces.showMain),
    setHeight: (surfaceId: string, height: number) =>
      ipcRenderer.invoke(IPC.surfaces.setHeight, surfaceId, height),
    onZoomShortcut: (listener: (surfaceId: string, action: DesktopSurfaceZoomAction) => void) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, id: unknown, action: unknown) => {
        if (typeof id !== "string") return;
        if (action !== "zoomIn" && action !== "zoomOut" && action !== "resetZoom") return;
        listener(id, action);
      };
      ipcRenderer.on(IPC.surfaces.zoom, wrappedListener);
      return () => ipcRenderer.removeListener(IPC.surfaces.zoom, wrappedListener);
    },
    onWindowGone: (listener: (surfaceId: string, how: "closed" | "lost") => void) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, id: unknown, how: unknown) => {
        if (typeof id === "string" && (how === "closed" || how === "lost")) listener(id, how);
      };
      ipcRenderer.on(IPC.surfaces.gone, wrappedListener);
      return () => ipcRenderer.removeListener(IPC.surfaces.gone, wrappedListener);
    },
  },
  notifications: {
    isSupported: () => ipcRenderer.invoke(IPC.notificationsIsSupported),
    show: (input) =>
      ipcRenderer.invoke(IPC.notificationsShow, notificationIconWireSender.encode(input)),
  },
  appSnap: {
    captureCurrentApp: (requestId) => ipcRenderer.invoke(IPC.appSnap.captureCurrentApp, requestId),
    cancelCapture: (requestId) => ipcRenderer.invoke(IPC.appSnap.cancelCapture, requestId),
    getState: (permissions) => ipcRenderer.invoke(IPC.appSnap.getState, permissions),
    setEnabled: (enabled) => ipcRenderer.invoke(IPC.appSnap.setEnabled, enabled),
    checkShortcut: (shortcut) => ipcRenderer.invoke(IPC.appSnap.checkShortcut, shortcut),
    setShortcut: (shortcut) => ipcRenderer.invoke(IPC.appSnap.setShortcut, shortcut),
    requestPermissions: (permissions) =>
      ipcRenderer.invoke(IPC.appSnap.requestPermissions, permissions),
    startPermissionSetup: (permissions) =>
      ipcRenderer.invoke(IPC.appSnap.startPermissionSetup, permissions),
    listPendingCaptures: () => ipcRenderer.invoke(IPC.appSnap.listPendingCaptures),
    acknowledgeCapture: (captureId) =>
      ipcRenderer.invoke(IPC.appSnap.acknowledgeCapture, captureId),
    listWindows: () => ipcRenderer.invoke(IPC.appSnap.listWindows),
    captureWindow: (input) => ipcRenderer.invoke(IPC.appSnap.captureWindow, input),
    openPermissionSettings: (pane) => ipcRenderer.invoke(IPC.appSnap.openPermissionSettings, pane),
    restartApp: () => ipcRenderer.invoke(IPC.appSnap.restartApp),
    showPermissionGuide: (pane) => ipcRenderer.invoke(IPC.appSnap.showPermissionGuide, pane),
    hidePermissionGuide: () => ipcRenderer.invoke(IPC.appSnap.hidePermissionGuide),
    onPermissionGuideState: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => {
        if (typeof state !== "string") return;
        listener(state as Parameters<typeof listener>[0]);
      };
      ipcRenderer.on(IPC.appSnap.permissionGuideState, wrappedListener);
      return () => ipcRenderer.removeListener(IPC.appSnap.permissionGuideState, wrappedListener);
    },
    onCaptured: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, capture: unknown) => {
        if (typeof capture !== "object" || capture === null) return;
        listener(capture as Parameters<typeof listener>[0]);
      };
      ipcRenderer.on(IPC.appSnap.captured, wrappedListener);
      return () => ipcRenderer.removeListener(IPC.appSnap.captured, wrappedListener);
    },
    onError: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, error: unknown) => {
        if (typeof error !== "object" || error === null) return;
        listener(error as Parameters<typeof listener>[0]);
      };
      ipcRenderer.on(IPC.appSnap.error, wrappedListener);
      return () => ipcRenderer.removeListener(IPC.appSnap.error, wrappedListener);
    },
    onState: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => {
        if (typeof state !== "object" || state === null) return;
        listener(state as Parameters<typeof listener>[0]);
      };
      ipcRenderer.on(IPC.appSnap.state, wrappedListener);
      return () => ipcRenderer.removeListener(IPC.appSnap.state, wrappedListener);
    },
  },
  storageMigration: {
    readSnapshot: () =>
      preloadBootConfig !== null && !preloadBootConfig.hasStorageMigrationSnapshot
        ? null
        : ipcRenderer.sendSync(IPC.storageMigration.read),
    acknowledgeSnapshot: () => ipcRenderer.invoke(IPC.storageMigration.acknowledge),
  },
  server: {
    transcribeVoice: (input) =>
      ipcRenderer.invoke(IPC.transcribeVoice, encodeVoiceTranscriptionForIpc(input)),
  },
  browser: {
    vault: {
      snapshot: () => ipcRenderer.invoke(IPC.browser.vault.snapshot),
      configure: (input) => ipcRenderer.invoke(IPC.browser.vault.configure, input),
      remove: (id) => ipcRenderer.invoke(IPC.browser.vault.remove, id),
      respond: (input) => ipcRenderer.invoke(IPC.browser.vault.respond, input),
      setupMaster: (password) => ipcRenderer.invoke(IPC.browser.vault.setupMaster, password),
      unlock: (password) => ipcRenderer.invoke(IPC.browser.vault.unlock, password),
      lock: () => ipcRenderer.invoke(IPC.browser.vault.lock),
      reveal: (input) => ipcRenderer.invoke(IPC.browser.vault.reveal, input),
      cookieSources: () => ipcRenderer.invoke(IPC.browser.vault.cookieSources),
      cookieProfiles: (browser) => ipcRenderer.invoke(IPC.browser.vault.cookieProfiles, browser),
      importCookies: (input) => ipcRenderer.invoke(IPC.browser.vault.importCookies, input),
      onChanged: (listener) => {
        const wrapped = () => listener();
        ipcRenderer.on(IPC.browser.vault.changed, wrapped);
        return () => {
          ipcRenderer.removeListener(IPC.browser.vault.changed, wrapped);
        };
      },
    },
    open: (input) => {
      recordBrowserActivity("browser.open");
      return ipcRenderer.invoke(IPC.browser.open, input);
    },
    close: (input) => {
      clearBrowserPreviewCacheForThread(input.threadId);
      return ipcRenderer.invoke(IPC.browser.close, input);
    },
    hide: (input) => {
      clearBrowserPreviewCacheForThread(input.threadId);
      return ipcRenderer.invoke(IPC.browser.hide, input);
    },
    getState: (input) => ipcRenderer.invoke(IPC.browser.getState, input),
    setPanelBounds: async (input) => {
      recordBrowserActivity("browser.resize");
      ipcRenderer.send(IPC.browser.setBounds, input);
    },
    attachWebview: (input) => ipcRenderer.invoke(IPC.browser.attachWebview, input),
    detachWebview: (input) => ipcRenderer.invoke(IPC.browser.detachWebview, input),
    copyLink: (input) => ipcRenderer.invoke(IPC.browser.requestCopyLink, input),
    copyScreenshotToClipboard: (input) =>
      ipcRenderer.invoke(IPC.browser.copyScreenshotToClipboard, input),
    captureScreenshot: (input) => ipcRenderer.invoke(IPC.browser.captureScreenshot, input),
    capturePreview: (input) => captureBrowserPreviewViaIpc(input),
    navigate: (input) => {
      recordBrowserActivity("browser.navigate");
      return ipcRenderer.invoke(IPC.browser.navigate, input);
    },
    reload: (input) => ipcRenderer.invoke(IPC.browser.reload, input),
    goBack: (input) => ipcRenderer.invoke(IPC.browser.goBack, input),
    goForward: (input) => ipcRenderer.invoke(IPC.browser.goForward, input),
    newTab: (input) => ipcRenderer.invoke(IPC.browser.newTab, input),
    closeTab: (input) => {
      clearBrowserPreviewCacheForTab(`${input.threadId}:${input.tabId}`);
      return ipcRenderer.invoke(IPC.browser.closeTab, input);
    },
    selectTab: (input) => ipcRenderer.invoke(IPC.browser.selectTab, input),
    openDevTools: (input) => ipcRenderer.invoke(IPC.browser.openDevTools, input),
    annotations: {
      start: (input) => ipcRenderer.invoke(IPC.browser.annotations.start, input),
      cancel: (input) => ipcRenderer.invoke(IPC.browser.annotations.cancel, input),
      syncMarkers: (input) => ipcRenderer.invoke(IPC.browser.annotations.syncMarkers, input),
      onEvent: (listener) => {
        const wrappedListener = (_event: Electron.IpcRendererEvent, payload: unknown) => {
          const annotationEvent = parseBrowserAnnotationEvent(payload);
          if (annotationEvent) listener(annotationEvent);
        };
        ipcRenderer.on(IPC.browser.annotations.event, wrappedListener);
        return () => ipcRenderer.removeListener(IPC.browser.annotations.event, wrappedListener);
      },
    },
    onState: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => {
        if (typeof state !== "object" || state === null) return;
        listener(state as Parameters<typeof listener>[0]);
      };

      ipcRenderer.on(IPC.browser.state, wrappedListener);
      return () => {
        ipcRenderer.removeListener(IPC.browser.state, wrappedListener);
      };
    },
    onBrowserUseOpenPanelRequest: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        const request = parseBrowserOpenPanelRequest(payload);
        if (request) {
          listener(request);
        }
      };
      ipcRenderer.on(IPC.browser.requestOpenPanel, wrappedListener);
      return () => {
        ipcRenderer.removeListener(IPC.browser.requestOpenPanel, wrappedListener);
      };
    },
    onBrowserCopyLink: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        if (typeof payload !== "object" || payload === null) return;
        listener(payload as Parameters<typeof listener>[0]);
      };
      ipcRenderer.on(IPC.browser.copyLink, wrappedListener);
      return () => {
        ipcRenderer.removeListener(IPC.browser.copyLink, wrappedListener);
      };
    },
  },
} satisfies DesktopBridge);

// Event-driven idle reclamation (V8/Oilpan GC + decoded Blink WebCache) when
// settled after navigation/work or after the window stays hidden. Zero timers
// remain armed at rest.
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    rendererIdleReclamation.onVisibilityChange(document.visibilityState === "hidden");
  });
}
if (typeof window !== "undefined") {
  const onRouteNavigation = () => rendererIdleReclamation.notifyCandidate();
  window.addEventListener("hashchange", onRouteNavigation, { passive: true });
  window.addEventListener("popstate", onRouteNavigation, { passive: true });
  let lastInputSampleAt = Number.NEGATIVE_INFINITY;
  const onUserInput = () => {
    const now = Date.now();
    if (now - lastInputSampleAt < 1_000) return;
    lastInputSampleAt = now;
    rendererIdleReclamation.recordUserInput();
  };
  window.addEventListener("keydown", onUserInput, { passive: true, capture: true });
  window.addEventListener("pointerdown", onUserInput, { passive: true, capture: true });
  window.addEventListener("wheel", onUserInput, { passive: true, capture: true });
}
