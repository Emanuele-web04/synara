import { ThreadId } from "@synara/contracts";
import type { WebContents } from "electron";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { BrowserAutomationVisibleRuntime, DesktopBrowserManager } from "../browserManager";
import { DesktopBrowserAutomationHost } from "./desktopBrowserAutomationHost";
import { BrowserAutomationHostError } from "./hostErrors";
import { runBetterwright } from "./betterwrightRuntime";
import { BrowserVault } from "./browserVault";

vi.mock("./betterwrightRuntime", () => ({ runBetterwright: vi.fn() }));

vi.mock("electron", () => ({
  app: { getPath: () => "/isolated/synara/userdata" },
  webContents: { getFocusedWebContents: () => null },
}));

const THREAD_ID = ThreadId.makeUnsafe("thread-automation-1");
const OTHER_THREAD_ID = ThreadId.makeUnsafe("thread-automation-2");
const TAB_ID = "b33b993d-6ac0-4a39-978a-824c12d47e8b";
const OPENED_TAB_ID = "018f4f7a-4b2a-7c10-8d6e-4c1ac7b92f31";

type SendCommand = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

const createWebContents = () => {
  let url = "https://example.test/";
  const debuggerEvents = new EventEmitter();
  const webContentsEvents = new EventEmitter();
  const emitNavigation = (nextUrl: string) => {
    const loaderId = `loader-${crypto.randomUUID()}`;
    queueMicrotask(() => {
      url = nextUrl;
      debuggerEvents.emit("message", {}, "Network.requestWillBeSent", {
        requestId: loaderId,
        frameId: "main-frame",
        loaderId,
        type: "Document",
        request: { url: nextUrl },
      });
      debuggerEvents.emit("message", {}, "Page.frameNavigated", {
        frame: { id: "main-frame", loaderId, url: nextUrl },
      });
      debuggerEvents.emit("message", {}, "Page.lifecycleEvent", {
        frameId: "main-frame",
        loaderId,
        name: "DOMContentLoaded",
      });
      debuggerEvents.emit("message", {}, "Page.lifecycleEvent", {
        frameId: "main-frame",
        loaderId,
        name: "load",
      });
      debuggerEvents.emit("message", {}, "Network.loadingFinished", { requestId: loaderId });
    });
    return { frameId: "main-frame", loaderId };
  };
  const sendCommand = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === "Page.navigate") {
      return emitNavigation(String(params?.url ?? url));
    }
    if (method === "Page.getLayoutMetrics") {
      return { cssLayoutViewport: { clientWidth: 1024, clientHeight: 768 } };
    }
    if (method === "Runtime.evaluate") {
      return {
        result: {
          value: {
            url,
            title: "Example",
            readyState: "complete",
            deviceScaleFactor: 1,
          },
        },
      };
    }
    if (method === "Page.getFrameTree") {
      return { frameTree: { frame: { id: "main-frame", url } } };
    }
    return {};
  });
  return {
    once: webContentsEvents.once.bind(webContentsEvents),
    removeListener: webContentsEvents.removeListener.bind(webContentsEvents),
    isDestroyed: () => false,
    id: 101,
    getZoomFactor: vi.fn(() => 1),
    setZoomFactor: vi.fn(),
    getURL: () => url,
    loadURL: vi.fn(async (nextUrl: string) => {
      url = nextUrl;
    }),
    debugger: {
      isAttached: () => true,
      attach: vi.fn(),
      sendCommand,
      on: debuggerEvents.on.bind(debuggerEvents),
      off: debuggerEvents.off.bind(debuggerEvents),
      removeListener: debuggerEvents.removeListener.bind(debuggerEvents),
    },
    emitDebuggerMessage: (method: string, params: Record<string, unknown>) => {
      debuggerEvents.emit("message", {}, method, params);
    },
  } as unknown as WebContents & {
    loadURL: ReturnType<typeof vi.fn>;
    emitDebuggerMessage(method: string, params: Record<string, unknown>): void;
  };
};

const createManager = () => {
  const webContents = createWebContents();
  const getVisibleAutomationRuntime = vi.fn(
    (_input: { threadId: ThreadId; tabId: string }) =>
      ({
        threadId: THREAD_ID,
        tabId: TAB_ID,
        webContents,
      }) satisfies BrowserAutomationVisibleRuntime,
  );
  const state = {
    threadId: THREAD_ID,
    version: 1,
    open: true,
    activeTabId: TAB_ID as string | null,
    tabs: [
      {
        id: TAB_ID,
        url: "https://example.test/",
        title: "Example",
        status: "live" as const,
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
        faviconUrl: null,
        lastCommittedUrl: "https://example.test/" as string | null,
        lastError: null,
      },
    ],
    lastError: null,
  };
  const manager = {
    isAnnotationInteractive: vi.fn(() => false),
    isHumanBrowserOperationActive: vi.fn(() => false),
    getState: vi.fn(() => state),
    getAutomationHumanControlEpoch: vi.fn(() => 0),
    subscribeAutomationHumanControl: vi.fn(
      (_threadId: ThreadId, _listener: () => void) => () => undefined,
    ),
    trackAutomationWindowOpen: vi.fn(
      (_input: { threadId: ThreadId; tabId: string }, _listener: (event: unknown) => void) => () =>
        undefined,
    ),
    trackAutomationDownload: vi.fn(
      (_input: { threadId: ThreadId; tabId: string }, _listener: (event: unknown) => void) => () =>
        undefined,
    ),
    selectAutomationTab: vi.fn(() => state),
    prepareAutomationTab: vi.fn(() => state),
    prepareAutomationNavigation: vi.fn(() => state),
    resolveAnnotationNavigationTarget: vi.fn(({ annotationId }: { annotationId: string }) =>
      annotationId === "annotation-page"
        ? {
            tabId: TAB_ID,
            url: "https://example.test/private?token=local-only",
          }
        : null,
    ),
    getVisibleAutomationRuntime,
    getAutomationRuntime: vi.fn((input: { threadId: ThreadId; tabId: string }) =>
      Promise.resolve(getVisibleAutomationRuntime(input)),
    ),
    closeAutomationTab: vi.fn(() => ({ ...state, activeTabId: null, tabs: [] })),
  };
  return { manager: manager as unknown as DesktopBrowserManager, raw: manager, webContents };
};

describe("DesktopBrowserAutomationHost", () => {
  it("preserves native screenshot bytes while redacting metadata and untrusted image-shaped data", async () => {
    const home = await mkdtemp(join(tmpdir(), "synara-screenshot-redaction-"));
    const vault = new BrowserVault(home);
    const { manager, webContents } = createManager();
    const host = new DesktopBrowserAutomationHost(manager, { vault });
    const data =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1eQAAAAASUVORK5CYII=";
    const png = Buffer.from(data, "base64");
    Object.assign(webContents, {
      getURL: () => "https://example.test/AAA",
      capturePage: vi.fn(async () => ({
        toPNG: () => png,
        getSize: () => ({ width: 1, height: 1 }),
      })),
    });
    try {
      await vault.snapshot();
      vault.trackSecret("AAA");
      const screenshot = (await host.executeTool({
        sessionId: "screenshot-redaction",
        provider: "claudeAgent",
        threadId: THREAD_ID,
        name: "browser_screenshot",
        arguments: {},
      })) as { image: { data: string }; structuredContent: { url: string } };
      expect(screenshot.image.data).toBe(data);
      expect(Buffer.from(screenshot.image.data, "base64")).toEqual(png);
      expect(screenshot.structuredContent.url).toBe("https://example.test/[REDACTED_PASSWORD]");

      const untrusted = { type: "image", data };
      vi.mocked(runBetterwright).mockReset().mockResolvedValueOnce(untrusted);
      const run = (await host.executeTool({
        sessionId: "screenshot-redaction",
        provider: "claudeAgent",
        threadId: THREAD_ID,
        name: "browser_run",
        arguments: { code: "return image" },
      })) as { value: { data: string } };
      expect(run.value.data).toContain("[REDACTED_PASSWORD]");
      expect(untrusted.data).toBe(data);
    } finally {
      await host.dispose();
      await vault.dispose();
      await rm(home, { recursive: true, force: true });
    }
  });

  it.each([45000, 60000])(
    "rejects invalid timeout before running the browser (%s)",
    async (timeoutMs) => {
      const { manager } = createManager();
      const host = new DesktopBrowserAutomationHost(manager);
      vi.mocked(runBetterwright).mockReset();
      await expect(
        host.executeTool({
          sessionId: "bounds",
          provider: "codex",
          threadId: THREAD_ID,
          name: "browser_run",
          arguments: { timeoutMs, code: "return null" },
        }),
      ).rejects.toMatchObject({
        browserError: { code: "BrowserInvalidTimeout", effectMayHaveCommitted: false },
      });
      expect(runBetterwright).not.toHaveBeenCalled();
      await host.dispose();
    },
  );

  it("preserves safe credential recovery guidance from the runtime", async () => {
    const { manager } = createManager();
    const host = new DesktopBrowserAutomationHost(manager);
    vi.mocked(runBetterwright)
      .mockReset()
      .mockRejectedValueOnce(
        new BrowserAutomationHostError({
          code: "BrowserCredentialTargetRequired",
          phase: "evaluate",
          retryable: false,
          effectMayHaveCommitted: true,
        }),
      );
    await expect(
      host.executeTool({
        sessionId: "credential-error",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_run",
        arguments: { code: "await credentials.generateAndFill()" },
      }),
    ).rejects.toMatchObject({
      browserError: {
        code: "BrowserCredentialTargetRequired",
        effectMayHaveCommitted: true,
        message: expect.stringContaining("sign in manually"),
      },
    });
    await host.dispose();
  });

  it("runs Betterwright in the authorized tab and replays a completed batch only once", async () => {
    const { manager, webContents, raw } = createManager();
    const host = new DesktopBrowserAutomationHost(manager);
    vi.mocked(runBetterwright).mockReset().mockResolvedValue({ answer: 42 });
    const request = {
      sessionId: "session-betterwright",
      provider: "codex",
      threadId: THREAD_ID,
      name: "browser_run" as const,
      arguments: { code: "return {answer: 42}", idempotencyKey: "run-1" },
    };
    const result = await host.executeTool(request);
    expect(result).toMatchObject({ tabId: TAB_ID, value: { answer: 42 }, serializedByteCount: 13 });
    expect(await host.executeTool(request)).toEqual(result);
    expect(runBetterwright).toHaveBeenCalledTimes(1);
    expect(runBetterwright).toHaveBeenCalledWith(
      expect.objectContaining({
        contents: webContents,
        home: "/isolated/synara/userdata/browser-engine",
        code: "return {answer: 42}",
      }),
    );
    expect(raw.trackAutomationDownload).toHaveBeenCalled();
    await host.dispose();
  });

  it("sanitizes Betterwright failures and rejects unbounded batch results", async () => {
    const { manager } = createManager();
    const host = new DesktopBrowserAutomationHost(manager);
    vi.mocked(runBetterwright).mockReset().mockRejectedValueOnce(new Error("private-password"));
    const request = {
      sessionId: "batch-errors",
      provider: "codex",
      threadId: THREAD_ID,
      name: "browser_run" as const,
      arguments: { code: "return null" },
    };
    const withheld = await host.executeTool(request).catch((error: unknown) => error);
    expect(withheld).toMatchObject({
      browserError: {
        code: "BrowserEvaluationFailed",
        cause: { message: expect.stringContaining("failed outside the script") },
      },
    });
    expect(JSON.stringify(withheld)).not.toContain("private-password");
    vi.mocked(runBetterwright).mockRejectedValueOnce(new Error("Browser target is unavailable."));
    await expect(host.executeTool(request)).rejects.toMatchObject({
      browserError: {
        code: "BrowserEvaluationFailed",
        cause: { message: "Browser target is unavailable." },
      },
    });
    vi.mocked(runBetterwright).mockResolvedValueOnce("x".repeat(262_145));
    await expect(
      host.executeTool({ ...request, arguments: { code: "return 'large'" } }),
    ).rejects.toMatchObject({ browserError: { code: "BrowserEvaluationResultTooLarge" } });
    await host.dispose();
  });

  it("blocks new DOM tools while a human annotation picker is interactive", async () => {
    const { manager, raw } = createManager();
    raw.isAnnotationInteractive.mockReturnValue(true);
    const host = new DesktopBrowserAutomationHost(manager);

    await expect(
      host.executeTool({
        sessionId: "annotation-takeover",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_logs",
        arguments: {},
      }),
    ).rejects.toMatchObject({
      browserError: { code: "BrowserInterruptedByHuman" },
    });
    await expect(
      host.executeTool({
        sessionId: "annotation-status",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_status",
        arguments: {},
      }),
    ).resolves.toMatchObject({ available: true });
  });

  it("allows scoped browser tools without an authorization prompt", async () => {
    const { manager } = createManager();
    const host = new DesktopBrowserAutomationHost(manager);

    await expect(
      host.executeTool({
        sessionId: "session-1",
        provider: "claude",
        threadId: THREAD_ID,
        name: "browser_status",
        arguments: {},
      }),
    ).resolves.toMatchObject({ authorization: "not-required", assignedTabId: null });
    for (let index = 0; index < 2; index += 1) {
      await expect(
        host.executeTool({
          sessionId: "session-1",
          provider: "claude",
          threadId: THREAD_ID,
          name: "browser_tabs",
          arguments: {},
        }),
      ).resolves.toMatchObject({ activeTabId: TAB_ID });
    }
  });

  it("resolves annotation navigation locally and rejects stale annotation ids", async () => {
    const { manager, raw } = createManager();
    const host = new DesktopBrowserAutomationHost(manager);

    await expect(
      host.executeTool({
        sessionId: "annotation-navigation",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_navigate",
        arguments: {
          annotationId: "annotation-page",
          idempotencyKey: "annotation-navigation-valid",
        },
      }),
    ).resolves.toMatchObject({
      tabId: TAB_ID,
      finalUrl: "https://example.test/private?token=local-only",
    });
    expect(raw.resolveAnnotationNavigationTarget).toHaveBeenCalledWith({
      threadId: THREAD_ID,
      annotationId: "annotation-page",
    });
    expect(raw.prepareAutomationNavigation).toHaveBeenCalledWith({
      threadId: THREAD_ID,
      tabId: TAB_ID,
      url: "https://example.test/private?token=local-only",
    });

    await expect(
      host.executeTool({
        sessionId: "annotation-navigation",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_navigate",
        arguments: {
          annotationId: "annotation-stale",
          idempotencyKey: "annotation-navigation-stale",
        },
      }),
    ).rejects.toMatchObject({
      browserError: {
        code: "BrowserNavigationBlocked",
        effectMayHaveCommitted: false,
      },
    });
  });

  it("binds one provider session to exactly one thread", async () => {
    const { manager } = createManager();
    const host = new DesktopBrowserAutomationHost(manager);
    await host.executeTool({
      sessionId: "session-1",
      provider: "cursor",
      threadId: THREAD_ID,
      name: "browser_status",
      arguments: {},
    });

    await expect(
      host.executeTool({
        sessionId: "session-1",
        provider: "cursor",
        threadId: OTHER_THREAD_ID,
        name: "browser_status",
        arguments: {},
      }),
    ).rejects.toMatchObject({
      browserError: { code: "BrowserTabScopeViolation" },
    });
  });

  it("never evicts or rebinds an authenticated provider-session identity", async () => {
    const { manager } = createManager();
    const host = new DesktopBrowserAutomationHost(manager);
    await host.executeTool({
      sessionId: "session-permanent",
      provider: "cursor",
      threadId: THREAD_ID,
      name: "browser_status",
      arguments: {},
    });
    for (let index = 0; index < 300; index += 1) {
      await host.executeTool({
        sessionId: `session-filler-${index}`,
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_status",
        arguments: {},
      });
    }

    await expect(
      host.executeTool({
        sessionId: "session-permanent",
        provider: "cursor",
        threadId: OTHER_THREAD_ID,
        name: "browser_status",
        arguments: {},
      }),
    ).rejects.toMatchObject({ browserError: { code: "BrowserTabScopeViolation" } });
    await expect(
      host.executeTool({
        sessionId: "session-permanent",
        provider: "claude",
        threadId: THREAD_ID,
        name: "browser_status",
        arguments: {},
      }),
    ).rejects.toMatchObject({ browserError: { code: "BrowserProviderProcessMismatch" } });
  });

  it("opens the requested thread, keeps tab affinity and deduplicates an identical intention", async () => {
    const { manager, raw } = createManager();
    const openPanel = vi.fn(async () => undefined);
    const host = new DesktopBrowserAutomationHost(manager, {
      requestOpenPanel: openPanel,
    });
    const request = {
      sessionId: "session-1",
      provider: "gemini",
      threadId: THREAD_ID,
      name: "browser_open" as const,
      arguments: { idempotencyKey: "open-1", url: "https://example.test" },
    };

    const first = await host.executeTool(request);
    const second = await host.executeTool(request);
    expect(first).toEqual(second);
    expect(raw.prepareAutomationTab).toHaveBeenCalledTimes(1);
    expect(openPanel).toHaveBeenCalledWith(THREAD_ID);
    await expect(
      host.executeTool({
        sessionId: "session-1",
        provider: "gemini",
        threadId: THREAD_ID,
        name: "browser_status",
        arguments: {},
      }),
    ).resolves.toMatchObject({ assignedTabId: TAB_ID, authorization: "not-required" });
  });

  it("resets restored page zoom and leaves the device scale native on each resize", async () => {
    const { manager, webContents } = createManager();
    const host = new DesktopBrowserAutomationHost(manager);
    const capturePage = vi.fn(async () => ({
      getSize: () => ({ width: 1, height: 1 }),
      toPNG: () =>
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1eQAAAAASUVORK5CYII=",
          "base64",
        ),
    }));
    Object.assign(webContents, { capturePage });
    for (const [index, zoom] of [1, Math.sqrt(1.2), Math.sqrt(1.2)].entries()) {
      vi.mocked(webContents.getZoomFactor).mockReturnValue(zoom);
      await host.executeTool({
        sessionId: "session-scale",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_resize",
        arguments: { idempotencyKey: `resize-scale-${index}`, width: 1440, height: 900 },
      });
      expect(webContents.setZoomFactor).toHaveBeenCalledTimes(index);
      expect(capturePage).toHaveBeenCalledTimes(index);
      expect(webContents.debugger.sendCommand).toHaveBeenCalledWith(
        "Emulation.setDeviceMetricsOverride",
        expect.objectContaining({ width: 1440, height: 900, deviceScaleFactor: 0 }),
      );
    }
    expect(webContents.setZoomFactor).toHaveBeenLastCalledWith(1);
  });

  it("treats timeout budget as transport metadata when deduplicating an intention", async () => {
    const { manager, webContents } = createManager();
    const host = new DesktopBrowserAutomationHost(manager);
    const base = {
      sessionId: "session-timeout-fingerprint",
      provider: "codex",
      threadId: THREAD_ID,
      name: "browser_resize" as const,
    };

    await host.executeTool({
      ...base,
      arguments: {
        idempotencyKey: "resize-same-intention",
        width: 800,
        height: 600,
        timeoutMs: 200,
      },
    });
    await expect(
      host.executeTool({
        ...base,
        arguments: {
          idempotencyKey: "resize-same-intention",
          width: 800,
          height: 600,
          timeoutMs: 300,
        },
      }),
    ).resolves.toMatchObject({ requested: { width: 800, height: 600 } });
    expect(webContents.debugger.sendCommand).toHaveBeenCalledWith(
      "Emulation.setDeviceMetricsOverride",
      expect.anything(),
    );
    expect(
      (webContents.debugger.sendCommand as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([method]) => method === "Emulation.setDeviceMetricsOverride",
      ),
    ).toHaveLength(1);
  });

  it("expires replay protection even when the last operation is idle", async () => {
    const { manager } = createManager();
    const host = new DesktopBrowserAutomationHost(manager);
    vi.useFakeTimers();
    try {
      const request = {
        sessionId: "session-expiry",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_resize" as const,
        arguments: { idempotencyKey: "idle", width: 800, height: 600 },
      };
      const resizing = host.executeTool(request);
      await vi.advanceTimersByTimeAsync(500);
      await resizing;
      await vi.advanceTimersByTimeAsync(15 * 60_000);
      expect(host["idempotency"].size).toBe(0);
      expect(host["idempotencyTombstones"].size).toBe(1);
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
      expect(host["idempotencyTombstones"].size).toBe(0);
    } finally {
      await host.dispose();
      vi.useRealTimers();
    }
  });

  it("never evicts an in-flight idempotent operation under settled-cache pressure", async () => {
    const { manager, webContents } = createManager();
    const layout = deferred<{
      cssLayoutViewport: { clientWidth: number; clientHeight: number };
    }>();
    const layoutStarted = deferred<void>();
    const sendCommand = webContents.debugger.sendCommand as ReturnType<typeof vi.fn>;
    const original = sendCommand.getMockImplementation() as SendCommand;
    let holdFirstLayout = true;
    sendCommand.mockImplementation((method: string, params?: Record<string, unknown>) => {
      if (method === "Page.getLayoutMetrics" && holdFirstLayout) {
        holdFirstLayout = false;
        layoutStarted.resolve();
        return layout.promise;
      }
      return original(method, params);
    });
    const host = new DesktopBrowserAutomationHost(manager);
    const request = {
      sessionId: "session-cache-pressure",
      provider: "codex",
      threadId: THREAD_ID,
      name: "browser_resize" as const,
      arguments: { idempotencyKey: "resize-in-flight", width: 800, height: 600 },
    };
    const first = host.executeTool(request);
    await layoutStarted.promise;

    for (let index = 0; index < 512; index += 1) {
      await host.executeTool({
        sessionId: `session-cache-filler-${index}`,
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_status",
        arguments: { idempotencyKey: `settled-${index}` },
      });
    }
    const replay = host.executeTool(request);
    layout.resolve({ cssLayoutViewport: { clientWidth: 1024, clientHeight: 768 } });

    await expect(first).resolves.toMatchObject({ requested: { width: 800, height: 600 } });
    await expect(replay).resolves.toMatchObject({ requested: { width: 800, height: 600 } });
    expect(
      sendCommand.mock.calls.filter(([method]) => method === "Emulation.setDeviceMetricsOverride"),
    ).toHaveLength(1);
  });

  it("caps idle session affinities without evicting recent or in-flight sessions", async () => {
    const { manager, webContents } = createManager();
    const layout = deferred<{
      cssLayoutViewport: { clientWidth: number; clientHeight: number };
    }>();
    const layoutStarted = deferred<void>();
    const sendCommand = webContents.debugger.sendCommand as ReturnType<typeof vi.fn>;
    const original = sendCommand.getMockImplementation() as SendCommand;
    let holdLayout = false;
    sendCommand.mockImplementation((method: string, params?: Record<string, unknown>) => {
      if (method === "Page.getLayoutMetrics" && holdLayout) {
        holdLayout = false;
        layoutStarted.resolve();
        return layout.promise;
      }
      return original(method, params);
    });
    const host = new DesktopBrowserAutomationHost(manager);
    const resize = (sessionId: string) =>
      host.executeTool({
        sessionId,
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_resize",
        arguments: { idempotencyKey: `resize-${sessionId}`, width: 800, height: 600 },
      });
    const assignedTab = async (sessionId: string) =>
      (
        (await host.executeTool({
          sessionId,
          provider: "codex",
          threadId: THREAD_ID,
          name: "browser_status",
          arguments: {},
        })) as { assignedTabId: string | null }
      ).assignedTabId;

    await resize("idle");
    await resize("recent");
    holdLayout = true;
    const inFlight = resize("in-flight");
    await layoutStarted.promise;

    for (let index = 0; index < 1_023; index += 1) {
      await assignedTab(`filler-${index}`);
      if (index === 511) expect(await assignedTab("recent")).toBe(TAB_ID);
    }
    layout.resolve({ cssLayoutViewport: { clientWidth: 1024, clientHeight: 768 } });
    await inFlight;

    expect(await assignedTab("in-flight")).toBe(TAB_ID);
    expect(await assignedTab("recent")).toBe(TAB_ID);
    expect(await assignedTab("idle")).toBeNull();
  });

  it("reconciles an evicted mutating result instead of duplicating its effect", async () => {
    const { manager, webContents } = createManager();
    const host = new DesktopBrowserAutomationHost(manager);
    const request = {
      sessionId: "session-evicted-effect",
      provider: "codex",
      threadId: THREAD_ID,
      name: "browser_resize" as const,
      arguments: { idempotencyKey: "resize-evicted-effect", width: 800, height: 600 },
    };
    await host.executeTool(request);
    for (let index = 0; index < 512; index += 1) {
      await host.executeTool({
        sessionId: `session-eviction-filler-${index}`,
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_status",
        arguments: { idempotencyKey: `eviction-settled-${index}` },
      });
    }

    await expect(host.executeTool(request)).rejects.toMatchObject({
      browserError: {
        code: "BrowserAmbiguousResult",
        retryable: false,
        effectMayHaveCommitted: true,
      },
    });
    expect(
      (webContents.debugger.sendCommand as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([method]) => method === "Emulation.setDeviceMetricsOverride",
      ),
    ).toHaveLength(1);
  });

  it("opens the blank launcher without waiting for a guest webview that does not exist", async () => {
    const { manager, raw } = createManager();
    const blankState = raw.getState();
    blankState.tabs[0]!.url = "about:blank";
    blankState.tabs[0]!.lastCommittedUrl = null;
    raw.getVisibleAutomationRuntime.mockImplementation(() => {
      throw new Error("no guest for about:blank");
    });
    const openPanel = vi.fn(async () => undefined);
    const host = new DesktopBrowserAutomationHost(manager, {
      requestOpenPanel: openPanel,
    });

    await expect(
      host.executeTool({
        sessionId: "session-blank",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_open",
        arguments: { idempotencyKey: "open-blank" },
      }),
    ).resolves.toMatchObject({ tabId: TAB_ID, finalUrl: "about:blank" });
    expect(openPanel).toHaveBeenCalledWith(THREAD_ID);
    expect(raw.getVisibleAutomationRuntime).not.toHaveBeenCalled();
  });

  it("reuses an attached tab for a hidden no-URL open", async () => {
    const { manager, raw } = createManager();
    const openPanel = vi.fn(async () => undefined);
    const host = new DesktopBrowserAutomationHost(manager, { requestOpenPanel: openPanel });

    await expect(
      host.executeTool({
        sessionId: "session-hidden-attached",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_open",
        arguments: { idempotencyKey: "open-hidden-attached", show: false },
      }),
    ).resolves.toMatchObject({
      tabId: TAB_ID,
      finalUrl: "https://example.test/",
      disposition: "reused",
    });
    expect(raw.getVisibleAutomationRuntime).toHaveBeenCalledWith({
      threadId: THREAD_ID,
      tabId: TAB_ID,
    });
    expect(raw.prepareAutomationTab).not.toHaveBeenCalled();
    expect(openPanel).not.toHaveBeenCalled();
  });

  it("never prepares browser state for a hidden open with a URL", async () => {
    const { manager, raw } = createManager();
    const host = new DesktopBrowserAutomationHost(manager);

    await expect(
      host.executeTool({
        sessionId: "session-hidden-navigation",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_open",
        arguments: {
          idempotencyKey: "open-hidden-navigation",
          show: false,
          url: "https://example.test/next",
        },
      }),
    ).resolves.toMatchObject({
      tabId: TAB_ID,
      finalUrl: "https://example.test/next",
      disposition: "reused",
    });
    expect(raw.prepareAutomationTab).not.toHaveBeenCalled();
    expect(raw.prepareAutomationNavigation).toHaveBeenCalledWith({
      threadId: THREAD_ID,
      tabId: TAB_ID,
      url: "https://example.test/next",
    });
  });

  it("rejects a hidden navigation when another session changes the visible tab during validation", async () => {
    const { manager, raw, webContents } = createManager();
    const state = raw.getState();
    state.tabs.push({
      id: OPENED_TAB_ID,
      url: "https://other.example/",
      title: "Other",
      status: "live",
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
      faviconUrl: null,
      lastCommittedUrl: "https://other.example/",
      lastError: null,
    });
    raw.prepareAutomationTab.mockImplementation(() => {
      state.activeTabId = OPENED_TAB_ID;
      return state;
    });
    const diagnosticsStarted = deferred<void>();
    const releaseDiagnostics = deferred<void>();
    const sendCommand = webContents.debugger.sendCommand as ReturnType<typeof vi.fn>;
    const original = sendCommand.getMockImplementation() as SendCommand;
    let suspendFirstDiagnostics = true;
    sendCommand.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
      if (method === "Runtime.enable" && suspendFirstDiagnostics) {
        suspendFirstDiagnostics = false;
        diagnosticsStarted.resolve();
        await releaseDiagnostics.promise;
      }
      return original(method, params);
    });
    const host = new DesktopBrowserAutomationHost(manager);
    const hiddenNavigation = host.executeTool({
      sessionId: "session-hidden-race-a",
      provider: "codex",
      threadId: THREAD_ID,
      name: "browser_open",
      arguments: {
        idempotencyKey: "open-hidden-race-a",
        show: false,
        url: "https://example.test/next",
      },
    });
    await diagnosticsStarted.promise;

    await expect(
      host.executeTool({
        sessionId: "session-hidden-race-b",
        provider: "claude",
        threadId: THREAD_ID,
        name: "browser_open",
        arguments: {
          idempotencyKey: "open-hidden-race-b",
          show: true,
          reuse: false,
        },
      }),
    ).resolves.toMatchObject({ tabId: OPENED_TAB_ID });
    expect(state.activeTabId).toBe(OPENED_TAB_ID);
    releaseDiagnostics.resolve();

    await expect(hiddenNavigation).rejects.toMatchObject({
      browserError: {
        code: "BrowserHostUnavailable",
        effectMayHaveCommitted: false,
        tabId: TAB_ID,
      },
    });
    expect(state.activeTabId).toBe(OPENED_TAB_ID);
    expect(webContents.getURL()).toBe("https://example.test/");
    expect(raw.prepareAutomationNavigation).not.toHaveBeenCalled();
    await expect(
      host.executeTool({
        sessionId: "session-hidden-race-a",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_status",
        arguments: {},
      }),
    ).resolves.toMatchObject({ assignedTabId: null });
    await expect(
      host.executeTool({
        sessionId: "session-hidden-race-b",
        provider: "claude",
        threadId: THREAD_ID,
        name: "browser_status",
        arguments: {},
      }),
    ).resolves.toMatchObject({ assignedTabId: OPENED_TAB_ID });
  });

  it("keeps a visible navigation selected until its CDP action finishes", async () => {
    const { manager, raw, webContents } = createManager();
    const state = raw.getState();
    state.tabs.push({
      id: OPENED_TAB_ID,
      url: "https://other.example/",
      title: "Other",
      status: "live",
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
      faviconUrl: null,
      lastCommittedUrl: "https://other.example/",
      lastError: null,
    });
    raw.prepareAutomationTab.mockImplementation(() => {
      state.activeTabId = OPENED_TAB_ID;
      return state;
    });
    const navigationStarted = deferred<void>();
    const releaseNavigation = deferred<void>();
    const sendCommand = webContents.debugger.sendCommand as ReturnType<typeof vi.fn>;
    const original = sendCommand.getMockImplementation() as SendCommand;
    let suspendFirstNavigation = true;
    sendCommand.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
      if (method === "Page.navigate" && suspendFirstNavigation) {
        suspendFirstNavigation = false;
        navigationStarted.resolve();
        await releaseNavigation.promise;
      }
      return original(method, params);
    });
    const host = new DesktopBrowserAutomationHost(manager);
    const navigation = host.executeTool({
      sessionId: "session-visible-race-a",
      provider: "codex",
      threadId: THREAD_ID,
      name: "browser_navigate",
      arguments: {
        idempotencyKey: "navigate-visible-race-a",
        url: "https://example.test/next",
      },
    });
    await navigationStarted.promise;

    const competingOpen = host.executeTool({
      sessionId: "session-visible-race-b",
      provider: "claude",
      threadId: THREAD_ID,
      name: "browser_open",
      arguments: {
        idempotencyKey: "open-visible-race-b",
        show: true,
        reuse: false,
      },
    });
    let competingOpenSettled = false;
    void competingOpen.then(
      () => {
        competingOpenSettled = true;
      },
      () => {
        competingOpenSettled = true;
      },
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    const competingOpenSettledDuringNavigation = competingOpenSettled;
    const preparedDuringNavigation = raw.prepareAutomationTab.mock.calls.length;
    const activeDuringNavigation = state.activeTabId;
    releaseNavigation.resolve();

    await expect(navigation).resolves.toMatchObject({
      tabId: TAB_ID,
      finalUrl: "https://example.test/next",
    });
    await expect(competingOpen).resolves.toMatchObject({ tabId: OPENED_TAB_ID });
    expect(competingOpenSettledDuringNavigation).toBe(false);
    expect(preparedDuringNavigation).toBe(0);
    expect(activeDuringNavigation).toBe(TAB_ID);
    expect(state.activeTabId).toBe(OPENED_TAB_ID);
  });

  it("rejects a hidden open without an existing tab as a usage error, not an unavailable host", async () => {
    const { manager, raw } = createManager();
    const emptyState = { ...raw.getState(), activeTabId: null, tabs: [] };
    raw.getState.mockReturnValue(emptyState);
    const host = new DesktopBrowserAutomationHost(manager);

    await expect(
      host.executeTool({
        sessionId: "session-hidden-first-open",
        provider: "claudeAgent",
        threadId: THREAD_ID,
        name: "browser_open",
        arguments: { url: "http://localhost:5899/", show: false },
      }),
    ).rejects.toMatchObject({
      browserError: {
        code: "BrowserHiddenOpenWithoutTab",
        retryable: false,
        effectMayHaveCommitted: false,
      },
    });
    expect(raw.prepareAutomationTab).not.toHaveBeenCalled();
    expect(raw.getAutomationRuntime).not.toHaveBeenCalled();
  });

  it("reports an unavailable hidden runtime without creating a new tab", async () => {
    const { manager, raw } = createManager();
    raw.getVisibleAutomationRuntime.mockImplementation(() => {
      throw new Error("guest not attached");
    });
    const host = new DesktopBrowserAutomationHost(manager);

    await expect(
      host.executeTool({
        sessionId: "session-hidden-unattached",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_open",
        arguments: { idempotencyKey: "open-hidden-unattached", show: false },
      }),
    ).rejects.toMatchObject({
      browserError: {
        code: "BrowserHostUnavailable",
        effectMayHaveCommitted: false,
      },
    });
    expect(raw.prepareAutomationTab).not.toHaveBeenCalled();
    expect(raw.selectAutomationTab).toHaveBeenCalledWith({
      threadId: THREAD_ID,
      tabId: TAB_ID,
    });
    await expect(
      host.executeTool({
        sessionId: "session-hidden-unattached",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_status",
        arguments: {},
      }),
    ).resolves.toMatchObject({ assignedTabId: null });
  });

  it("resolves the requested navigation milestone from CDP without awaiting loadURL", async () => {
    const { manager, webContents } = createManager();
    webContents.loadURL = vi.fn(() => new Promise<void>(() => undefined));
    const sendCommand = webContents.debugger.sendCommand as ReturnType<typeof vi.fn>;
    const original = sendCommand.getMockImplementation() as SendCommand;
    sendCommand.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
      if (method !== "Page.navigate") return original(method, params);
      const requestedUrl = String(params?.url);
      queueMicrotask(() => {
        webContents.emitDebuggerMessage("Network.requestWillBeSent", {
          requestId: "document-1",
          frameId: "main-frame",
          loaderId: "loader-redirect",
          type: "Document",
          request: { url: requestedUrl },
        });
        webContents.emitDebuggerMessage("Network.requestWillBeSent", {
          requestId: "document-1",
          frameId: "main-frame",
          loaderId: "loader-redirect",
          type: "Document",
          request: { url: "https://redirect.example/step" },
          redirectResponse: { url: requestedUrl },
        });
        webContents.emitDebuggerMessage("Network.requestWillBeSent", {
          requestId: "document-1",
          frameId: "main-frame",
          loaderId: "loader-redirect",
          type: "Document",
          request: { url: "https://final.example/landing" },
          redirectResponse: { url: "https://redirect.example/step" },
        });
        webContents.emitDebuggerMessage("Page.frameNavigated", {
          frame: {
            id: "main-frame",
            loaderId: "loader-redirect",
            url: "https://final.example/landing",
          },
        });
        webContents.emitDebuggerMessage("Page.lifecycleEvent", {
          frameId: "main-frame",
          loaderId: "loader-redirect",
          name: "DOMContentLoaded",
        });
      });
      return { frameId: "main-frame", loaderId: "loader-redirect" };
    });
    const host = new DesktopBrowserAutomationHost(manager);

    await expect(
      host.executeTool({
        sessionId: "session-navigation-events",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_navigate",
        arguments: {
          idempotencyKey: "navigate-events",
          url: "https://start.example/",
          waitUntil: "domcontentloaded",
          timeoutMs: 100,
        },
      }),
    ).resolves.toMatchObject({
      finalUrl: "https://final.example/landing",
      redirects: ["https://start.example/", "https://redirect.example/step"],
      loadState: "domcontentloaded",
    });
    expect(webContents.loadURL).not.toHaveBeenCalled();
  });

  it("closes a restore-held tab without requiring an attached renderer guest", async () => {
    const { manager, raw } = createManager();
    raw.getVisibleAutomationRuntime.mockImplementation(() => {
      throw new Error("restore-held tabs have no guest");
    });
    const host = new DesktopBrowserAutomationHost(manager);

    await expect(
      host.executeTool({
        sessionId: "session-close-held",
        provider: "cursor",
        threadId: THREAD_ID,
        name: "browser_close",
        arguments: { idempotencyKey: "close-held" },
      }),
    ).resolves.toMatchObject({ closedTabId: TAB_ID, activeTabId: null });
    expect(raw.getVisibleAutomationRuntime).not.toHaveBeenCalled();
    expect(raw.closeAutomationTab).toHaveBeenCalledWith({ threadId: THREAD_ID, tabId: TAB_ID });
  });

  it("guards a downloadable browser_open response before projecting its URL", async () => {
    const { manager, raw } = createManager();
    let reportDownload: ((event: { threadId: ThreadId; sourceTabId: string }) => void) | undefined;
    raw.trackAutomationDownload.mockImplementation((_input, listener) => {
      reportDownload = listener as typeof reportDownload;
      return () => {
        reportDownload = undefined;
      };
    });
    const state = raw.getState();
    raw.prepareAutomationNavigation.mockImplementation(() => {
      queueMicrotask(() => {
        reportDownload?.({ threadId: THREAD_ID, sourceTabId: TAB_ID });
      });
      return state;
    });
    const host = new DesktopBrowserAutomationHost(manager);

    await expect(
      host.executeTool({
        sessionId: "session-open-download",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_open",
        arguments: {
          idempotencyKey: "open-download",
          url: "https://example.test/archive.zip",
          reuse: true,
        },
      }),
    ).rejects.toMatchObject({
      browserError: {
        code: "BrowserDownloadApprovalRequired",
        retryable: false,
        effectMayHaveCommitted: true,
      },
    });
    expect(raw.trackAutomationDownload).toHaveBeenCalledBefore(raw.prepareAutomationNavigation);
  });

  it("reports human takeover when manual control changes during an agent action", async () => {
    const { manager, raw } = createManager();
    raw.getAutomationHumanControlEpoch.mockReturnValueOnce(10).mockReturnValue(11);
    const host = new DesktopBrowserAutomationHost(manager, {
      requestOpenPanel: async () => undefined,
    });

    await expect(
      host.executeTool({
        sessionId: "session-human",
        provider: "claude",
        threadId: THREAD_ID,
        name: "browser_resize",
        arguments: { idempotencyKey: "resize-human", width: 800, height: 600 },
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BrowserAutomationHostError &&
        error.browserError.code === "BrowserInterruptedByHuman",
    );
  });

  it("releases the session lock after a timed-out native navigation has drained", async () => {
    const { manager, webContents } = createManager();
    const navigation = deferred<never>();
    const sendCommand = webContents.debugger.sendCommand as ReturnType<typeof vi.fn>;
    const original = sendCommand.getMockImplementation() as SendCommand;
    sendCommand.mockImplementation((method: string, params?: Record<string, unknown>) => {
      if (method === "Page.navigate") return navigation.promise;
      if (method === "Page.stopLoading") {
        navigation.reject(new Error("ERR_ABORTED (-3)"));
        return Promise.resolve({});
      }
      return original(method, params);
    });
    const host = new DesktopBrowserAutomationHost(manager, {
      requestOpenPanel: async () => undefined,
    });

    await expect(
      host.executeTool({
        sessionId: "session-timeout",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_open",
        arguments: {
          idempotencyKey: "open-timeout",
          url: "https://example.test/hangs",
          timeoutMs: 100,
        },
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BrowserAutomationHostError && error.browserError.code === "BrowserTimeout",
    );

    await expect(
      host.executeTool({
        sessionId: "session-timeout",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_tabs",
        arguments: { timeoutMs: 100 },
      }),
    ).resolves.toMatchObject({ activeTabId: TAB_ID });
    expect(sendCommand).toHaveBeenCalledWith("Page.stopLoading");
  });

  it("keeps the lock until an aborted CDP command drains and issues no later command", async () => {
    const { manager, webContents } = createManager();
    const layout = deferred<{
      cssLayoutViewport: { clientWidth: number; clientHeight: number };
    }>();
    const layoutStarted = deferred<void>();
    const sendCommand = webContents.debugger.sendCommand as ReturnType<typeof vi.fn>;
    const original = sendCommand.getMockImplementation() as SendCommand;
    let blocked = true;
    sendCommand.mockImplementation((method: string, params?: Record<string, unknown>) => {
      if (method === "Page.getLayoutMetrics" && blocked) {
        blocked = false;
        layoutStarted.resolve();
        return layout.promise;
      }
      return original(method, params);
    });
    const host = new DesktopBrowserAutomationHost(manager);
    const controller = new AbortController();
    const first = host.executeTool({
      sessionId: "session-drain",
      provider: "codex",
      threadId: THREAD_ID,
      name: "browser_resize",
      arguments: { idempotencyKey: "resize-drain", width: 800, height: 600 },
      signal: controller.signal,
    });

    await layoutStarted.promise;
    controller.abort();
    await expect(first).rejects.toMatchObject({ browserError: { code: "BrowserCancelled" } });

    const retryArguments = {
      idempotencyKey: "resize-after-queued-timeout",
      width: 700,
      height: 500,
    };
    await expect(
      host.executeTool({
        sessionId: "session-inner-lock-timeout",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_resize",
        arguments: { ...retryArguments, timeoutMs: 100 },
      }),
    ).rejects.toMatchObject({
      browserError: {
        code: "BrowserTimeout",
        phase: "queue",
        effectMayHaveCommitted: false,
      },
    });

    layout.resolve({ cssLayoutViewport: { clientWidth: 1024, clientHeight: 768 } });
    await expect(
      host.executeTool({
        sessionId: "session-inner-lock-timeout",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_resize",
        arguments: retryArguments,
      }),
    ).resolves.toBeDefined();
    expect(sendCommand).toHaveBeenCalledWith(
      "Emulation.setDeviceMetricsOverride",
      expect.objectContaining({ width: 700, height: 500 }),
    );
  });

  it("interrupts the active chain immediately when the user takes native control", async () => {
    const { manager, raw, webContents } = createManager();
    const layout = deferred<{
      cssLayoutViewport: { clientWidth: number; clientHeight: number };
    }>();
    const layoutStarted = deferred<void>();
    const sendCommand = webContents.debugger.sendCommand as ReturnType<typeof vi.fn>;
    const original = sendCommand.getMockImplementation() as SendCommand;
    let blocked = true;
    sendCommand.mockImplementation((method: string, params?: Record<string, unknown>) => {
      if (method === "Page.getLayoutMetrics" && blocked) {
        blocked = false;
        layoutStarted.resolve();
        return layout.promise;
      }
      return original(method, params);
    });
    let epoch = 0;
    let takeControl!: () => void;
    raw.getAutomationHumanControlEpoch.mockImplementation(() => epoch);
    raw.subscribeAutomationHumanControl.mockImplementation((_threadId, listener) => {
      takeControl = () => {
        epoch += 1;
        listener();
      };
      return () => undefined;
    });
    const host = new DesktopBrowserAutomationHost(manager);
    const operation = host.executeTool({
      sessionId: "session-human-native",
      provider: "claude",
      threadId: THREAD_ID,
      name: "browser_resize",
      arguments: { idempotencyKey: "resize-human-native", width: 800, height: 600 },
    });

    await layoutStarted.promise;
    takeControl();
    await expect(operation).rejects.toMatchObject({
      browserError: { code: "BrowserInterruptedByHuman" },
    });
    expect(sendCommand).not.toHaveBeenCalledWith(
      "Emulation.setDeviceMetricsOverride",
      expect.anything(),
    );

    layout.resolve({ cssLayoutViewport: { clientWidth: 1024, clientHeight: 768 } });
    await expect(
      host.executeTool({
        sessionId: "session-human-native",
        provider: "claude",
        threadId: THREAD_ID,
        name: "browser_tabs",
        arguments: {},
      }),
    ).resolves.toMatchObject({ activeTabId: TAB_ID });
  });

  it("cancels a pending background runtime acquisition", async () => {
    const { manager, raw } = createManager();
    const runtime = raw.getVisibleAutomationRuntime({ threadId: THREAD_ID, tabId: TAB_ID });
    raw.getVisibleAutomationRuntime.mockClear();
    const acquisition = deferred<typeof runtime>();
    raw.getAutomationRuntime.mockReturnValue(acquisition.promise);
    const host = new DesktopBrowserAutomationHost(manager);
    const controller = new AbortController();
    const operation = host.executeTool({
      sessionId: "session-runtime-abort",
      provider: "codex",
      threadId: THREAD_ID,
      name: "browser_logs",
      arguments: {},
      signal: controller.signal,
    });

    await vi.waitFor(() => {
      expect(raw.getAutomationRuntime).toHaveBeenCalledOnce();
    });
    controller.abort();
    await expect(operation).rejects.toMatchObject({ browserError: { code: "BrowserCancelled" } });
    acquisition.resolve(runtime);
  });

  it("does not block background execution on a pending panel reveal", async () => {
    const { manager } = createManager();
    const panelReveal = deferred<void>();
    const requestOpenPanel = vi.fn(() => panelReveal.promise);
    const host = new DesktopBrowserAutomationHost(manager, { requestOpenPanel });
    const operation = host.executeTool({
      sessionId: "session-panel-abort",
      provider: "codex",
      threadId: THREAD_ID,
      name: "browser_logs",
      arguments: {},
    });

    await vi.waitFor(() => {
      expect(requestOpenPanel).toHaveBeenCalledWith(THREAD_ID);
    });
    await expect(operation).resolves.toMatchObject({
      tabId: TAB_ID,
    });
    await expect(
      host.executeTool({
        sessionId: "session-panel-abort",
        provider: "codex",
        threadId: THREAD_ID,
        name: "browser_tabs",
        arguments: {},
      }),
    ).resolves.toMatchObject({ activeTabId: TAB_ID });
    panelReveal.resolve();
  });
});
