import { markPendingTurnDispatch, clearPendingTurnDispatch } from "../pendingTurnDispatch";
import "../index.css";

import {
  ApprovalRequestId,
  CommandId,
  EventId,
  MessageId,
  DEVICE_WS_METHODS,
  COMPUTER_WS_METHODS,
  ORCHESTRATION_WS_METHODS,
  ORCHESTRATION_STREAM_OVERFLOW_CODE,
  ProjectId,
  ThreadId,
  TurnId,
  type OrchestrationEvent,
  type OrchestrationReadModel,
  type OrchestrationShellStreamItem,
  type OrchestrationThread,
  type ServerConfig,
  type ThreadDeviceState,
  type WsWelcomePayload,
  WS_METHODS,
} from "@synara/contracts";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { HttpResponse, http, ws } from "msw";
import { setupWorker } from "msw/browser";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { gitQueryKeys } from "../lib/gitReactQuery";
import * as sidebarUiState from "./Sidebar.uiState";

const threadSnapshotFailureListeners = vi.hoisted(
  () =>
    new Set<
      (failure: {
        readonly threadId: string;
        readonly code: string | null;
        readonly error: Error;
      }) => void
    >(),
);

const executionGenerationListeners = vi.hoisted(() => new Set<() => void>());
const shellStreamFailureListeners = vi.hoisted(
  () => new Set<(failure: { readonly code: string | null; readonly error: Error }) => void>(),
);

vi.mock("../wsNativeApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../wsNativeApi")>();
  return {
    ...actual,
    onExecutionGenerationChanged: (listener: () => void) => {
      executionGenerationListeners.add(listener);
      return () => executionGenerationListeners.delete(listener);
    },
    onShellStreamFailure: (
      listener: (failure: { readonly code: string | null; readonly error: Error }) => void,
    ) => {
      shellStreamFailureListeners.add(listener);
      return () => shellStreamFailureListeners.delete(listener);
    },
    onThreadStreamFailure: (
      listener: typeof threadSnapshotFailureListeners extends Set<infer T> ? T : never,
    ) => {
      threadSnapshotFailureListeners.add(listener);
      return () => threadSnapshotFailureListeners.delete(listener);
    },
  };
});

import { useComposerDraftStore } from "../composerDraftStore";
import { INFINITY_ANNOUNCEMENT_STORAGE_KEY } from "./infinity/InfinityAnnouncement";
import { getRouter } from "../router";
import { useDeviceStateStore } from "../deviceStateStore";
import { useStore } from "../store";
import {
  createShellSnapshotFromReadModel,
  flattenEffectRpcRequestPayload,
  readEffectRpcClientMessage,
  sendEffectRpcChunk,
  sendEffectRpcExit,
  type EffectRpcWebSocketClient,
} from "../test/effectRpcWebSocketMock";
import {
  createBrowserTestServerConfig,
  createBrowserTestServerSettings,
  createFullscreenTestHost,
} from "../test/browserHarness";
import { getThreadFromState } from "../threadDerivation";
import { THREAD_DETAIL_PREWARM_RELEASE_MS } from "../threadDetailPrewarm";
import {
  buildThreadSubscribeInput,
  resetThreadDetailResumeCursorsForTests,
  setThreadDetailResumeCursor,
} from "../threadDetailResumeCursors";
import {
  MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS,
  isThreadDetailVisible,
  resetRetainedThreadDetailSubscriptionsForTests,
  retainThreadDetailSubscription,
  setRetainedThreadDetailByteBudgetForTests,
} from "../threadDetailSubscriptionRetention";
import { retryThreadDetailSync } from "../threadDetailSyncRetry";
import { useWorkspacePathsStore } from "../workspacePathsStore";
import { createWsNativeApi, resetWsNativeApiForTest } from "../wsNativeApi";
import { registerTerminalRuntimeCleanup } from "../lib/terminalStateCleanup";
import {
  requestEmptyRouteRestoreRefresh,
  requestShellSnapshotRefresh,
} from "../routeRestoreRefreshCoordinator";
// This suite runs on its own CI shard, so ChatView's suite cannot warm the compiler-heavy component first.
import "./ChatView";
import { toastManager } from "./ui/toast";

const THREAD_ID = ThreadId.makeUnsafe("thread-root-browser-test");
const OTHER_THREAD_ID = ThreadId.makeUnsafe("thread-other-browser-test");
const PROJECT_ID = ProjectId.makeUnsafe("project-root-browser-test");
const NOW_ISO = "2026-03-04T12:00:00.000Z";

interface TestFixture {
  snapshot: OrchestrationReadModel;
  serverConfig: ServerConfig;
  welcome: WsWelcomePayload;
}

let fixture: TestFixture;
let shellStreamRequestId: string | null = null;
let shellStreamClient: EffectRpcWebSocketClient | null = null;
let serverLifecycleRequestId: string | null = null;
let serverLifecycleClient: EffectRpcWebSocketClient | null = null;
let serverConfigStream: { client: EffectRpcWebSocketClient; requestId: string } | null = null;
let suppressNextShellSnapshot = false;
const threadStreamRequestIdByThreadId = new Map<ThreadId, string>();
const threadStreamClientByThreadId = new Map<ThreadId, EffectRpcWebSocketClient>();
let delayNextThreadSnapshot = false;
let subscribeShellRequestCount = 0;
const subscribeThreadRequestCountById = new Map<ThreadId, number>();
let subscribeThreadRequests: ThreadId[] = [];
let replayEvents: OrchestrationEvent[] = [];
let replayRequestCursors: number[] = [];
const pendingReplayResponses: Array<{
  readonly client: EffectRpcWebSocketClient;
  readonly requestId: string;
  readonly result: unknown;
}> = [];
let delayedReplayResponseCount = 0;
let getShellSnapshotRequestCount = 0;
let getThreadDetailSnapshotRequestCount = 0;
let delayNextThreadDetailSnapshotResponse = false;
let pendingThreadDetailSnapshotResponse: {
  readonly client: EffectRpcWebSocketClient;
  readonly requestId: string;
  readonly result: unknown;
} | null = null;

const wsLink = ws.link(/ws(s)?:\/\/.*/);

function createBaseServerConfig(): ServerConfig {
  return createBrowserTestServerConfig(NOW_ISO);
}

function createSnapshot(overrides?: Partial<OrchestrationReadModel["threads"][number]>) {
  return {
    snapshotSequence: 1,
    spaces: [],
    projects: [
      {
        id: PROJECT_ID,
        kind: "project",
        title: "Project",
        workspaceRoot: "/repo/project",
        defaultModelSelection: {
          provider: "codex",
          model: "gpt-5",
        },
        scripts: [],
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
        deletedAt: null,
      },
    ],
    threads: [
      {
        id: THREAD_ID,
        projectId: PROJECT_ID,
        title: "Root test thread",
        modelSelection: {
          provider: "codex",
          model: "gpt-5",
        },
        interactionMode: "default",
        runtimeMode: "full-access",
        envMode: "local",
        branch: "main",
        worktreePath: null,
        latestTurn: null,
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
        deletedAt: null,
        handoff: null,
        messages: [
          {
            id: MessageId.makeUnsafe("msg-user-1"),
            role: "user",
            text: "hello",
            turnId: null,
            streaming: false,
            source: "native",
            createdAt: NOW_ISO,
            updatedAt: NOW_ISO,
          },
        ],
        activities: [],
        proposedPlans: [],
        checkpoints: [],
        session: {
          threadId: THREAD_ID,
          status: "ready",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: null,
          lastError: null,
          updatedAt: NOW_ISO,
        },
        ...overrides,
      },
    ],
    updatedAt: NOW_ISO,
  } satisfies OrchestrationReadModel;
}

function withApprovalRequest(
  thread: OrchestrationThread,
  input: {
    readonly requestId: ApprovalRequestId;
    readonly status?: "pending" | "responding" | "uncertain";
  },
): OrchestrationThread {
  const createdAt = "2026-03-04T12:00:05.000Z";
  const lifecycleGeneration = `generation:${input.requestId}`;
  const status = input.status ?? "pending";
  return {
    ...thread,
    updatedAt: createdAt,
    hasPendingApprovals: true,
    activities: [
      {
        id: EventId.makeUnsafe(`event:${input.requestId}`),
        createdAt,
        tone: "approval",
        kind: "approval.requested",
        summary: "Command approval requested",
        payload: {
          requestId: input.requestId,
          lifecycleGeneration,
          requestKind: "command",
          requestType: "command_execution_approval",
          detail: "Command: git status",
        },
        turnId: null,
        sequence: 2,
      },
    ],
    pendingInteractions: [
      {
        interactionKind: "approval",
        requestId: input.requestId,
        threadId: thread.id,
        turnId: null,
        lifecycleGeneration,
        status,
        decision: status === "pending" ? null : "accept",
        responseCommandId:
          status === "pending" ? null : CommandId.makeUnsafe(`response:${input.requestId}`),
        responseRequestedAt: status === "pending" ? null : createdAt,
        createdAt,
        resolvedAt: null,
      },
    ],
  };
}

function buildFixture(): TestFixture {
  return {
    snapshot: createSnapshot(),
    serverConfig: createBaseServerConfig(),
    welcome: {
      cwd: "/repo/project",
      projectName: "Project",
      bootstrapProjectId: PROJECT_ID,
      bootstrapThreadId: THREAD_ID,
    },
  };
}

function getThreadDetailFromFixtureSnapshot(threadId: ThreadId): OrchestrationThread {
  const thread = fixture.snapshot.threads.find((entry) => entry.id === threadId);
  if (!thread) {
    throw new Error(`Missing thread fixture for ${threadId}`);
  }
  return thread;
}

function findThreadDetailFromFixtureSnapshot(threadId: ThreadId): OrchestrationThread | null {
  return fixture.snapshot.threads.find((entry) => entry.id === threadId) ?? null;
}

function resolveWsRpc(tag: string, body?: unknown): unknown {
  if (tag === ORCHESTRATION_WS_METHODS.getShellSnapshot) {
    getShellSnapshotRequestCount += 1;
    return createShellSnapshotFromReadModel(fixture.snapshot);
  }
  if (tag === ORCHESTRATION_WS_METHODS.getSnapshot) {
    return fixture.snapshot;
  }
  if (tag === ORCHESTRATION_WS_METHODS.getThreadDetailSnapshot) {
    getThreadDetailSnapshotRequestCount += 1;
    const request = body as { readonly threadId?: ThreadId } | null;
    const thread = request?.threadId ? findThreadDetailFromFixtureSnapshot(request.threadId) : null;
    return thread
      ? {
          snapshotSequence: fixture.snapshot.snapshotSequence,
          thread,
        }
      : null;
  }
  if (tag === ORCHESTRATION_WS_METHODS.replayEvents) {
    const request = body as { readonly fromSequenceExclusive?: unknown } | null;
    const fromSequenceExclusive =
      typeof request?.fromSequenceExclusive === "number" ? request.fromSequenceExclusive : 0;
    replayRequestCursors.push(fromSequenceExclusive);
    return replayEvents.filter((event) => event.sequence > fromSequenceExclusive);
  }
  if (tag === WS_METHODS.serverGetSettings) {
    return createBrowserTestServerSettings(NOW_ISO);
  }
  if (tag === WS_METHODS.serverGetConfig) {
    return fixture.serverConfig;
  }
  if (tag === WS_METHODS.projectsListDevServers) {
    return { servers: [] };
  }
  if (tag === WS_METHODS.automationList) {
    return { definitions: [], runs: [] };
  }
  if (tag === WS_METHODS.todoList) {
    return { todos: [] };
  }
  if (tag === WS_METHODS.gitListBranches) {
    return {
      isRepo: true,
      hasOriginRemote: true,
      branches: [{ name: "main", current: true, isDefault: true, worktreePath: null }],
    };
  }
  if (tag === WS_METHODS.gitStatus) {
    return {
      branch: "main",
      hasWorkingTreeChanges: false,
      workingTree: { files: [], insertions: 0, deletions: 0 },
      hasUpstream: true,
      aheadCount: 0,
      behindCount: 0,
      pr: null,
    };
  }
  if (tag === WS_METHODS.projectsDiscoverScripts) return { targets: [] };
  if (tag === WS_METHODS.projectsSearchEntries) {
    return { entries: [], truncated: false };
  }
  return {};
}

function noop(): void {}

const worker = setupWorker(
  wsLink.addEventListener("connection", ({ client }) => {
    client.addEventListener("message", (event) => {
      if (typeof event.data !== "string") {
        return;
      }
      const parsed = readEffectRpcClientMessage(client, event.data);
      if (parsed.kind !== "request") {
        return;
      }
      const request = parsed.request;
      const requestBody = flattenEffectRpcRequestPayload(request.tag, request.payload);
      const method = requestBody._tag;
      if (method === ORCHESTRATION_WS_METHODS.subscribeShell) {
        subscribeShellRequestCount += 1;
        shellStreamRequestId = request.id;
        shellStreamClient = client;
        if (suppressNextShellSnapshot) {
          suppressNextShellSnapshot = false;
          return;
        }
        sendEffectRpcChunk(client, request.id, {
          kind: "snapshot",
          snapshot: createShellSnapshotFromReadModel(fixture.snapshot),
        });
        return;
      }
      if (method === WS_METHODS.subscribeServerLifecycle) {
        serverLifecycleRequestId = request.id;
        serverLifecycleClient = client;
        sendEffectRpcChunk(client, request.id, {
          type: "welcome",
          payload: fixture.welcome,
        });
        return;
      }
      if (method === WS_METHODS.subscribeServerConfig) {
        serverConfigStream = { client, requestId: request.id };
        sendEffectRpcChunk(client, request.id, {
          type: "snapshot",
          config: fixture.serverConfig,
        });
        return;
      }
      if (
        method === WS_METHODS.subscribeServerProviderStatuses ||
        method === WS_METHODS.subscribeServerSettings ||
        method === WS_METHODS.subscribeServerKeepAwake ||
        method === WS_METHODS.subscribeTerminalEvents ||
        method === WS_METHODS.subscribeOrchestrationDomainEvents ||
        method === WS_METHODS.subscribeProjectDevServerEvents ||
        method === WS_METHODS.subscribeAutomationEvents ||
        method === WS_METHODS.subscribeTodoEvents ||
        method === WS_METHODS.subscribeMatesEvents ||
        method === WS_METHODS.subscribeInboxRecapsEvents ||
        // These are infinite subscriptions; the default answers with an Exit, read as socket death and a reconnect loop.
        method === DEVICE_WS_METHODS.subscribeEvents ||
        method === COMPUTER_WS_METHODS.subscribeEvents
      ) {
        return;
      }
      if (method === ORCHESTRATION_WS_METHODS.subscribeThread && "threadId" in requestBody) {
        const threadId = requestBody.threadId as ThreadId;
        subscribeThreadRequestCountById.set(
          threadId,
          (subscribeThreadRequestCountById.get(threadId) ?? 0) + 1,
        );
        subscribeThreadRequests.push(threadId);
        threadStreamRequestIdByThreadId.set(threadId, request.id);
        threadStreamClientByThreadId.set(threadId, client);
        if (delayNextThreadSnapshot) {
          delayNextThreadSnapshot = false;
          return;
        }
        const thread = findThreadDetailFromFixtureSnapshot(threadId);
        if (!thread) {
          return;
        }
        sendEffectRpcChunk(client, request.id, {
          kind: "snapshot",
          snapshot: {
            snapshotSequence: fixture.snapshot.snapshotSequence,
            thread,
          },
        });
        return;
      }
      const result = resolveWsRpc(method, requestBody);
      if (method === ORCHESTRATION_WS_METHODS.replayEvents && delayedReplayResponseCount > 0) {
        delayedReplayResponseCount -= 1;
        pendingReplayResponses.push({ client, requestId: request.id, result });
        return;
      }
      if (
        method === ORCHESTRATION_WS_METHODS.getThreadDetailSnapshot &&
        delayNextThreadDetailSnapshotResponse
      ) {
        delayNextThreadDetailSnapshotResponse = false;
        pendingThreadDetailSnapshotResponse = {
          client,
          requestId: request.id,
          result,
        };
        return;
      }
      sendEffectRpcExit(client, request.id, result);
    });
  }),
  http.get("*/attachments/:attachmentId", () => new HttpResponse(null, { status: 204 })),
  http.get("*/api/project-favicon", () => new HttpResponse(null, { status: 204 })),
);

async function waitForPolling(assertion: () => void, maxPollingMs = 120_000): Promise<void> {
  let advancedMs = 0;
  for (;;) {
    try {
      assertion();
      return;
    } catch (cause) {
      if (!vi.isFakeTimers() || advancedMs >= maxPollingMs) throw cause;
      await vi.advanceTimersByTimeAsync(250);
      advancedMs += 250;
      await new Promise<void>((resolve) => window.setTimeout(resolve, 4));
    }
  }
}

function useFakePollingClock() {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
}

async function mountApp(options?: {
  routeThreadId?: ThreadId;
  initialPath?: string;
  waitForThreadId?: ThreadId | null;
  requireSyncedThread?: boolean;
}): Promise<{ router: ReturnType<typeof getRouter>; cleanup: () => Promise<void> }> {
  const host = createFullscreenTestHost();

  const routeThreadId = options?.routeThreadId ?? THREAD_ID;
  const router = getRouter(
    createMemoryHistory({ initialEntries: [options?.initialPath ?? `/${routeThreadId}`] }),
  );
  const screen = await render(<RouterProvider router={router} />, { container: host });

  try {
    await vi.waitFor(
      () => {
        if (options?.waitForThreadId === null) {
          expect(useStore.getState().threadsHydrated).toBe(true);
          return;
        }
        const expectedThreadId = options?.waitForThreadId ?? THREAD_ID;
        expect(useStore.getState().threadIds?.includes(expectedThreadId)).toBe(true);
        expect(threadStreamRequestIdByThreadId.has(expectedThreadId)).toBe(true);
        const expectedThread = findThreadDetailFromFixtureSnapshot(expectedThreadId);
        if (!expectedThread) return;
        const hydratedMessageIdSet = new Set(
          useStore.getState().messageIdsByThreadId?.[expectedThreadId] ?? [],
        );
        expect(
          expectedThread.messages.every((message) => hydratedMessageIdSet.has(message.id)),
        ).toBe(true);
        if (options?.requireSyncedThread) {
          expect(useStore.getState().threadDetailSyncById?.[expectedThreadId]).toBe("synced");
        }
      },
      // The first Chromium/MSW mount can spend over 40 s compiling the desktop route graph on a cold Windows dev cache.
      { timeout: 60_000, interval: 16 },
    );
  } catch (cause) {
    await screen.unmount();
    if (host.isConnected) host.remove();
    throw cause;
  }
  let cleanedUp = false;

  return {
    router,
    cleanup: async () => {
      if (cleanedUp) return;
      cleanedUp = true;
      await screen.unmount();
      if (host.isConnected) host.remove();
    },
  };
}

function sendThreadEventPush(event: OrchestrationEvent) {
  const threadId = event.aggregateId as ThreadId;
  const requestId = threadStreamRequestIdByThreadId.get(threadId);
  const client = threadStreamClientByThreadId.get(threadId);
  if (!requestId || !client) {
    throw new Error(`Thread stream is not connected for ${event.aggregateId}`);
  }
  sendEffectRpcChunk(client, requestId, {
    kind: "event",
    event,
  });
}

function resumedThreadEvent(): Extract<OrchestrationEvent, { type: "thread.message-sent" }> {
  return {
    sequence: 2,
    eventId: EventId.makeUnsafe("event-overflow-resume-2"),
    aggregateKind: "thread",
    aggregateId: THREAD_ID,
    occurredAt: NOW_ISO,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "thread.message-sent",
    payload: {
      threadId: THREAD_ID,
      messageId: MessageId.makeUnsafe("msg-overflow-resumed"),
      role: "assistant",
      text: "Resumed from the applied cursor",
      turnId: TurnId.makeUnsafe("turn-overflow-resume"),
      source: "native",
      streaming: true,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    },
  };
}

function sendThreadReplayPush(threadId: ThreadId, events: readonly OrchestrationEvent[]) {
  const requestId = threadStreamRequestIdByThreadId.get(threadId);
  const client = threadStreamClientByThreadId.get(threadId);
  if (!requestId || !client) {
    throw new Error(`Thread stream is not connected for ${threadId}`);
  }
  sendEffectRpcChunk(client, requestId, {
    kind: "replay",
    events,
  });
}

function sendThreadSnapshotPush(threadId: ThreadId, snapshotSequence: number) {
  const requestId = threadStreamRequestIdByThreadId.get(threadId);
  const client = threadStreamClientByThreadId.get(threadId);
  if (!requestId || !client) {
    throw new Error(`Thread stream is not connected for ${threadId}`);
  }
  sendEffectRpcChunk(client, requestId, {
    kind: "snapshot",
    snapshot: {
      snapshotSequence,
      thread: getThreadDetailFromFixtureSnapshot(threadId),
    },
  });
}

function sendPendingThreadDetailSnapshotResponse() {
  const pending = pendingThreadDetailSnapshotResponse;
  if (pending === null) {
    throw new Error("No delayed thread-detail snapshot response is pending");
  }
  pendingThreadDetailSnapshotResponse = null;
  sendEffectRpcExit(pending.client, pending.requestId, pending.result);
}

function sendShellEventPush(
  ...items: [OrchestrationShellStreamItem, ...OrchestrationShellStreamItem[]]
) {
  if (!shellStreamRequestId || !shellStreamClient) {
    throw new Error("Shell stream is not connected");
  }
  sendEffectRpcChunk(shellStreamClient, shellStreamRequestId, ...items);
}

function sendServerWelcomePush() {
  if (!serverLifecycleRequestId || !serverLifecycleClient) {
    throw new Error("Server lifecycle stream is not connected");
  }
  sendEffectRpcChunk(serverLifecycleClient, serverLifecycleRequestId, {
    type: "welcome",
    payload: fixture.welcome,
  });
}

function seedImportedProjects(count: number) {
  const projects = Array.from({ length: count }, (_, index) =>
    index === 0
      ? fixture.snapshot.projects[0]!
      : {
          ...fixture.snapshot.projects[0]!,
          id: ProjectId.makeUnsafe(`imported-${index}`),
          workspaceRoot: `/fixture/${index}`,
          title: `Workspace ${index}`,
        },
  );
  const threads = projects.flatMap((project, index) =>
    Array.from({ length: index % 3 === 2 ? 2 : 1 }, (_, row) =>
      index === 0
        ? fixture.snapshot.threads[0]!
        : {
            ...fixture.snapshot.threads[0]!,
            id: ThreadId.makeUnsafe(`imported-${index}-${row}`),
            projectId: project.id,
            title: `Thread ${index}-${row}`,
            messages: [],
            session: null,
            envMode: "worktree" as const,
            worktreePath: `/checkout/${index}`,
          },
    ),
  );
  fixture.snapshot = { ...fixture.snapshot, projects, threads };
  return projects;
}

describe("EventRouter scoped orchestration sync", () => {
  beforeAll(async () => {
    fixture = buildFixture();
    await worker.start({
      onUnhandledRequest: "bypass",
      quiet: true,
      serviceWorker: { url: "/mockServiceWorker.js" },
    });
  });

  afterAll(async () => {
    await resetWsNativeApiForTest();
    await worker.stop();
  });

  beforeEach(async () => {
    await resetWsNativeApiForTest();
    threadSnapshotFailureListeners.clear();
    executionGenerationListeners.clear();
    shellStreamFailureListeners.clear();
    fixture = buildFixture();
    document.body.innerHTML = "";
    shellStreamRequestId = null;
    shellStreamClient = null;
    serverLifecycleRequestId = null;
    serverLifecycleClient = null;
    serverConfigStream = null;
    suppressNextShellSnapshot = false;
    threadStreamRequestIdByThreadId.clear();
    threadStreamClientByThreadId.clear();
    delayNextThreadSnapshot = false;
    localStorage.clear();
    localStorage.setItem(INFINITY_ANNOUNCEMENT_STORAGE_KEY, JSON.stringify({ acknowledged: true }));
    toastManager.close();
    useComposerDraftStore.setState({
      draftsByThreadId: {},
      draftThreadsByThreadId: {},
      projectDraftThreadIdByProjectId: {},
    });
    useStore.setState({
      shellSnapshotSequence: 0,
      awaitingNewServerSnapshot: false,
      projects: [],
      threadIds: [],
      threadShellById: {},
      threadSessionById: {},
      threadTurnStateById: {},
      messageIdsByThreadId: {},
      messageByThreadId: {},
      activityIdsByThreadId: {},
      activityByThreadId: {},
      proposedPlanIdsByThreadId: {},
      proposedPlanByThreadId: {},
      turnDiffIdsByThreadId: {},
      turnDiffSummaryByThreadId: {},
      sidebarThreadSummaryById: {},
      deletedThreadIdsById: {},
      deletedProjectIdsById: {},
      threadsHydrated: false,
    });
    useWorkspacePathsStore.setState({
      homeDir: null,
      chatWorkspaceRoot: null,
      studioWorkspaceRoot: null,
      groupsWorkspaceRoot: null,
    });
    subscribeShellRequestCount = 0;
    subscribeThreadRequestCountById.clear();
    subscribeThreadRequests = [];
    replayEvents = [];
    replayRequestCursors = [];
    pendingReplayResponses.length = 0;
    delayedReplayResponseCount = 0;
    getShellSnapshotRequestCount = 0;
    getThreadDetailSnapshotRequestCount = 0;
    delayNextThreadDetailSnapshotResponse = false;
    pendingThreadDetailSnapshotResponse = null;
    resetThreadDetailResumeCursorsForTests();
  });

  afterEach(() => {
    resetRetainedThreadDetailSubscriptionsForTests();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("keeps a large imported project list scrollable without mounting or polling every checkout", async () => {
    const viewportSize = [window.innerWidth, window.innerHeight] as const;
    await page.viewport(1280, 820);
    const projects = seedImportedProjects(936);
    const mounted = await mountApp();
    try {
      const list = await vi.waitFor(() => {
        const element = document.querySelector<HTMLElement>(
          '[data-testid="workspace-project-list"]',
        );
        if (!element?.querySelector("[data-project-hover-anchor]"))
          throw new Error("Waiting for project list");
        return element;
      });
      const viewport = list.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
      const cache = mounted.router.options.context.queryClient.getQueryCache();
      const polling = (index: number) =>
        cache.find({ queryKey: gitQueryKeys.status(`/checkout/${index}`) })?.isActive() ?? false;
      const header = (index: number) =>
        list.querySelector<HTMLButtonElement>(
          `[data-project-hover-anchor="imported-${index}"] [data-sidebar="menu-button"]`,
        );
      await vi.waitFor(() => expect(polling(1)).toBe(true));
      expect(polling(935)).toBe(false);
      expect(useStore.getState().projects.filter((project) => project.expanded)).toHaveLength(936);
      expect(list.querySelectorAll("[data-project-hover-anchor]").length).toBeLessThan(40);
      expect(list.querySelectorAll("[data-thread-hover-anchor]").length).toBeLessThan(60);
      expect(header(935)).toBeNull();
      const listHeight = list.offsetHeight;
      const focused = header(2)!;
      focused.focus();
      viewport.scrollTop = viewport.scrollHeight;
      await vi.waitFor(() => {
        expect(header(935)).toBeTruthy();
        expect(polling(935)).toBe(true);
        expect(polling(1)).toBe(false);
      });
      expect(list.offsetHeight).toBe(listHeight);
      expect(document.activeElement).toBe(focused);
      expect(header(1)).toBeNull();
      focused.blur();
      await vi.waitFor(() => expect(header(2)).toBeNull());
      const source = header(934)!;
      const from = source.getBoundingClientRect();
      const to = header(933)!.getBoundingClientRect();
      const pointer = (type: string, clientY: number) =>
        source.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            isPrimary: true,
            pointerType: "mouse",
            button: 0,
            buttons: type === "pointerup" ? 0 : 1,
            clientX: from.left + 30,
            clientY,
          }),
        );
      pointer("pointerdown", from.top + 12);
      pointer("pointermove", from.top + 2);
      await vi.waitFor(() => expect(source.getAttribute("aria-pressed")).toBe("true"));
      pointer("pointermove", to.top + 12);
      await vi.waitFor(() =>
        expect(header(933)!.closest("[data-project-key]")?.querySelector(".ring-1")).toBeTruthy(),
      );
      pointer("pointerup", to.top + 12);
      await vi.waitFor(() => expect(useStore.getState().projects[933]?.id).toBe(projects[934]!.id));
      const activeScripts = () =>
        cache
          .findAll({ queryKey: ["projects", "discover-scripts"], type: "active" })
          .map((query) => query.queryKey[2]);
      expect(activeScripts()).toEqual([]);
      header(935)!.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 50,
          clientY: 300,
          button: 2,
        }),
      );
      await vi.waitFor(() => expect(activeScripts()).toEqual(["/fixture/935"]));
    } finally {
      await mounted.cleanup();
      useStore.setState(useStore.getInitialState(), true);
      await page.viewport(...viewportSize);
    }
  });

  it.each(["project", "kanban"] as const)(
    "limits %s rendering and Git polling across a large scroll jump",
    async (mode) => {
      const viewportSize = [window.innerWidth, window.innerHeight] as const;
      await page.viewport(1280, 820);
      const activity = mode === "project";
      sidebarUiState.persistSidebarUiState({
        ...sidebarUiState.readSidebarUiState(),
        activityViewEnabled: activity,
        activityGroupMode: "project",
      });
      const projects = seedImportedProjects(160);
      const project = projects[80]!;
      const seed = fixture.snapshot.threads.find((thread) => thread.projectId === project.id)!;
      const extraCards = activity
        ? []
        : Array.from({ length: 24 }, (_, index) => ({
            ...seed,
            id: ThreadId.makeUnsafe("card-" + index),
          }));
      fixture.snapshot = {
        ...fixture.snapshot,
        threads: [...fixture.snapshot.threads, ...extraCards].map((thread) => ({
          ...thread,
          latestTurn: {
            turnId: TurnId.makeUnsafe("turn-" + thread.id),
            state: "completed",
            requestedAt: NOW_ISO,
            startedAt: NOW_ISO,
            completedAt: NOW_ISO,
            assistantMessageId: null,
          },
        })),
      };
      const mounted = await mountApp(
        activity ? {} : { initialPath: "/kanban", waitForThreadId: null },
      );
      try {
        const cache = mounted.router.options.context.queryClient.getQueryCache();
        const slots = () =>
          Array.from(
            document.querySelectorAll<HTMLElement>(
              activity
                ? 'div[data-window-key^="imported-"]'
                : 'section[data-window-key^="imported-"]',
            ),
          );
        const row = activity ? '[data-testid^="activity-thread-"]' : "h2";
        await vi.waitFor(() => expect(slots().length).toBeGreaterThan(150));
        const target = slots().find(
          (slot) => slot.dataset.windowKey === (activity ? seed.id : project.id),
        )!;
        const polling = () =>
          cache.find({ queryKey: gitQueryKeys.status(seed.worktreePath!) })?.isActive() ?? false;
        const viewport = activity
          ? target.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!
          : target.parentElement!;
        const span = () => (activity ? viewport.scrollHeight : viewport.scrollWidth);
        if (activity) {
          // The initial selection reveal scrolls the viewport on the next animation frame.
          await vi.waitFor(() => {
            const selected = viewport.querySelector(
              `[data-testid="activity-thread-${THREAD_ID}"]`,
            )!;
            const bounds = selected.getBoundingClientRect();
            const frame = viewport.getBoundingClientRect();
            expect(bounds.top).toBeGreaterThanOrEqual(frame.top - 1);
            expect(bounds.bottom).toBeLessThanOrEqual(frame.bottom + 1);
          });
        }
        const total = span();
        expect(target.querySelector(row)).toBeNull();
        expect(polling()).toBe(false);
        const bounds = target.getBoundingClientRect();
        const frame = viewport.getBoundingClientRect();
        if (activity) viewport.scrollTop += bounds.top - frame.top;
        else viewport.scrollLeft += bounds.left - frame.left;
        await vi.waitFor(() => {
          expect(target.querySelector(row)).toBeTruthy();
          expect(polling()).toBe(true);
        });
        expect(slots().filter((slot) => slot.querySelector(row)).length).toBeLessThan(
          activity ? 40 : 12,
        );
        expect(cache.findAll({ queryKey: ["git", "status"], type: "active" }).length).toBeLessThan(
          55,
        );
        expect(span()).toBe(total);
        if (!activity) {
          const cards = target.querySelector("ul")!;
          cards.scrollTop = 60;
          expect(cards.scrollTop).toBe(60);
        }
        viewport.scrollTo(0, 0);
        await vi.waitFor(() => {
          expect(target.querySelector(row)).toBeNull();
          expect(polling()).toBe(false);
        });
        if (!activity) {
          viewport.scrollLeft += target.getBoundingClientRect().left - frame.left;
          await vi.waitFor(() => expect(target.querySelector("ul")?.scrollTop).toBe(60));
        }
      } finally {
        await mounted.cleanup();
        useStore.setState(useStore.getInitialState(), true);
        await page.viewport(...viewportSize);
      }
    },
  );

  it("publishes a shell replay once and respects sequence fences across live updates and removal", async () => {
    const second = {
      ...fixture.snapshot.threads[0]!,
      id: OTHER_THREAD_ID,
      session: null,
      messages: [],
    };
    fixture.snapshot = { ...fixture.snapshot, threads: [...fixture.snapshot.threads, second] };
    const mounted = await mountApp();
    const shell = createShellSnapshotFromReadModel(fixture.snapshot).threads[1]!;
    const update = (sequence: number) => ({
      kind: "thread-upserted" as const,
      sequence,
      thread: { ...shell, title: `Title ${sequence}` },
    });
    const changes: (string | undefined)[] = [];
    const unsubscribe = useStore.subscribe((state, previous) => {
      const next = state.sidebarThreadSummaryById[OTHER_THREAD_ID];
      if (next !== previous.sidebarThreadSummaryById[OTHER_THREAD_ID]) changes.push(next?.title);
    });
    try {
      sendShellEventPush({
        kind: "replay",
        events: [update(2), update(4), update(3)],
        highWaterSequence: 5,
      });
      await vi.waitFor(() => expect(changes).toEqual(["Title 4"]));
      sendShellEventPush(update(5), update(6), update(7), {
        kind: "thread-removed",
        sequence: 8,
        threadId: OTHER_THREAD_ID,
      });
      await vi.waitFor(() => expect(changes.at(-1)).toBeUndefined());
      expect(changes).toEqual(["Title 4", "Title 7", undefined]);
      expect(useStore.getState().threadIds).not.toContain(OTHER_THREAD_ID);
    } finally {
      unsubscribe();
      await mounted.cleanup();
      useStore.setState(useStore.getInitialState(), true);
    }
  });

  it("shows a warning toast when keybinding config has issues", async () => {
    const mounted = await mountApp();
    try {
      const { client, requestId } = await vi.waitFor(
        () => {
          if (!serverConfigStream) throw new Error("Server config stream is not connected");
          return serverConfigStream;
        },
        { timeout: 4_000, interval: 16 },
      );
      sendEffectRpcChunk(client, requestId, {
        type: "configUpdated",
        payload: {
          issues: [{ kind: "keybindings.malformed-config", message: "Expected JSON array" }],
          providers: fixture.serverConfig.providers,
        },
      });
      await vi.waitFor(
        () =>
          expect(
            [...document.querySelectorAll('[data-slot="toast-title"]')].some(
              (element) => element.textContent === "Invalid keybindings configuration",
            ),
          ).toBe(true),
        { timeout: 4_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("surfaces exhausted shell overflow and retries only the shell subscription", async () => {
    const mounted = await mountApp();
    try {
      const previousShell = subscribeShellRequestCount;
      const previousThread = subscribeThreadRequestCountById.get(THREAD_ID);
      for (let attempt = 0; attempt < 2; attempt++) {
        for (const listener of shellStreamFailureListeners)
          listener({
            code: ORCHESTRATION_STREAM_OVERFLOW_CODE,
            error: new Error("Stream overflow retry budget exhausted"),
          });
      }
      await vi.waitFor(() =>
        expect(
          [...document.querySelectorAll('[data-slot="toast-title"]')].filter(
            (element) => element.textContent === "Workspace updates paused",
          ),
        ).toHaveLength(1),
      );
      await expect
        .element(page.getByText("Workspace updates paused", { exact: true }))
        .toBeVisible();
      await page.getByRole("button", { name: "Retry updates", exact: true }).click();
      await vi.waitFor(() => expect(subscribeShellRequestCount).toBe(previousShell + 1));
      expect(subscribeThreadRequestCountById.get(THREAD_ID)).toBe(previousThread);
      await expect
        .element(page.getByText("Workspace updates paused", { exact: true }))
        .not.toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it("dismisses workspace overflow after a reconnected shell snapshot", async () => {
    const mounted = await mountApp();
    try {
      const previousShell = subscribeShellRequestCount;
      for (const listener of shellStreamFailureListeners)
        listener({
          code: ORCHESTRATION_STREAM_OVERFLOW_CODE,
          error: new Error("Stream overflow retry budget exhausted"),
        });
      await expect
        .element(page.getByText("Workspace updates paused", { exact: true }))
        .toBeVisible();
      sendServerWelcomePush();
      await vi.waitFor(() => expect(subscribeShellRequestCount).toBe(previousShell + 1));
      await expect
        .element(page.getByText("Workspace updates paused", { exact: true }))
        .not.toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it("resumes exhausted thread overflow without a detail snapshot", async () => {
    const mounted = await mountApp();
    try {
      const previousSnapshots = getThreadDetailSnapshotRequestCount;
      const previousShell = subscribeShellRequestCount;
      const previousThread = subscribeThreadRequestCountById.get(THREAD_ID);
      for (const listener of threadSnapshotFailureListeners)
        listener({
          threadId: THREAD_ID,
          code: ORCHESTRATION_STREAM_OVERFLOW_CODE,
          error: new Error("Stream overflow retry budget exhausted"),
        });
      expect(useStore.getState().threadDetailSyncById?.[THREAD_ID]).toBe("failed");
      expect(buildThreadSubscribeInput(THREAD_ID)).toEqual({
        threadId: THREAD_ID,
        afterSequence: 1,
        batchReplay: true,
      });
      expect(subscribeShellRequestCount).toBe(previousShell);
      expect(subscribeThreadRequestCountById.get(THREAD_ID)).toBe(previousThread);
      await expect.element(page.getByText("Thread updates paused", { exact: true })).toBeVisible();
      delayNextThreadSnapshot = true;
      await page.getByRole("button", { name: "Retry updates", exact: true }).click();
      await vi.waitFor(() =>
        expect(subscribeThreadRequestCountById.get(THREAD_ID)).toBe((previousThread ?? 0) + 1),
      );
      expect(subscribeShellRequestCount).toBe(previousShell);
      sendThreadEventPush(resumedThreadEvent());
      await vi.waitFor(() =>
        expect(
          getThreadFromState(useStore.getState(), THREAD_ID)?.messages.some(
            (message) => message.text === "Resumed from the applied cursor",
          ),
        ).toBe(true),
      );
      expect(getThreadDetailSnapshotRequestCount).toBe(previousSnapshots);
      await expect
        .element(page.getByText("Thread updates paused", { exact: true }))
        .not.toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it("deduplicates overflow notices and scopes them to their thread", async () => {
    fixture.snapshot = {
      ...fixture.snapshot,
      threads: [
        ...fixture.snapshot.threads,
        { ...fixture.snapshot.threads[0]!, id: OTHER_THREAD_ID, title: "Other thread" },
      ],
    };
    const mounted = await mountApp();
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        for (const listener of threadSnapshotFailureListeners)
          listener({
            threadId: THREAD_ID,
            code: ORCHESTRATION_STREAM_OVERFLOW_CODE,
            error: new Error("overflow exhausted"),
          });
      }
      await vi.waitFor(() =>
        expect(
          [...document.querySelectorAll('[data-slot="toast-title"]')].filter(
            (element) => element.textContent === "Thread updates paused",
          ),
        ).toHaveLength(1),
      );
      await expect.element(page.getByText(/The update stream for.*Root test thread/)).toBeVisible();
      await mounted.router.navigate({ to: "/$threadId", params: { threadId: OTHER_THREAD_ID } });
      await vi.waitFor(() =>
        expect(threadStreamRequestIdByThreadId.has(OTHER_THREAD_ID)).toBe(true),
      );
      await expect
        .element(page.getByText("Thread updates paused", { exact: true }))
        .not.toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it("clears an exhausted failure when a reconnected cursor stream applies an event", async () => {
    const mounted = await mountApp();
    try {
      for (const listener of threadSnapshotFailureListeners)
        listener({
          threadId: THREAD_ID,
          code: ORCHESTRATION_STREAM_OVERFLOW_CODE,
          error: new Error("overflow exhausted"),
        });
      expect(useStore.getState().threadDetailSyncById?.[THREAD_ID]).toBe("failed");
      const previous = subscribeThreadRequestCountById.get(THREAD_ID) ?? 0;
      delayNextThreadSnapshot = true;
      sendServerWelcomePush();
      await vi.waitFor(() =>
        expect(subscribeThreadRequestCountById.get(THREAD_ID)).toBe(previous + 1),
      );
      sendThreadEventPush(resumedThreadEvent());
      await vi.waitFor(() =>
        expect(
          getThreadFromState(useStore.getState(), THREAD_ID)?.messages.some(
            (message) => message.text === "Resumed from the applied cursor",
          ),
        ).toBe(true),
      );
      expect(useStore.getState().threadDetailSyncById?.[THREAD_ID]).not.toBe("failed");
      await expect
        .element(page.getByText("Thread updates paused", { exact: true }))
        .not.toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it.each(["thread", "shell"])(
    "surfaces one %s retry rejection even while the paused notice exits",
    async (scope) => {
      const mounted = await mountApp({ requireSyncedThread: true });
      const api = createWsNativeApi();
      const subscribe = vi
        .spyOn(api.orchestration, scope === "thread" ? "subscribeThread" : "subscribeShell")
        .mockRejectedValue(new Error("Server is still unavailable"));
      const title =
        scope === "thread"
          ? "Unable to resume thread updates"
          : "Unable to resume workspace updates";
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          if (scope === "thread") {
            for (const listener of threadSnapshotFailureListeners)
              listener({
                threadId: THREAD_ID,
                code: ORCHESTRATION_STREAM_OVERFLOW_CODE,
                error: new Error("overflow exhausted"),
              });
          } else {
            for (const listener of shellStreamFailureListeners)
              listener({
                code: ORCHESTRATION_STREAM_OVERFLOW_CODE,
                error: new Error("overflow exhausted"),
              });
          }
          await page.getByRole("button", { name: "Retry updates", exact: true }).click();
          await expect.element(page.getByText(title, { exact: true })).toBeVisible();
          await vi.waitFor(() =>
            expect(
              [...document.querySelectorAll('[data-slot="toast-title"]')].filter(
                (element) => element.textContent === title,
              ),
            ).toHaveLength(1),
          );
        }
      } finally {
        subscribe.mockRestore();
        await mounted.cleanup();
      }
    },
  );

  it("ignores a retry rejection after the thread consumer is disposed", async () => {
    const mounted = await mountApp();
    let rejectRetry: (error: Error) => void = noop;
    const retry = new Promise<void>((_resolve, reject) => {
      rejectRetry = reject;
    });
    const api = createWsNativeApi();
    const subscribe = vi.spyOn(api.orchestration, "subscribeThread").mockReturnValueOnce(retry);
    try {
      for (const listener of threadSnapshotFailureListeners)
        listener({
          threadId: THREAD_ID,
          code: ORCHESTRATION_STREAM_OVERFLOW_CODE,
          error: new Error("overflow exhausted"),
        });
      await page.getByRole("button", { name: "Retry updates", exact: true }).click();
      await vi.waitFor(() => expect(subscribe).toHaveBeenCalled());
      await mounted.cleanup();
      const priorSync = useStore.getState().threadDetailSyncById?.[THREAD_ID];
      rejectRetry(new Error("Connection stopped after leaving the thread"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(useStore.getState().threadDetailSyncById?.[THREAD_ID]).toBe(priorSync);
    } finally {
      subscribe.mockRestore();
      await mounted.cleanup();
    }
  });

  it.each(["archive", "thread removal", "project removal"])(
    "prunes terminal runtimes after live %s",
    async (operation) => {
      const mounted = await mountApp();
      const cleanup = vi.fn();
      const unregister = registerTerminalRuntimeCleanup(cleanup);
      try {
        const shell = createShellSnapshotFromReadModel(fixture.snapshot);
        sendShellEventPush(
          operation === "archive"
            ? {
                kind: "thread-upserted",
                sequence: 2,
                thread: { ...shell.threads[0]!, archivedAt: NOW_ISO },
              }
            : operation === "thread removal"
              ? { kind: "thread-removed", sequence: 2, threadId: THREAD_ID }
              : { kind: "project-removed", sequence: 2, projectId: PROJECT_ID },
        );
        await vi.waitFor(() => {
          expect(cleanup).toHaveBeenCalled();
          const scopes = cleanup.mock.calls.at(-1)?.[0] as ReadonlySet<string>;
          expect(scopes.has(THREAD_ID)).toBe(false);
          expect(scopes.has(`dock-terminal:${THREAD_ID}`)).toBe(false);
        });
      } finally {
        unregister();
        await mounted.cleanup();
      }
    },
  );

  it.each(["live", "replay", "snapshot"])(
    "forgets panel state after a %s thread removal",
    async (delivery) => {
      // Deleted ids stay blocked for the page's lifetime, so each case needs its own.
      const removedThreadId = ThreadId.makeUnsafe(`thread-removed-${delivery}`);
      const mounted = await mountApp();
      const state = { version: 1, devices: [], attachedDeviceUdid: null } as unknown as Omit<
        ThreadDeviceState,
        "threadId"
      >;
      try {
        const shell = createShellSnapshotFromReadModel(fixture.snapshot);
        sendShellEventPush({
          kind: "thread-upserted",
          sequence: 2,
          thread: { ...shell.threads[0]!, id: removedThreadId },
        });
        await vi.waitFor(() => expect(useStore.getState().threadIds).toContain(removedThreadId));
        for (const threadId of [THREAD_ID, removedThreadId]) {
          useDeviceStateStore.getState().upsertThreadState({ ...state, threadId });
        }
        expect(Object.keys(useDeviceStateStore.getState().threadStatesByThreadId)).toHaveLength(2);
        const removal = { kind: "thread-removed" as const, sequence: 3, threadId: removedThreadId };
        sendShellEventPush(
          delivery === "live"
            ? removal
            : delivery === "replay"
              ? { kind: "replay", events: [removal], highWaterSequence: 3 }
              : { kind: "snapshot", snapshot: { ...shell, snapshotSequence: 3 } },
        );
        await vi.waitFor(() =>
          expect(Object.keys(useDeviceStateStore.getState().threadStatesByThreadId)).toEqual([
            THREAD_ID,
          ]),
        );
      } finally {
        await mounted.cleanup();
        useDeviceStateStore.getState().clear();
      }
    },
  );

  it("keeps the same-server fence while releasing live events after an older reconnect snapshot", async () => {
    const mounted = await mountApp();
    try {
      const shell = createShellSnapshotFromReadModel(fixture.snapshot);
      const project = shell.projects[0]!;
      sendShellEventPush({
        kind: "project-upserted",
        sequence: 3,
        project: { ...project, title: "Current" },
      });
      await vi.waitFor(() => expect(useStore.getState().projects[0]?.name).toBe("Current"));
      suppressNextShellSnapshot = true;
      sendServerWelcomePush();
      await vi.waitFor(() => expect(subscribeShellRequestCount).toBe(2));
      sendShellEventPush({ kind: "snapshot", snapshot: shell });
      sendShellEventPush({
        kind: "project-upserted",
        sequence: 2,
        project: { ...project, title: "Stale" },
      });
      sendShellEventPush({ kind: "thread-removed", sequence: 4, threadId: THREAD_ID });
      await vi.waitFor(() => expect(useStore.getState().threadIds).not.toContain(THREAD_ID));
      expect(useStore.getState().projects[0]?.name).toBe("Current");
    } finally {
      await mounted.cleanup();
    }
  });

  it("replaces a newer sidebar with the first snapshot from a restored server", async () => {
    const mounted = await mountApp();
    try {
      const shell = createShellSnapshotFromReadModel(fixture.snapshot);
      const oldThread = { ...shell.threads[0]!, id: OTHER_THREAD_ID };
      sendShellEventPush({
        kind: "snapshot",
        snapshot: { ...shell, snapshotSequence: 2, threads: [...shell.threads, oldThread] },
      });
      await vi.waitFor(() => expect(useStore.getState().threadIds).toContain(OTHER_THREAD_ID));
      for (const listener of executionGenerationListeners) listener();
      sendShellEventPush({ kind: "snapshot", snapshot: shell });
      await vi.waitFor(() => expect(useStore.getState().shellSnapshotSequence).toBe(1));
      expect(useStore.getState().threadIds).toEqual([THREAD_ID]);
      await vi.waitFor(() =>
        expect(useStore.getState().threadDetailSyncById?.[THREAD_ID]).toBe("synced"),
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("retains terminal runtimes when a buffered unarchive is newer than the reconnect snapshot", async () => {
    const mounted = await mountApp();
    const cleanup = vi.fn();
    const unregister = registerTerminalRuntimeCleanup(cleanup);
    try {
      suppressNextShellSnapshot = true;
      sendServerWelcomePush();
      await vi.waitFor(() => expect(subscribeShellRequestCount).toBe(2));
      cleanup.mockClear();
      const shell = createShellSnapshotFromReadModel(fixture.snapshot);
      sendShellEventPush({
        kind: "thread-upserted",
        sequence: 3,
        thread: { ...shell.threads[0]!, archivedAt: null },
      });
      sendShellEventPush({
        kind: "snapshot",
        snapshot: {
          ...shell,
          snapshotSequence: 2,
          threads: [{ ...shell.threads[0]!, archivedAt: NOW_ISO }],
        },
      });
      await vi.waitFor(() => expect(cleanup).toHaveBeenCalled());
      for (const [scopes] of cleanup.mock.calls as [ReadonlySet<string>][]) {
        expect(scopes.has(THREAD_ID)).toBe(true);
        expect(scopes.has(`dock-terminal:${THREAD_ID}`)).toBe(true);
      }
    } finally {
      unregister();
      await mounted.cleanup();
    }
  });

  it("fences a close-action membership refresh behind newer live shell events", async () => {
    const mounted = await mountApp();
    const api = createWsNativeApi();
    const shell = createShellSnapshotFromReadModel(fixture.snapshot);
    let resolveSnapshot!: (snapshot: typeof shell) => void;
    const snapshotRequest = vi.spyOn(api.orchestration, "getShellSnapshot").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSnapshot = resolve;
        }),
    );
    try {
      const refresh = requestShellSnapshotRefresh(2);
      await vi.waitFor(() => expect(snapshotRequest).toHaveBeenCalledOnce());
      sendShellEventPush({
        kind: "project-upserted",
        sequence: 3,
        project: { ...shell.projects[0]!, title: "Newer project metadata" },
      });
      await vi.waitFor(() =>
        expect(useStore.getState().projects[0]?.name).toBe("Newer project metadata"),
      );
      resolveSnapshot({ ...shell, snapshotSequence: 2 });

      await expect(refresh).resolves.toBe(true);
      expect(useStore.getState().projects[0]?.name).toBe("Newer project metadata");
      await expect(requestShellSnapshotRefresh(3)).resolves.toBe(true);
      expect(snapshotRequest).toHaveBeenCalledOnce();
    } finally {
      snapshotRequest.mockRestore();
      await mounted.cleanup();
    }
  });

  it("coalesces the replayed welcome with the initial subscription bootstrap", async () => {
    const mounted = await mountApp();

    try {
      expect(subscribeShellRequestCount).toBe(1);
      await new Promise((resolve) => window.setTimeout(resolve, 200));
      expect(subscribeThreadRequestCountById.get(THREAD_ID)).toBe(1);
    } finally {
      await mounted.cleanup();
    }
  });

  it("accepts a current empty-shell proof without overwriting hydrated collections", async () => {
    fixture.snapshot = { ...fixture.snapshot, snapshotSequence: 3, threads: [] };
    const mounted = await mountApp({ initialPath: "/settings", waitForThreadId: null });
    const api = createWsNativeApi();
    const proof = {
      ...createShellSnapshotFromReadModel(fixture.snapshot),
      emptyThreadShellVerified: true,
      projects: fixture.snapshot.projects.map((project) => ({
        ...project,
        title: "Queried project metadata",
      })),
    };
    const query = vi
      .spyOn(api.orchestration, "getShellSnapshot")
      .mockResolvedValueOnce({ ...proof, snapshotSequence: 2 })
      .mockResolvedValue(proof);
    const repairState = vi
      .spyOn(api.orchestration, "repairState")
      .mockResolvedValue(fixture.snapshot);
    try {
      expect(useStore.getState().threadIds).toEqual([]);
      const refresh = requestEmptyRouteRestoreRefresh();
      await expect(refresh).resolves.toBe("verified-empty");
      expect(query).toHaveBeenCalledTimes(2);
      expect(repairState).not.toHaveBeenCalled();
      expect(useStore.getState().projects[0]?.name).toBe("Project");
    } finally {
      repairState.mockRestore();
      query.mockRestore();
      await mounted.cleanup();
    }
  });

  it("does not query a fallback after a streamed shell snapshot with no spaces", async () => {
    const mounted = await mountApp();

    try {
      await new Promise((resolve) => window.setTimeout(resolve, 2_000));
      expect(useStore.getState().spaces).toEqual([]);
      expect(getShellSnapshotRequestCount).toBe(0);
    } finally {
      await mounted.cleanup();
    }
  });

  it("applies the shell fallback when a reconnect snapshot does not arrive", async () => {
    const mounted = await mountApp();

    try {
      fixture.snapshot = {
        ...fixture.snapshot,
        snapshotSequence: 2,
        threads: fixture.snapshot.threads.map((thread) => ({
          ...thread,
          title: "Updated after reconnect",
        })),
      };
      suppressNextShellSnapshot = true;
      sendServerWelcomePush();

      await vi.waitFor(() => expect(subscribeShellRequestCount).toBe(2));
      await vi.waitFor(() => expect(getShellSnapshotRequestCount).toBe(1), {
        timeout: 3_000,
      });
      await vi.waitFor(() =>
        expect(getThreadFromState(useStore.getState(), THREAD_ID)?.title).toBe(
          "Updated after reconnect",
        ),
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("drops duplicate thread events after the thread snapshot sequence advances", async () => {
    const mounted = await mountApp();

    try {
      const firstAssistantChunk = {
        sequence: 2,
        eventId: EventId.makeUnsafe("event-message-2"),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: "2026-03-04T12:00:05.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.message-sent",
        payload: {
          threadId: THREAD_ID,
          messageId: MessageId.makeUnsafe("msg-assistant-1"),
          role: "assistant",
          text: "hello",
          turnId: TurnId.makeUnsafe("turn-1"),
          source: "native",
          streaming: true,
          createdAt: "2026-03-04T12:00:05.000Z",
          updatedAt: "2026-03-04T12:00:05.000Z",
        },
      } satisfies Extract<OrchestrationEvent, { type: "thread.message-sent" }>;

      sendThreadEventPush(firstAssistantChunk);

      await vi.waitFor(
        () => {
          const thread = getThreadFromState(useStore.getState(), THREAD_ID);
          const message = thread?.messages.find(
            (entry) => entry.id === MessageId.makeUnsafe("msg-assistant-1"),
          );
          expect(message?.text).toBe("hello");
        },
        { timeout: 8_000, interval: 16 },
      );

      sendThreadEventPush(firstAssistantChunk);

      await new Promise((resolve) => window.setTimeout(resolve, 120));

      const threadAfterDuplicate = useStore.getState();
      expect(
        getThreadFromState(threadAfterDuplicate, THREAD_ID)?.messages.filter(
          (entry) => entry.id === MessageId.makeUnsafe("msg-assistant-1"),
        ),
      ).toHaveLength(1);

      const secondAssistantChunk = {
        ...firstAssistantChunk,
        sequence: 3,
        eventId: EventId.makeUnsafe("event-message-3"),
        occurredAt: "2026-03-04T12:00:06.000Z",
        payload: {
          ...firstAssistantChunk.payload,
          text: "hello world",
          streaming: false,
          updatedAt: "2026-03-04T12:00:06.000Z",
        },
      } satisfies Extract<OrchestrationEvent, { type: "thread.message-sent" }>;

      sendThreadEventPush(secondAssistantChunk);

      await vi.waitFor(
        () => {
          const thread = getThreadFromState(useStore.getState(), THREAD_ID);
          const message = thread?.messages.find(
            (entry) => entry.id === MessageId.makeUnsafe("msg-assistant-1"),
          );
          expect(message?.text).toBe("hello world");
          expect(message?.streaming).toBe(false);
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("moves the composer's Plan selection to Default only for an approved plan", async () => {
    const mounted = await mountApp();

    try {
      const draftMode = () =>
        useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.interactionMode;
      const modeSetToDefault = (sequence: number, reason?: "plan-approved") =>
        ({
          sequence,
          eventId: EventId.makeUnsafe(`event-interaction-mode-${sequence}`),
          aggregateKind: "thread",
          aggregateId: THREAD_ID,
          occurredAt: "2026-03-04T12:00:05.000Z",
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "thread.interaction-mode-set",
          payload: {
            threadId: THREAD_ID,
            previousInteractionMode: "plan",
            interactionMode: "default",
            ...(reason ? { reason } : {}),
            updatedAt: "2026-03-04T12:00:05.000Z",
          },
        }) satisfies Extract<OrchestrationEvent, { type: "thread.interaction-mode-set" }>;
      useComposerDraftStore.getState().setInteractionMode(THREAD_ID, "plan");

      const marker = { ...resumedThreadEvent(), sequence: 3 };
      sendThreadEventPush(modeSetToDefault(2));
      sendThreadEventPush(marker);
      await vi.waitFor(
        () => {
          expect(
            getThreadFromState(useStore.getState(), THREAD_ID)?.messages.some(
              (message) => message.id === marker.payload.messageId,
            ),
          ).toBe(true);
        },
        { timeout: 8_000, interval: 16 },
      );
      expect(draftMode()).toBe("plan");

      sendThreadEventPush(modeSetToDefault(4, "plan-approved"));
      await vi.waitFor(() => expect(draftMode()).toBe("default"), {
        timeout: 8_000,
        interval: 16,
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("replays missed thread detail events when a subscribed shell row advances", async () => {
    const mounted = await mountApp();

    try {
      const assistantMessage = {
        sequence: 2,
        eventId: EventId.makeUnsafe("event-replay-assistant"),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: "2026-03-04T12:00:05.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.message-sent",
        payload: {
          threadId: THREAD_ID,
          messageId: MessageId.makeUnsafe("msg-replayed-assistant"),
          role: "assistant",
          text: "Recovered from replay",
          turnId: TurnId.makeUnsafe("turn-replayed"),
          source: "native",
          streaming: false,
          createdAt: "2026-03-04T12:00:05.000Z",
          updatedAt: "2026-03-04T12:00:05.000Z",
        },
      } satisfies Extract<OrchestrationEvent, { type: "thread.message-sent" }>;
      const sessionReady = {
        sequence: 3,
        eventId: EventId.makeUnsafe("event-replay-session-ready"),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: "2026-03-04T12:00:06.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.session-set",
        payload: {
          threadId: THREAD_ID,
          session: {
            threadId: THREAD_ID,
            status: "ready",
            providerName: "codex",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: "2026-03-04T12:00:06.000Z",
          },
        },
      } satisfies Extract<OrchestrationEvent, { type: "thread.session-set" }>;
      const otherThreadMessage = {
        sequence: 4,
        eventId: EventId.makeUnsafe("event-replay-other-thread"),
        aggregateKind: "thread",
        aggregateId: OTHER_THREAD_ID,
        occurredAt: "2026-03-04T12:00:07.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.message-sent",
        payload: {
          threadId: OTHER_THREAD_ID,
          messageId: MessageId.makeUnsafe("msg-replayed-other-thread"),
          role: "assistant",
          text: "Wrong thread",
          turnId: TurnId.makeUnsafe("turn-replayed-other-thread"),
          source: "native",
          streaming: false,
          createdAt: "2026-03-04T12:00:07.000Z",
          updatedAt: "2026-03-04T12:00:07.000Z",
        },
      } satisfies Extract<OrchestrationEvent, { type: "thread.message-sent" }>;
      const futureSameThreadMessage = {
        ...assistantMessage,
        sequence: 5,
        eventId: EventId.makeUnsafe("event-replay-future-assistant"),
        occurredAt: "2026-03-04T12:00:08.000Z",
        payload: {
          ...assistantMessage.payload,
          messageId: MessageId.makeUnsafe("msg-replayed-future-assistant"),
          text: "Future event",
          createdAt: "2026-03-04T12:00:08.000Z",
          updatedAt: "2026-03-04T12:00:08.000Z",
        },
      } satisfies Extract<OrchestrationEvent, { type: "thread.message-sent" }>;
      replayEvents = [assistantMessage, sessionReady, otherThreadMessage, futureSameThreadMessage];

      sendShellEventPush({
        kind: "thread-upserted",
        sequence: 3,
        thread: {
          ...createShellSnapshotFromReadModel(fixture.snapshot).threads[0]!,
          updatedAt: "2026-03-04T12:00:06.000Z",
          session: sessionReady.payload.session,
        },
      });

      await vi.waitFor(
        () => {
          const thread = getThreadFromState(useStore.getState(), THREAD_ID);
          expect(
            thread?.messages.some(
              (message) =>
                message.id === MessageId.makeUnsafe("msg-replayed-assistant") &&
                message.text === "Recovered from replay" &&
                message.streaming === false,
            ),
          ).toBe(true);
          expect(thread?.session?.orchestrationStatus).toBe("ready");
          expect(
            thread?.messages.some(
              (message) => message.id === MessageId.makeUnsafe("msg-replayed-future-assistant"),
            ),
          ).toBe(false);
          expect(thread?.messages.some((message) => message.text === "Wrong thread")).toBe(false);
        },
        { timeout: 4_000, interval: 16 },
      );
      expect(replayRequestCursors).toContain(1);
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps a snapshot retry cursorless when an older catch-up completes after a fault", async () => {
    const mounted = await mountApp();
    try {
      delayedReplayResponseCount = 1;
      replayEvents = [resumedThreadEvent()];
      sendShellEventPush({
        kind: "thread-upserted",
        sequence: 2,
        thread: createShellSnapshotFromReadModel(fixture.snapshot).threads[0]!,
      });
      await vi.waitFor(() => expect(pendingReplayResponses).toHaveLength(1));
      expect(buildThreadSubscribeInput(THREAD_ID).afterSequence).toBe(1);
      for (const listener of threadSnapshotFailureListeners) {
        listener({
          threadId: THREAD_ID,
          code: "ORCHESTRATION_PROJECTION_STATE_INCOMPLETE",
          error: new Error("Missing projection cursor"),
        });
      }
      const stale = pendingReplayResponses.shift()!;
      sendEffectRpcExit(stale.client, stale.requestId, stale.result);
      await createWsNativeApi().orchestration.getThreadDetailSnapshot({ threadId: THREAD_ID });
      expect(buildThreadSubscribeInput(THREAD_ID)).toEqual({ threadId: THREAD_ID });
      expect(useStore.getState().threadDetailSyncById?.[THREAD_ID]).toBe("failed");
    } finally {
      await mounted.cleanup();
    }
  });

  it("discards a delayed detail replay after a thread subscription retry", async () => {
    const mounted = await mountApp();
    const api = createWsNativeApi();
    const shellThread = createShellSnapshotFromReadModel(fixture.snapshot).threads[0]!;
    const pushShellSequence = (sequence: number) =>
      sendShellEventPush({ kind: "thread-upserted", sequence, thread: shellThread });

    try {
      delayedReplayResponseCount = 2;
      replayEvents = [resumedThreadEvent()];
      pushShellSequence(2);
      await vi.waitFor(() => expect(pendingReplayResponses).toHaveLength(1));

      const previousSubscriptions = subscribeThreadRequestCountById.get(THREAD_ID) ?? 0;
      delayNextThreadSnapshot = true;
      await retryThreadDetailSync(THREAD_ID);
      await vi.waitFor(() =>
        expect(subscribeThreadRequestCountById.get(THREAD_ID)).toBe(previousSubscriptions + 1),
      );

      const currentMessage = resumedThreadEvent();
      replayEvents = [
        {
          ...currentMessage,
          sequence: 3,
          eventId: EventId.makeUnsafe("event-current-replay"),
          payload: {
            ...currentMessage.payload,
            messageId: MessageId.makeUnsafe("msg-current-replay"),
            text: "Recovered by the current replay",
          },
        },
      ];
      pushShellSequence(3);
      await vi.waitFor(() => expect(pendingReplayResponses).toHaveLength(2));

      const stale = pendingReplayResponses.shift()!;
      sendEffectRpcExit(stale.client, stale.requestId, stale.result);
      pushShellSequence(4);
      await api.orchestration.getThreadDetailSnapshot({ threadId: THREAD_ID });
      expect(replayRequestCursors).toEqual([1, 1]);

      const current = pendingReplayResponses.shift()!;
      sendEffectRpcExit(current.client, current.requestId, current.result);
      await vi.waitFor(() => {
        const messages = getThreadFromState(useStore.getState(), THREAD_ID)?.messages ?? [];
        expect(messages.some((message) => message.id === "msg-current-replay")).toBe(true);
        expect(messages.some((message) => message.id === currentMessage.payload.messageId)).toBe(
          false,
        );
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("hydrates a pending approval for an orchestrator thread with no session detail", async () => {
    fixture = {
      ...fixture,
      snapshot: createSnapshot({
        creationSource: "synara_mcp",
        sourceThreadId: OTHER_THREAD_ID,
        messages: [],
        session: null,
      }),
    };
    const mounted = await mountApp();

    try {
      const requestId = ApprovalRequestId.makeUnsafe("approval-orchestrator-thread");
      fixture = {
        ...fixture,
        snapshot: {
          ...fixture.snapshot,
          snapshotSequence: 2,
          threads: fixture.snapshot.threads.map((thread) =>
            withApprovalRequest(thread, { requestId }),
          ),
          updatedAt: "2026-03-04T12:00:05.000Z",
        },
      };

      sendShellEventPush({
        kind: "thread-upserted",
        sequence: 2,
        thread: createShellSnapshotFromReadModel(fixture.snapshot).threads[0]!,
      });

      await vi.waitFor(
        () => {
          expect(getThreadDetailSnapshotRequestCount).toBeGreaterThan(0);
          expect(document.body.textContent).toContain("Approve this command?");
          expect(
            getThreadFromState(useStore.getState(), THREAD_ID)?.pendingInteractions?.[0]?.requestId,
          ).toBe(requestId);
        },
        { timeout: 4_000, interval: 16 },
      );
    } finally {
      fixture = buildFixture();
      await mounted.cleanup();
    }
  });

  it("queues a pending approval repair behind an older projection read", async () => {
    fixture = {
      ...fixture,
      snapshot: createSnapshot({
        creationSource: "synara_mcp",
        sourceThreadId: OTHER_THREAD_ID,
        messages: [],
        latestTurn: null,
        session: {
          threadId: THREAD_ID,
          status: "starting",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: null,
          lastError: null,
          updatedAt: NOW_ISO,
        },
      }),
    };
    useFakePollingClock();
    const mounted = await mountApp();

    try {
      delayNextThreadDetailSnapshotResponse = true;
      await waitForPolling(() => {
        expect(getThreadDetailSnapshotRequestCount).toBeGreaterThan(0);
        expect(pendingThreadDetailSnapshotResponse).not.toBeNull();
      });

      const delayedResponse = pendingThreadDetailSnapshotResponse!;
      const staleThread = {
        ...fixture.snapshot.threads[0]!,
        session: null,
        hasPendingApprovals: false,
      };
      pendingThreadDetailSnapshotResponse = {
        ...delayedResponse,
        result: {
          snapshotSequence: 1,
          thread: staleThread,
        },
      };

      const requestId = ApprovalRequestId.makeUnsafe("approval-after-stale-projection");
      const currentThread = withApprovalRequest(staleThread, { requestId });
      fixture = {
        ...fixture,
        snapshot: {
          ...fixture.snapshot,
          snapshotSequence: 2,
          threads: [currentThread],
          updatedAt: currentThread.updatedAt,
        },
      };
      const requestCountBeforeApproval = getThreadDetailSnapshotRequestCount;

      sendShellEventPush({
        kind: "thread-upserted",
        sequence: 2,
        thread: createShellSnapshotFromReadModel(fixture.snapshot).threads[0]!,
      });
      await vi.waitFor(() =>
        expect(getThreadFromState(useStore.getState(), THREAD_ID)?.hasPendingApprovals).toBe(true),
      );

      sendPendingThreadDetailSnapshotResponse();

      await waitForPolling(() => {
        expect(getThreadDetailSnapshotRequestCount).toBeGreaterThan(requestCountBeforeApproval);
        expect(document.body.textContent).toContain("Approve this command?");
        expect(
          getThreadFromState(useStore.getState(), THREAD_ID)?.pendingInteractions?.[0]?.requestId,
        ).toBe(requestId);
      });
    } finally {
      fixture = buildFixture();
      await mounted.cleanup();
    }
  }, 60_000);

  it("does not poll a hydrated non-actionable approval", async () => {
    const baseSnapshot = createSnapshot({
      creationSource: "synara_mcp",
      sourceThreadId: OTHER_THREAD_ID,
      messages: [],
      session: null,
    });
    fixture = {
      ...fixture,
      snapshot: {
        ...baseSnapshot,
        threads: [
          withApprovalRequest(baseSnapshot.threads[0]!, {
            requestId: ApprovalRequestId.makeUnsafe("approval-response-uncertain"),
            status: "uncertain",
          }),
        ],
      },
    };
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const mounted = await mountApp();

    try {
      await vi.waitFor(() =>
        expect(
          getThreadFromState(useStore.getState(), THREAD_ID)?.pendingInteractions?.[0],
        ).toMatchObject({ requestId: "approval-response-uncertain", status: "uncertain" }),
      );
      await vi.advanceTimersByTimeAsync(10_000);
      expect(getThreadDetailSnapshotRequestCount).toBe(0);
      expect(document.body.textContent).not.toContain("Approve this command?");
    } finally {
      fixture = buildFixture();
      await mounted.cleanup();
    }
  }, 60_000);

  it.each(["healthy", "exhausted"])(
    "polls a running thread with a %s stream without hiding an exhausted stream failure",
    async (streamState) => {
      const runningTurnId = TurnId.makeUnsafe("turn-catchup-running");
      fixture = {
        ...fixture,
        snapshot: createSnapshot({
          latestTurn: {
            turnId: runningTurnId,
            state: "running",
            requestedAt: "2026-03-04T12:00:04.000Z",
            startedAt: "2026-03-04T12:00:04.500Z",
            completedAt: null,
            assistantMessageId: null,
          },
          session: {
            threadId: THREAD_ID,
            status: "running",
            providerName: "opencode",
            runtimeMode: "full-access",
            activeTurnId: runningTurnId,
            lastError: null,
            updatedAt: "2026-03-04T12:00:04.500Z",
          },
          updatedAt: "2026-03-04T12:00:04.500Z",
        }),
      };

      const assistantMessage = {
        sequence: 2,
        eventId: EventId.makeUnsafe("event-catchup-assistant"),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: "2026-03-04T12:00:05.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.message-sent",
        payload: {
          threadId: THREAD_ID,
          messageId: MessageId.makeUnsafe("msg-catchup-assistant"),
          role: "assistant",
          text: "Recovered by periodic catch-up",
          turnId: runningTurnId,
          source: "native",
          streaming: false,
          createdAt: "2026-03-04T12:00:05.000Z",
          updatedAt: "2026-03-04T12:00:05.000Z",
        },
      } satisfies Extract<OrchestrationEvent, { type: "thread.message-sent" }>;
      const sessionReady = {
        sequence: 3,
        eventId: EventId.makeUnsafe("event-catchup-session-ready"),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: "2026-03-04T12:00:06.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.session-set",
        payload: {
          threadId: THREAD_ID,
          session: {
            threadId: THREAD_ID,
            status: "ready",
            providerName: "opencode",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: "2026-03-04T12:00:06.000Z",
          },
        },
      } satisfies Extract<OrchestrationEvent, { type: "thread.session-set" }>;
      const mounted = await mountApp();

      try {
        if (streamState === "exhausted") {
          for (const listener of threadSnapshotFailureListeners)
            listener({
              threadId: THREAD_ID,
              code: ORCHESTRATION_STREAM_OVERFLOW_CODE,
              error: new Error("overflow exhausted"),
            });
          expect(useStore.getState().threadDetailSyncById?.[THREAD_ID]).toBe("failed");
        }
        replayEvents = [assistantMessage, sessionReady];
        await vi.waitFor(
          () => {
            const thread = getThreadFromState(useStore.getState(), THREAD_ID);
            expect(
              thread?.messages.some(
                (message) =>
                  message.id === MessageId.makeUnsafe("msg-catchup-assistant") &&
                  message.text === "Recovered by periodic catch-up" &&
                  message.streaming === false,
              ),
            ).toBe(true);
            expect(thread?.session?.orchestrationStatus).toBe("ready");
          },
          { timeout: 5_000, interval: 16 },
        );
        expect(replayRequestCursors).toContain(1);
        if (streamState === "exhausted") {
          expect(useStore.getState().threadDetailSyncById?.[THREAD_ID]).toBe("failed");
          await expect
            .element(page.getByText("Thread updates paused", { exact: true }))
            .toBeVisible();
          await expect
            .element(page.getByRole("button", { name: "Retry updates", exact: true }))
            .toBeVisible();
        }
      } finally {
        fixture = buildFixture();
        await mounted.cleanup();
      }
    },
  );

  it("wakes an idle subscription when the composer arms a dispatch without a store update", async () => {
    useFakePollingClock();
    const mounted = await mountApp();
    try {
      await vi.advanceTimersByTimeAsync(2000);
      const initialReplays = replayRequestCursors.length;
      markPendingTurnDispatch(THREAD_ID);
      await vi.advanceTimersByTimeAsync(1500);
      await vi.waitFor(() => expect(replayRequestCursors.length).toBeGreaterThan(initialReplays));
    } finally {
      clearPendingTurnDispatch(THREAD_ID);
      await mounted.cleanup();
    }
  });

  it("limits skipped projection reconciles to 72 seconds since the last snapshot", async () => {
    const turnId = TurnId.makeUnsafe("turn-reconcile-deadline");
    fixture = {
      ...fixture,
      snapshot: createSnapshot({
        latestTurn: {
          turnId,
          state: "running",
          requestedAt: NOW_ISO,
          startedAt: NOW_ISO,
          completedAt: null,
          assistantMessageId: null,
        },
        session: {
          threadId: THREAD_ID,
          status: "running",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: turnId,
          lastError: null,
          updatedAt: NOW_ISO,
        },
      }),
    };
    useFakePollingClock();
    const mounted = await mountApp();

    try {
      await waitForPolling(() => expect(getThreadDetailSnapshotRequestCount).toBe(1));
      await new Promise<void>((resolve) => window.setTimeout(resolve, 100));
      const lastSnapshotAt = Date.now();

      for (const elapsedMs of [9_000, 27_000, 63_000]) {
        const previousReplayCount = replayRequestCursors.length;
        vi.setSystemTime(lastSnapshotAt + elapsedMs);
        await waitForPolling(() =>
          expect(replayRequestCursors.length).toBeGreaterThan(previousReplayCount),
        );
        expect(getThreadDetailSnapshotRequestCount).toBe(1);
      }

      vi.setSystemTime(lastSnapshotAt + 72_000);
      await waitForPolling(() => expect(getThreadDetailSnapshotRequestCount).toBe(2), 4_000);
    } finally {
      fixture = buildFixture();
      await mounted.cleanup();
    }
  });

  describe("catch-up polling while a running thread streams", () => {
    const streamingTurnId = TurnId.makeUnsafe("turn-live-streaming");

    function useStreamingThreadFixture() {
      fixture = {
        ...fixture,
        snapshot: createSnapshot({
          latestTurn: {
            turnId: streamingTurnId,
            state: "running",
            requestedAt: NOW_ISO,
            startedAt: NOW_ISO,
            completedAt: null,
            assistantMessageId: null,
          },
          session: {
            threadId: THREAD_ID,
            status: "running",
            providerName: "codex",
            runtimeMode: "full-access",
            activeTurnId: streamingTurnId,
            lastError: null,
            updatedAt: NOW_ISO,
          },
        }),
      };
    }

    async function streamAssistantMessage(index: number) {
      const sequence = index * 100 + 1;
      const messageId = MessageId.makeUnsafe(`msg-live-${index}`);
      const createdAt = new Date(Date.parse(NOW_ISO) + index * 1_000).toISOString();
      const message = {
        id: messageId,
        role: "assistant" as const,
        text: `Live chunk ${index}`,
        turnId: streamingTurnId,
        streaming: false,
        source: "native" as const,
        createdAt,
        updatedAt: createdAt,
      };
      sendThreadEventPush({
        sequence,
        eventId: EventId.makeUnsafe(`event-live-${index}`),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: createdAt,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.message-sent",
        payload: { threadId: THREAD_ID, messageId, ...message },
      });
      const [thread] = fixture.snapshot.threads;
      fixture = {
        ...fixture,
        snapshot: {
          ...fixture.snapshot,
          snapshotSequence: sequence + 49,
          threads: [{ ...thread!, messages: [...thread!.messages, message] }],
        },
      };
      await vi.waitFor(
        () =>
          expect(
            getThreadFromState(useStore.getState(), THREAD_ID)?.messages.some(
              (entry) => entry.id === messageId,
            ),
          ).toBe(true),
        { timeout: 4_000, interval: 16 },
      );
    }

    it("skips replay polls while the live stream delivers and resumes once it goes quiet", async () => {
      useStreamingThreadFixture();
      vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
      const mounted = await mountApp();

      try {
        await streamAssistantMessage(1);
        const replaysBeforeStreaming = replayRequestCursors.length;
        for (let index = 2; index <= 7; index += 1) {
          await vi.advanceTimersByTimeAsync(750);
          await streamAssistantMessage(index);
          await vi.advanceTimersByTimeAsync(750);
        }
        expect(replayRequestCursors.length).toBe(replaysBeforeStreaming);

        await vi.advanceTimersByTimeAsync(3_000);
        await vi.waitFor(
          () => expect(replayRequestCursors.length).toBeGreaterThan(replaysBeforeStreaming),
          { timeout: 4_000 },
        );
      } finally {
        fixture = buildFixture();
        await mounted.cleanup();
      }
    }, 60_000);
  });

  it("does not poll a converged terminal thread projection", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const mounted = await mountApp();

    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(getThreadDetailSnapshotRequestCount).toBe(0);
    } finally {
      await mounted.cleanup();
    }
  }, 60_000);

  it("runs one terminal reconciliation when the final assistant event is absent", async () => {
    const turnId = TurnId.makeUnsafe("turn-terminal-fence");
    const finalMessageId = MessageId.makeUnsafe("msg-terminal-fence-final");
    const startedAt = "2026-03-04T12:00:04.000Z";
    fixture = {
      ...fixture,
      snapshot: createSnapshot({
        latestTurn: {
          turnId,
          state: "running",
          requestedAt: startedAt,
          startedAt,
          completedAt: null,
          assistantMessageId: null,
        },
        session: {
          threadId: THREAD_ID,
          status: "running",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: turnId,
          lastError: null,
          updatedAt: startedAt,
        },
        updatedAt: startedAt,
      }),
    };
    const mounted = await mountApp();

    try {
      const completedAt = "2026-03-04T12:00:09.000Z";
      const currentThread = getThreadDetailFromFixtureSnapshot(THREAD_ID);
      fixture = {
        ...fixture,
        snapshot: {
          ...fixture.snapshot,
          snapshotSequence: 3,
          updatedAt: completedAt,
          threads: [
            {
              ...currentThread,
              latestTurn: {
                turnId,
                state: "completed",
                requestedAt: startedAt,
                startedAt,
                completedAt,
                assistantMessageId: finalMessageId,
              },
              messages: [
                ...currentThread.messages,
                {
                  id: finalMessageId,
                  role: "assistant",
                  text: "Recovered after the terminal fence.",
                  turnId,
                  streaming: false,
                  source: "native",
                  createdAt: completedAt,
                  updatedAt: completedAt,
                },
              ],
              session: {
                threadId: THREAD_ID,
                status: "ready",
                providerName: "codex",
                runtimeMode: "full-access",
                activeTurnId: null,
                lastError: null,
                updatedAt: completedAt,
              },
              updatedAt: completedAt,
            },
          ],
        },
      };

      sendThreadEventPush({
        sequence: 2,
        eventId: EventId.makeUnsafe("event-terminal-fence-session-ready"),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: completedAt,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.session-set",
        payload: {
          threadId: THREAD_ID,
          session: {
            threadId: THREAD_ID,
            status: "ready",
            providerName: "codex",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: completedAt,
          },
        },
      });

      await vi.waitFor(() => {
        const thread = getThreadFromState(useStore.getState(), THREAD_ID);
        expect(thread?.latestTurn?.state).toBe("completed");
        expect(thread?.messages.some((message) => message.id === finalMessageId)).toBe(false);
      });
      await vi.waitFor(
        () => {
          const thread = getThreadFromState(useStore.getState(), THREAD_ID);
          expect(getThreadDetailSnapshotRequestCount).toBeGreaterThan(0);
          expect(thread?.messages.find((message) => message.id === finalMessageId)?.text).toBe(
            "Recovered after the terminal fence.",
          );
        },
        { timeout: 10_000, interval: 16 },
      );
    } finally {
      fixture = buildFixture();
      await mounted.cleanup();
    }
  }, 120_000);

  it("keeps the terminal fence until a post-settle snapshot includes the assistant reply", async () => {
    const turnId = TurnId.makeUnsafe("turn-fence-premature-snapshot");
    const finalMessageId = MessageId.makeUnsafe("msg-fence-premature-final");
    const startedAt = "2026-03-04T12:00:04.000Z";
    const completedAt = "2026-03-04T12:00:09.000Z";
    fixture = {
      ...fixture,
      snapshot: createSnapshot({
        latestTurn: {
          turnId,
          state: "running",
          requestedAt: startedAt,
          startedAt,
          completedAt: null,
          assistantMessageId: null,
        },
        session: {
          threadId: THREAD_ID,
          status: "running",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: turnId,
          lastError: null,
          updatedAt: startedAt,
        },
        updatedAt: startedAt,
      }),
    };
    useFakePollingClock();
    const mounted = await mountApp();

    try {
      const currentThread = getThreadDetailFromFixtureSnapshot(THREAD_ID);
      fixture = {
        ...fixture,
        snapshot: {
          ...fixture.snapshot,
          snapshotSequence: 2,
          updatedAt: completedAt,
          threads: [
            {
              ...currentThread,
              latestTurn: {
                turnId,
                state: "completed",
                requestedAt: startedAt,
                startedAt,
                completedAt,
                assistantMessageId: finalMessageId,
              },
              messages: [...currentThread.messages],
              session: {
                threadId: THREAD_ID,
                status: "ready",
                providerName: "codex",
                runtimeMode: "full-access",
                activeTurnId: null,
                lastError: null,
                updatedAt: completedAt,
              },
              updatedAt: completedAt,
            },
          ],
        },
      };

      delayNextThreadDetailSnapshotResponse = true;

      sendThreadEventPush({
        sequence: 2,
        eventId: EventId.makeUnsafe("event-fence-premature-session-ready"),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: completedAt,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.session-set",
        payload: {
          threadId: THREAD_ID,
          session: {
            threadId: THREAD_ID,
            status: "ready",
            providerName: "codex",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: completedAt,
          },
        },
      });

      await vi.waitFor(() => {
        const thread = getThreadFromState(useStore.getState(), THREAD_ID);
        expect(thread?.latestTurn?.state).toBe("completed");
        expect(thread?.messages.some((message) => message.id === finalMessageId)).toBe(false);
      });

      await waitForPolling(() => {
        expect(getThreadDetailSnapshotRequestCount).toBeGreaterThan(0);
        expect(pendingThreadDetailSnapshotResponse).not.toBeNull();
      });

      sendPendingThreadDetailSnapshotResponse();

      await new Promise<void>((resolve) => window.setTimeout(resolve, 200));
      expect(
        getThreadFromState(useStore.getState(), THREAD_ID)?.messages.some(
          (message) => message.id === finalMessageId,
        ),
      ).toBe(false);

      fixture = {
        ...fixture,
        snapshot: {
          ...fixture.snapshot,
          snapshotSequence: 3,
          threads: [
            {
              ...fixture.snapshot.threads[0]!,
              messages: [
                ...currentThread.messages,
                {
                  id: finalMessageId,
                  role: "assistant",
                  text: "Recovered without a reload.",
                  turnId,
                  streaming: false,
                  source: "native",
                  createdAt: completedAt,
                  updatedAt: completedAt,
                },
              ],
            },
          ],
        },
      };

      await waitForPolling(() => {
        const thread = getThreadFromState(useStore.getState(), THREAD_ID);
        expect(getThreadDetailSnapshotRequestCount).toBeGreaterThan(1);
        expect(thread?.messages.find((message) => message.id === finalMessageId)?.text).toBe(
          "Recovered without a reload.",
        );
      });
    } finally {
      fixture = buildFixture();
      await mounted.cleanup();
    }
  }, 120_000);

  it("reconciles a missed completion from the authoritative thread projection", async () => {
    const turnId = TurnId.makeUnsafe("turn-missed-completion");
    const progressMessageId = MessageId.makeUnsafe("msg-missed-completion-progress");
    const finalMessageId = MessageId.makeUnsafe("msg-missed-completion-final");
    const startedAt = "2026-03-04T12:00:04.000Z";
    fixture = {
      ...fixture,
      snapshot: createSnapshot({
        latestTurn: {
          turnId,
          state: "running",
          requestedAt: startedAt,
          startedAt,
          completedAt: null,
          assistantMessageId: null,
        },
        session: {
          threadId: THREAD_ID,
          status: "running",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: turnId,
          lastError: null,
          updatedAt: startedAt,
        },
        updatedAt: startedAt,
      }),
    };

    const mounted = await mountApp();

    try {
      sendThreadEventPush({
        sequence: 2,
        eventId: EventId.makeUnsafe("event-missed-completion-progress"),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: "2026-03-04T12:00:05.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.message-sent",
        payload: {
          threadId: THREAD_ID,
          messageId: progressMessageId,
          role: "assistant",
          text: "Cloning repository…",
          turnId,
          source: "native",
          streaming: true,
          createdAt: "2026-03-04T12:00:05.000Z",
          updatedAt: "2026-03-04T12:00:05.000Z",
        },
      });

      await vi.waitFor(() => {
        const thread = getThreadFromState(useStore.getState(), THREAD_ID);
        expect(thread?.messages.find((message) => message.id === progressMessageId)?.text).toBe(
          "Cloning repository…",
        );
      });

      const completedAt = "2026-03-04T12:00:09.000Z";
      const currentThread = getThreadDetailFromFixtureSnapshot(THREAD_ID);
      fixture = {
        ...fixture,
        snapshot: {
          ...fixture.snapshot,
          snapshotSequence: 4,
          updatedAt: completedAt,
          threads: [
            {
              ...currentThread,
              latestTurn: {
                turnId,
                state: "completed",
                requestedAt: startedAt,
                startedAt,
                completedAt,
                assistantMessageId: finalMessageId,
              },
              messages: [
                ...currentThread.messages,
                {
                  id: progressMessageId,
                  role: "assistant",
                  text: "Cloning repository… done.",
                  turnId,
                  streaming: false,
                  source: "native",
                  createdAt: "2026-03-04T12:00:05.000Z",
                  updatedAt: "2026-03-04T12:00:08.000Z",
                },
                {
                  id: finalMessageId,
                  role: "assistant",
                  text: "Repository cloned successfully.",
                  turnId,
                  streaming: false,
                  source: "native",
                  createdAt: completedAt,
                  updatedAt: completedAt,
                },
              ],
              session: {
                threadId: THREAD_ID,
                status: "ready",
                providerName: "codex",
                runtimeMode: "full-access",
                activeTurnId: null,
                lastError: null,
                updatedAt: completedAt,
              },
              updatedAt: completedAt,
            },
          ],
        },
      };

      sendThreadEventPush({
        sequence: 3,
        eventId: EventId.makeUnsafe("event-missed-completion-session-ready"),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: completedAt,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.session-set",
        payload: {
          threadId: THREAD_ID,
          session: {
            threadId: THREAD_ID,
            status: "ready",
            providerName: "codex",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: completedAt,
          },
        },
      });

      await vi.waitFor(() => {
        const thread = getThreadFromState(useStore.getState(), THREAD_ID);
        expect(thread?.latestTurn?.state).toBe("completed");
        expect(thread?.session?.orchestrationStatus).toBe("ready");
        expect(
          thread?.messages.find((message) => message.id === progressMessageId)?.streaming,
        ).toBe(true);
      });

      await vi.waitFor(
        () => {
          const thread = getThreadFromState(useStore.getState(), THREAD_ID);
          expect(getThreadDetailSnapshotRequestCount).toBeGreaterThan(0);
          expect(thread?.latestTurn?.state).toBe("completed");
          expect(thread?.session?.orchestrationStatus).toBe("ready");
          expect(thread?.session?.activeTurnId).toBeUndefined();
          expect(
            thread?.messages.filter((message) => message.id === progressMessageId),
          ).toHaveLength(1);
          expect(
            thread?.messages.find((message) => message.id === progressMessageId)?.streaming,
          ).toBe(false);
          expect(thread?.messages.filter((message) => message.id === finalMessageId)).toHaveLength(
            1,
          );
          expect(thread?.messages.find((message) => message.id === finalMessageId)?.text).toBe(
            "Repository cloned successfully.",
          );
        },
        { timeout: 10_000, interval: 16 },
      );
    } finally {
      fixture = buildFixture();
      await mounted.cleanup();
    }
  }, 60_000);

  it("does not apply a delayed projection snapshot behind the live thread cursor", async () => {
    const turnId = TurnId.makeUnsafe("turn-delayed-projection");
    const startedAt = "2026-03-04T12:00:04.000Z";
    fixture = {
      ...fixture,
      snapshot: createSnapshot({
        latestTurn: {
          turnId,
          state: "running",
          requestedAt: startedAt,
          startedAt,
          completedAt: null,
          assistantMessageId: null,
        },
        session: {
          threadId: THREAD_ID,
          status: "running",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: turnId,
          lastError: null,
          updatedAt: startedAt,
        },
        updatedAt: startedAt,
      }),
    };

    useFakePollingClock();
    const mounted = await mountApp();

    try {
      delayNextThreadDetailSnapshotResponse = true;
      await waitForPolling(() => {
        expect(getThreadDetailSnapshotRequestCount).toBeGreaterThan(0);
        expect(pendingThreadDetailSnapshotResponse).not.toBeNull();
      });

      const completedAt = "2026-03-04T12:00:09.000Z";
      sendThreadEventPush({
        sequence: 2,
        eventId: EventId.makeUnsafe("event-delayed-projection-session-ready"),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: completedAt,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.session-set",
        payload: {
          threadId: THREAD_ID,
          session: {
            threadId: THREAD_ID,
            status: "ready",
            providerName: "codex",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: completedAt,
          },
        },
      });

      await vi.waitFor(() => {
        const thread = getThreadFromState(useStore.getState(), THREAD_ID);
        expect(thread?.latestTurn?.state).toBe("completed");
        expect(thread?.session?.orchestrationStatus).toBe("ready");
      });

      sendPendingThreadDetailSnapshotResponse();
      await new Promise<void>((resolve) => window.setTimeout(resolve, 100));

      expect(pendingThreadDetailSnapshotResponse).toBeNull();
      const thread = getThreadFromState(useStore.getState(), THREAD_ID);
      expect(thread?.latestTurn?.state).toBe("completed");
      expect(thread?.latestTurn?.completedAt).toBe(completedAt);
      expect(thread?.session?.orchestrationStatus).toBe("ready");
      expect(thread?.session?.activeTurnId).toBeUndefined();
    } finally {
      fixture = buildFixture();
      await mounted.cleanup();
    }
  }, 60_000);

  it("flushes only the first assistant chunk immediately for a message", async () => {
    const mounted = await mountApp();

    try {
      const firstAssistantChunk = {
        sequence: 2,
        eventId: EventId.makeUnsafe("event-message-immediate-1"),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: "2026-03-04T12:00:05.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.message-sent",
        payload: {
          threadId: THREAD_ID,
          messageId: MessageId.makeUnsafe("msg-assistant-immediate"),
          role: "assistant",
          text: "I’ll start",
          turnId: TurnId.makeUnsafe("turn-immediate"),
          source: "native",
          streaming: true,
          createdAt: "2026-03-04T12:00:05.000Z",
          updatedAt: "2026-03-04T12:00:05.000Z",
        },
      } satisfies Extract<OrchestrationEvent, { type: "thread.message-sent" }>;

      sendThreadEventPush(firstAssistantChunk);

      await vi.waitFor(
        () => {
          const thread = getThreadFromState(useStore.getState(), THREAD_ID);
          const message = thread?.messages.find(
            (entry) => entry.id === MessageId.makeUnsafe("msg-assistant-immediate"),
          );
          expect(message?.text).toBe("I’ll start");
          expect(message?.streaming).toBe(true);
        },
        { timeout: 4_000, interval: 16 },
      );

      const secondAssistantChunk = {
        ...firstAssistantChunk,
        sequence: 3,
        eventId: EventId.makeUnsafe("event-message-immediate-2"),
        occurredAt: "2026-03-04T12:00:05.050Z",
        payload: {
          ...firstAssistantChunk.payload,
          text: " by scanning the repository.",
          updatedAt: "2026-03-04T12:00:05.050Z",
        },
      } satisfies Extract<OrchestrationEvent, { type: "thread.message-sent" }>;

      const scheduling = (navigator as Navigator & { scheduling: { isInputPending(): boolean } })
        .scheduling;
      const inputPending = vi.spyOn(scheduling, "isInputPending").mockReturnValue(true);
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      sendThreadEventPush(secondAssistantChunk);
      await vi.waitFor(
        () => expect(buildThreadSubscribeInput(THREAD_ID)).toMatchObject({ afterSequence: 3 }),
        { interval: 1 },
      );
      const readText = () =>
        getThreadFromState(useStore.getState(), THREAD_ID)?.messages.find(
          (entry) => entry.id === secondAssistantChunk.payload.messageId,
        )?.text;
      expect(readText()).toBe("I’ll start");
      await vi.advanceTimersByTimeAsync(132);
      expect(inputPending).toHaveBeenCalled();
      expect(readText()).toBe("I’ll start by scanning the repository.");
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
      await mounted.cleanup();
    }
  });

  it("applies a batched cursor-resume replay in a single store update", async () => {
    const mounted = await mountApp();
    const messageId = MessageId.makeUnsafe("msg-assistant-replay");
    const observedMessageStates: Array<{ text: string; streaming: boolean }> = [];
    const unsubscribe = useStore.subscribe((state) => {
      const message = getThreadFromState(state, THREAD_ID)?.messages.find(
        (entry) => entry.id === messageId,
      );
      const last = observedMessageStates.at(-1);
      if (message && (last?.text !== message.text || last.streaming !== message.streaming)) {
        observedMessageStates.push({ text: message.text, streaming: message.streaming });
      }
    });

    try {
      const streamingChunk = {
        sequence: 2,
        eventId: EventId.makeUnsafe("event-message-replay-1"),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: "2026-03-04T12:00:05.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.message-sent",
        payload: {
          threadId: THREAD_ID,
          messageId,
          role: "assistant",
          text: "Working",
          turnId: TurnId.makeUnsafe("turn-replay"),
          source: "native",
          streaming: true,
          createdAt: "2026-03-04T12:00:05.000Z",
          updatedAt: "2026-03-04T12:00:05.000Z",
        },
      } satisfies Extract<OrchestrationEvent, { type: "thread.message-sent" }>;
      const completedMessage = {
        ...streamingChunk,
        sequence: 3,
        eventId: EventId.makeUnsafe("event-message-replay-2"),
        occurredAt: "2026-03-04T12:00:09.000Z",
        payload: {
          ...streamingChunk.payload,
          text: "Working done.",
          streaming: false,
          updatedAt: "2026-03-04T12:00:09.000Z",
        },
      } satisfies Extract<OrchestrationEvent, { type: "thread.message-sent" }>;

      sendThreadReplayPush(THREAD_ID, [streamingChunk, completedMessage]);

      await vi.waitFor(
        () => {
          expect(observedMessageStates.at(-1)).toEqual({
            text: "Working done.",
            streaming: false,
          });
        },
        { timeout: 4_000, interval: 16 },
      );
      expect(observedMessageStates).toEqual([{ text: "Working done.", streaming: false }]);
    } finally {
      unsubscribe();
      await mounted.cleanup();
    }
  });

  it("releases idle sidebar neighbors under cache pressure", async ({ onTestFinished }) => {
    const neighbor = ThreadId.makeUnsafe("thread-sidebar-neighbor");
    fixture.snapshot = {
      ...fixture.snapshot,
      threads: [
        ...fixture.snapshot.threads,
        { ...fixture.snapshot.threads[0]!, id: neighbor, title: "Neighbor", session: null },
      ],
    };
    const viewportSize = [window.innerWidth, window.innerHeight] as const;
    onTestFinished(() => {
      resetThreadDetailResumeCursorsForTests();
      useStore.setState(useStore.getInitialState(), true);
      return page.viewport(...viewportSize);
    });
    await page.viewport(1280, 820);
    const mounted = await mountApp({ routeThreadId: neighbor, waitForThreadId: neighbor });
    try {
      await vi.waitFor(() =>
        expect(document.querySelectorAll("[data-thread-item]")).toHaveLength(2),
      );
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await mounted.router.navigate({ to: "/$threadId", params: { threadId: THREAD_ID } });
      await vi.waitFor(() => {
        expect(isThreadDetailVisible(THREAD_ID)).toBe(true);
        expect(useStore.getState().messageIdsByThreadId?.[THREAD_ID]).toHaveLength(1);
      });
      expect(useStore.getState().messageIdsByThreadId?.[neighbor]).toHaveLength(1);
      expect(buildThreadSubscribeInput(neighbor).afterSequence).toBeDefined();
      setRetainedThreadDetailByteBudgetForTests(1);
      await vi.advanceTimersByTimeAsync(THREAD_DETAIL_PREWARM_RELEASE_MS);
      expect(useStore.getState().messageIdsByThreadId?.[neighbor]).toBeUndefined();
      expect(buildThreadSubscribeInput(neighbor).afterSequence).toBeUndefined();
      expect(useStore.getState().messageIdsByThreadId?.[THREAD_ID]).toHaveLength(1);
      expect(subscribeThreadRequestCountById.get(neighbor)).toBe(1);

      await mounted.router.navigate({ to: "/$threadId", params: { threadId: neighbor } });
      await vi.waitFor(() => {
        expect(subscribeThreadRequestCountById.get(neighbor)).toBe(2);
        expect(useStore.getState().messageIdsByThreadId?.[neighbor]).toHaveLength(1);
      });
    } finally {
      vi.useRealTimers();
      await mounted.cleanup();
    }
  });

  it("drops an evicted background lease without refetching its snapshot", async () => {
    const backgroundThreadId = ThreadId.makeUnsafe("thread-evicted-background");
    fixture.snapshot = {
      ...fixture.snapshot,
      threads: [
        ...fixture.snapshot.threads,
        {
          ...fixture.snapshot.threads[0]!,
          id: backgroundThreadId,
          title: "Background thread",
          session: null,
          latestTurn: null,
        },
      ],
    };
    const mounted = await mountApp();
    const releases: Array<() => void> = [];

    try {
      const releaseBackground = retainThreadDetailSubscription(backgroundThreadId);
      await vi.waitFor(
        () => {
          expect(subscribeThreadRequestCountById.get(backgroundThreadId)).toBe(1);
          expect(
            useStore.getState().messageIdsByThreadId?.[backgroundThreadId]?.length,
          ).toBeGreaterThan(0);
        },
        { timeout: 4_000, interval: 16 },
      );

      releaseBackground();
      for (let index = 0; index <= MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS; index += 1) {
        releases.push(
          retainThreadDetailSubscription(ThreadId.makeUnsafe(`thread-retention-filler-${index}`)),
        );
      }
      await vi.waitFor(
        () => {
          expect(useStore.getState().messageIdsByThreadId?.[backgroundThreadId] ?? []).toEqual([]);
        },
        { timeout: 4_000, interval: 16 },
      );
      await new Promise((resolve) => setTimeout(resolve, 250));

      expect(subscribeThreadRequestCountById.get(backgroundThreadId)).toBe(1);
      expect(useStore.getState().messageIdsByThreadId?.[backgroundThreadId] ?? []).toEqual([]);
    } finally {
      for (const release of releases) release();
      resetRetainedThreadDetailSubscriptionsForTests();
      await mounted.cleanup();
    }
  });

  it("recovers buffered thread events with a direct snapshot read", async () => {
    const recoveryThreadId = ThreadId.makeUnsafe("thread-buffered-recovery");
    const bufferedEvent = {
      sequence: 3,
      eventId: EventId.makeUnsafe("event-buffered-message"),
      aggregateKind: "thread",
      aggregateId: recoveryThreadId,
      occurredAt: "2026-03-04T12:00:07.000Z",
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "thread.message-sent",
      payload: {
        threadId: recoveryThreadId,
        messageId: MessageId.makeUnsafe("msg-buffered-assistant"),
        role: "assistant",
        text: "buffered reply",
        turnId: TurnId.makeUnsafe("turn-2"),
        source: "native",
        streaming: false,
        createdAt: "2026-03-04T12:00:07.000Z",
        updatedAt: "2026-03-04T12:00:07.000Z",
      },
    } satisfies Extract<OrchestrationEvent, { type: "thread.message-sent" }>;
    useComposerDraftStore.setState({
      draftsByThreadId: {},
      draftThreadsByThreadId: {
        [recoveryThreadId]: {
          projectId: PROJECT_ID,
          createdAt: NOW_ISO,
          runtimeMode: "full-access",
          interactionMode: "default",
          entryPoint: "chat",
          branch: null,
          worktreePath: null,
          envMode: "local",
          isTemporary: false,
        },
      },
      projectDraftThreadIdByProjectId: {
        [PROJECT_ID]: recoveryThreadId,
      },
    });
    const mounted = await mountApp({ routeThreadId: recoveryThreadId, waitForThreadId: null });

    try {
      await vi.waitFor(
        () => {
          expect(subscribeThreadRequestCountById.get(recoveryThreadId)).toBeGreaterThanOrEqual(1);
        },
        { timeout: 4_000, interval: 16 },
      );
      sendThreadEventPush(bufferedEvent);
      const subscribeCountBeforeMaterialization =
        subscribeThreadRequestCountById.get(recoveryThreadId) ?? 0;
      const detailSnapshotReadsBeforeMaterialization = getThreadDetailSnapshotRequestCount;

      const baseThread = fixture.snapshot.threads[0]!;
      fixture.snapshot = {
        ...fixture.snapshot,
        snapshotSequence: 2,
        threads: [
          ...fixture.snapshot.threads,
          {
            ...baseThread,
            id: recoveryThreadId,
            title: "Buffered recovery thread",
            messages: [],
            activities: [],
            proposedPlans: [],
            checkpoints: [],
            latestTurn: null,
            updatedAt: "2026-03-04T12:00:08.000Z",
          } satisfies OrchestrationReadModel["threads"][number],
        ],
      };
      sendShellEventPush({
        kind: "thread-upserted",
        sequence: 2,
        thread: createShellSnapshotFromReadModel(fixture.snapshot).threads.find(
          (thread) => thread.id === recoveryThreadId,
        )!,
      });

      let thread;
      await vi.waitFor(
        () => {
          expect(getThreadDetailSnapshotRequestCount).toBeGreaterThan(
            detailSnapshotReadsBeforeMaterialization,
          );
          expect(subscribeThreadRequestCountById.get(recoveryThreadId)).toBe(
            subscribeCountBeforeMaterialization,
          );
          thread = getThreadFromState(useStore.getState(), recoveryThreadId);
          const message = thread?.messages.find(
            (entry) => entry.id === MessageId.makeUnsafe("msg-buffered-assistant"),
          );
          expect(message?.text).toBe("buffered reply");
        },
        { timeout: 8_000, interval: 16 },
      );

      sendThreadEventPush(bufferedEvent);

      await new Promise((resolve) => window.setTimeout(resolve, 120));

      thread = getThreadFromState(useStore.getState(), recoveryThreadId);
      expect(
        thread?.messages.filter(
          (entry) => entry.id === MessageId.makeUnsafe("msg-buffered-assistant"),
        ),
      ).toHaveLength(1);
    } finally {
      await mounted.cleanup();
    }
  });

  it("recovers a promoted draft when both live promotion paths are missed", async () => {
    const draftThreadId = ThreadId.makeUnsafe("thread-draft-missed-live-promotion");
    useComposerDraftStore.setState({
      draftsByThreadId: {},
      draftThreadsByThreadId: {
        [draftThreadId]: {
          projectId: PROJECT_ID,
          createdAt: NOW_ISO,
          runtimeMode: "full-access",
          interactionMode: "default",
          entryPoint: "chat",
          branch: null,
          worktreePath: null,
          envMode: "local",
          isTemporary: false,
        },
      },
      projectDraftThreadIdByProjectId: {
        [PROJECT_ID]: draftThreadId,
      },
    });
    useFakePollingClock();
    const mounted = await mountApp({ routeThreadId: draftThreadId, waitForThreadId: null });

    try {
      await vi.waitFor(
        () => {
          expect(subscribeThreadRequestCountById.get(draftThreadId)).toBeGreaterThanOrEqual(1);
        },
        { timeout: 4_000, interval: 16 },
      );
      const subscribeCountBeforeMaterialization =
        subscribeThreadRequestCountById.get(draftThreadId) ?? 0;
      const detailReadsBeforeMaterialization = getThreadDetailSnapshotRequestCount;
      const baseThread = fixture.snapshot.threads[0]!;
      fixture.snapshot = {
        ...fixture.snapshot,
        snapshotSequence: 2,
        threads: [
          ...fixture.snapshot.threads,
          {
            ...baseThread,
            id: draftThreadId,
            title: "Recovered missed promotion",
            messages: [
              {
                id: MessageId.makeUnsafe("msg-draft-missed-live-promotion"),
                role: "assistant",
                text: "recovered without a reload",
                turnId: TurnId.makeUnsafe("turn-draft-missed-live-promotion"),
                streaming: false,
                source: "native",
                createdAt: "2026-03-04T12:00:09.000Z",
                updatedAt: "2026-03-04T12:00:09.000Z",
              },
            ],
            activities: [],
            proposedPlans: [],
            checkpoints: [],
            latestTurn: {
              turnId: TurnId.makeUnsafe("turn-draft-missed-live-promotion"),
              state: "completed",
              requestedAt: "2026-03-04T12:00:08.000Z",
              startedAt: "2026-03-04T12:00:08.100Z",
              completedAt: "2026-03-04T12:00:09.000Z",
              assistantMessageId: MessageId.makeUnsafe("msg-draft-missed-live-promotion"),
            },
            updatedAt: "2026-03-04T12:00:09.000Z",
          } satisfies OrchestrationReadModel["threads"][number],
        ],
      };

      await waitForPolling(() => {
        expect(getThreadDetailSnapshotRequestCount).toBeGreaterThan(
          detailReadsBeforeMaterialization,
        );
        expect(subscribeThreadRequestCountById.get(draftThreadId)).toBe(
          subscribeCountBeforeMaterialization,
        );
        expect(getThreadFromState(useStore.getState(), draftThreadId)?.messages.at(-1)?.text).toBe(
          "recovered without a reload",
        );
        expect(
          useComposerDraftStore.getState().draftThreadsByThreadId[draftThreadId],
        ).toBeUndefined();
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("requests a thread snapshot again when a subscribed draft thread becomes real", async () => {
    const draftThreadId = ThreadId.makeUnsafe("thread-draft-promoted");
    delayNextThreadSnapshot = true;
    useComposerDraftStore.setState({
      draftsByThreadId: {},
      draftThreadsByThreadId: {
        [draftThreadId]: {
          projectId: PROJECT_ID,
          createdAt: NOW_ISO,
          runtimeMode: "full-access",
          interactionMode: "default",
          entryPoint: "chat",
          branch: null,
          worktreePath: null,
          envMode: "local",
          isTemporary: false,
        },
      },
      projectDraftThreadIdByProjectId: {
        [PROJECT_ID]: draftThreadId,
      },
    });

    const mounted = await mountApp({
      routeThreadId: draftThreadId,
      waitForThreadId: null,
    });

    try {
      await vi.waitFor(
        () => {
          expect(
            subscribeThreadRequests.filter((threadId) => threadId === draftThreadId).length,
          ).toBeGreaterThanOrEqual(1);
        },
        { timeout: 4_000, interval: 16 },
      );
      const subscribeCountBeforeMaterialization =
        subscribeThreadRequestCountById.get(draftThreadId) ?? 0;
      const detailSnapshotReadsBeforeMaterialization = getThreadDetailSnapshotRequestCount;

      const baseThread = fixture.snapshot.threads[0]!;
      fixture.snapshot = {
        ...fixture.snapshot,
        snapshotSequence: 2,
        threads: [
          ...fixture.snapshot.threads,
          {
            ...baseThread,
            id: draftThreadId,
            title: "Promoted thread",
            messages: [],
            activities: [],
            proposedPlans: [],
            checkpoints: [],
            latestTurn: null,
            updatedAt: "2026-03-04T12:00:08.000Z",
          } satisfies OrchestrationReadModel["threads"][number],
        ],
      };

      sendThreadEventPush({
        sequence: 3,
        eventId: EventId.makeUnsafe("event-draft-promoted-assistant"),
        aggregateKind: "thread",
        aggregateId: draftThreadId,
        occurredAt: "2026-03-04T12:00:09.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.message-sent",
        payload: {
          threadId: draftThreadId,
          messageId: MessageId.makeUnsafe("msg-draft-promoted-assistant"),
          role: "assistant",
          text: "draft promotion rendered",
          turnId: TurnId.makeUnsafe("turn-draft-promoted"),
          source: "native",
          streaming: false,
          createdAt: "2026-03-04T12:00:09.000Z",
          updatedAt: "2026-03-04T12:00:09.000Z",
        },
      } satisfies Extract<OrchestrationEvent, { type: "thread.message-sent" }>);

      sendShellEventPush({
        kind: "thread-upserted",
        sequence: 2,
        thread: createShellSnapshotFromReadModel(fixture.snapshot).threads.find(
          (thread) => thread.id === draftThreadId,
        )!,
      });

      await vi.waitFor(
        () => {
          expect(useStore.getState().threadIds?.includes(draftThreadId)).toBe(true);
          expect(getThreadDetailSnapshotRequestCount).toBeGreaterThan(
            detailSnapshotReadsBeforeMaterialization,
          );
          expect(subscribeThreadRequestCountById.get(draftThreadId)).toBe(
            subscribeCountBeforeMaterialization,
          );
          const thread = getThreadFromState(useStore.getState(), draftThreadId);
          expect(thread?.messages.at(-1)?.text).toBe("draft promotion rendered");
        },
        { timeout: 4_000, interval: 16 },
      );

      const subscribeCountAfterMaterialization =
        subscribeThreadRequestCountById.get(draftThreadId) ?? 0;
      for (const listener of threadSnapshotFailureListeners) {
        listener({
          threadId: draftThreadId,
          code: "THREAD_SNAPSHOT_NOT_FOUND",
          error: new Error("The original draft stream exhausted after materialization"),
        });
      }
      await vi.waitFor(
        () => {
          expect(subscribeThreadRequestCountById.get(draftThreadId)).toBe(
            subscribeCountAfterMaterialization + 1,
          );
          expect(useStore.getState().threadDetailSyncById?.[draftThreadId]).toBe("synced");
        },
        { timeout: 4_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("hydrates a promoted draft when it first appears in a shell snapshot", async () => {
    const draftThreadId = ThreadId.makeUnsafe("thread-draft-promoted-by-snapshot");
    delayNextThreadSnapshot = true;
    useComposerDraftStore.setState({
      draftsByThreadId: {},
      draftThreadsByThreadId: {
        [draftThreadId]: {
          projectId: PROJECT_ID,
          createdAt: NOW_ISO,
          runtimeMode: "full-access",
          interactionMode: "default",
          entryPoint: "chat",
          branch: null,
          worktreePath: null,
          envMode: "local",
          isTemporary: false,
        },
      },
      projectDraftThreadIdByProjectId: {
        [PROJECT_ID]: draftThreadId,
      },
    });
    const mounted = await mountApp({ routeThreadId: draftThreadId, waitForThreadId: null });

    try {
      await vi.waitFor(
        () => {
          expect(subscribeThreadRequestCountById.get(draftThreadId)).toBeGreaterThanOrEqual(1);
        },
        { timeout: 4_000, interval: 16 },
      );
      const subscribeCountBeforeMaterialization =
        subscribeThreadRequestCountById.get(draftThreadId) ?? 0;
      const detailReadsBeforeMaterialization = getThreadDetailSnapshotRequestCount;
      const baseThread = fixture.snapshot.threads[0]!;
      fixture.snapshot = {
        ...fixture.snapshot,
        snapshotSequence: 2,
        threads: [
          ...fixture.snapshot.threads,
          {
            ...baseThread,
            id: draftThreadId,
            title: "Snapshot-promoted thread",
            messages: [
              {
                id: MessageId.makeUnsafe("msg-snapshot-promoted"),
                role: "assistant",
                text: "hydrated from promoted snapshot",
                turnId: TurnId.makeUnsafe("turn-snapshot-promoted"),
                streaming: true,
                source: "native",
                createdAt: "2026-03-04T12:00:09.000Z",
                updatedAt: "2026-03-04T12:00:09.000Z",
              },
            ],
            activities: [],
            proposedPlans: [],
            checkpoints: [],
            updatedAt: "2026-03-04T12:00:09.000Z",
          } satisfies OrchestrationReadModel["threads"][number],
        ],
      };

      sendShellEventPush({
        kind: "snapshot",
        snapshot: createShellSnapshotFromReadModel(fixture.snapshot),
      });

      await vi.waitFor(
        () => {
          expect(getThreadDetailSnapshotRequestCount).toBeGreaterThan(
            detailReadsBeforeMaterialization,
          );
          expect(subscribeThreadRequestCountById.get(draftThreadId)).toBe(
            subscribeCountBeforeMaterialization,
          );
          expect(useStore.getState().threadDetailSyncById?.[draftThreadId]).toBe("synced");
          expect(
            getThreadFromState(useStore.getState(), draftThreadId)?.messages.at(-1)?.text,
          ).toBe("hydrated from promoted snapshot");
        },
        { timeout: 4_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps a live assistant intro when a lagging thread snapshot arrives right after it", async () => {
    const mounted = await mountApp();

    try {
      const introEvent = {
        sequence: 2,
        eventId: EventId.makeUnsafe("event-assistant-intro"),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: "2026-03-04T12:00:07.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.message-sent",
        payload: {
          threadId: THREAD_ID,
          messageId: MessageId.makeUnsafe("msg-assistant-intro"),
          role: "assistant",
          text: "I'll start by scanning the repository.",
          turnId: TurnId.makeUnsafe("turn-intro"),
          source: "native",
          streaming: true,
          createdAt: "2026-03-04T12:00:07.000Z",
          updatedAt: "2026-03-04T12:00:07.000Z",
        },
      } satisfies Extract<OrchestrationEvent, { type: "thread.message-sent" }>;

      sendThreadEventPush(introEvent);

      await vi.waitFor(
        () => {
          const thread = getThreadFromState(useStore.getState(), THREAD_ID);
          const message = thread?.messages.find(
            (entry) => entry.id === MessageId.makeUnsafe("msg-assistant-intro"),
          );
          expect(message?.text).toBe("I'll start by scanning the repository.");
        },
        { timeout: 4_000, interval: 16 },
      );

      const previousFixture = fixture;
      fixture = {
        ...fixture,
        snapshot: createSnapshot({
          latestTurn: {
            turnId: TurnId.makeUnsafe("turn-intro"),
            state: "running",
            requestedAt: "2026-03-04T12:00:07.000Z",
            startedAt: "2026-03-04T12:00:07.000Z",
            completedAt: null,
            assistantMessageId: null,
          },
          updatedAt: "2026-03-04T12:00:07.500Z",
        }),
      };

      sendThreadSnapshotPush(THREAD_ID, 3);

      await vi.waitFor(
        () => {
          const thread = getThreadFromState(useStore.getState(), THREAD_ID);
          const message = thread?.messages.find(
            (entry) => entry.id === MessageId.makeUnsafe("msg-assistant-intro"),
          );
          expect(message?.text).toBe("I'll start by scanning the repository.");
          expect(thread?.latestTurn?.assistantMessageId).toBe(
            MessageId.makeUnsafe("msg-assistant-intro"),
          );
        },
        { timeout: 4_000, interval: 16 },
      );

      fixture = previousFixture;
    } finally {
      fixture = buildFixture();
      await mounted.cleanup();
    }
  });

  describe("snapshot ordering against queued and buffered events", () => {
    const orderingTurnId = TurnId.makeUnsafe("turn-snapshot-ordering");
    const orderingMessageId = MessageId.makeUnsafe("msg-snapshot-ordering");
    const orderingStartedAt = "2026-03-04T12:00:04.000Z";

    function orderingDelta(
      sequence: number,
      text: string,
    ): Extract<OrchestrationEvent, { type: "thread.message-sent" }> {
      const at = new Date(Date.parse(orderingStartedAt) + sequence * 10).toISOString();
      return {
        sequence,
        eventId: EventId.makeUnsafe(`event-snapshot-ordering-${sequence}`),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: at,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "thread.message-sent",
        payload: {
          threadId: THREAD_ID,
          messageId: orderingMessageId,
          role: "assistant",
          text,
          turnId: orderingTurnId,
          source: "native",
          streaming: true,
          createdAt: orderingStartedAt,
          updatedAt: at,
        },
      };
    }

    function runningOrderingThread(): Partial<OrchestrationThread> {
      return {
        latestTurn: {
          turnId: orderingTurnId,
          state: "running",
          requestedAt: orderingStartedAt,
          startedAt: orderingStartedAt,
          completedAt: null,
          assistantMessageId: null,
        },
        session: {
          threadId: THREAD_ID,
          status: "running",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: orderingTurnId,
          lastError: null,
          updatedAt: orderingStartedAt,
        },
        updatedAt: orderingStartedAt,
      };
    }

    function orderingThreadWithAssistantText(text: string): OrchestrationThread {
      const base = getThreadDetailFromFixtureSnapshot(THREAD_ID);
      return {
        ...base,
        messages: [
          ...base.messages,
          {
            id: orderingMessageId,
            role: "assistant",
            text,
            turnId: orderingTurnId,
            streaming: true,
            source: "native",
            createdAt: orderingStartedAt,
            updatedAt: orderingStartedAt,
          },
        ],
        latestTurn: {
          turnId: orderingTurnId,
          state: "running",
          requestedAt: orderingStartedAt,
          startedAt: orderingStartedAt,
          completedAt: null,
          assistantMessageId: orderingMessageId,
        },
      };
    }

    function orderingMessageText(): string | undefined {
      return getThreadFromState(useStore.getState(), THREAD_ID)?.messages.find(
        (message) => message.id === orderingMessageId,
      )?.text;
    }

    async function holdNextProjectionRead(): Promise<void> {
      delayNextThreadDetailSnapshotResponse = true;
      await waitForPolling(() => expect(pendingThreadDetailSnapshotResponse).not.toBeNull());
    }

    async function waitForQueuedCursor(sequence: number): Promise<void> {
      await vi.waitFor(
        () =>
          expect(buildThreadSubscribeInput(THREAD_ID)).toMatchObject({ afterSequence: sequence }),
        { timeout: 2_000, interval: 2 },
      );
    }

    async function flushThrottledDelta(sequence: number, text: string, expectedText: string) {
      sendThreadEventPush(orderingDelta(sequence, text));
      await vi.waitFor(() => expect(orderingMessageText()).toBe(expectedText), {
        timeout: 4_000,
        interval: 2,
      });
    }

    function releaseProjectionRead(snapshotSequence: number, thread: OrchestrationThread) {
      const pending = pendingThreadDetailSnapshotResponse;
      if (pending === null) {
        throw new Error("No delayed thread-detail snapshot response is pending");
      }
      pendingThreadDetailSnapshotResponse = { ...pending, result: { snapshotSequence, thread } };
      sendPendingThreadDetailSnapshotResponse();
    }

    it("does not re-apply queued assistant deltas that a projection snapshot already contains", async () => {
      fixture = { ...fixture, snapshot: createSnapshot(runningOrderingThread()) };
      useFakePollingClock();
      const mounted = await mountApp();
      try {
        await holdNextProjectionRead();
        sendThreadEventPush(orderingDelta(2, "Hello"));
        await vi.waitFor(() => expect(orderingMessageText()).toBe("Hello"), {
          timeout: 4_000,
          interval: 16,
        });
        await flushThrottledDelta(3, " big", "Hello big");
        sendThreadEventPush(orderingDelta(4, " world"));
        await waitForQueuedCursor(4);
        releaseProjectionRead(4, orderingThreadWithAssistantText("Hello big world"));

        await new Promise<void>((resolve) => window.setTimeout(resolve, 300));
        expect(orderingMessageText()).toBe("Hello big world");
      } finally {
        fixture = buildFixture();
        await mounted.cleanup();
      }
    }, 60_000);

    it("does not let a queued running session regress a newer settled projection", async () => {
      fixture = { ...fixture, snapshot: createSnapshot(runningOrderingThread()) };
      useFakePollingClock();
      const mounted = await mountApp();
      try {
        await holdNextProjectionRead();
        const nextTurnId = TurnId.makeUnsafe("turn-snapshot-ordering-next");
        const startedAt = "2026-03-04T12:00:06.000Z";
        const completedAt = "2026-03-04T12:00:08.000Z";
        sendThreadEventPush(orderingDelta(2, "Done."));
        await flushThrottledDelta(3, " Next.", "Done. Next.");
        sendThreadEventPush({
          sequence: 4,
          eventId: EventId.makeUnsafe("event-snapshot-ordering-running"),
          aggregateKind: "thread",
          aggregateId: THREAD_ID,
          occurredAt: startedAt,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "thread.session-set",
          payload: {
            threadId: THREAD_ID,
            session: {
              threadId: THREAD_ID,
              status: "running",
              providerName: "codex",
              runtimeMode: "full-access",
              activeTurnId: nextTurnId,
              lastError: null,
              updatedAt: startedAt,
            },
          },
        });
        await waitForQueuedCursor(4);
        releaseProjectionRead(5, {
          ...getThreadDetailFromFixtureSnapshot(THREAD_ID),
          latestTurn: {
            turnId: nextTurnId,
            state: "completed",
            requestedAt: startedAt,
            startedAt,
            completedAt,
            assistantMessageId: null,
          },
          session: {
            threadId: THREAD_ID,
            status: "ready",
            providerName: "codex",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: completedAt,
          },
          updatedAt: completedAt,
        });

        await new Promise<void>((resolve) => window.setTimeout(resolve, 300));
        const thread = getThreadFromState(useStore.getState(), THREAD_ID);
        expect(thread?.session?.orchestrationStatus).toBe("ready");
        expect(thread?.latestTurn?.turnId).toBe(nextTurnId);
        expect(thread?.latestTurn?.state).toBe("completed");
      } finally {
        fixture = buildFixture();
        await mounted.cleanup();
      }
    }, 60_000);

    it("ignores a thread-stream snapshot older than the applied cursor", async () => {
      const mounted = await mountApp();
      try {
        sendThreadEventPush(orderingDelta(2, "Hello"));
        await vi.waitFor(() => expect(orderingMessageText()).toBe("Hello"), {
          timeout: 4_000,
          interval: 16,
        });

        sendThreadSnapshotPush(THREAD_ID, 1);
        await new Promise<void>((resolve) => window.setTimeout(resolve, 150));
        expect(buildThreadSubscribeInput(THREAD_ID)).toMatchObject({ afterSequence: 2 });

        sendThreadEventPush(orderingDelta(2, "Hello"));
        await new Promise<void>((resolve) => window.setTimeout(resolve, 300));
        expect(orderingMessageText()).toBe("Hello");
      } finally {
        await mounted.cleanup();
      }
    }, 60_000);

    it.each([1, 40])(
      "rejects older snapshots after confirming cached resume seed %s",
      async (cachedSequence) => {
        useStore
          .getState()
          .syncServerReadModel({ ...fixture.snapshot, snapshotSequence: cachedSequence });
        setThreadDetailResumeCursor(THREAD_ID, cachedSequence);
        const mounted = await mountApp();
        try {
          sendThreadSnapshotPush(THREAD_ID, fixture.snapshot.snapshotSequence - 1);
          await new Promise<void>((resolve) => window.setTimeout(resolve, 150));
          expect(buildThreadSubscribeInput(THREAD_ID)).toMatchObject({
            afterSequence: fixture.snapshot.snapshotSequence,
          });
        } finally {
          await mounted.cleanup();
        }
      },
      60_000,
    );

    it("resyncs instead of applying buffered events after the pre-snapshot buffer overflowed", async () => {
      const mounted = await mountApp();
      try {
        delayNextThreadDetailSnapshotResponse = true;
        for (const listener of threadSnapshotFailureListeners) {
          listener({ threadId: THREAD_ID, code: null, error: new Error("stream fault") });
        }
        const chunks = Array.from({ length: 520 }, (_, index) => `${index % 10}`);
        sendThreadEventPush(orderingDelta(2, chunks[0]!));
        await vi.waitFor(() => expect(pendingThreadDetailSnapshotResponse).not.toBeNull(), {
          timeout: 4_000,
          interval: 16,
        });
        for (const [index, chunk] of chunks.entries()) {
          if (index === 0) continue;
          sendThreadEventPush(orderingDelta(index + 2, chunk));
        }
        const subscribesBeforeRelease = subscribeThreadRequestCountById.get(THREAD_ID) ?? 0;
        fixture = {
          ...fixture,
          snapshot: {
            ...fixture.snapshot,
            snapshotSequence: chunks.length + 1,
            threads: [orderingThreadWithAssistantText(chunks.join(""))],
          },
        };
        await new Promise<void>((resolve) => window.setTimeout(resolve, 200));
        releaseProjectionRead(1, buildFixture().snapshot.threads[0]!);

        await vi.waitFor(
          () => {
            expect(subscribeThreadRequestCountById.get(THREAD_ID) ?? 0).toBeGreaterThan(
              subscribesBeforeRelease,
            );
            expect(orderingMessageText()).toBe(chunks.join(""));
          },
          { timeout: 8_000, interval: 16 },
        );
      } finally {
        fixture = buildFixture();
        await mounted.cleanup();
      }
    }, 60_000);
  });
});
