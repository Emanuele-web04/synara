import {
  buildStalePendingRequestFailureDetail,
  pendingRequestInstanceKey,
} from "@synara/shared/threadSummary";
import { applyServerSettingsPatch } from "@synara/shared/serverSettings";
// Production CSS is part of the behavior under test because row height depends on it.
import "../index.css";

import {
  ApprovalRequestId,
  AutomationId,
  type AutomationCreateInput,
  type AutomationDefinition,
  CheckpointRef,
  DEFAULT_AUTOMATION_STOP_AFTER_CONSECUTIVE_FAILURES,
  DEFAULT_MODEL_BY_PROVIDER,
  EventId,
  type ExecutionEnvironmentDescriptor,
  type FilesystemBrowseResult,
  MessageId,
  type McpConnectorProposal,
  DEVICE_WS_METHODS,
  COMPUTER_WS_METHODS,
  ORCHESTRATION_WS_METHODS,
  OrchestrationProposedPlanId,
  type OrchestrationReadModel,
  ProjectId,
  type ProjectAgentOverview,
  type ServerConfig,
  type ServerProviderStatus,
  type ServerSettingsPatch,
  type ServerSettingsView,
  SpaceId,
  ThreadId,
  TurnId,
  type WsWelcomePayload,
  WS_METHODS,
  OrchestrationSessionStatus,
} from "@synara/contracts";
import {
  ATTACHMENT_CANCEL_ROUTE_PATH,
  ATTACHMENT_UPLOAD_ROUTE_PATH,
} from "@synara/shared/binaryTransfer";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { HttpResponse, http, ws } from "msw";
import { setupWorker } from "msw/browser";
import { page, userEvent } from "vitest/browser";
import React, { Profiler, type ProfilerOnRenderCallback } from "react";
import { flushSync } from "react-dom";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { render } from "vitest-browser-react";

import {
  COMPOSER_DRAFT_STORAGE_KEY,
  type ComposerImageAttachment,
  flushComposerDraftStorage,
  useComposerDraftStore,
} from "../composerDraftStore";
import { executionStorage } from "../lib/hosts/executionStorage";
import { deleteComposerImageBlobDatabaseForTests } from "../composerDraftStoreTestFixtures";
import { persistComposerImageBlob } from "../lib/composerImageBlobStore";
import {
  AUTO_SCROLL_BOTTOM_THRESHOLD_PX,
  getScrollContainerDistanceFromBottom,
} from "../chat-scroll";
import { useGroupPanelClosedStore } from "../groupPanelClosedStore";
import { useLatestProjectStore } from "../latestProjectStore";
import { useProjectEnvironmentStore } from "../projectEnvironmentStore";
import {
  INLINE_TERMINAL_CONTEXT_PLACEHOLDER,
  type TerminalContextDraft,
  removeInlineTerminalContextPlaceholder,
} from "../lib/terminalContext";
import { extractTrailingBrowserAnnotations } from "../lib/browserAnnotations";
import { isMacNavigatorPlatform, randomUUID } from "../lib/utils";
import { STARRED_MODELS_STORAGE_KEY } from "../lib/starredModels";
import { readNativeApi } from "../nativeApi";
import { deferred } from "../lib/pullRequestReactQuery.testUtils";
import { DEFAULT_THEME_STATE, getCodeThemeSeed } from "~/theme/theme.logic";
import { emitWsTransportState } from "../wsTransportEvents";
import { dispatchKanbanDraftThread } from "../lib/kanbanDispatch";
import {
  endQueuedComposerAutoDispatch,
  tryBeginQueuedComposerAutoDispatch,
} from "../lib/queuedComposerDrain";
import { useKanbanUiStore } from "../kanbanUiStore";
import { setThreadDetailResumeCursor } from "../threadDetailResumeCursors";
import { resetHomeChatProjectPrewarmStateForTests } from "../lib/chatProjects";
import { hasReconciledServerProviderStatuses } from "../lib/serverReactQuery";
import { getRouter } from "../router";
import { showContextMenuFallback } from "../contextMenuFallback";
import { useRightDockStore } from "../rightDockStore";
import { dockTerminalThreadId } from "../lib/dockTerminalScope";
import { collectLeaves } from "../splitView.logic";
import { GITHUB_INBOX_DOCK_HOST_ID } from "../rightDockStore.logic";
import { useOpenThreadTabsStore } from "../openThreadTabsStore";
import { resolveSplitViewPaneIdForThread, useSplitViewStore } from "../splitViewStore";
import { splitViewPaneScopeId } from "../lib/chatPaneScope";
import { gitQueryKeys } from "../lib/gitReactQuery";
import { usePinnedProjectsStore } from "../pinnedProjectsStore";
import { useRemoteProjectSpacesStore } from "../remoteProjectSpacesStore";
import { useSpacesUiStore } from "../spacesUiStore";
import { useRailShellStore } from "../railShellStore";
import { usePinnedThreadsStore } from "../pinnedThreadsStore";
import { useStore } from "../store";
import {
  createShellSnapshotFromReadModel,
  flattenEffectRpcRequestPayload,
  readEffectRpcClientMessage,
  sendEffectRpcChunk,
  sendEffectRpcExit,
} from "../test/effectRpcWebSocketMock";
import { makeActivity, makeDomainEvent } from "../storeTestFixtures";
import {
  createBrowserTestServerConfig,
  createBrowserTestServerSettings,
  createFullscreenTestHost,
} from "../test/browserHarness";
import { useTemporaryThreadStore } from "../temporaryThreadStore";
import { useTerminalStateStore } from "../terminalStateStore";
import { resetRetainedThreadDetailSubscriptionsForTests } from "../threadDetailSubscriptionRetention";
import { useWorkspacePathsStore } from "../workspacePathsStore";
import { readExecutionContext } from "../lib/hosts/executionContext";
import {
  addWorkspaceSession,
  removeWorkspaceSession,
  updateWorkspaceSession,
} from "../lib/hosts/workspaceSessions";
import { WorkspacePanels } from "./hosts/WorkspacePanels";

vi.mock("../lib/hosts/executionContext", { spy: true });
vi.mock("./hosts/WorkspacePanels", { spy: true });
import { getWorkspaceEditorSession } from "../lib/workspaceEditorSession";
import { resetWsNativeApiForTest } from "../wsNativeApi";
import { trackWsTurnSettlement } from "../wsTransportEvents";
import { hasActiveComposerSend, runComposerSendOnce } from "../lib/composerSendOwnership";
import {
  DeferredChatView,
  EMBEDDED_CHAT_PANEL_STATE,
  noopChatSurfaceAction,
} from "./chat/ChatThreadSurfacePrimitives";
import { useProjectAgentSummariesStore } from "./chat/project/useProjectAgentSummaries";
import { useThreadDispatchStore } from "../lib/chatDispatchStore";
import { hasUnseenSnoozeReturn } from "./Sidebar.logic";
// Pre-transform the compiler-heavy component outside the first case's timeout.
// The router's auto-split route otherwise requests this module on first mount.
import "./ChatView";

const THREAD_ID = "thread-browser-test" as ThreadId;
const OTHER_THREAD_ID = "thread-browser-test-other" as ThreadId;

// Each call to the snapshot factory gets a fresh, monotonically increasing sequence.
// The step (1_000_000) is far larger than any single test can bridge: in-test
// increments come only from `recordProjectCreateCommand`, `addThreadToSnapshot`, and
// the per-test snapshot-sync helpers, each +1 per call and bounded by waitFor-driven
// helper invocations (hundreds at most). So a late in-flight shell snapshot from a
// previous test is always strictly below the next test's base sequence and is ignored
// by `isStaleSnapshot`.
let snapshotSequenceFactory = 0;
function nextSnapshotSequence(): number {
  snapshotSequenceFactory += 1_000_000;
  return snapshotSequenceFactory;
}
const THREAD_TITLE = "Browser test thread";
const UUID_ROUTE_RE = /^\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PROJECT_ID = "project-1" as ProjectId;
const OTHER_PROJECT_ID = "project-2" as ProjectId;
const HOME_PROJECT_ID = "project-home" as ProjectId;
const STUDIO_PROJECT_ID = "project-studio" as ProjectId;
const STUDIO_DRAFT_THREAD_ID = "thread-studio-draft" as ThreadId;
const NOW_ISO = "2026-03-04T12:00:00.000Z";
const BASE_TIME_MS = Date.parse(NOW_ISO);
const ATTACHMENT_SVG = "<svg xmlns='http://www.w3.org/2000/svg' width='120' height='300'></svg>";
let attachmentResponseDelayMs = 0;
let attachmentUploadSequence = 0;
let attachmentUploadBarrier: Promise<void> | null = null;
let attachmentCancelBarrier: Promise<void> | null = null;

interface WsRequestEnvelope {
  id: string;
  body: {
    _tag: string;
    [key: string]: unknown;
  };
}

interface TestFixture {
  snapshot: OrchestrationReadModel;
  serverConfig: ServerConfig;
  serverSettings: ServerSettingsView;
  providerStatusesSnapshot: ServerConfig["providers"] | null;
  welcome: WsWelcomePayload;
  gitBranchByCwd: Record<string, string>;
  projectAgentOverviews: Record<string, unknown>;
  projectAgentSummariesPending?: boolean;
  connectorProposals: McpConnectorProposal[];
}

let fixture: TestFixture;
const wsRequests: WsRequestEnvelope["body"][] = [];
const wsLink = ws.link(/ws(s)?:\/\/.*/);

// The open provider-status subscription, so a test can push a server snapshot the
// way the real server does, after the client has already rendered an earlier one.
let providerStatusStream: {
  client: Parameters<typeof sendEffectRpcChunk>[0];
  requestId: string;
  viaConfigStream?: boolean;
} | null = null;

function pushProviderStatuses(providers: ServerConfig["providers"]): void {
  if (!providerStatusStream) {
    throw new Error("The provider status stream is not open.");
  }
  sendEffectRpcChunk(
    providerStatusStream.client,
    providerStatusStream.requestId,
    providerStatusStream.viaConfigStream
      ? { type: "providerStatuses", payload: { providers } }
      : { providers },
  );
}

interface ViewportSpec {
  name: string;
  width: number;
  height: number;
}

const DEFAULT_VIEWPORT: ViewportSpec = {
  name: "desktop",
  width: 960,
  height: 1_100,
};
const TEXT_VIEWPORT_MATRIX = [
  DEFAULT_VIEWPORT,
  { name: "tablet", width: 720, height: 1_024 },
  { name: "mobile", width: 430, height: 932 },
  { name: "narrow", width: 320, height: 700 },
] as const satisfies readonly ViewportSpec[];

interface UserRowMeasurement {
  measuredRowHeightPx: number;
  timelineWidthMeasuredPx: number;
}

interface MountedChatView {
  [Symbol.asyncDispose]: () => Promise<void>;
  cleanup: () => Promise<void>;
  measureLayout: () => Promise<ChatLayoutMeasurement>;
  measureUserRow: (targetMessageId: MessageId) => Promise<UserRowMeasurement>;
  setViewport: (viewport: ViewportSpec) => Promise<void>;
  router: ReturnType<typeof getRouter>;
}

interface ChatLayoutMeasurement {
  hostHeightPx: number;
  composerBottomPx: number;
  scrollClientHeightPx: number;
  scrollHeightPx: number;
  distanceFromBottomPx: number;
}

function isoAt(offsetSeconds: number): string {
  return new Date(BASE_TIME_MS + offsetSeconds * 1_000).toISOString();
}

function createBaseServerConfig(): ServerConfig {
  return createBrowserTestServerConfig(NOW_ISO);
}

function createUserMessage(options: {
  id: MessageId;
  text: string;
  offsetSeconds: number;
  attachments?: Array<{
    type: "image";
    id: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
  }>;
}) {
  return {
    id: options.id,
    role: "user" as const,
    text: options.text,
    ...(options.attachments ? { attachments: options.attachments } : {}),
    turnId: null,
    streaming: false,
    source: "native" as const,
    createdAt: isoAt(options.offsetSeconds),
    updatedAt: isoAt(options.offsetSeconds + 1),
  };
}

function createAssistantMessage(options: { id: MessageId; text: string; offsetSeconds: number }) {
  return {
    id: options.id,
    role: "assistant" as const,
    text: options.text,
    turnId: null,
    streaming: false,
    source: "native" as const,
    createdAt: isoAt(options.offsetSeconds),
    updatedAt: isoAt(options.offsetSeconds + 1),
  };
}

function createTerminalContext(input: {
  id: string;
  terminalLabel: string;
  lineStart: number;
  lineEnd: number;
  text: string;
}): TerminalContextDraft {
  return {
    id: input.id,
    threadId: THREAD_ID,
    terminalId: `terminal-${input.id}`,
    terminalLabel: input.terminalLabel,
    lineStart: input.lineStart,
    lineEnd: input.lineEnd,
    text: input.text,
    createdAt: NOW_ISO,
  };
}

function createQueuedChatTurn(input: {
  id: string;
  prompt: string;
  images?: ComposerImageAttachment[];
  runtimeMode?: "full-access" | "auto";
}) {
  return {
    id: input.id,
    kind: "chat" as const,
    createdAt: NOW_ISO,
    previewText: input.prompt,
    prompt: input.prompt,
    images: input.images ?? [],
    files: [],
    assistantSelections: [],
    browserAnnotations: [],
    terminalContexts: [],
    fileComments: [],
    pastedTexts: [],
    pullRequestContexts: [],
    skills: [],
    mentions: [],
    selectedProvider: "codex" as const,
    selectedModel: "gpt-5",
    selectedPromptEffort: null,
    modelSelection: { provider: "codex" as const, model: "gpt-5" },
    runtimeMode: input.runtimeMode ?? ("full-access" as const),
    interactionMode: "default" as const,
    envMode: "local" as const,
  };
}

function createComposerImage(input: {
  id: string;
  previewUrl: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
}): ComposerImageAttachment {
  const name = input.name ?? "queued-image.png";
  const mimeType = input.mimeType ?? "image/png";
  const sizeBytes = input.sizeBytes ?? 8;
  const file = new File([new Uint8Array(sizeBytes).fill(1)], name, {
    type: mimeType,
    lastModified: BASE_TIME_MS,
  });
  return {
    type: "image",
    id: input.id,
    name,
    mimeType,
    sizeBytes: file.size,
    previewUrl: input.previewUrl,
    file,
  };
}

function createSnapshotForTargetUser(options: {
  targetMessageId: MessageId;
  targetText: string;
  targetAttachmentCount?: number;
  sessionStatus?: OrchestrationSessionStatus;
  // The selection stored on the thread, which a started chat's composer shows.
  modelSelection?: OrchestrationReadModel["threads"][number]["modelSelection"];
}): OrchestrationReadModel {
  const messages: Array<OrchestrationReadModel["threads"][number]["messages"][number]> = [];

  for (let index = 0; index < 22; index += 1) {
    const isTarget = index === 3;
    const userId = `msg-user-${index}` as MessageId;
    const assistantId = `msg-assistant-${index}` as MessageId;
    const attachments =
      isTarget && (options.targetAttachmentCount ?? 0) > 0
        ? Array.from({ length: options.targetAttachmentCount ?? 0 }, (_, attachmentIndex) => ({
            type: "image" as const,
            id: `attachment-${attachmentIndex + 1}`,
            name: `attachment-${attachmentIndex + 1}.png`,
            mimeType: "image/png",
            sizeBytes: 128,
          }))
        : undefined;

    messages.push(
      createUserMessage({
        id: isTarget ? options.targetMessageId : userId,
        text: isTarget ? options.targetText : `filler user message ${index}`,
        offsetSeconds: messages.length * 3,
        ...(attachments ? { attachments } : {}),
      }),
    );
    messages.push(
      createAssistantMessage({
        id: assistantId,
        text: `assistant filler ${index}`,
        offsetSeconds: messages.length * 3,
      }),
    );
  }

  return {
    snapshotSequence: nextSnapshotSequence(),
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
        title: THREAD_TITLE,
        modelSelection: options.modelSelection ?? {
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
        messages,
        activities: [],
        proposedPlans: [],
        checkpoints: [],
        session: {
          threadId: THREAD_ID,
          status: options.sessionStatus ?? "ready",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId:
            options.sessionStatus === "running"
              ? TurnId.makeUnsafe("turn-browser-fixture-active")
              : null,
          lastError: null,
          updatedAt: NOW_ISO,
        },
      },
    ],
    updatedAt: NOW_ISO,
  };
}

function createIssue550Snapshot(options: {
  messageCount: number;
  activityCount: number;
}): OrchestrationReadModel {
  const snapshot = createSnapshotForTargetUser({
    targetMessageId: "msg-user-issue-550" as MessageId,
    targetText: "issue 550 baseline",
  });
  const messages = Array.from({ length: options.messageCount }, (_, index) =>
    index % 2 === 0
      ? createUserMessage({
          id: MessageId.makeUnsafe(`msg-issue-550-user-${index}`),
          text: `user message ${index}`,
          offsetSeconds: index * 2,
        })
      : createAssistantMessage({
          id: MessageId.makeUnsafe(`msg-issue-550-assistant-${index}`),
          text: `assistant message ${index}`,
          offsetSeconds: index * 2,
        }),
  );
  const activities = Array.from({ length: options.activityCount }, (_, index) => ({
    id: EventId.makeUnsafe(`activity-issue-550-${index}`),
    createdAt: isoAt(options.messageCount * 2 + index),
    kind: "tool.completed" as const,
    summary: `tool ${index}`,
    tone: "tool" as const,
    turnId: null,
    payload: {
      itemType: "dynamic_tool_call",
      toolName: `tool-${index}`,
    },
  }));

  return {
    ...snapshot,
    threads: snapshot.threads.map((thread) =>
      thread.id === THREAD_ID ? { ...thread, messages, activities } : thread,
    ),
  };
}

function createSnapshotWithLongAssistantResponse(): OrchestrationReadModel {
  const snapshot = createSnapshotForTargetUser({
    targetMessageId: "msg-user-assistant-overflow-target" as MessageId,
    targetText: "start",
  });

  const threads = [...snapshot.threads];
  const threadIndex = threads.findIndex((thread) => thread.id === THREAD_ID);
  if (threadIndex < 0) {
    return snapshot;
  }

  const thread = threads[threadIndex]!;
  const messages = [...thread.messages];
  const messageIndex = messages.findIndex(
    (message, index) => message.role === "assistant" && index === 7,
  );
  if (messageIndex < 0) {
    return snapshot;
  }

  const message = messages[messageIndex]!;
  messages[messageIndex] = {
    ...message,
    text: Array.from(
      { length: 240 },
      (_, lineIndex) =>
        `${lineIndex + 1}. keep the viewport stable while this response keeps growing`,
    ).join("\n"),
  };
  threads[threadIndex] = {
    ...thread,
    messages,
  };

  return {
    ...snapshot,
    threads,
  };
}

function createSnapshotWithBottomAttachments(): OrchestrationReadModel {
  const snapshot = createSnapshotForTargetUser({
    targetMessageId: "msg-user-bottom-attachments" as MessageId,
    targetText: "bottom attachments",
  });

  const threads = [...snapshot.threads];
  const threadIndex = threads.findIndex((thread) => thread.id === THREAD_ID);
  if (threadIndex < 0) {
    return snapshot;
  }

  const thread = threads[threadIndex]!;
  const messages = [...thread.messages];
  let lastUserMessageIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      lastUserMessageIndex = index;
      break;
    }
  }
  if (lastUserMessageIndex < 0) {
    return snapshot;
  }

  const lastUserMessage = messages[lastUserMessageIndex]!;
  messages[lastUserMessageIndex] = {
    ...lastUserMessage,
    text: "final user message with delayed attachments",
    attachments: Array.from({ length: 3 }, (_, attachmentIndex) => ({
      type: "image" as const,
      id: `bottom-attachment-${attachmentIndex + 1}`,
      name: `bottom-attachment-${attachmentIndex + 1}.png`,
      mimeType: "image/png",
      sizeBytes: 128,
    })),
  };
  threads[threadIndex] = {
    ...thread,
    messages,
  };

  return {
    ...snapshot,
    threads,
  };
}

function buildFixture(snapshot: OrchestrationReadModel): TestFixture {
  return {
    snapshot,
    serverConfig: createBaseServerConfig(),
    serverSettings: createBrowserTestServerSettings(NOW_ISO),
    providerStatusesSnapshot: null,
    gitBranchByCwd: {},
    projectAgentOverviews: {},
    connectorProposals: [],
    welcome: {
      cwd: "/repo/project",
      projectName: "Project",
      bootstrapProjectId: PROJECT_ID,
      bootstrapThreadId: THREAD_ID,
    },
  };
}

function findThreadDetailFromFixtureSnapshot(
  threadId: ThreadId,
): OrchestrationReadModel["threads"][number] | null {
  return fixture.snapshot.threads.find((entry) => entry.id === threadId) ?? null;
}

/** The rows of the open fallback context menu. */
function contextMenuRows() {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>('[data-slot="context-menu-popup"] button'),
  );
}

function addThreadToSnapshot(
  snapshot: OrchestrationReadModel,
  threadId: ThreadId,
): OrchestrationReadModel {
  return {
    ...snapshot,
    snapshotSequence: snapshot.snapshotSequence + 1,
    threads: [
      ...snapshot.threads,
      {
        id: threadId,
        projectId: PROJECT_ID,
        title: "New thread",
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
        messages: [],
        activities: [],
        proposedPlans: [],
        checkpoints: [],
        session: {
          threadId,
          status: "ready",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: null,
          lastError: null,
          updatedAt: NOW_ISO,
        },
      },
    ],
  };
}

function createAutomationDefinitionFromCreateRequest(
  body: WsRequestEnvelope["body"],
): AutomationDefinition {
  const input = body as unknown as AutomationCreateInput;
  const definition: AutomationDefinition = {
    id: AutomationId.makeUnsafe(`automation-${wsRequests.length}`),
    projectId: input.projectId,
    sourceThreadId: input.sourceThreadId ?? null,
    name: input.name,
    prompt: input.prompt,
    schedule: input.schedule,
    enabled: input.enabled ?? true,
    nextRunAt: null,
    modelSelection: input.modelSelection,
    runtimeMode: input.runtimeMode ?? "approval-required",
    interactionMode: input.interactionMode ?? "default",
    worktreeMode: input.worktreeMode ?? "auto",
    mode: input.mode ?? "standalone",
    targetThreadId: input.targetThreadId ?? null,
    maxIterations: input.maxIterations ?? null,
    stopAfterConsecutiveFailures:
      input.stopAfterConsecutiveFailures === undefined
        ? DEFAULT_AUTOMATION_STOP_AFTER_CONSECUTIVE_FAILURES
        : input.stopAfterConsecutiveFailures,
    consecutiveFailureCount: 0,
    disabledReason: null,
    disabledAt: null,
    completionPolicy: input.completionPolicy ?? { type: "none" },
    completionPolicyVersion: 1,
    completionPolicyUpdatedAt: NOW_ISO,
    minimumIntervalSeconds: input.minimumIntervalSeconds ?? 60,
    maxRuntimeSeconds: input.maxRuntimeSeconds ?? 3_600,
    retryPolicy: input.retryPolicy ?? { type: "none" },
    misfirePolicy: input.misfirePolicy ?? "coalesce",
    acknowledgedRisks: input.acknowledgedRisks ?? [],
    iterationCount: 0,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    archivedAt: null,
  };
  return input.providerOptions === undefined
    ? definition
    : { ...definition, providerOptions: input.providerOptions };
}

function createDraftOnlySnapshot(): OrchestrationReadModel {
  const snapshot = createSnapshotForTargetUser({
    targetMessageId: "msg-user-draft-target" as MessageId,
    targetText: "draft thread",
  });
  return {
    ...snapshot,
    threads: [],
  };
}

function withSettledThreadBranch(
  snapshot: OrchestrationReadModel,
  branch: string,
): OrchestrationReadModel {
  return {
    ...snapshot,
    threads: snapshot.threads.map((thread) =>
      thread.id === THREAD_ID ? { ...thread, branch, settledAt: NOW_ISO } : thread,
    ),
  };
}

function withOpenProjectPickerFixtures(snapshot: OrchestrationReadModel): OrchestrationReadModel {
  return {
    ...snapshot,
    projects: [
      ...snapshot.projects,
      {
        id: OTHER_PROJECT_ID,
        kind: "project",
        title: "Other Project",
        workspaceRoot: "/repo/other",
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
  };
}

function withHomeChatProject(snapshot: OrchestrationReadModel): OrchestrationReadModel {
  return {
    ...snapshot,
    projects: [
      ...snapshot.projects,
      {
        id: HOME_PROJECT_ID,
        kind: "chat",
        title: "Home",
        workspaceRoot: "/Users/tester",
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
  };
}

function withActiveHomeChatThread(snapshot: OrchestrationReadModel): OrchestrationReadModel {
  const snapshotWithHomeProject = withHomeChatProject(snapshot);
  return {
    ...snapshotWithHomeProject,
    threads: snapshotWithHomeProject.threads.map((thread) =>
      thread.id === THREAD_ID ? { ...thread, projectId: HOME_PROJECT_ID } : thread,
    ),
  };
}

function withStudioProject(snapshot: OrchestrationReadModel): OrchestrationReadModel {
  return {
    ...snapshot,
    projects: [
      ...snapshot.projects,
      {
        id: STUDIO_PROJECT_ID,
        kind: "studio",
        title: "Studio",
        workspaceRoot: "/Users/tester/Documents/Synara/Studio",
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
  };
}

// Shared configured-coordinator fixture for recovery and hub composer tests.
function createCoordinatorOverview(
  projectId: ProjectId,
  coordinatorThreadId: ThreadId,
): ProjectAgentOverview {
  return {
    projectId,
    configured: true,
    config: {
      projectId,
      coordinatorThreadId,
      coordinatorName: "Studio lead",
      coordinatorModelSelection: { provider: "codex", model: "gpt-5" },
      workerRouting: {
        modelSelection: { provider: "claudeAgent", model: "claude-opus-4-5" },
        providerOptions: { claudeAgent: { enableArtifacts: true } },
      },
      limits: {
        maxConcurrentWorkers: 8,
        maxNewWorkersPerTurn: 8,
        maxWorkerCreationsPerGoal: 40,
        maxAutomaticContinuationsPerGoal: 20,
        maxRepairRoundsPerTask: 2,
      },
      captureEnabled: true,
      enabled: true,
      automationId: null,
      revision: 1,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      disabledAt: null,
    },
    linkedProjectIds: [],
    goal: null,
    digest: null,
    blockers: [],
    recentOutcomes: [],
    coordinatorStatus: "idle",
  };
}

function withProjectScripts(
  snapshot: OrchestrationReadModel,
  scripts: OrchestrationReadModel["projects"][number]["scripts"],
): OrchestrationReadModel {
  return {
    ...snapshot,
    projects: snapshot.projects.map((project) =>
      project.id === PROJECT_ID ? { ...project, scripts: Array.from(scripts) } : project,
    ),
  };
}

function createSnapshotWithLongProposedPlan(): OrchestrationReadModel {
  const snapshot = createSnapshotForTargetUser({
    targetMessageId: "msg-user-plan-target" as MessageId,
    targetText: "plan thread",
  });
  const planMarkdown = [
    "# Ship plan mode follow-up",
    "",
    "- Step 1: capture the thread-open trace",
    "- Step 2: identify the main-thread bottleneck",
    "- Step 3: keep collapsed cards cheap",
    "- Step 4: render the full markdown only on demand",
    "- Step 5: preserve export and save actions",
    "- Step 6: add regression coverage",
    "- Step 7: verify route transitions stay responsive",
    "- Step 8: confirm no server-side work changed",
    "- Step 9: confirm short plans still render normally",
    "- Step 10: confirm long plans stay collapsed by default",
    "- Step 11: confirm preview text is still useful",
    "- Step 12: confirm plan follow-up flow still works",
    "- Step 13: confirm timeline virtualization still behaves",
    "- Step 14: confirm theme styling still looks correct",
    "- Step 15: confirm save dialog behavior is unchanged",
    "- Step 16: confirm download behavior is unchanged",
    "- Step 17: confirm code fences do not parse until expand",
    "- Step 18: confirm preview truncation ends cleanly",
    "- Step 19: confirm markdown links still open in editor after expand",
    "- Step 20: confirm deep hidden detail only appears after expand",
    "",
    "```ts",
    "export const hiddenPlanImplementationDetail = 'deep hidden detail only after expand';",
    "```",
  ].join("\n");

  return {
    ...snapshot,
    threads: snapshot.threads.map((thread) =>
      thread.id === THREAD_ID
        ? Object.assign({}, thread, {
            proposedPlans: [
              {
                id: "plan-browser-test",
                turnId: null,
                planMarkdown,
                implementedAt: null,
                implementationThreadId: null,
                createdAt: isoAt(1_000),
                updatedAt: isoAt(1_001),
              },
            ],
            updatedAt: isoAt(1_001),
          })
        : thread,
    ),
  };
}

function createSnapshotWithActiveInlinePlan(): OrchestrationReadModel {
  const snapshot = createSnapshotForTargetUser({
    targetMessageId: "msg-user-inline-plan-target" as MessageId,
    targetText: "inline plan thread",
    sessionStatus: "running",
  });
  const activeTurnId = TurnId.makeUnsafe("turn-inline-plan");

  return {
    ...snapshot,
    threads: snapshot.threads.map((thread) =>
      thread.id === THREAD_ID
        ? {
            ...thread,
            latestTurn: {
              turnId: activeTurnId,
              state: "running",
              requestedAt: isoAt(1_000),
              startedAt: isoAt(1_001),
              completedAt: null,
              assistantMessageId: null,
            },
            activities: [
              {
                id: EventId.makeUnsafe("activity-inline-plan"),
                createdAt: isoAt(1_002),
                kind: "turn.tasks.updated",
                summary: "Tasks updated",
                tone: "info",
                turnId: activeTurnId,
                payload: {
                  tasks: [
                    {
                      task: "Inspecting ChatView boundaries",
                      status: "inProgress",
                    },
                    {
                      task: "Patch the shared checklist receiver",
                      status: "pending",
                    },
                    {
                      task: "Run final validation",
                      status: "completed",
                    },
                  ],
                },
              },
              {
                id: EventId.makeUnsafe("activity-inline-background-task"),
                createdAt: isoAt(1_003),
                kind: "task.started",
                summary: "Background agent started",
                tone: "info",
                turnId: activeTurnId,
                payload: {
                  taskId: "task-inline-background-agent",
                  taskType: "subagent",
                },
              },
            ],
            session: thread.session
              ? {
                  ...thread.session,
                  status: "running",
                  activeTurnId,
                  updatedAt: isoAt(1_003),
                }
              : null,
            updatedAt: isoAt(1_003),
          }
        : thread,
    ),
  };
}

function createSnapshotWithTallComposerStack(): OrchestrationReadModel {
  const snapshot = createSnapshotWithActiveInlinePlan();
  const activeTurnId = TurnId.makeUnsafe("turn-inline-plan");

  return {
    ...snapshot,
    threads: snapshot.threads.map((thread) =>
      thread.id === THREAD_ID
        ? {
            ...thread,
            checkpoints: [
              {
                turnId: activeTurnId,
                checkpointTurnCount: 1,
                checkpointRef: CheckpointRef.makeUnsafe("checkpoint-inline-plan"),
                status: "ready",
                files: [
                  {
                    path: "apps/web/src/components/ChatView.tsx",
                    kind: "modified",
                    additions: 12,
                    deletions: 4,
                  },
                  {
                    path: "apps/web/src/components/ChatView.browser.tsx",
                    kind: "modified",
                    additions: 36,
                    deletions: 0,
                  },
                ],
                assistantMessageId: null,
                completedAt: isoAt(1_004),
              },
            ],
          }
        : thread,
    ),
  };
}

function createSnapshotWithSettledInlinePlan(): OrchestrationReadModel {
  const snapshot = createSnapshotWithActiveInlinePlan();
  const activeTurnId = TurnId.makeUnsafe("turn-inline-plan");

  return {
    ...snapshot,
    threads: snapshot.threads.map((thread) =>
      thread.id === THREAD_ID
        ? {
            ...thread,
            latestTurn: {
              turnId: activeTurnId,
              state: "completed",
              requestedAt: isoAt(1_000),
              startedAt: isoAt(1_001),
              completedAt: isoAt(1_004),
              assistantMessageId: MessageId.makeUnsafe("msg-assistant-inline-plan-complete"),
            },
            messages: [
              ...thread.messages,
              {
                turnId: activeTurnId,
                id: MessageId.makeUnsafe("msg-assistant-inline-plan-complete"),
                role: "assistant",
                text: "Finished the investigation.",
                createdAt: isoAt(1_004),
                updatedAt: isoAt(1_004),
                completedAt: isoAt(1_004),
                streaming: false,
                source: "native",
              },
            ],
            session: thread.session
              ? {
                  ...thread.session,
                  status: "ready",
                  activeTurnId: null,
                  updatedAt: isoAt(1_004),
                }
              : null,
            updatedAt: isoAt(1_004),
          }
        : thread,
    ),
  };
}

// A plan-mode thread whose latest turn has settled and that still has an
// actionable (unimplemented) proposed plan. This is exactly the state where the
// live composer shows the plan-follow-up prompt, so it's the setup that used to
// misroute an auto-dispatched queued *chat* turn into the plan-follow-up path.
function createSnapshotWithSettledPlanAwaitingFollowUp(): OrchestrationReadModel {
  const snapshot = createSnapshotWithSettledInlinePlan();
  const planMarkdown = [
    "# Proposed plan",
    "",
    "- Step 1: capture the failing state",
    "- Step 2: apply the fix",
    "- Step 3: add regression coverage",
  ].join("\n");

  return {
    ...snapshot,
    threads: snapshot.threads.map((thread) =>
      thread.id === THREAD_ID
        ? {
            ...thread,
            interactionMode: "plan",
            hasActionableProposedPlan: true,
            proposedPlans: [
              {
                id: "plan-awaiting-follow-up",
                turnId: null,
                planMarkdown,
                implementedAt: null,
                implementationThreadId: null,
                createdAt: isoAt(1_005),
                updatedAt: isoAt(1_005),
              },
            ],
            updatedAt: isoAt(1_005),
          }
        : thread,
    ),
  };
}

function createSnapshotWithInlineToolOverflow(options: {
  active: boolean;
}): OrchestrationReadModel {
  const snapshot = createSnapshotForTargetUser({
    targetMessageId: "msg-user-inline-tools-target" as MessageId,
    targetText: "inline tools thread",
    sessionStatus: options.active ? "running" : "ready",
  });
  const activeTurnId = TurnId.makeUnsafe("turn-inline-tools");

  return {
    ...snapshot,
    threads: snapshot.threads.map((thread) =>
      thread.id === THREAD_ID
        ? {
            ...thread,
            latestTurn: {
              turnId: activeTurnId,
              state: options.active ? "running" : "completed",
              requestedAt: isoAt(1_100),
              startedAt: isoAt(1_101),
              completedAt: options.active ? null : isoAt(1_108),
              assistantMessageId: MessageId.makeUnsafe("msg-assistant-inline-tools"),
            },
            activities: Array.from({ length: 6 }, (_, index) => ({
              id: EventId.makeUnsafe(`activity-inline-tool-${index + 1}`),
              createdAt: isoAt(1_102 + index),
              kind: "tool.completed" as const,
              summary: `tool ${index + 1}`,
              tone: "tool" as const,
              turnId: activeTurnId,
              payload: {
                itemType: "dynamic_tool_call",
                toolName: `tool-${index + 1}`,
              },
            })),
            messages: [
              ...thread.messages,
              {
                turnId: activeTurnId,
                id: MessageId.makeUnsafe("msg-assistant-inline-tools"),
                role: "assistant",
                text: "Wrapped up the inline tool review.",
                createdAt: isoAt(1_109),
                updatedAt: isoAt(1_109),
                completedAt: options.active ? undefined : isoAt(1_109),
                streaming: false,
                source: "native",
              },
            ],
            session: thread.session
              ? {
                  ...thread.session,
                  status: options.active ? "running" : "ready",
                  activeTurnId: options.active ? activeTurnId : null,
                  updatedAt: options.active ? isoAt(1_107) : isoAt(1_108),
                }
              : null,
            updatedAt: options.active ? isoAt(1_107) : isoAt(1_109),
          }
        : thread,
    ),
  };
}

function findInlineToolsTurnDisclosure(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>(
    "[data-message-id='msg-assistant-inline-tools'] [data-turn-header='completed'] button[aria-expanded]",
  );
}

function createSnapshotWithHistoricalToolHydrationDuringLiveTurn(options: {
  hydrateHistoricalActivities: boolean;
}): OrchestrationReadModel {
  const snapshot = createSnapshotWithInlineToolOverflow({ active: false });
  const liveTurnId = TurnId.makeUnsafe("turn-after-inline-tools");

  return {
    ...snapshot,
    threads: snapshot.threads.map((thread) =>
      thread.id === THREAD_ID
        ? {
            ...thread,
            latestTurn: {
              turnId: liveTurnId,
              state: "running",
              requestedAt: isoAt(1_200),
              startedAt: isoAt(1_201),
              completedAt: null,
              assistantMessageId: MessageId.makeUnsafe("msg-assistant-live-after-history"),
            },
            activities: options.hydrateHistoricalActivities ? thread.activities : [],
            messages: [
              ...thread.messages,
              {
                turnId: liveTurnId,
                id: MessageId.makeUnsafe("msg-user-live-after-history"),
                role: "user",
                text: "Keep working while history hydrates.",
                createdAt: isoAt(1_200),
                updatedAt: isoAt(1_200),
                streaming: false,
                source: "native",
              },
              {
                turnId: liveTurnId,
                id: MessageId.makeUnsafe("msg-assistant-live-after-history"),
                role: "assistant",
                text: "Current turn is still running.",
                createdAt: isoAt(1_202),
                updatedAt: isoAt(1_202),
                streaming: false,
                source: "native",
              },
            ],
            session: thread.session
              ? {
                  ...thread.session,
                  status: "running",
                  activeTurnId: liveTurnId,
                  updatedAt: isoAt(1_202),
                }
              : null,
            updatedAt: isoAt(1_202),
          }
        : thread,
    ),
  };
}

function recordProjectCreateCommand(command: unknown): boolean {
  if (
    !command ||
    typeof command !== "object" ||
    !("type" in command) ||
    command.type !== "project.create" ||
    !("projectId" in command) ||
    !("workspaceRoot" in command) ||
    !("title" in command)
  ) {
    return false;
  }

  const projectId = command.projectId as ProjectId;
  fixture = {
    ...fixture,
    snapshot: {
      ...fixture.snapshot,
      snapshotSequence: fixture.snapshot.snapshotSequence + 1,
      projects: [
        ...fixture.snapshot.projects.filter((project) => project.id !== projectId),
        {
          id: projectId,
          kind:
            "kind" in command && (command.kind === "chat" || command.kind === "studio")
              ? command.kind
              : "project",
          title: String(command.title),
          workspaceRoot: String(command.workspaceRoot),
          defaultModelSelection:
            "defaultModelSelection" in command &&
            command.defaultModelSelection &&
            typeof command.defaultModelSelection === "object"
              ? (command.defaultModelSelection as OrchestrationReadModel["projects"][number]["defaultModelSelection"])
              : {
                  provider: "codex" as const,
                  model: "gpt-5",
                },
          scripts: [],
          createdAt:
            "createdAt" in command && typeof command.createdAt === "string"
              ? command.createdAt
              : NOW_ISO,
          updatedAt: NOW_ISO,
          deletedAt: null,
        },
      ],
      updatedAt: NOW_ISO,
    },
  };
  return true;
}

function resolveWsRpc(body: WsRequestEnvelope["body"]): unknown {
  const tag = body._tag;
  if (tag === ORCHESTRATION_WS_METHODS.getInlineVisual) {
    return {
      visualId: body.visualId,
      html: JSON.stringify({
        blocks: [
          {
            type: "choices",
            options: [
              { label: "Visual follow up", message: "Follow up from visual" },
              { label: "Wait" },
            ],
          },
        ],
      }),
    };
  }
  if (tag === ORCHESTRATION_WS_METHODS.getShellSnapshot) {
    return createShellSnapshotFromReadModel(fixture.snapshot);
  }
  if (tag === ORCHESTRATION_WS_METHODS.getSnapshot) {
    return fixture.snapshot;
  }
  if (tag === WS_METHODS.filesystemBrowse) {
    // The project dialog now browses typed paths. These fixtures have no matching folders.
    return { parentPath: "/repo", entries: [] } satisfies FilesystemBrowseResult;
  }
  if (tag === ORCHESTRATION_WS_METHODS.dispatchCommand) {
    if (recordProjectCreateCommand(body.command)) {
      return { sequence: fixture.snapshot.snapshotSequence };
    }
    return { sequence: fixture.snapshot.snapshotSequence + 1 };
  }
  if (tag === WS_METHODS.automationCreate) {
    return createAutomationDefinitionFromCreateRequest(body);
  }
  if (tag === WS_METHODS.accountStatus) {
    // The app asks for the account on every mount. An unanswered RPC would
    // leave the rail on its "still checking" entry point, so this harness
    // answers the local-only mode the rest of the fixtures describe: no
    // account, no sign-out prompt in flight.
    return { state: "signed-out" } as const;
  }
  if (tag === WS_METHODS.serverGetSettings) {
    return fixture.serverSettings;
  }
  if (tag === WS_METHODS.serverUpdateSettings) {
    // Answers like the server: the stored settings with the patch applied, so the
    // shared new-chat defaults a mount migrates are not read back as empty.
    const { _tag: _updateTag, ...patch } = body;
    fixture = {
      ...fixture,
      serverSettings: applyServerSettingsPatch(
        fixture.serverSettings,
        patch as ServerSettingsPatch,
      ),
    };
    return fixture.serverSettings;
  }
  if (tag === WS_METHODS.serverListMcpConnectorProposals) {
    return fixture.connectorProposals;
  }
  if (tag === WS_METHODS.serverResolveMcpConnectorProposal) {
    const proposal = fixture.connectorProposals.find(
      (candidate) => candidate.proposalId === body.proposalId,
    );
    if (!proposal || body.resolution !== "dismissed") return null;
    const dismissed = { ...proposal, state: "dismissed" as const };
    fixture.connectorProposals = fixture.connectorProposals.map((candidate) =>
      candidate === proposal ? dismissed : candidate,
    );
    return { proposal: dismissed, authorizationUrl: null };
  }
  if (tag === WS_METHODS.serverGetConfig) {
    return fixture.serverConfig;
  }
  if (tag === WS_METHODS.providerListModels) {
    // Keep the full-app fixture contract-valid and neutral. Returning the
    // generic `{}` fallback makes real discovery retry malformed responses,
    // which leaks unrelated retry pressure across this file's many mounts.
    return { models: [], source: "unsupported", cached: false };
  }
  if (tag === WS_METHODS.projectsListDevServers) {
    return { servers: [] };
  }
  if (tag === WS_METHODS.automationList) {
    return { definitions: [], runs: [] };
  }
  // The sidebar reads to-dos; the `{}` fallback would fail to decode.
  if (tag === WS_METHODS.todoList) {
    return { todos: [] };
  }
  // The Code review badge shares the inbox list; keep its background read contract-valid.
  if (tag === WS_METHODS.githubInboxList) {
    return {
      viewer: null,
      items: [],
      errors: [],
      repositoryBatches: [],
      rateLimit: null,
      reviewRequestedCount: 0,
      reviewRequestedCountIncomplete: false,
    };
  }
  if (tag === WS_METHODS.gitListBranches) {
    const cwd = typeof body.cwd === "string" ? body.cwd : null;
    const branchName = cwd ? (fixture.gitBranchByCwd[cwd] ?? "main") : "main";
    return {
      isRepo: true,
      hasOriginRemote: true,
      branches: [
        {
          name: branchName,
          current: true,
          isDefault: true,
          worktreePath: null,
        },
      ],
    };
  }
  if (tag === WS_METHODS.gitStatus) {
    const cwd = typeof body.cwd === "string" ? body.cwd : null;
    const branchName = cwd ? (fixture.gitBranchByCwd[cwd] ?? "main") : "main";
    return {
      branch: branchName,
      hasWorkingTreeChanges: false,
      workingTree: {
        files: [],
        insertions: 0,
        deletions: 0,
      },
      hasUpstream: true,
      upstreamBranch: null,
      aheadCount: 0,
      behindCount: 0,
      pr: null,
    };
  }
  if (tag === WS_METHODS.gitCreateWorktree) {
    const requestedBranch =
      typeof body.newBranch === "string"
        ? body.newBranch
        : typeof body.branch === "string"
          ? body.branch
          : "main";
    return {
      worktree: {
        path: `/repo/.codex/worktrees/project/${requestedBranch.replaceAll("/", "-")}`,
        branch: requestedBranch,
      },
    };
  }
  if (tag === WS_METHODS.gitCreateDetachedWorktree) {
    return {
      worktree: {
        path: "/repo/.codex/worktrees/generated/synara",
        ref: "0123456789abcdef0123456789abcdef01234567",
        branch: typeof body.newBranch === "string" ? body.newBranch : null,
      },
    };
  }
  if (tag === WS_METHODS.projectsSearchEntries) {
    return {
      entries: [],
      truncated: false,
    };
  }
  if (tag === WS_METHODS.projectAgentListTasks) return { tasks: [], nextCursor: null };
  if (tag === WS_METHODS.projectAgentListActivity) return { activity: [], nextCursor: null };
  if (tag === WS_METHODS.projectAgentListDocuments) return { documents: [] };
  if (tag === WS_METHODS.projectAgentListThreadIndex) return { threads: [] };
  if (tag === WS_METHODS.projectAgentGetOverview) {
    const projectId = typeof body.projectId === "string" ? body.projectId : "";
    return fixture.projectAgentOverviews[projectId] ?? {};
  }
  if (tag === WS_METHODS.terminalOpen) {
    return {
      threadId: typeof body.threadId === "string" ? body.threadId : THREAD_ID,
      terminalId: typeof body.terminalId === "string" ? body.terminalId : "default",
      cwd: typeof body.cwd === "string" ? body.cwd : "/repo/project",
      status: "running",
      pid: 123,
      history: "",
      exitCode: null,
      exitSignal: null,
      updatedAt: NOW_ISO,
    };
  }
  if (
    tag === WS_METHODS.shellOpenInEditor ||
    tag === WS_METHODS.terminalWrite ||
    tag === WS_METHODS.terminalClose
  ) {
    return null;
  }
  return {};
}

const turnStartText = (request: (typeof wsRequests)[number]): string | null =>
  request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
  typeof request.command === "object" &&
  request.command !== null &&
  "type" in request.command &&
  request.command.type === "thread.turn.start" &&
  "message" in request.command &&
  typeof request.command.message === "object" &&
  request.command.message !== null &&
  "text" in request.command.message &&
  typeof request.command.message.text === "string"
    ? request.command.message.text
    : null;

function installDeterministicSendNativeApi(options?: {
  rejectTurnStart?: boolean;
  beforeWorktreeCreation?: () => Promise<void>;
  beforeTurnStart?: () => Promise<void>;
  beforeShellSnapshot?: () => Promise<void>;
  beforeTerminalOpen?: () => Promise<void>;
  projectThreadCommands?: boolean;
}): () => void {
  const previousNativeApi = window.nativeApi;
  const wsNativeApi = readNativeApi();
  if (!wsNativeApi) {
    throw new Error("Expected browser native API fixture.");
  }

  Object.defineProperty(window, "nativeApi", {
    configurable: true,
    value: {
      ...wsNativeApi,
      git: {
        ...wsNativeApi.git,
        createDetachedWorktree: async (
          input: Parameters<typeof wsNativeApi.git.createDetachedWorktree>[0],
        ) => {
          const request: WsRequestEnvelope["body"] = {
            _tag: WS_METHODS.gitCreateDetachedWorktree,
            ...input,
          };
          wsRequests.push(request);
          await options?.beforeWorktreeCreation?.();
          return resolveWsRpc(request) as Awaited<
            ReturnType<typeof wsNativeApi.git.createDetachedWorktree>
          >;
        },
      },
      terminal: {
        ...wsNativeApi.terminal,
        open: async (input: Parameters<typeof wsNativeApi.terminal.open>[0]) => {
          const request: WsRequestEnvelope["body"] = {
            _tag: WS_METHODS.terminalOpen,
            ...input,
          };
          wsRequests.push(request);
          await options?.beforeTerminalOpen?.();
          return resolveWsRpc(request) as Awaited<ReturnType<typeof wsNativeApi.terminal.open>>;
        },
        write: async (input: Parameters<typeof wsNativeApi.terminal.write>[0]) => {
          wsRequests.push({
            _tag: WS_METHODS.terminalWrite,
            ...input,
          });
        },
      },
      orchestration: {
        ...wsNativeApi.orchestration,
        getShellSnapshot: async () => {
          await options?.beforeShellSnapshot?.();
          return wsNativeApi.orchestration.getShellSnapshot();
        },
        dispatchCommand: async (
          command: Parameters<typeof wsNativeApi.orchestration.dispatchCommand>[0],
        ) => {
          wsRequests.push({
            _tag: ORCHESTRATION_WS_METHODS.dispatchCommand,
            command,
          });
          if (command.type === "thread.turn.start" || command.type === "thread.turn.resume")
            await options?.beforeTurnStart?.();
          if (options?.rejectTurnStart && command.type === "thread.turn.start") {
            throw new Error("Turn start failed for test.");
          }
          if (options?.projectThreadCommands && command.type === "thread.create") {
            const snapshot = addThreadToSnapshot(fixture.snapshot, command.threadId);
            fixture.snapshot = {
              ...snapshot,
              threads: snapshot.threads.map((thread) =>
                thread.id === command.threadId
                  ? { ...thread, ...command, id: command.threadId, session: null }
                  : thread,
              ),
            };
            useStore.getState().syncServerReadModel(fixture.snapshot);
          }
          if (options?.projectThreadCommands && command.type === "thread.meta.update") {
            const patch = Object.fromEntries(
              Object.entries(command).filter(([, value]) => value !== undefined),
            );
            fixture.snapshot = {
              ...fixture.snapshot,
              snapshotSequence: fixture.snapshot.snapshotSequence + 1,
              threads: fixture.snapshot.threads.map((thread) =>
                thread.id === command.threadId ? { ...thread, ...patch } : thread,
              ),
            };
            useStore.getState().syncServerReadModel(fixture.snapshot);
          }
          return { sequence: fixture.snapshot.snapshotSequence + 1 };
        },
      },
    },
  });

  return () => {
    if (previousNativeApi) {
      Object.defineProperty(window, "nativeApi", {
        configurable: true,
        value: previousNativeApi,
      });
    } else {
      Reflect.deleteProperty(window, "nativeApi");
    }
  };
}

function toRecordedWsRequestBody(request: {
  readonly tag: string;
  readonly payload: unknown;
}): WsRequestEnvelope["body"] {
  if (request.tag === ORCHESTRATION_WS_METHODS.dispatchCommand) {
    return {
      _tag: request.tag,
      command: request.payload,
    };
  }
  return flattenEffectRpcRequestPayload(request.tag, request.payload);
}

const worker = setupWorker(
  wsLink.addEventListener("connection", ({ client }) => {
    client.addEventListener("message", (event) => {
      const rawData = event.data;
      if (typeof rawData !== "string") return;
      const parsed = readEffectRpcClientMessage(client, rawData);
      if (parsed.kind !== "request") return;

      const requestBody = toRecordedWsRequestBody(parsed.request);
      const method = requestBody._tag;
      wsRequests.push(requestBody);

      if (method === WS_METHODS.subscribeServerLifecycle) {
        sendEffectRpcChunk(client, parsed.request.id, {
          type: "welcome",
          payload: fixture.welcome,
        });
        return;
      }
      if (method === WS_METHODS.subscribeServerConfig) {
        providerStatusStream = {
          client,
          requestId: parsed.request.id,
          viaConfigStream: true,
        };
        sendEffectRpcChunk(client, parsed.request.id, {
          type: "snapshot",
          config: fixture.serverConfig,
        });
        if (requestBody.includeInitialSettings === true) {
          sendEffectRpcChunk(client, parsed.request.id, {
            type: "settingsUpdated",
            payload: { settings: fixture.serverSettings },
          });
        }
        return;
      }
      if (method === ORCHESTRATION_WS_METHODS.subscribeShell) {
        sendEffectRpcChunk(client, parsed.request.id, {
          kind: "snapshot",
          snapshot: createShellSnapshotFromReadModel(fixture.snapshot),
        });
        return;
      }
      if (method === ORCHESTRATION_WS_METHODS.subscribeThread && "threadId" in requestBody) {
        const threadId = requestBody.threadId as ThreadId;
        const thread = findThreadDetailFromFixtureSnapshot(threadId);
        if (!thread) {
          return;
        }
        sendEffectRpcChunk(client, parsed.request.id, {
          kind: "snapshot",
          snapshot: {
            snapshotSequence: fixture.snapshot.snapshotSequence,
            thread,
          },
        });
        return;
      }
      if (method === WS_METHODS.subscribeServerProviderStatuses) {
        providerStatusStream = { client, requestId: parsed.request.id };
        if (fixture.providerStatusesSnapshot) {
          sendEffectRpcChunk(client, parsed.request.id, {
            providers: fixture.providerStatusesSnapshot,
          });
        }
        return;
      }
      // A slow initial discovery request stays pending without emitting updates or retries.
      if (method === WS_METHODS.projectAgentListSummaries && fixture.projectAgentSummariesPending) {
        return;
      }
      if (
        method === WS_METHODS.subscribeServerSettings ||
        method === WS_METHODS.subscribeServerKeepAwake ||
        method === WS_METHODS.subscribeTerminalEvents ||
        method === WS_METHODS.subscribeOrchestrationDomainEvents ||
        method === WS_METHODS.subscribeProjectDevServerEvents ||
        method === WS_METHODS.subscribeAutomationEvents ||
        method === WS_METHODS.subscribeTodoEvents ||
        method === WS_METHODS.subscribeMatesEvents ||
        method === WS_METHODS.subscribeInboxRecapsEvents ||
        // Left open like the rest: these are infinite subscriptions, and the
        // default below answers with an Exit, which a stream RPC reads as the
        // socket dying and answers with a full reconnect. That loops forever
        // and starves the RPCs these tests are actually asserting on.
        method === DEVICE_WS_METHODS.subscribeEvents ||
        method === COMPUTER_WS_METHODS.subscribeEvents
      ) {
        return;
      }
      sendEffectRpcExit(client, parsed.request.id, resolveWsRpc(requestBody));
    });
  }),
  http.post(`*${ATTACHMENT_UPLOAD_ROUTE_PATH}`, async ({ request }) => {
    const url = new URL(request.url);
    const bytes = await request.arrayBuffer();
    await attachmentUploadBarrier;
    attachmentUploadSequence += 1;
    return HttpResponse.json(
      {
        type: url.searchParams.get("type") ?? "file",
        id: `att_v2_${String(attachmentUploadSequence).padStart(32, "0")}`,
        name: url.searchParams.get("name") ?? "attachment.bin",
        mimeType: url.searchParams.get("mimeType") ?? "application/octet-stream",
        sizeBytes: bytes.byteLength,
      },
      { status: 201 },
    );
  }),
  http.post(`*${ATTACHMENT_CANCEL_ROUTE_PATH}`, async () => {
    await attachmentCancelBarrier;
    return HttpResponse.json({ cancelled: true }, { status: 200 });
  }),
  http.get("*/attachments/:attachmentId", async () => {
    if (attachmentResponseDelayMs > 0) {
      await new Promise<void>((resolve) => {
        globalThis.setTimeout(() => resolve(), attachmentResponseDelayMs);
      });
    }
    return HttpResponse.text(ATTACHMENT_SVG, {
      headers: {
        "Content-Type": "image/svg+xml",
      },
    });
  }),
  http.get("*/api/project-favicon", () => new HttpResponse(null, { status: 204 })),
);

// React development builds capture an owner stack (an Error plus a console task)
// for the first 10,000 elements created after each reset, and reset at most once
// per wall-clock second. Whether a render lands inside that budget depends on
// timing, not on the rendered tree, and costs the same ~20 ms per Issue #550
// step at every thread size, so it decided that benchmark's ratio at random.
// Production builds never capture these stacks; report the budget as spent.
function skipReactDevOwnerStacks(): () => void {
  const internals = (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: Record<string, unknown>;
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  // Fail loudly if a React upgrade renames the counter, instead of silently
  // bringing the timing-dependent capture back into the measurement.
  if (typeof internals?.recentlyCreatedOwnerStacks !== "number") {
    throw new Error("React no longer exposes recentlyCreatedOwnerStacks in development.");
  }
  Object.defineProperty(internals, "recentlyCreatedOwnerStacks", {
    configurable: true,
    get: () => Number.POSITIVE_INFINITY,
    set: () => {},
  });
  return () => {
    Object.defineProperty(internals, "recentlyCreatedOwnerStacks", {
      configurable: true,
      enumerable: true,
      writable: true,
      value: 0,
    });
  };
}

async function nextFrame(): Promise<void> {
  await new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}

function mousePointerEvent(type: string, x: number, y: number): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerType: "mouse",
    pointerId: 1,
    isPrimary: true,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    clientX: x,
    clientY: y,
  });
}

async function waitForLayout(): Promise<void> {
  await nextFrame();
  await nextFrame();
  await nextFrame();
}

// Fixture subagents are titled "Subagent …" or "<nickname> task"; neither may reach the sidebar.
function sidebarSubagentRows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-thread-item]")].filter((row) =>
    /Subagent|Atlas|Nova/.test(row.textContent ?? ""),
  );
}

async function waitForTranscriptLayoutToSettle(container: HTMLElement): Promise<void> {
  let lastTop = container.scrollTop;
  let lastHeight = container.scrollHeight;
  let lastViewportHeight = container.clientHeight;
  let stableSince = performance.now();
  const scrollOffsets = [lastTop];
  await vi.waitFor(
    () => {
      if (
        container.scrollTop !== lastTop ||
        container.scrollHeight !== lastHeight ||
        container.clientHeight !== lastViewportHeight
      ) {
        lastTop = container.scrollTop;
        lastHeight = container.scrollHeight;
        lastViewportHeight = container.clientHeight;
        stableSince = performance.now();
        scrollOffsets.push(lastTop);
        if (scrollOffsets.length > 20) scrollOffsets.shift();
      }
      expect(
        performance.now() - stableSince,
        `Transcript scroll did not settle: ${scrollOffsets.join(" -> ")} (height ${container.scrollHeight}, viewport ${container.clientHeight})`,
      ).toBeGreaterThanOrEqual(150);
    },
    { timeout: 3_000, interval: 20 },
  );
}

/**
 * Whether the virtualized transcript is actually painted. LegendList keeps its
 * container wrapper at `opacity: 0` until its own initial scroll has finished,
 * so scroll corrections taken before that are invisible and must not count as
 * a visible scroll flight.
 */
function isTranscriptContentVisible(scrollContainer: HTMLElement): boolean {
  const wrapper = scrollContainer.querySelector<HTMLElement>('div[style*="opacity"]');
  if (!wrapper) {
    return false;
  }
  return Number.parseFloat(wrapper.style.opacity || "1") > 0;
}

/** The list's fixed fallback for finishing its initial end scroll (see @legendapp/list patch). */
const LIST_INITIAL_SCROLL_FALLBACK_MS = 100;

/**
 * Withholds every timer the page schedules with `delayMs` until `flush` runs. Used to prove
 * a reveal came from the scroll-end callback rather than from the list's own completion
 * fallback: with that fallback timer held, only a reveal that does not need it can happen.
 */
function holdTimersWithDelay(delayMs: number): { heldCount: () => number; flush: () => void } {
  const nativeSetTimeout = window.setTimeout;
  const pending: Array<() => void> = [];
  // Synthetic ids stay far from live browser timer ids, so a clearTimeout of one is a no-op.
  let nextId = 1_000_000_000;
  window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    if (timeout !== delayMs) {
      return nativeSetTimeout(handler as TimerHandler, timeout, ...args);
    }
    if (typeof handler !== "function") {
      throw new Error("A string timer handler cannot be held.");
    }
    const id = nextId;
    nextId += 1;
    pending.push(() => handler(...args));
    return id;
  }) as typeof window.setTimeout;
  return {
    heldCount: () => pending.length,
    flush: () => {
      window.setTimeout = nativeSetTimeout;
      const queued = pending.splice(0);
      for (const run of queued) {
        run();
      }
    },
  };
}

/**
 * Samples the transcript's scroll position every frame while it is visible, until it has
 * collected `minVisibleFrames` painted frames or `maxDurationMs` passes. The count is the
 * sample size, not a timing budget: a loaded runner takes more wall time to deliver the same
 * frames, and the invariants below are about what those frames showed.
 * `downwardTravelPx` is the distance the reader actually watches the transcript
 * move; `maxDistanceFromBottomPx` is how far from the live edge it ever sat.
 */
async function recordTranscriptScrollTravel(input: {
  readonly minVisibleFrames: number;
  readonly maxDurationMs: number;
}): Promise<{
  readonly downwardTravelPx: number;
  readonly maxDistanceFromBottomPx: number;
  readonly visibleFrames: number;
}> {
  const startedAt = performance.now();
  let downwardTravelPx = 0;
  let maxDistanceFromBottomPx = 0;
  let visibleFrames = 0;
  let previousScrollTop: number | null = null;

  while (
    visibleFrames < input.minVisibleFrames &&
    performance.now() - startedAt < input.maxDurationMs
  ) {
    await nextFrame();
    const container = document.querySelector<HTMLElement>("[data-chat-scroll-container='true']");
    if (!container || !isTranscriptContentVisible(container)) {
      previousScrollTop = null;
      continue;
    }
    if (container.scrollHeight <= container.clientHeight) {
      continue;
    }
    visibleFrames += 1;
    maxDistanceFromBottomPx = Math.max(
      maxDistanceFromBottomPx,
      getScrollContainerDistanceFromBottom(container),
    );
    if (previousScrollTop !== null) {
      downwardTravelPx += Math.max(0, container.scrollTop - previousScrollTop);
    }
    previousScrollTop = container.scrollTop;
  }

  return { downwardTravelPx, maxDistanceFromBottomPx, visibleFrames };
}

function installImmediateScrollToSpy(
  scrollContainer: HTMLElement,
  config?: { readonly suspendSmoothScroll?: boolean },
): {
  readonly calls: ScrollToOptions[];
  readonly restore: () => void;
} {
  const originalScrollTo = scrollContainer.scrollTo;
  const calls: ScrollToOptions[] = [];
  scrollContainer.scrollTo = ((options?: ScrollToOptions | number, y?: number) => {
    const normalized: ScrollToOptions =
      typeof options === "object" && options !== null
        ? options
        : {
            ...(typeof options === "number" ? { left: options } : {}),
            ...(typeof y === "number" ? { top: y } : {}),
          };
    calls.push(normalized);
    if (config?.suspendSmoothScroll && normalized.behavior === "smooth") {
      return;
    }
    if (typeof normalized.left === "number") {
      scrollContainer.scrollLeft = normalized.left;
    }
    if (typeof normalized.top === "number") {
      scrollContainer.scrollTop = normalized.top;
    }
    scrollContainer.dispatchEvent(new Event("scroll"));
  }) as typeof scrollContainer.scrollTo;

  return {
    calls,
    restore: () => {
      scrollContainer.scrollTo = originalScrollTo;
    },
  };
}

async function setViewport(viewport: ViewportSpec): Promise<void> {
  await page.viewport(viewport.width, viewport.height);
  await waitForLayout();
}

async function waitForProductionStyles(): Promise<void> {
  await vi.waitFor(
    () => {
      expect(
        getComputedStyle(document.documentElement).getPropertyValue("--background").trim(),
      ).not.toBe("");
      expect(getComputedStyle(document.body).marginTop).toBe("0px");
    },
    {
      timeout: 4_000,
      interval: 16,
    },
  );
}

async function waitForElement<T extends Element>(
  query: () => T | null,
  errorMessage: string,
): Promise<T> {
  let element: T | null = null;
  await vi.waitFor(
    () => {
      element = query();
      expect(element, errorMessage).toBeTruthy();
    },
    {
      timeout: 8_000,
      interval: 16,
    },
  );
  if (!element) {
    throw new Error(errorMessage);
  }
  return element;
}

async function waitForURL(
  router: ReturnType<typeof getRouter>,
  predicate: (pathname: string) => boolean,
  errorMessage: string,
): Promise<string> {
  let pathname = "";
  await vi.waitFor(
    () => {
      pathname = router.state.location.pathname;
      expect(predicate(pathname), errorMessage).toBe(true);
    },
    { timeout: 8_000, interval: 16 },
  );
  return pathname;
}

async function waitForComposerEditor(): Promise<HTMLElement> {
  return waitForElement(
    () => document.querySelector<HTMLElement>('[contenteditable="true"]'),
    "Unable to find composer editor.",
  );
}

async function waitForSendButton(): Promise<HTMLButtonElement> {
  return waitForElement(
    () => document.querySelector<HTMLButtonElement>('button[aria-label="Send message"]'),
    "Unable to find send button.",
  );
}

function readDispatchedCommand(request: WsRequestEnvelope["body"]): Record<string, unknown> | null {
  if (
    request._tag !== ORCHESTRATION_WS_METHODS.dispatchCommand ||
    typeof request.command !== "object" ||
    request.command === null
  ) {
    return null;
  }
  return request.command as Record<string, unknown>;
}

function hasDispatchedCommandType(type: string): boolean {
  return wsRequests.some((request) => readDispatchedCommand(request)?.type === type);
}

async function waitForWorktreeCheckbox(): Promise<HTMLElement> {
  return waitForElement(
    () =>
      document.querySelector<HTMLElement>('[data-empty-landing-controls] [data-slot="checkbox"]'),
    "Unable to find the Worktree checkbox.",
  );
}

// The config subscription opens with a full snapshot that seeds the client
// cache at boot, so a separate `server.getConfig` request is not guaranteed.
function hasRequestedServerConfig(): boolean {
  return wsRequests.some(
    (request) =>
      request._tag === WS_METHODS.serverGetConfig ||
      request._tag === WS_METHODS.subscribeServerConfig,
  );
}

async function waitForServerConfigToApply(): Promise<void> {
  await vi.waitFor(
    () => {
      expect(hasRequestedServerConfig()).toBe(true);
    },
    { timeout: 8_000, interval: 16 },
  );
  await waitForLayout();
}

function dispatchComposerPickerShortcut(target: EventTarget, key: "m" | "e"): void {
  const useMetaForMod = isMacNavigatorPlatform();
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      shiftKey: true,
      metaKey: useMetaForMod,
      ctrlKey: !useMetaForMod,
      bubbles: true,
      cancelable: true,
    }),
  );
}

function dispatchModelCycleShortcut(target: EventTarget, key: "[" | "]"): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    code: key === "]" ? "BracketRight" : "BracketLeft",
    altKey: true,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

async function dispatchModelCycleShortcutWhenReady(
  target: EventTarget,
  key: "[" | "]",
): Promise<void> {
  await vi.waitFor(
    () => {
      expect(dispatchModelCycleShortcut(target, key).defaultPrevented).toBe(true);
    },
    { timeout: 8_000, interval: 16 },
  );
}

function dispatchConfiguredShortcut(
  target: EventTarget,
  input: { key: string; shiftKey?: boolean; altKey?: boolean },
): KeyboardEvent {
  const useMetaForMod = isMacNavigatorPlatform();
  const event = new KeyboardEvent("keydown", {
    key: input.key,
    shiftKey: input.shiftKey ?? false,
    altKey: input.altKey ?? false,
    metaKey: useMetaForMod,
    ctrlKey: !useMetaForMod,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

// Re-dispatches until the shortcut handler consumes the event: the resolved
// keybindings land asynchronously after `serverGetConfig`, so a single dispatch
// can race the config apply.
async function dispatchConfiguredShortcutWhenReady(
  target: EventTarget,
  input: { key: string; shiftKey?: boolean; altKey?: boolean },
): Promise<void> {
  await vi.waitFor(
    () => {
      expect(dispatchConfiguredShortcut(target, input).defaultPrevented).toBe(true);
    },
    { timeout: 8_000, interval: 16 },
  );
}

function dispatchComposerFocusToggleShortcut(): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "l",
    metaKey: true,
    bubbles: true,
    cancelable: true,
  });
  window.dispatchEvent(event);
  return event;
}

// The composer model/effort shortcuts both drop into the same combined picker,
// rendered as a Base UI menu popup. Provider and effort detail live in lazily
// mounted submenus, so the reliable signal that the surface opened is the popup
// mounting with the active model label (the fixture pins the thread to gpt-5).
async function waitForComposerPickerSurfaceOpen(): Promise<void> {
  await vi.waitFor(() => {
    const popup = document.querySelector('[data-slot="menu-popup"]');
    expect(popup).not.toBeNull();
    expect(popup?.textContent ?? "").toContain("GPT-5");
  });
}

function dispatchChatNewShortcut(): void {
  dispatchThreadShortcut("o");
}

function dispatchTerminalThreadShortcut(): void {
  dispatchThreadShortcut("t");
}

function dispatchThreadShortcut(key: string): void {
  const useMetaForMod = isMacNavigatorPlatform();
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      shiftKey: true,
      metaKey: useMetaForMod,
      ctrlKey: !useMetaForMod,
      bubbles: true,
      cancelable: true,
    }),
  );
}

async function triggerChatNewShortcutUntilPath(
  router: ReturnType<typeof getRouter>,
  predicate: (pathname: string) => boolean,
  errorMessage: string,
): Promise<string> {
  return triggerThreadShortcutUntilPath(router, dispatchChatNewShortcut, predicate, errorMessage);
}

async function triggerTerminalThreadShortcutUntilPath(
  router: ReturnType<typeof getRouter>,
  predicate: (pathname: string) => boolean,
  errorMessage: string,
): Promise<string> {
  return triggerThreadShortcutUntilPath(
    router,
    dispatchTerminalThreadShortcut,
    predicate,
    errorMessage,
  );
}

async function triggerThreadShortcutUntilPath(
  router: ReturnType<typeof getRouter>,
  dispatchShortcut: () => void,
  predicate: (pathname: string) => boolean,
  errorMessage: string,
): Promise<string> {
  let pathname = router.state.location.pathname;
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    dispatchShortcut();
    await waitForLayout();
    pathname = router.state.location.pathname;
    if (predicate(pathname)) {
      return pathname;
    }
  }
  throw new Error(`${errorMessage} Last path: ${pathname}`);
}

async function waitForNewThreadShortcutLabel(): Promise<void> {
  const newThreadButton = page.getByTestId("new-thread-button");
  await expect.element(newThreadButton).toBeInTheDocument();
  await waitForLayout();
}

async function waitForImagesToLoad(scope: ParentNode): Promise<void> {
  const images = Array.from(scope.querySelectorAll("img"));
  if (images.length === 0) {
    return;
  }
  await Promise.all(
    images.map(
      (image) =>
        new Promise<void>((resolve) => {
          if (image.complete) {
            resolve();
            return;
          }
          image.addEventListener("load", () => resolve(), { once: true });
          image.addEventListener("error", () => resolve(), { once: true });
        }),
    ),
  );
  await waitForLayout();
}

async function measureUserRow(options: {
  host: HTMLElement;
  targetMessageId: MessageId;
}): Promise<UserRowMeasurement> {
  const { host, targetMessageId } = options;
  const rowSelector = `[data-message-id="${targetMessageId}"][data-message-role="user"]`;

  const scrollContainer = await waitForElement(
    () => host.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
    "Unable to find ChatView message scroll container.",
  );

  let row: HTMLElement | null = null;
  await vi.waitFor(
    async () => {
      scrollContainer.scrollTop = 0;
      scrollContainer.dispatchEvent(new Event("scroll"));
      await waitForLayout();
      row = host.querySelector<HTMLElement>(rowSelector);
      expect(row, "Unable to locate targeted user message row.").toBeTruthy();
    },
    {
      timeout: 8_000,
      interval: 16,
    },
  );

  await waitForImagesToLoad(row!);
  scrollContainer.scrollTop = 0;
  scrollContainer.dispatchEvent(new Event("scroll"));
  await nextFrame();

  let timelineWidthMeasuredPx = 0;
  let measuredRowHeightPx = 0;
  await vi.waitFor(
    async () => {
      scrollContainer.scrollTop = 0;
      scrollContainer.dispatchEvent(new Event("scroll"));
      await nextFrame();
      const measuredRow = host.querySelector<HTMLElement>(rowSelector);
      expect(measuredRow, "Unable to measure targeted user row height.").toBeTruthy();
      timelineWidthMeasuredPx = measuredRow!.getBoundingClientRect().width;
      measuredRowHeightPx = measuredRow!.getBoundingClientRect().height;
      expect(timelineWidthMeasuredPx, "Unable to measure timeline width.").toBeGreaterThan(0);
      expect(measuredRowHeightPx, "Unable to measure targeted user row height.").toBeGreaterThan(0);
    },
    {
      timeout: 4_000,
      interval: 16,
    },
  );

  return { measuredRowHeightPx, timelineWidthMeasuredPx };
}

async function measureChatLayout(host: HTMLElement): Promise<ChatLayoutMeasurement> {
  const scrollContainer = await waitForElement(
    () => host.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
    "Unable to find ChatView message scroll container.",
  );
  const composerForm = await waitForElement(
    () => host.querySelector<HTMLElement>("[data-chat-composer-form='true']"),
    "Unable to find chat composer form.",
  );

  await waitForLayout();

  const hostHeightPx = host.getBoundingClientRect().height;
  const composerBottomPx = composerForm.getBoundingClientRect().bottom;
  return {
    hostHeightPx,
    composerBottomPx,
    scrollClientHeightPx: scrollContainer.clientHeight,
    scrollHeightPx: scrollContainer.scrollHeight,
    distanceFromBottomPx: getScrollContainerDistanceFromBottom(scrollContainer),
  };
}

async function waitForMountedChatReady(options: {
  host: HTMLElement;
  snapshot: OrchestrationReadModel;
  routeThreadId: ThreadId;
}): Promise<void> {
  const expectedThread = options.snapshot.threads.find(
    (thread) => thread.id === options.routeThreadId,
  );

  await vi.waitFor(
    () => {
      expect(
        options.host.querySelector("[data-chat-composer-form='true']"),
        "Chat composer did not mount.",
      ).toBeTruthy();
      expect(hasRequestedServerConfig(), "Browser RPC configuration did not load.").toBe(true);

      if (!expectedThread) return;
      const state = useStore.getState();
      expect(state.threadIds?.includes(expectedThread.id)).toBe(true);
      const hydratedMessageIdSet = new Set(state.messageIdsByThreadId?.[expectedThread.id] ?? []);
      expect(
        expectedThread.messages.every((message) => hydratedMessageIdSet.has(message.id)),
        "Active thread detail did not hydrate.",
      ).toBe(true);
    },
    { timeout: 20_000, interval: 16 },
  );
  await waitForLayout();
}

async function mountChatView(options: {
  viewport: ViewportSpec;
  snapshot: OrchestrationReadModel;
  configureFixture?: (fixture: TestFixture) => void;
  initialEntry?: string;
  onRender?: ProfilerOnRenderCallback;
  strictMode?: boolean;
  probe?: React.ReactNode;
  /** Draws the thread route as this instead (a chat embedded elsewhere, like a mate's). */
  routeComponent?: () => React.ReactNode;
}): Promise<MountedChatView> {
  fixture = buildFixture(options.snapshot);
  options.configureFixture?.(fixture);
  await setViewport(options.viewport);
  await waitForProductionStyles();

  const initialEntry = options.initialEntry ?? `/${THREAD_ID}`;

  const router = getRouter(
    createMemoryHistory({
      initialEntries: [initialEntry],
    }),
  );
  // Warm Vite's lazy route modules before timing the chat mount and hydration. The split
  // surface is lazy too; a cold transform of it would count against a split test's mount wait.
  await Promise.all([
    router.loadRouteChunk(router.routesById["/_chat"]),
    router.loadRouteChunk(router.routesById["/_chat/$threadId"]),
    import("./chat/SplitChatSurface"),
  ]);

  const host = createFullscreenTestHost();
  const probeRoute = router.routesById["/_chat/$threadId"];
  const OriginalComponent = probeRoute.options.component;
  const RouteComponent = options.routeComponent ?? OriginalComponent;
  const replacesRoute = Boolean(options.probe || options.routeComponent);
  if (replacesRoute && RouteComponent) {
    probeRoute.update({
      component: () => (
        <>
          <RouteComponent />
          {options.probe}
        </>
      ),
    });
  }
  const restoreProbe = () => {
    if (replacesRoute && OriginalComponent) probeRoute.update({ component: OriginalComponent });
  };
  const content = options.onRender ? (
    <Profiler id="issue-550-root" onRender={options.onRender}>
      <RouterProvider router={router} />
    </Profiler>
  ) : (
    <RouterProvider router={router} />
  );
  const screen = await render(
    options.strictMode ? <React.StrictMode>{content}</React.StrictMode> : content,
    {
      container: host,
    },
  );

  try {
    await waitForMountedChatReady({
      host,
      snapshot: options.snapshot,
      routeThreadId: ThreadId.makeUnsafe(initialEntry.slice(1)),
    });
  } catch (cause) {
    await screen.unmount();
    restoreProbe();
    if (host.isConnected) host.remove();
    throw cause;
  }

  let cleanedUp = false;
  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    await screen.unmount();
    restoreProbe();
    if (host.isConnected) host.remove();
    // React Query retries and background refetches outlive the unmounted tree.
    // A leftover provider-discovery retry can recreate the websocket API inside
    // the next test's beforeEach reset window, before that test configures its
    // fixture; the transport then caches the neutral fixture's welcome, which
    // onServerWelcome replays, so the next mount never receives its workspace
    // paths. Cancel and drop this mount's queries so nothing outlives the test.
    await router.options.context.queryClient.cancelQueries();
    router.options.context.queryClient.clear();
  };

  return {
    [Symbol.asyncDispose]: cleanup,
    cleanup,
    measureLayout: async () => measureChatLayout(host),
    measureUserRow: async (targetMessageId: MessageId) => measureUserRow({ host, targetMessageId }),
    setViewport: async (viewport: ViewportSpec) => {
      await setViewport(viewport);
      await waitForProductionStyles();
    },
    router,
  };
}

// Applies a thread update as a new server snapshot, like the server projecting an event.
function createActiveThreadSync(initial: OrchestrationReadModel) {
  let current = initial;
  return {
    snapshot: () => current,
    syncActiveThread: (
      update: (
        thread: OrchestrationReadModel["threads"][number],
      ) => OrchestrationReadModel["threads"][number],
    ) => {
      current = {
        ...current,
        snapshotSequence: current.snapshotSequence + 1,
        threads: current.threads.map((thread) =>
          thread.id === THREAD_ID ? update(thread) : thread,
        ),
        updatedAt: isoAt(current.snapshotSequence + 1_200),
      };
      fixture = { ...fixture, snapshot: current };
      useStore.getState().syncServerReadModel(current);
    },
  };
}

// Types a slash-automation prompt into the composer and sends it, clearing earlier requests.
async function submitAutomationPrompt(prompt: string) {
  useComposerDraftStore.getState().setPrompt(THREAD_ID, prompt);
  const composerEditor = await waitForComposerEditor();
  await vi.waitFor(
    () => {
      expect(composerEditor.textContent ?? "").toContain("say hi every 15 seconds");
    },
    { timeout: 8_000, interval: 16 },
  );
  wsRequests.length = 0;
  const sendButton = await waitForSendButton();
  expect(sendButton.disabled).toBe(false);
  await sendButton.click();
}

const HEARTBEAT_AUTOMATION_REQUEST = {
  _tag: WS_METHODS.automationCreate,
  mode: "heartbeat",
  targetThreadId: THREAD_ID,
  sourceThreadId: THREAD_ID,
  worktreeMode: "auto",
  maxIterations: 3,
  prompt: "say hi",
  schedule: { type: "interval", everySeconds: 15 },
};

function noop(): void {}

function pullRequestNumbers(hostId: ThreadId) {
  return (useRightDockStore.getState().dockStateByThreadId[hostId]?.panes ?? [])
    .filter((pane) => pane.kind === "pullRequest")
    .map((pane) => pane.pullRequestNumber);
}

function percentile(samples: readonly number[], fraction: number): number {
  const ordered = samples.toSorted((left, right) => left - right);
  return ordered[Math.min(ordered.length - 1, Math.floor(ordered.length * fraction))] ?? 0;
}

async function openHandoffMenu() {
  const trigger = page.getByRole("button", { name: "Hand off thread" });
  await expect.element(trigger).toBeEnabled();
  // The first click can land while the chat is still hydrating and the menu
  // closes again; reopen until the destinations render.
  await vi.waitFor(
    async () => {
      if (!document.querySelector("[data-handoff-destination]")) {
        await trigger.click();
      }
      expect(document.querySelector("[data-handoff-destination]")).not.toBeNull();
    },
    { timeout: 10_000, interval: 500 },
  );
  await expect.element(page.getByText("Continue in this thread")).toBeVisible();
  await expect.element(page.getByText("Continue in a new thread")).toBeVisible();
}

function openEnvironmentPanel() {
  return document.querySelector('[data-environment-panel-variant][aria-hidden="false"]');
}

function scheduleAt(ms: number, action: () => void) {
  return window.setTimeout(action, ms);
}

function trayPickerLabels() {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-empty-landing-controls] [data-slot="combobox-trigger"]',
    ),
  ).map((trigger) => trigger.textContent ?? "");
}

function emptyChatBackdropElement() {
  return document.querySelector("[data-empty-chat-backdrop]");
}

function emptyChatBackdropStyle() {
  return emptyChatBackdropElement()?.getAttribute("data-empty-chat-backdrop") ?? null;
}

function readStoredAppSettings() {
  return JSON.parse(localStorage.getItem("synara:app-settings:v1") ?? "{}");
}

function appearanceRadio(name: string) {
  return page.getByRole("radio", { name, exact: true });
}

function emptyLandingTrayControls() {
  return document.querySelector(
    "[data-empty-chat-backdrop-host] [data-composer-tray-host] [data-empty-landing-controls]",
  );
}

async function pressTabShortcut(direction: "next" | "previous") {
  const key = isMacNavigatorPlatform()
    ? direction === "next"
      ? "ArrowRight"
      : "ArrowLeft"
    : direction === "next"
      ? "PageDown"
      : "PageUp";
  await userEvent.keyboard(
    isMacNavigatorPlatform()
      ? `{Meta>}{Control>}{${key}}{/Control}{/Meta}`
      : `{Control>}{${key}}{/Control}`,
  );
}

function dispatchNewChatShortcut() {
  const useMetaForMod = isMacNavigatorPlatform();
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "n",
      metaKey: useMetaForMod,
      ctrlKey: !useMetaForMod,
      altKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
}

function renderedTerminalAside() {
  return document.querySelector('aside[aria-label="Terminal"]');
}

describe("ChatView transcript geometry (full app)", () => {
  it("prepares a connected-project draft without navigating and cancels before staging another", async () => {
    let createThread!: ReturnType<typeof useHandleNewThread>["handleNewThread"];
    function Probe() {
      createThread = useHandleNewThread().handleNewThread;
      return null;
    }
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("navigation-owner"),
        targetText: "Existing conversation",
      }),
      probe: <Probe />,
    });
    const navigate = vi.spyOn(mounted.router, "navigate");
    try {
      const originalRoute = mounted.router.state.location.pathname;
      const first = new AbortController();
      const threadId = await createThread(
        PROJECT_ID,
        { fresh: true },
        { signal: first.signal, deferNavigation: true },
      );
      if (!threadId) throw new Error("The project draft was not prepared.");
      expect(useComposerDraftStore.getState().getDraftThread(threadId)).toMatchObject({
        projectId: PROJECT_ID,
      });
      expect(mounted.router.state.location.pathname).toBe(originalRoute);
      expect(navigate).not.toHaveBeenCalled();
      const second = new AbortController();
      const pending = createThread(
        PROJECT_ID,
        { fresh: true },
        { signal: second.signal, deferNavigation: true },
      );
      second.abort();
      expect(await pending).toBeNull();
      expect(useComposerDraftStore.getState().projectDraftThreadIdByProjectId[PROJECT_ID]).toBe(
        threadId,
      );
      expect(mounted.router.state.location.pathname).toBe(originalRoute);
      expect(navigate).not.toHaveBeenCalled();
    } finally {
      navigate.mockRestore();
      await mounted.cleanup();
    }
  });
  it("keeps the active chat explicitly unread until the next visit", async () => {
    const snapshot = createSnapshotWithInlineToolOverflow({ active: false });
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    try {
      const shell = () => useStore.getState().threadShellById?.[THREAD_ID];
      const completedAt = snapshot.threads.find((thread) => thread.id === THREAD_ID)!.latestTurn!
        .completedAt!;
      await expect
        .poll(() => Date.parse(shell()?.lastVisitedAt ?? ""))
        .toBeGreaterThanOrEqual(Date.parse(completedAt));
      const input = document.querySelector('[data-chat-composer-form="true"]')!;
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "u",
          code: "KeyU",
          metaKey: isMacNavigatorPlatform(),
          ctrlKey: !isMacNavigatorPlatform(),
          altKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      await waitForLayout();
      expect(Date.parse(shell()?.lastVisitedAt ?? "")).toBe(Date.parse(completedAt) - 1);
      await mounted.router.navigate({ to: "/" });
      await mounted.router.navigate({ to: "/$threadId", params: { threadId: THREAD_ID } });
      await expect
        .poll(() => Date.parse(shell()?.lastVisitedAt ?? ""))
        .toBeGreaterThanOrEqual(Date.parse(completedAt));
    } finally {
      await mounted.cleanup();
    }
  });

  beforeAll(async () => {
    fixture = buildFixture(
      createSnapshotForTargetUser({
        targetMessageId: "msg-user-bootstrap" as MessageId,
        targetText: "bootstrap",
      }),
    );
    await worker.start({
      onUnhandledRequest: "bypass",
      quiet: true,
      serviceWorker: {
        url: "/mockServiceWorker.js",
      },
    });
  });

  afterAll(async () => {
    await resetWsNativeApiForTest();
    await worker.stop();
  });

  beforeEach(async () => {
    // Reset the shared fixture snapshot to a neutral, low-sequence shell before
    // disposing the old transport. Any in-flight getShellSnapshot that resolves
    // after this point will then return sequence 0, which the next test's real
    // snapshot will supersede.
    fixture = buildFixture({
      ...fixture.snapshot,
      snapshotSequence: 0,
      spaces: [],
      projects: [],
      threads: [],
      updatedAt: NOW_ISO,
    });
    await resetWsNativeApiForTest();
    resetRetainedThreadDetailSubscriptionsForTests();
    await resetHomeChatProjectPrewarmStateForTests();
    attachmentResponseDelayMs = 0;
    attachmentUploadSequence = 0;
    attachmentUploadBarrier = null;
    attachmentCancelBarrier = null;
    localStorage.clear();
    sessionStorage.clear();
    useOpenThreadTabsStore.setState({ threadIds: [] });
    useSpacesUiStore.setState(useSpacesUiStore.getInitialState(), true);
    // Clearing localStorage does not reset the live Zustand dock state.
    useRightDockStore.setState({ dockStateByThreadId: {} });
    useProjectEnvironmentStore.setState({ envModeByProjectId: {} });
    useThreadDispatchStore.setState({ threads: {} });
    useLatestProjectStore.setState({ latestProjectId: null });
    useWorkspacePathsStore.setState({
      homeDir: null,
      chatWorkspaceRoot: null,
      studioWorkspaceRoot: null,
      groupsWorkspaceRoot: null,
    });
    document.body.innerHTML = "";
    // A native pointer left by the prior fixture can open the next sidebar's
    // hover card and intercept transcript clicks. Park it before mounting.
    await userEvent.hover(document.body, { position: { x: 0, y: 0 } });
    wsRequests.length = 0;
    providerStatusStream = null;
    useComposerDraftStore.setState({
      draftsByThreadId: {},
      draftThreadsByThreadId: {},
      projectDraftThreadIdByProjectId: {},
      stickyModelSelectionByProvider: {},
      stickyActiveProvider: null,
    });
    useStore.setState({
      shellSnapshotSequence: 0,
      spaces: [],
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
      threadDetailSyncById: {},
      deletedProjectIdsById: {},
      deletedThreadIdsById: {},
      sidebarThreadSummaryById: {},
      threadsHydrated: false,
    });
    useTemporaryThreadStore.setState({
      temporaryThreadIds: {},
    });
    useTerminalStateStore.setState({
      terminalStateByThreadId: {},
    });
    useSplitViewStore.setState({
      splitViewsById: {},
      splitViewIdBySourceThreadId: {},
    });
  });

  afterEach(async () => {
    await resetHomeChatProjectPrewarmStateForTests();
    resetRetainedThreadDetailSubscriptionsForTests();
    document.body.innerHTML = "";
    await deleteComposerImageBlobDatabaseForTests();
  });

  it.each(["turn", "message", "hidden", "editor", "editor-hidden"] as const)(
    "routes quota and checkpoint notices to Environment while retaining blocking limits at the composer (%s)",
    async (attribution) => {
      const editor = attribution === "editor" || attribution === "editor-hidden";
      const warningsHidden = attribution === "hidden" || attribution === "editor-hidden";
      if (warningsHidden)
        localStorage.setItem(
          "synara:app-settings:v1",
          JSON.stringify({ showRateLimitWarnings: false }),
        );
      const base = createSnapshotWithInlineToolOverflow({ active: false });
      const thread = base.threads[0]!;
      const turnId = thread.latestTurn!.turnId;
      const quotaActivity = (id: string, status: string, resetsAt?: string) => ({
        id: EventId.makeUnsafe(id),
        kind: "account.rate-limits.updated",
        summary: "Rate limits updated",
        createdAt: isoAt(1_109),
        tone: "info" as const,
        turnId,
        payload: {
          provider: "claudeAgent",
          providerInstanceId: "claudeAgent",
          status,
          utilization: 0.91,
          ...(resetsAt ? { resetsAt } : {}),
        },
      });
      const snapshot: OrchestrationReadModel = {
        ...base,
        threads: [
          {
            ...thread,
            modelSelection: { provider: "claudeAgent", model: "claude-opus-4-7" },
            session: thread.session ? { ...thread.session, providerName: "claudeAgent" } : null,
            messages: [{ ...thread.messages.at(-3)!, turnId }, ...thread.messages.slice(-2)],
            activities: [
              ...thread.activities,
              {
                ...quotaActivity("old-approaching", "allowed_warning"),
                kind: "account.rate-limited",
                summary: "Approaching rate limit",
              },
              quotaActivity("usage-warning", "allowed_warning"),
              {
                id: EventId.makeUnsafe("baseline-unavailable"),
                kind: "checkpoint.baseline.skipped",
                summary: "Checkpoint baseline unavailable for this turn",
                createdAt: isoAt(1_110),
                tone: "info",
                turnId: attribution === "message" ? null : turnId,
                payload: {
                  detail: "The checkpoint baseline could not be prepared.",
                  checkpointBaseline: "unavailable",
                  messageId: thread.messages.at(-3)!.id,
                },
              },
            ],
          },
        ],
      };
      // This case exercises the editor's quota UI, so mount that surface and
      // let the existing chat fixture wait for its lazy route and composer.
      if (editor) await import("./EditorWorkspaceView");
      const mounted = await mountChatView({
        viewport: { ...DEFAULT_VIEWPORT, width: 1_400 },
        snapshot,
        ...(editor ? { initialEntry: `/${THREAD_ID}?view=editor` } : {}),
      });
      try {
        await waitForComposerEditor();
        if (editor) {
          await expect.element(page.getByTitle("Switch to chat view")).toBeVisible();
          await expect.element(page.getByTestId("composer-editor")).toBeVisible();
          await expect
            .element(page.getByRole("button", { name: /Toggle environment panel/ }))
            .not.toBeInTheDocument();
          const warning = page.getByTestId("composer-usage-limit-warning");
          if (warningsHidden) expect(warning.query()).toBeNull();
          else {
            await expect.element(warning, { timeout: 3_000 }).toBeVisible();
            await expect.element(warning).toHaveTextContent("91% used");
          }
          return;
        }
        const toggle = page.getByRole("button", { name: /Toggle environment panel/ });
        if (toggle.element().getAttribute("aria-pressed") !== "true") await toggle.click();
        const approaching = page.getByText("Approaching rate limit (91% used).", { exact: true });
        if (warningsHidden) expect(approaching.query()).toBeNull();
        else await expect.element(approaching).toBeVisible();
        await expect
          .element(
            page.getByText("Checkpoint diff and file Undo unavailable for this turn.", {
              exact: true,
            }),
          )
          .toBeVisible();
        expect(page.getByText("Approaching rate limit", { exact: true }).query()).toBeNull();
        expect(
          page.getByText("Checkpoint baseline unavailable for this turn", { exact: true }).query(),
        ).toBeNull();
        await toggle.click();
        await expect
          .element(toggle)
          .toHaveAccessibleName(warningsHidden ? "Toggle environment panel" : /needs attention/i);
        const appendQuota = (id: string, status: string, sequence: number, resetsAt?: string) =>
          useStore
            .getState()
            .applyOrchestrationEventsHotPath([
              makeDomainEvent(
                "thread.activity-appended",
                { threadId: THREAD_ID, activity: quotaActivity(id, status, resetsAt) },
                { sequence },
              ),
            ]);
        appendQuota(
          "quota-blocked",
          "rejected",
          snapshot.snapshotSequence + 1,
          new Date(Date.now() + (2 * 24 + 2) * 3_600_000 + 300_000).toISOString(),
        );
        const banner = page.getByTestId("composer-usage-limit-card");
        await expect.element(banner).toBeVisible();
        await expect.element(banner).toHaveTextContent("usage limit reached");
        await expect.element(banner).toHaveTextContent("Resets in 2d 2h");
        expect(
          document.querySelector('[data-chat-composer-form="true"]')!.contains(banner.element()),
        ).toBe(true);
        appendQuota("quota-recovered", "allowed", snapshot.snapshotSequence + 2);
        await expect.element(banner).not.toBeInTheDocument();
        await expect.element(toggle).toHaveAccessibleName("Toggle environment panel");
        appendQuota(
          "quota-expiring",
          "allowed_warning",
          snapshot.snapshotSequence + 3,
          new Date(Date.now() + 1_000).toISOString(),
        );
        await expect
          .element(toggle)
          .toHaveAccessibleName(warningsHidden ? "Toggle environment panel" : /needs attention/i);
        await expect.element(toggle).toHaveAccessibleName("Toggle environment panel");
      } finally {
        await mounted.cleanup();
      }
    },
  );

  it.each(["project", "hub discovery pending"] as const)(
    "keeps persistent turn failure visible after reopening and admits one manual continuation (%s)",
    async (surface) => {
      const previousSummaries = useProjectAgentSummariesStore.getState();
      onTestFinished(() => useProjectAgentSummariesStore.setState(previousSummaries));
      const originalConsoleError = console.error;
      // Stop a passive-effect loop at React's own diagnostic instead of hanging the browser.
      const consoleError = vi.spyOn(console, "error").mockImplementation((message, ...args) => {
        if (String(message).includes("Maximum update depth exceeded")) {
          throw new Error(String(message));
        }
        originalConsoleError(message, ...args);
      });
      onTestFinished(() => consoleError.mockRestore());
      const base = createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("history-user"),
        targetText: "Review the requested pull requests",
      });
      const turnId = TurnId.makeUnsafe("failed-turn");
      const cause = "Selected model is at capacity. Please try a different model.";
      const snapshot: OrchestrationReadModel = {
        ...(surface === "hub discovery pending" ? withStudioProject(base) : base),
        threads: [
          {
            ...base.threads[0]!,
            projectId: surface === "hub discovery pending" ? STUDIO_PROJECT_ID : PROJECT_ID,
            messages: [
              ...(surface === "hub discovery pending" ? base.threads[0]!.messages : []),
              createUserMessage({
                id: MessageId.makeUnsafe("failure-user"),
                text: "Review the requested pull requests",
                offsetSeconds: 140,
              }),
              {
                ...createAssistantMessage({
                  id: MessageId.makeUnsafe("progress"),
                  text: "I am checking the pull requests and their conflicts.",
                  offsetSeconds: 143,
                }),
                turnId,
              },
            ],
            latestTurn: {
              turnId,
              state: "error",
              requestedAt: isoAt(140),
              startedAt: isoAt(140),
              completedAt: isoAt(150),
              assistantMessageId: null,
            },
            activities: [
              {
                id: EventId.makeUnsafe("fatal-error"),
                turnId,
                createdAt: isoAt(150),
                sequence: 1,
                kind: "runtime.error",
                tone: "error",
                summary: "Provider runtime error",
                payload: { message: cause, class: "provider_error" },
              },
              {
                id: EventId.makeUnsafe("failed-completed"),
                turnId,
                createdAt: isoAt(150),
                sequence: 2,
                kind: "turn.completed",
                tone: "error",
                summary: "Turn failed",
                payload: { state: "failed", errorMessage: cause },
              },
            ],
          },
        ],
      };
      const configureFixture = (nextFixture: TestFixture) => {
        if (surface !== "hub discovery pending") return;
        nextFixture.welcome = {
          ...nextFixture.welcome,
          studioWorkspaceRoot: "/Users/tester/Documents/Synara/Studio",
        };
        const overview = createCoordinatorOverview(STUDIO_PROJECT_ID, THREAD_ID);
        nextFixture.projectAgentOverviews[STUDIO_PROJECT_ID] = overview;
        nextFixture.projectAgentSummariesPending = true;
      };
      const first = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot, configureFixture });
      try {
        await expect.element(page.getByText("Task interrupted", { exact: true })).toBeVisible();
      } finally {
        await first.cleanup();
      }

      // Reopening starts a fresh connection while the server still owns the failed turn.
      resetRetainedThreadDetailSubscriptionsForTests();
      await resetWsNativeApiForTest();
      wsRequests.length = 0;
      const reopened = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot,
        configureFixture,
      });
      let releaseSend!: () => void;
      const barrier = new Promise<void>((resolve) => {
        releaseSend = resolve;
      });
      const restoreApi = installDeterministicSendNativeApi({ beforeTurnStart: () => barrier });
      try {
        await expect.element(page.getByText("Task interrupted", { exact: true })).toBeVisible();
        expect(document.querySelectorAll("[data-turn-failure]")).toHaveLength(1);
        if (surface === "hub discovery pending") {
          expect(
            wsRequests.some((request) => request._tag === WS_METHODS.projectAgentListSummaries),
          ).toBe(true);
          expect(
            useProjectAgentSummariesStore.getState().summariesByProjectId.get(STUDIO_PROJECT_ID),
          ).toBeUndefined();
        }
        await page.getByRole("button", { name: "Change model", exact: true }).click();
        await expect.element(page.getByLabelText("Search models", { exact: true })).toBeVisible();
        page
          .getByLabelText("Search models", { exact: true })
          .element()
          .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await page.getByRole("button", { name: "Continue task", exact: true }).click();
        // Exercise a second click before the first dispatch settles.
        (
          page
            .getByRole("button", { name: "Continue task", exact: true })
            .element() as HTMLButtonElement
        ).click();
        await vi.waitFor(() => {
          const resumes = wsRequests.filter(
            (request) =>
              request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
              "command" in request &&
              (request.command as { type?: string }).type === "thread.turn.resume",
          );
          expect(resumes).toHaveLength(1);
          expect(resumes[0]?.command).toMatchObject({ threadId: THREAD_ID });
        });
        // The continuation goes to the provider only: no chat message is sent.
        expect(
          wsRequests.some(
            (request) =>
              request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
              "command" in request &&
              (request.command as { type?: string }).type === "thread.turn.start",
          ),
        ).toBe(false);
        expect(document.querySelectorAll("[data-turn-failure]")).toHaveLength(1);
      } finally {
        releaseSend();
        restoreApi();
        await reopened.cleanup();
      }
    },
  );

  it("resumes an interrupted task from the empty composer's send button", async () => {
    const base = createSnapshotForTargetUser({
      targetMessageId: MessageId.makeUnsafe("interrupted-user"),
      targetText: "Refactor the settings page",
    });
    const turnId = TurnId.makeUnsafe("interrupted-turn");
    const snapshot: OrchestrationReadModel = {
      ...base,
      threads: [
        {
          ...base.threads[0]!,
          latestTurn: {
            turnId,
            state: "interrupted",
            requestedAt: isoAt(140),
            startedAt: isoAt(140),
            completedAt: isoAt(150),
            assistantMessageId: null,
          },
        },
      ],
    };
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    let releaseSend!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    const restoreApi = installDeterministicSendNativeApi({ beforeTurnStart: () => barrier });
    try {
      const resume = page.getByRole("button", { name: "Resume task", exact: true });
      await expect.element(resume).toBeEnabled();
      wsRequests.length = 0;
      await resume.click();
      const dispatchedTypes = () =>
        wsRequests.flatMap((request) =>
          request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand && "command" in request
            ? [(request.command as { type?: string }).type]
            : [],
        );
      await vi.waitFor(() => {
        expect(dispatchedTypes().filter((type) => type === "thread.turn.resume")).toHaveLength(1);
      });
      // The click carries the consent a resent message needs for its computer access.
      expect(
        wsRequests.find(
          (request) =>
            request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
            "command" in request &&
            (request.command as { type?: string }).type === "thread.turn.resume",
        ),
      ).toMatchObject({ command: { computerControlGeneration: expect.any(Number) } });
      // Resume adds no chat message: nothing is sent as a user turn.
      expect(dispatchedTypes()).not.toContain("thread.turn.start");
    } finally {
      releaseSend();
      restoreApi();
      await mounted.cleanup();
    }
  });

  it.each([
    {
      name: "finished native Codex child",
      creationSource: "provider_native" as const,
      provider: "codex" as const,
      running: false,
      disabled: true,
    },
    {
      name: "running native Codex child",
      creationSource: "provider_native" as const,
      provider: "codex" as const,
      running: true,
      disabled: true,
    },
    {
      name: "running native Claude child",
      creationSource: "provider_native" as const,
      provider: "claudeAgent" as const,
      running: true,
      disabled: false,
    },
    {
      name: "finished app-owned child",
      creationSource: null,
      provider: "codex" as const,
      running: false,
      disabled: false,
    },
  ])(
    "keeps the $name composer in its lifecycle state",
    async ({ creationSource, provider, running, disabled }) => {
      const base = createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("child-composer-user"),
        targetText: "Child task",
        sessionStatus: running ? "running" : "ready",
      });
      const childTurnId = TurnId.makeUnsafe("child-composer-turn");
      const snapshot: OrchestrationReadModel = {
        ...base,
        threads: [
          {
            ...base.threads[0]!,
            creationSource,
            modelSelection:
              provider === "claudeAgent"
                ? { provider, model: "claude-haiku-4-5" }
                : { provider, model: "gpt-5" },
            parentThreadId: OTHER_THREAD_ID,
            latestTurn: {
              turnId: childTurnId,
              state: running ? "running" : "completed",
              requestedAt: NOW_ISO,
              startedAt: NOW_ISO,
              completedAt: running ? null : NOW_ISO,
              assistantMessageId: null,
            },
            session: {
              ...base.threads[0]!.session!,
              status: running ? "running" : "ready",
              providerName: provider,
              activeTurnId: running ? childTurnId : null,
            },
          },
        ],
      };
      const draftText = "keep this child draft";
      useComposerDraftStore.getState().setPrompt(THREAD_ID, draftText);
      const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
      try {
        const editor = document.querySelector<HTMLElement>('[data-testid="composer-editor"]');
        expect(editor).not.toBeNull();
        await vi.waitFor(() => expect(editor?.textContent ?? "").toContain(draftText));
        expect(editor?.getAttribute("contenteditable")).toBe(disabled ? "false" : "true");
        if (running) {
          expect(
            document.querySelector<HTMLButtonElement>('button[aria-label="Stop generation"]')
              ?.disabled,
          ).toBe(false);
        } else {
          const sendButton = await waitForSendButton();
          expect(sendButton.disabled).toBe(disabled);
        }
        expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(
          draftText,
        );
        expect(wsRequests.some((request) => turnStartText(request)?.includes(draftText))).toBe(
          false,
        );
      } finally {
        await mounted.cleanup();
      }
    },
  );

  it.each([{ scrollTakeover: false }, { scrollTakeover: true }])(
    "keeps subagents out of the sidebar while navigating (scroll takeover: $scrollTakeover)",
    async ({ scrollTakeover }) => {
      const base = createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("subagent-navigation-anchor"),
        targetText: "Review the sidebar navigation",
      });
      const template = base.threads[0]!;
      const rootIds = Array.from({ length: 42 }, (_, index) =>
        index === 20
          ? THREAD_ID
          : index === 21
            ? OTHER_THREAD_ID
            : ThreadId.makeUnsafe(`anchor-${index}`),
      );
      const roots = rootIds.map((id, index) => {
        const timestamp = new Date(Date.parse(NOW_ISO) - index * 60_000).toISOString();
        return {
          ...template,
          id,
          title: `Anchor thread ${index}`,
          createdAt: timestamp,
          updatedAt: timestamp,
          latestTurn: null,
          messages: id === THREAD_ID ? template.messages : [],
          session: { ...template.session!, threadId: id, updatedAt: timestamp },
        };
      });
      const children = [THREAD_ID, OTHER_THREAD_ID].flatMap((parentThreadId, parentIndex) =>
        Array.from({ length: parentIndex === 0 ? 24 : 4 }, (_, index) => {
          const id = ThreadId.makeUnsafe(`anchor-child-${parentIndex}-${index}`);
          return {
            ...roots[parentIndex === 0 ? 20 : 21]!,
            id,
            title: `Subagent ${parentIndex}-${index}`,
            parentThreadId,
            subagentNickname: `Agent ${parentIndex}-${index}`,
            messages: [],
            session: { ...template.session!, threadId: id },
          };
        }),
      );
      localStorage.setItem(
        "synara:sidebar-ui:v1",
        JSON.stringify({
          activityViewEnabled: false,
          projectThreadListExtraPagesByCwd: { [base.projects[0]!.workspaceRoot]: 10 },
        }),
      );
      const mounted = await mountChatView({
        viewport: { ...DEFAULT_VIEWPORT, height: 700 },
        snapshot: { ...base, threads: [...roots, ...children] },
      });
      try {
        const row = await waitForElement(
          () => document.querySelector<HTMLElement>('[aria-label="Open Anchor thread 21"]'),
          "Unable to find the destination thread row.",
        );
        const viewport = row.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
        row.scrollIntoView({ block: "center" });
        await waitForLayout();
        const beforeTop = row.getBoundingClientRect().top;
        const viewportBounds = viewport.getBoundingClientRect();
        expect(beforeTop).toBeGreaterThan(viewportBounds.top);
        expect(beforeTop).toBeLessThan(viewportBounds.bottom);
        // Exercise both sidebar activation paths without repeating the scroll cases.
        if (scrollTakeover) {
          row.click();
        } else {
          row.focus({ preventScroll: true });
          row.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
          );
        }
        if (scrollTakeover) viewport.scrollTop += 60;
        const requestedScrollTop = viewport.scrollTop;
        await waitForURL(
          mounted.router,
          (path) => path === `/${OTHER_THREAD_ID}`,
          "The destination did not open.",
        );
        await waitForLayout();
        expect(sidebarSubagentRows()).toHaveLength(0);
        const afterBounds = row.getBoundingClientRect();
        expect(afterBounds.top).toBeGreaterThanOrEqual(viewportBounds.top);
        expect(afterBounds.bottom).toBeLessThanOrEqual(viewportBounds.bottom);
        if (scrollTakeover) {
          expect(viewport.scrollTop).toBe(requestedScrollTop);
        } else {
          expect(Math.abs(afterBounds.top - beforeTop)).toBeLessThanOrEqual(1);
        }
      } finally {
        await mounted.cleanup();
      }
    },
  );

  it("keeps the sidebar rows in place while a thread row is pressed", async () => {
    const base = createSnapshotForTargetUser({
      targetMessageId: MessageId.makeUnsafe("subagent-press"),
      targetText: "Review the sidebar rows",
    });
    const parent = { ...base.threads[0]!, title: "Parent thread" };
    const olderIso = "2026-03-01T12:00:00.000Z";
    const subagents = ["Atlas", "Nova"].map((nickname, index) => {
      const id = ThreadId.makeUnsafe(`subagent-press-${index}`);
      return {
        ...parent,
        id,
        title: `${nickname} task`,
        messages: [],
        session: { ...parent.session!, threadId: id },
        parentThreadId: THREAD_ID,
        subagentNickname: nickname,
      };
    });
    const other = {
      ...parent,
      id: OTHER_THREAD_ID,
      title: "Other thread",
      createdAt: olderIso,
      updatedAt: olderIso,
      latestTurn: null,
      messages: [],
      session: { ...parent.session!, threadId: OTHER_THREAD_ID, updatedAt: olderIso },
    };
    localStorage.setItem("synara:sidebar-ui:v1", JSON.stringify({ activityViewEnabled: false }));
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: { ...base, threads: [parent, ...subagents, other] },
    });
    try {
      const otherRowButton = await waitForElement(
        () =>
          [...document.querySelectorAll<HTMLElement>("[data-thread-item]")]
            .find((row) => row.textContent?.includes("Other thread"))
            ?.querySelector<HTMLElement>('[role="button"]') ?? null,
        "Unable to find the other thread's sidebar row.",
      );
      expect(sidebarSubagentRows()).toHaveLength(0);
      const pressedTop = otherRowButton.getBoundingClientRect().top;

      // The press highlights the row at once without moving it, so the release
      // lands on the same row.
      otherRowButton.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }),
      );
      await waitForLayout();
      expect(otherRowButton.getAttribute("data-active")).toBe("true");
      expect(Math.abs(otherRowButton.getBoundingClientRect().top - pressedTop)).toBeLessThanOrEqual(
        1,
      );
      expect(mounted.router.state.location.pathname).toBe(`/${THREAD_ID}`);

      await userEvent.click(otherRowButton);
      await waitForURL(
        mounted.router,
        (pathname) => pathname === `/${OTHER_THREAD_ID}`,
        "The pressed sidebar row did not open its thread.",
      );
      expect(sidebarSubagentRows()).toHaveLength(0);
    } finally {
      await mounted.cleanup();
    }
  });

  it.each(["user", "assistant"] as const)(
    "opens the linked PR number from a %s message when the repository path also contains pull",
    async (role) => {
      useRightDockStore.setState({ dockStateByThreadId: {} });
      const url = "https://github.com/pull/123/pull/456";
      const snapshot = createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("linked-pr"),
        targetText: url,
      });
      const message =
        role === "user"
          ? createUserMessage({
              id: MessageId.makeUnsafe("linked-pr"),
              text: url,
              offsetSeconds: 0,
            })
          : createAssistantMessage({
              id: MessageId.makeUnsafe("linked-pr"),
              text: `[Inspect PR](${url})`,
              offsetSeconds: 0,
            });
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: { ...snapshot, threads: [{ ...snapshot.threads[0]!, messages: [message] }] },
      });
      const previousNativeApi = window.nativeApi;
      const api = readNativeApi()!;
      const repository = { nameWithOwner: "pull/123", url: "https://github.com/pull/123" };
      Object.defineProperty(window, "nativeApi", {
        configurable: true,
        value: {
          ...api,
          git: {
            ...api.git,
            githubRepository: async () => ({ repository, repositories: [repository] }),
          },
        },
      });
      try {
        const link = page.getByRole(role === "user" ? "button" : "link", {
          name: role === "user" ? "pull/123#456" : "Inspect PR",
          exact: true,
        });
        await link.click({ button: "right" });
        await expect
          .element(page.getByRole("button", { name: "Open pull request", exact: true }))
          .toBeVisible();
        await expect
          .element(page.getByRole("button", { name: "Open in browser", exact: true }))
          .toBeVisible();
        await expect
          .element(page.getByRole("button", { name: "Open in external browser", exact: true }))
          .toBeVisible();
        await expect
          .element(page.getByRole("button", { name: "Copy link", exact: true }))
          .toBeVisible();
        await page.getByRole("button", { name: "Open pull request", exact: true }).click();
        await vi.waitFor(() => {
          expect(useRightDockStore.getState().dockStateByThreadId[THREAD_ID]?.panes).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                kind: "pullRequest",
                pullRequestProjectId: PROJECT_ID,
                pullRequestRepository: "pull/123",
                pullRequestNumber: 456,
              }),
            ]),
          );
        });
        useRightDockStore.setState({ dockStateByThreadId: {} });
        await link.click();
        await vi.waitFor(() => {
          expect(useRightDockStore.getState().dockStateByThreadId[THREAD_ID]?.panes).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ kind: "pullRequest", pullRequestNumber: 456 }),
            ]),
          );
        });
      } finally {
        if (previousNativeApi) {
          Object.defineProperty(window, "nativeApi", {
            configurable: true,
            value: previousNativeApi,
          });
        } else {
          Reflect.deleteProperty(window, "nativeApi");
        }
        await mounted.cleanup();
      }
    },
  );

  it("stops a background task from the embedded side chat after its turn settles", async () => {
    const sidechatId = ThreadId.makeUnsafe("sidechat-background-task");
    const turnId = TurnId.makeUnsafe("sidechat-background-turn");
    const taskId = "sidechat-task";
    const reply = createAssistantMessage({
      id: MessageId.makeUnsafe("sidechat-background-reply"),
      text: "The build continues in the background.",
      offsetSeconds: 3,
    });
    const base = addThreadToSnapshot(
      createSnapshotWithInlineToolOverflow({ active: false }),
      sidechatId,
    );
    const snapshot: OrchestrationReadModel = {
      ...base,
      threads: base.threads.map((thread) =>
        thread.id === sidechatId
          ? {
              ...thread,
              sidechatSourceThreadId: THREAD_ID,
              latestTurn: {
                turnId,
                state: "completed",
                requestedAt: NOW_ISO,
                startedAt: NOW_ISO,
                completedAt: reply.updatedAt,
                assistantMessageId: reply.id,
              },
              messages: [
                {
                  ...createUserMessage({
                    id: MessageId.makeUnsafe("sidechat-background-user"),
                    text: "Build in the background",
                    offsetSeconds: 0,
                  }),
                  turnId,
                },
                { ...reply, turnId, completedAt: reply.updatedAt },
              ],
              activities: [
                makeActivity({
                  kind: "runtime.warning",
                  tone: "info",
                  createdAt: isoAt(2),
                  turnId,
                  summary: "Moved to background",
                  payload: {
                    nativeEventType: "background_tasks_changed",
                    data: {
                      tasks: [
                        { task_id: taskId, task_type: "local_bash", description: "Build app" },
                      ],
                    },
                  },
                }),
              ],
            }
          : thread,
      ),
    };
    useRightDockStore.getState().openPane(THREAD_ID, { kind: "sidechat", threadId: sidechatId });
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    try {
      const transcriptReply = page.getByText(reply.text, { exact: true });
      await expect.element(transcriptReply).toBeVisible();
      const sidechat = page.elementLocator(
        transcriptReply.element().closest("[data-dock-pane-id]")!,
      );
      await sidechat.getByRole("button", { name: /^Worked for/ }).click();
      await expect.element(sidechat.getByText("Build app", { exact: true })).toBeVisible();
      await sidechat.getByRole("button", { name: "Stop background task Build app" }).click();
      await expect
        .poll(() => wsRequests.map(readDispatchedCommand))
        .toContainEqual(
          expect.objectContaining({ type: "thread.task.stop", threadId: sidechatId, taskId }),
        );
    } finally {
      await mounted.cleanup();
    }
  });

  it.each([
    { kind: "forked", repository: "acme/widgets", opens: "the host chat dock" },
    { kind: "forked", repository: "other/repo", opens: "the external browser" },
    { kind: "standalone", repository: "acme/widgets", opens: "Code review" },
  ] as const)(
    "opens a $repository pull request link from a $kind side chat in $opens",
    async ({ kind, repository: linkedRepository }) => {
      useRightDockStore.setState({ dockStateByThreadId: {} });
      const url = `https://github.com/${linkedRepository}/pull/41`;
      const sidechatId = ThreadId.makeUnsafe("sidechat-pr-link");
      const base = addThreadToSnapshot(
        createSnapshotForTargetUser({
          targetMessageId: MessageId.makeUnsafe("sidechat-pr-main"),
          targetText: "Main conversation",
        }),
        sidechatId,
      );
      const snapshot = {
        ...base,
        threads: base.threads.map((thread) =>
          thread.id === sidechatId
            ? {
                ...thread,
                ...(kind === "forked"
                  ? { sidechatSourceThreadId: THREAD_ID }
                  : {
                      sidechatContext: {
                        kind: "github-item" as const,
                        itemKind: "pullRequest" as const,
                        repository: "acme/widgets",
                        number: 1368,
                        url: "https://github.com/acme/widgets/pull/1368",
                      },
                    }),
                messages: [
                  createAssistantMessage({
                    id: MessageId.makeUnsafe("sidechat-pr-link"),
                    text: `[Inspect PR](${url})`,
                    offsetSeconds: 0,
                  }),
                ],
              }
            : thread,
        ),
      };
      const dockHostId = kind === "forked" ? THREAD_ID : GITHUB_INBOX_DOCK_HOST_ID;
      useRightDockStore.getState().openPane(dockHostId, { kind: "sidechat", threadId: sidechatId });
      const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
      const previousNativeApi = window.nativeApi;
      const api = readNativeApi()!;
      const repository = { nameWithOwner: "acme/widgets", url: "https://github.com/acme/widgets" };
      const openedExternally: string[] = [];
      Object.defineProperty(window, "nativeApi", {
        configurable: true,
        value: {
          ...api,
          git: {
            ...api.git,
            githubRepository: async () => ({ repository, repositories: [repository] }),
          },
          shell: {
            ...api.shell,
            openExternal: async (href: string) => {
              openedExternally.push(href);
            },
          },
        },
      });
      try {
        if (kind === "standalone") {
          await mounted.router.navigate({
            to: "/pull-requests",
            search: {
              kind: "pullRequest",
              selectedProjectId: PROJECT_ID,
              selectedRepo: "acme/widgets",
              number: 1368,
            },
          });
        }
        await page.getByRole("link", { name: "Inspect PR", exact: true }).click();
        await vi.waitFor(() => {
          if (kind === "standalone") {
            expect(mounted.router.state.location.pathname).toBe("/pull-requests");
            expect(mounted.router.state.location.search).toMatchObject({
              kind: "pullRequest",
              selectedProjectId: PROJECT_ID,
              selectedRepo: "acme/widgets",
              number: 41,
            });
          } else if (linkedRepository === "acme/widgets") {
            expect(pullRequestNumbers(THREAD_ID)).toEqual([41]);
          } else {
            expect(openedExternally).toEqual([url]);
          }
        });
        // Nothing lands in the side chat's own dock, which no surface renders.
        expect(pullRequestNumbers(sidechatId)).toEqual([]);
      } finally {
        if (previousNativeApi) {
          Object.defineProperty(window, "nativeApi", {
            configurable: true,
            value: previousNativeApi,
          });
        } else {
          Reflect.deleteProperty(window, "nativeApi");
        }
        await mounted.cleanup();
      }
    },
  );

  it("does not start the app tour by itself and replays it from Settings", async () => {
    const snapshot = createSnapshotWithLongAssistantResponse();
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    try {
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(document.querySelector("[data-feature-tour]")).toBeNull();
      await page.getByTestId("composer-editor").click();
      // The app tour lives under Settings › General › Getting started.
      await mounted.router.navigate({ to: "/settings", search: { section: "general" } });
      await page.getByRole("button", { name: "Replay tour" }).click();
      await expect
        .element(page.getByRole("dialog", { name: "Start a chat with any agent" }))
        .toBeVisible();
      await page.getByRole("button", { name: "Close tour" }).click();
    } finally {
      await mounted.cleanup();
    }
  });

  // #1374: real route, dock and Lexical composers; only the server boundary is
  // simulated. The main agent must keep running while the panel toggles.
  it("previews split widths without persisting and restores the released ratio after remount", async () => {
    const snapshot = addThreadToSnapshot(
      createSnapshotWithLongAssistantResponse(),
      OTHER_THREAD_ID,
    );
    let mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    try {
      useComposerDraftStore.getState().setPrompt(THREAD_ID, "Resize draft");
      const splitViewId = useSplitViewStore.getState().createFromDrop({
        sourceThreadId: THREAD_ID,
        ownerProjectId: PROJECT_ID,
        droppedThreadId: OTHER_THREAD_ID,
        direction: "horizontal",
        side: "second",
      });
      const openSplit = () =>
        mounted.router.navigate({
          to: "/$threadId",
          params: { threadId: THREAD_ID },
          search: () => ({ splitViewId }),
        });
      await openSplit();
      await vi.waitFor(() =>
        expect(document.querySelectorAll('[contenteditable="true"]')).toHaveLength(2),
      );
      await waitForLayout();
      const editors = [...document.querySelectorAll<HTMLElement>('[contenteditable="true"]')];
      const divider = document.querySelector<HTMLElement>('[data-split-divider="true"]')!;
      const frame = divider.parentElement!.getBoundingClientRect();
      const sourceScope = splitViewPaneScopeId(
        splitViewId,
        resolveSplitViewPaneIdForThread(
          useSplitViewStore.getState().splitViewsById[splitViewId]!,
          THREAD_ID,
        )!,
      );
      const sourceChat = document.querySelector(`[data-chat-pane-scope="${sourceScope}"]`)!;
      const sourceBox = sourceChat.closest('[data-slot="sidebar-inset"]')!.parentElement!;
      const persistedRatio = () =>
        JSON.parse(localStorage.getItem("synara:split-view-state:v1")!).state.splitViewsById[
          splitViewId
        ].root.ratio;
      const dispatch = (target: EventTarget, type: string, ratio: number, buttons: number) =>
        target.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            pointerId: 1,
            pointerType: "mouse",
            button: 0,
            buttons,
            clientX: frame.left + frame.width * ratio,
            clientY: frame.top + frame.height / 2,
          }),
        );
      const widthBefore = sourceBox.getBoundingClientRect().width;
      dispatch(divider, "pointerdown", 0.5, 1);
      const overlay = document.querySelector("[data-panel-resize-overlay]") ?? window;
      dispatch(overlay, "pointermove", 0.65, 1);
      await vi.waitFor(() =>
        expect(sourceBox.getBoundingClientRect().width).toBeCloseTo(frame.width * 0.65, 0),
      );
      expect(sourceBox.getBoundingClientRect().width).toBeGreaterThan(widthBefore);
      expect(persistedRatio()).toBe(0.5);
      expect([...document.querySelectorAll('[contenteditable="true"]')]).toEqual(editors);
      expect(sourceChat.textContent).toContain("Resize draft");
      dispatch(overlay, "pointerup", 0.65, 0);
      await vi.waitFor(() => expect(persistedRatio()).toBeCloseTo(0.65));
      expect([...document.querySelectorAll('[contenteditable="true"]')]).toEqual(editors);
      const saved = localStorage.getItem("synara:split-view-state:v1")!;
      await mounted.cleanup();
      useSplitViewStore.setState({ splitViewsById: {}, splitViewIdBySourceThreadId: {} });
      localStorage.setItem("synara:split-view-state:v1", saved);
      await useSplitViewStore.persist.rehydrate();
      mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
      await openSplit();
      await vi.waitFor(() =>
        expect(document.querySelectorAll('[contenteditable="true"]')).toHaveLength(2),
      );
      const restoredDivider = document.querySelector<HTMLElement>('[data-split-divider="true"]')!;
      const restoredFrame = restoredDivider.parentElement!.getBoundingClientRect();
      expect(restoredDivider.getBoundingClientRect().left - restoredFrame.left).toBeCloseTo(
        restoredFrame.width * 0.65,
        0,
      );
      expect(persistedRatio()).toBeCloseTo(0.65);
    } finally {
      window.dispatchEvent(new Event("blur"));
      await mounted.cleanup();
    }
  });

  it.each(["surviving", "closing"] as const)(
    "closes a source pane into a survivor that anchors its own split (%s pane focused)",
    async (focused) => {
      const snapshot = withHomeChatProject(
        addThreadToSnapshot(createSnapshotWithLongAssistantResponse(), OTHER_THREAD_ID),
      );
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot,
        configureFixture: (nextFixture) => {
          nextFixture.welcome = {
            ...nextFixture.welcome,
            homeDir: "/Users/tester",
            chatWorkspaceRoot: "/Users/tester/Documents/Synara",
          };
        },
      });
      try {
        // The survivor already anchors its own split, so it cannot take over this one.
        const survivorSplitId = useSplitViewStore.getState().createFromThread({
          sourceThreadId: THREAD_ID,
          ownerProjectId: PROJECT_ID,
        });
        const splitViewId = useSplitViewStore.getState().createFromDrop({
          sourceThreadId: OTHER_THREAD_ID,
          ownerProjectId: PROJECT_ID,
          droppedThreadId: THREAD_ID,
          direction: "horizontal",
          side: "second",
        });
        await mounted.router.navigate({
          to: "/$threadId",
          params: { threadId: THREAD_ID },
          search: () => ({ splitViewId }),
        });
        await vi.waitFor(() =>
          expect(document.querySelectorAll('[contenteditable="true"]')).toHaveLength(2),
        );
        await waitForLayout();
        const split = useSplitViewStore.getState().splitViewsById[splitViewId]!;
        const editorForThread = (threadId: ThreadId) => {
          const scope = splitViewPaneScopeId(
            splitViewId,
            resolveSplitViewPaneIdForThread(split, threadId)!,
          );
          return document.querySelector<HTMLElement>(
            `[data-chat-pane-scope="${scope}"] [contenteditable="true"]`,
          )!;
        };
        const survivingEditor = editorForThread(THREAD_ID);
        const closingEditor = editorForThread(OTHER_THREAD_ID);
        // The dropped pane (the survivor) starts focused, so only the closing variant needs to
        // move focus. Pane focus follows mousedown, so that variant clicks the closing editor.
        if (focused === "closing") {
          await userEvent.click(closingEditor);
        }
        await vi.waitFor(() => {
          const focusedThreadId = focused === "surviving" ? THREAD_ID : OTHER_THREAD_ID;
          const current = useSplitViewStore.getState().splitViewsById[splitViewId]!;
          expect(current.focusedPaneId).toBe(
            resolveSplitViewPaneIdForThread(current, focusedThreadId),
          );
          expect(mounted.router.state.location.pathname).toBe(`/${focusedThreadId}`);
        });
        await userEvent.click(
          closingEditor
            .closest('[data-slot="sidebar-inset"]')!
            .querySelector<HTMLButtonElement>('button[aria-label="Close chat"]')!,
        );
        await vi.waitFor(() => {
          expect(mounted.router.state.location.pathname).toBe(`/${THREAD_ID}`);
          expect(mounted.router.state.location.search.splitViewId).toBeUndefined();
          expect(document.querySelectorAll('[contenteditable="true"]')).toHaveLength(1);
          expect(useSplitViewStore.getState().splitViewsById[splitViewId]).toBeUndefined();
        });
        await waitForLayout();
        expect(mounted.router.state.location.pathname).toBe(`/${THREAD_ID}`);
        expect(document.querySelector('[contenteditable="true"]')).toBe(survivingEditor);
        expect(useSplitViewStore.getState().splitViewIdBySourceThreadId[THREAD_ID]).toBe(
          survivorSplitId,
        );
      } finally {
        await mounted.cleanup();
      }
    },
  );

  it("keeps the surviving non-route chat mounted when a split collapses", async () => {
    const snapshot = addThreadToSnapshot(
      createSnapshotWithLongAssistantResponse(),
      OTHER_THREAD_ID,
    );
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    try {
      mounted.router.options.context.queryClient.setQueryData(
        gitQueryKeys.workingTreeDiffStats("/repo/project"),
        { additions: 604, deletions: 27, fileCount: 18 },
      );
      useComposerDraftStore.getState().setPrompt(OTHER_THREAD_ID, "surviving draft");
      const splitViewId = useSplitViewStore.getState().createFromDrop({
        sourceThreadId: THREAD_ID,
        ownerProjectId: PROJECT_ID,
        droppedThreadId: OTHER_THREAD_ID,
        direction: "horizontal",
        side: "second",
      });
      await mounted.router.navigate({
        to: "/$threadId",
        params: { threadId: THREAD_ID },
        search: () => ({ splitViewId }),
      });
      await vi.waitFor(() =>
        expect(document.querySelectorAll('[contenteditable="true"]').length).toBe(2),
      );
      await waitForLayout();
      const split = useSplitViewStore.getState().splitViewsById[splitViewId]!;
      if (
        split.root.kind !== "split" ||
        split.root.first.kind !== "leaf" ||
        split.root.second.kind !== "leaf"
      )
        throw new Error("Expected two panes");
      const scope = splitViewPaneScopeId(splitViewId, split.root.second.id);
      const survivingEditor = document.querySelector<HTMLElement>(
        `[data-chat-pane-scope="${scope}"] [contenteditable="true"]`,
      )!;
      const survivingChat = survivingEditor.closest("[data-chat-pane-scope]")!;
      await vi.waitFor(() => expect(survivingEditor.textContent).toContain("surviving draft"));
      const closingScope = splitViewPaneScopeId(splitViewId, split.root.first.id);
      const closingChat = document.querySelector(`[data-chat-pane-scope="${closingScope}"]`)!;
      const closingPane = closingChat.closest('[data-slot="sidebar-inset"]')!;
      const survivingPane = survivingChat.closest('[data-slot="sidebar-inset"]')!;
      await userEvent.click(survivingEditor);
      await vi.waitFor(() =>
        expect(mounted.router.state.location.pathname).toBe(`/${OTHER_THREAD_ID}`),
      );
      for (const chat of [closingPane, survivingPane]) {
        const header = chat.querySelector("header")!;
        expect(header.querySelectorAll('button[aria-label="Close chat"]')).toHaveLength(1);
        expect(header.querySelector('button[aria-label="Expand this chat"]')).toBeNull();
        expect(header.querySelector('button[aria-label="Change thread"]')).toBeNull();
        expect(header.querySelector('[data-slot="diff-stat"]')).toBeNull();
        const close = header.querySelector<HTMLButtonElement>('button[aria-label="Close chat"]')!;
        const diff = header.querySelector<HTMLButtonElement>(
          'button[aria-label="Toggle diff panel"]',
        )!;
        expect(getComputedStyle(close).color).toBe(getComputedStyle(diff).color);
      }
      await userEvent.click(
        closingPane.querySelector<HTMLButtonElement>('button[aria-label="Close chat"]')!,
      );
      await vi.waitFor(() => {
        expect(mounted.router.state.location.pathname).toBe(`/${OTHER_THREAD_ID}`);
        expect(mounted.router.state.location.search.splitViewId).toBeUndefined();
        expect(document.querySelectorAll('[contenteditable="true"]').length).toBe(1);
      });
      expect(document.querySelector('[contenteditable="true"]')).toBe(survivingEditor);
      expect(document.querySelector("[data-chat-pane-scope]")).toBe(survivingChat);
      expect(survivingEditor.textContent).toContain("surviving draft");
    } finally {
      await mounted.cleanup();
    }
  });

  it.each(["source", "non-source"] as const)(
    "closes only the inactive ordinary %s pane and preserves the focused chat",
    async (closing) => {
      const thirdId = ThreadId.makeUnsafe("third-ordinary-grid-chat");
      const snapshot = addThreadToSnapshot(
        addThreadToSnapshot(createSnapshotWithLongAssistantResponse(), OTHER_THREAD_ID),
        thirdId,
      );
      const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
      try {
        const splitViewId = useSplitViewStore.getState().createFromDrop({
          sourceThreadId: THREAD_ID,
          ownerProjectId: PROJECT_ID,
          droppedThreadId: OTHER_THREAD_ID,
          direction: "horizontal",
          side: "second",
        });
        const split = useSplitViewStore.getState().splitViewsById[splitViewId]!;
        useSplitViewStore.getState().dropThreadOnPane({
          splitViewId,
          targetPaneId: resolveSplitViewPaneIdForThread(split, OTHER_THREAD_ID)!,
          threadId: thirdId,
          direction: "vertical",
          side: "second",
        });
        await mounted.router.navigate({
          to: "/$threadId",
          params: { threadId: THREAD_ID },
          search: () => ({ splitViewId }),
        });
        await vi.waitFor(() =>
          expect(document.querySelectorAll('[contenteditable="true"]')).toHaveLength(3),
        );
        await waitForLayout();
        const readySplit = useSplitViewStore.getState().splitViewsById[splitViewId]!;
        const editorForThread = (threadId: ThreadId) => {
          const scope = splitViewPaneScopeId(
            splitViewId,
            resolveSplitViewPaneIdForThread(readySplit, threadId)!,
          );
          return document.querySelector<HTMLElement>(
            `[data-chat-pane-scope="${scope}"] [contenteditable="true"]`,
          )!;
        };
        const retainedEditor = editorForThread(thirdId);
        await userEvent.click(retainedEditor);
        await vi.waitFor(() => expect(mounted.router.state.location.pathname).toBe(`/${thirdId}`));
        const closingThreadId = closing === "source" ? THREAD_ID : OTHER_THREAD_ID;
        const closingPane = editorForThread(closingThreadId).closest(
          '[data-slot="sidebar-inset"]',
        )!;
        await userEvent.click(
          closingPane.querySelector<HTMLButtonElement>('button[aria-label="Close chat"]')!,
        );
        await vi.waitFor(() => {
          expect(mounted.router.state.location.pathname).toBe(`/${thirdId}`);
          expect(mounted.router.state.location.search.splitViewId).toBe(splitViewId);
          expect(document.querySelectorAll('[contenteditable="true"]')).toHaveLength(2);
          const remaining = useSplitViewStore.getState().splitViewsById[splitViewId]!;
          expect(resolveSplitViewPaneIdForThread(remaining, closingThreadId)).toBeNull();
          expect(remaining.focusedPaneId).toBe(resolveSplitViewPaneIdForThread(remaining, thirdId));
        });
        expect(retainedEditor.isConnected).toBe(true);
      } finally {
        await mounted.cleanup();
      }
    },
  );

  it.each([
    { kind: "standalone", panes: 2, closing: "non-source" },
    { kind: "standalone", panes: 3, closing: "source" },
    { kind: "forked", panes: 2, closing: "non-source" },
  ] as const)(
    "closes a $kind Side in $panes panes ($closing)",
    async ({ kind, panes, closing }) => {
      const thirdId = ThreadId.makeUnsafe("third-standalone-grid-chat");
      const closingThreadId = closing === "source" ? THREAD_ID : OTHER_THREAD_ID;
      const base = addThreadToSnapshot(
        addThreadToSnapshot(createSnapshotWithLongAssistantResponse(), OTHER_THREAD_ID),
        thirdId,
      );
      const snapshot = {
        ...base,
        threads: base.threads.map((thread) =>
          thread.id === closingThreadId
            ? {
                ...thread,
                ...(kind === "forked"
                  ? { sidechatSourceThreadId: THREAD_ID }
                  : {
                      sidechatContext: {
                        kind: "github-item" as const,
                        itemKind: "pullRequest" as const,
                        repository: "acme/widgets",
                        number: 1472,
                        url: "https://github.com/acme/widgets/pull/1472",
                      },
                    }),
              }
            : thread,
        ),
      };
      const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
      try {
        const splitViewId = useSplitViewStore.getState().createFromDrop({
          sourceThreadId: THREAD_ID,
          ownerProjectId: PROJECT_ID,
          droppedThreadId: OTHER_THREAD_ID,
          direction: "horizontal",
          side: "second",
        });
        const split = useSplitViewStore.getState().splitViewsById[splitViewId]!;
        const sourcePaneId = resolveSplitViewPaneIdForThread(split, THREAD_ID)!;
        if (panes === 3)
          useSplitViewStore.getState().dropThreadOnPane({
            splitViewId,
            targetPaneId: sourcePaneId,
            threadId: thirdId,
            direction: "vertical",
            side: "first",
          });
        await mounted.router.navigate({
          to: "/$threadId",
          params: { threadId: THREAD_ID },
          search: () => ({ splitViewId }),
        });
        await vi.waitFor(() =>
          expect(document.querySelectorAll('[contenteditable="true"]')).toHaveLength(panes),
        );
        await waitForLayout();
        const readySplit = useSplitViewStore.getState().splitViewsById[splitViewId]!;
        const targetThreadId = closing === "source" ? thirdId : THREAD_ID;
        const editorForThread = (threadId: ThreadId) => {
          const scope = splitViewPaneScopeId(
            splitViewId,
            resolveSplitViewPaneIdForThread(readySplit, threadId)!,
          );
          return document.querySelector<HTMLElement>(
            `[data-chat-pane-scope="${scope}"] [contenteditable="true"]`,
          )!;
        };
        const retainedEditor = editorForThread(targetThreadId);
        await userEvent.click(editorForThread(closingThreadId));
        await vi.waitFor(() =>
          expect(mounted.router.state.location.pathname).toBe(`/${closingThreadId}`),
        );
        const persistedSplit = () =>
          JSON.parse(localStorage.getItem("synara:split-view-state:v1")!).state.splitViewsById[
            splitViewId
          ];
        expect(persistedSplit()).toBeDefined();
        const closingChat = editorForThread(closingThreadId).closest(
          '[data-slot="sidebar-inset"]',
        )!;
        await userEvent.click(
          closingChat.querySelector<HTMLButtonElement>('button[aria-label="Close chat"]')!,
        );
        await vi.waitFor(() => {
          expect(mounted.router.state.location.pathname).toBe(`/${targetThreadId}`);
          expect(mounted.router.state.location.search.splitViewId).toBe(
            closing === "source" ? splitViewId : undefined,
          );
          expect(document.querySelectorAll('[contenteditable="true"]')).toHaveLength(
            closing === "source" ? 2 : 1,
          );
          if (closing === "source") {
            expect(useSplitViewStore.getState().splitViewsById[splitViewId]).toBeDefined();
            expect(persistedSplit()).toBeDefined();
            expect(persistedSplit().sourceThreadId).toBe(thirdId);
          } else {
            expect(useSplitViewStore.getState().splitViewsById[splitViewId]).toBeUndefined();
            expect(persistedSplit()).toBeUndefined();
          }
        });
        await waitForLayout();
        expect(retainedEditor.isConnected).toBe(true);
        expect(document.querySelectorAll('[contenteditable="true"]')).toContain(retainedEditor);
      } finally {
        await mounted.cleanup();
      }
    },
  );

  it("opens one sidechat, preserves its draft on toggle, and restores composer focus", async () => {
    useRightDockStore.setState({ dockStateByThreadId: {} });
    const mainSnapshot = createSnapshotForTargetUser({
      targetMessageId: MessageId.makeUnsafe("sidechat-shortcut-main"),
      targetText: "Main conversation continues",
      sessionStatus: "running",
    });
    const expiredId = ThreadId.makeUnsafe("expired-sidechat-shortcut");
    const withExpiredSidechat = addThreadToSnapshot(mainSnapshot, expiredId);
    const snapshot = {
      ...withExpiredSidechat,
      threads: withExpiredSidechat.threads.map((thread) =>
        thread.id === expiredId
          ? { ...thread, sidechatSourceThreadId: THREAD_ID, sidechatExpiredAt: NOW_ISO }
          : thread,
      ),
    };
    useRightDockStore.getState().openPane(THREAD_ID, { kind: "sidechat", threadId: expiredId });
    useRightDockStore.getState().setDockOpen(THREAD_ID, false);
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    const previousNativeApi = window.nativeApi;
    const api = readNativeApi()!;
    const commands: Record<string, unknown>[] = [];
    let releaseFork!: () => void;
    const forkBarrier = new Promise<void>((resolve) => {
      releaseFork = resolve;
    });
    Object.defineProperty(window, "nativeApi", {
      configurable: true,
      value: {
        ...api,
        orchestration: {
          ...api.orchestration,
          dispatchCommand: async (command: Record<string, unknown>) => {
            commands.push(command);
            if (command.type === "thread.fork.create") {
              await forkBarrier;
              const next = addThreadToSnapshot(fixture.snapshot, command.threadId as ThreadId);
              fixture.snapshot = {
                ...next,
                threads: next.threads.map((thread) =>
                  thread.id === command.threadId
                    ? { ...thread, sidechatSourceThreadId: THREAD_ID }
                    : thread,
                ),
              };
            }
            return { sequence: fixture.snapshot.snapshotSequence };
          },
          getShellSnapshot: async () => createShellSnapshotFromReadModel(fixture.snapshot),
        },
      },
    });
    try {
      let mainEditor = await waitForComposerEditor();
      const expectMainFocus = async () => {
        await vi.waitFor(() => {
          const current = document.querySelector<HTMLElement>(
            '[data-chat-pane-scope="single"] [contenteditable="true"]',
          );
          expect(current).not.toBeNull();
          expect(document.activeElement).toBe(current);
          mainEditor = current!;
        });
      };
      mainEditor.focus();
      await dispatchConfiguredShortcutWhenReady(mainEditor, { key: "s", altKey: true });
      dispatchConfiguredShortcut(mainEditor, { key: "s", altKey: true });
      await vi.waitFor(() =>
        expect(commands.filter((c) => c.type === "thread.fork.create")).toHaveLength(1),
      );
      expect(commands[0]).toMatchObject({
        sourceThreadId: THREAD_ID,
        sidechatSourceThreadId: THREAD_ID,
        projectId: PROJECT_ID,
        envMode: "local",
        branch: "main",
        worktreePath: null,
        runtimeMode: "full-access",
        modelSelection: { provider: "codex", model: "gpt-5" },
      });
      releaseFork();
      let sideEditor = await waitForElement(
        () =>
          document.querySelector<HTMLElement>(
            '[data-chat-pane-scope^="dock-sidechat:"] [contenteditable="true"]',
          ),
        "Sidechat composer missing",
      );
      await vi.waitFor(() => expect(document.activeElement).toBe(sideEditor));
      const sidechatPane = sideEditor.closest("[data-chat-pane-scope]")!;
      expect(sidechatPane.querySelector('[data-testid="empty-landing-heading"]')).toBeNull();
      expect(sidechatPane.querySelector("[data-empty-landing-controls]")).toBeNull();
      expect(sidechatPane.querySelector('[role="combobox"]')).toBeNull();
      expect(sidechatPane.textContent).not.toContain("Import your Claude Code");
      expect(sidechatPane.textContent).not.toContain("Let's build");
      expect(sidechatPane.textContent).not.toContain("Local");
      await userEvent.type(sideEditor, "Keep this tangent");
      const panes = useRightDockStore.getState().dockStateByThreadId[THREAD_ID]!.panes;
      const livePane = panes.find((pane) => pane.threadId === commands[0]!.threadId)!;
      expect(livePane.threadId).not.toBe(expiredId);
      const closeShortcut = dispatchConfiguredShortcut(sideEditor, { key: "s", altKey: true });
      expect(closeShortcut.defaultPrevented).toBe(true);
      expect(useRightDockStore.getState().dockStateByThreadId[THREAD_ID]!.open).toBe(false);
      await expectMainFocus();
      expect(useRightDockStore.getState().dockStateByThreadId[THREAD_ID]!.open).toBe(false);
      dispatchConfiguredShortcut(mainEditor, { key: "s", altKey: true });
      await vi.waitFor(() => {
        const current = document.querySelector<HTMLElement>(
          '[data-chat-pane-scope^="dock-sidechat:"] [contenteditable="true"]',
        );
        expect(current).not.toBeNull();
        expect(document.activeElement).toBe(current);
        sideEditor = current!;
      });
      expect(sideEditor.textContent).toContain("Keep this tangent");
      expect(useRightDockStore.getState().dockStateByThreadId[THREAD_ID]!.panes).toEqual(panes);
      expect(commands.filter((c) => c.type === "thread.fork.create")).toHaveLength(1);

      // A menu closing on Escape gets the first key, even if it removes its DOM.
      const dismissedMenu = showContextMenuFallback([{ id: "keep", label: "Keep side chat" }]);
      sideEditor.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
      await expect(dismissedMenu).resolves.toBeNull();
      expect(useRightDockStore.getState().dockStateByThreadId[THREAD_ID]!.open).toBe(true);
      sideEditor = document.querySelector<HTMLElement>(
        '[data-chat-pane-scope^="dock-sidechat:"] [contenteditable="true"]',
      )!;
      const escape = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      sideEditor.dispatchEvent(escape);
      expect(escape.defaultPrevented).toBe(true);
      await expectMainFocus();
      expect(useRightDockStore.getState().dockStateByThreadId[THREAD_ID]!.open).toBe(false);
      // Removing the tab must not force another fork of the source conversation.
      useRightDockStore.getState().closePane(THREAD_ID, livePane.id);
      dispatchConfiguredShortcut(mainEditor, { key: "s", altKey: true });
      await vi.waitFor(() => {
        const reopened = useRightDockStore.getState().dockStateByThreadId[THREAD_ID]!;
        expect(reopened.open).toBe(true);
        expect(reopened.panes.find((pane) => pane.id === reopened.activePaneId)?.threadId).toBe(
          livePane.threadId,
        );
      });
      expect(commands.filter((c) => c.type === "thread.fork.create")).toHaveLength(1);
      expect(mounted.router.state.location.pathname).toBe(`/${THREAD_ID}`);
      expect(useStore.getState().threadSessionById?.[THREAD_ID]?.status).toBe("running");
      expect(
        commands.some((c) => c.type === "thread.turn.interrupt" || c.type === "thread.delete"),
      ).toBe(false);
    } finally {
      releaseFork();
      Object.defineProperty(window, "nativeApi", { configurable: true, value: previousNativeApi });
      await mounted.cleanup();
      useRightDockStore.setState({ dockStateByThreadId: {} });
    }
  });

  it("preserves the automatic project name when saving only its appearance", async () => {
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: MessageId.makeUnsafe("project-appearance-name"),
      targetText: "Project appearance",
    });
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    try {
      await waitForLayout();
      const projectRow = document.querySelector<HTMLButtonElement>(
        `[data-project-hover-anchor="${PROJECT_ID}"] button`,
      );
      expect(projectRow).not.toBeNull();
      projectRow!.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 120, clientY: 160 }),
      );
      await page.getByRole("menuitem", { name: "Edit project", exact: true }).click();
      await page.getByRole("button", { name: "Choose icon" }).click();
      await page.getByRole("radio", { name: "Blue", exact: true }).click();
      await page.getByRole("radio", { name: "Launch", exact: true }).click();
      await page.getByRole("button", { name: "Save", exact: true }).click();

      const project = () => useStore.getState().projects.find((item) => item.id === PROJECT_ID);
      await expect
        .poll(() => project()?.appearance)
        .toEqual({
          kind: "icon",
          icon: "rocket",
          color: "blue",
        });
      expect(project()?.localName).toBeNull();
      const persisted = JSON.parse(localStorage.getItem("synara:renderer-state:v8") ?? "{}");
      expect(persisted.projectNamesByCwd["/repo/project"]).toBeUndefined();

      useStore.getState().syncServerReadModel({
        ...snapshot,
        snapshotSequence: snapshot.snapshotSequence + 1,
        projects: snapshot.projects.map((item) =>
          item.id === PROJECT_ID ? { ...item, title: "Renamed upstream" } : item,
        ),
      });
      expect(project()?.name).toBe("Renamed upstream");
      expect(project()?.appearance).toEqual({ kind: "icon", icon: "rocket", color: "blue" });
    } finally {
      await mounted.cleanup();
    }
  });

  it("preserves the hidden board slot when Tasks replaces Kanban in the rail", async () => {
    localStorage.setItem("synara:app-settings:v1", JSON.stringify({ hiddenRailItems: ["kanban"] }));
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("hidden-tasks-slot"),
        targetText: "Hidden Tasks slot",
      }),
    });
    try {
      await waitForLayout();
      await expect
        .element(page.getByRole("button", { name: "Tasks", exact: true }))
        .not.toBeInTheDocument();
      await page
        .getByRole("navigation", { name: "Primary" })
        .getByRole("button", { name: "More", exact: true })
        .click();
      await page.getByRole("menuitem", { name: "Customize…", exact: true }).click();
      await page.getByRole("checkbox", { name: "Show Tasks in the sidebar", exact: true }).click();
      await page.getByRole("button", { name: "Done", exact: true }).click();
      await expect.element(page.getByRole("button", { name: "Tasks", exact: true })).toBeVisible();
      expect(
        JSON.parse(localStorage.getItem("synara:app-settings:v1") ?? "{}").hiddenRailItems,
      ).toEqual([]);
    } finally {
      await mounted.cleanup();
    }
  });

  it("carries the rail inside the sidebar sheet at phone width", async () => {
    const mounted = await mountChatView({
      viewport: { ...DEFAULT_VIEWPORT, width: 540 },
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("mobile-rail"),
        targetText: "Mobile rail",
      }),
    });
    try {
      await waitForLayout();
      // The shell keeps no left column on phones, so the rail is absent until the sheet opens.
      await expect
        .element(page.getByRole("navigation", { name: "Primary" }))
        .not.toBeInTheDocument();
      await page.getByRole("button", { name: "Toggle thread sidebar", exact: true }).click();
      const rail = page.getByRole("navigation", { name: "Primary" });
      await expect.element(rail.getByRole("button", { name: "Home", exact: true })).toBeVisible();
      // Customize has no shell slot to anchor to on phones; it opens beside the sheet's rail.
      await rail.getByRole("button", { name: "More", exact: true }).click();
      await page.getByRole("menuitem", { name: "Customize…", exact: true }).click();
      await expect.element(page.getByRole("button", { name: "Done", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Done", exact: true }).click();
      // While the sheet is open the account menu sits in the sidebar footer, not the rail.
      await expect
        .element(rail.getByRole("button", { name: "Sign in", exact: true }))
        .not.toBeInTheDocument();
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.getByRole("menuitem", { name: /^Settings\b/ }).click();
      await expect.poll(() => mounted.router.state.location.pathname).toBe("/settings");
    } finally {
      await mounted.cleanup();
    }
  });

  it("preserves absent project pins when toggling a rail Space shortcut", async () => {
    localStorage.setItem(
      "synara:app-settings:v1",
      JSON.stringify({ spacesEnabled: true, railShortcuts: ["project:temporarily-absent"] }),
    );
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("rail-pins"),
        targetText: "Rail pins",
      }),
    });
    try {
      await mounted.router.navigate({ to: "/settings" });
      await waitForLayout();
      await page
        .getByRole("navigation", { name: "Primary" })
        .getByRole("button", { name: "More", exact: true })
        .click();
      await page.getByRole("menuitemcheckbox", { name: "Unassigned", exact: true }).click();
      await expect
        .poll(
          () => JSON.parse(localStorage.getItem("synara:app-settings:v1") ?? "{}").railShortcuts,
        )
        .toEqual(["project:temporarily-absent", "space:void"]);
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps the selected Activity grouping after switching back from classic view", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withActiveHomeChatThread(
        createSnapshotForTargetUser({
          targetMessageId: "msg-user-activity-grouping" as MessageId,
          targetText: "activity grouping",
        }),
      ),
    });

    try {
      await page.getByRole("button", { name: "Switch to activity view" }).click();
      await page.getByRole("button", { name: "Activity options", exact: true }).click();
      await page.getByRole("menuitemradio", { name: "Project" }).click();
      await userEvent.keyboard("{Escape}");
      await vi.waitFor(() => {
        expect(document.querySelector('[role="menu"]')).toBeNull();
      });

      await page.getByRole("button", { name: "Switch to classic view" }).click();
      await page.getByRole("button", { name: "Switch to activity view" }).click();
      await page.getByRole("button", { name: "Activity options", exact: true }).click();

      await expect
        .element(page.getByRole("menuitemradio", { name: "Project" }))
        .toHaveAttribute("aria-checked", "true");
    } finally {
      await mounted.cleanup();
    }
  });

  it("restores Activity grouping on mount and adopts an external grouping change", async () => {
    const key = "synara:sidebar-ui:v1";
    localStorage.setItem(
      key,
      JSON.stringify({
        activityViewEnabled: true,
        activityGroupMode: "project",
        activityScope: PROJECT_ID,
      }),
    );
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("activity-grouping-external"),
        targetText: "Stored Activity grouping",
      }),
    });
    try {
      await page.getByRole("button", { name: "Activity options", exact: true }).click();
      await expect
        .element(page.getByRole("menuitemradio", { name: "Project", exact: true }))
        .toHaveAttribute("aria-checked", "true");
      await userEvent.keyboard("{Escape}");
      await vi.waitFor(() => {
        expect(document.querySelector('[role="menu"]')).toBeNull();
      });

      localStorage.setItem(
        key,
        JSON.stringify({
          ...JSON.parse(localStorage.getItem(key) ?? "{}"),
          activityGroupMode: "time",
          activityScope: null,
        }),
      );
      window.dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage }));
      await page.getByRole("button", { name: "Activity options", exact: true }).click();
      await expect
        .element(page.getByRole("menuitemradio", { name: "Time", exact: true }))
        .toHaveAttribute("aria-checked", "true");
      await page.getByRole("menuitemradio", { name: "Project", exact: true }).click();
      await expect
        .poll(() => JSON.parse(localStorage.getItem(key) ?? "{}"))
        .toMatchObject({ activityGroupMode: "project", activityScope: null });
    } finally {
      await mounted.cleanup();
    }
  });

  it.each([
    { destination: "Home", keepsActivity: true },
    { destination: "Project", keepsActivity: false },
    { destination: "Unassigned", keepsActivity: false },
  ])(
    "keeps Activity=$keepsActivity when selecting rail $destination",
    async ({ destination, keepsActivity }) => {
      localStorage.setItem(
        "synara:app-settings:v1",
        JSON.stringify({
          spacesEnabled: true,
          hiddenRailItems: [],
          railShortcuts: ["project:project-1", "space:void"],
        }),
      );
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: createSnapshotForTargetUser({
          targetMessageId: MessageId.makeUnsafe("rail-activity"),
          targetText: "Rail activity",
        }),
      });
      try {
        await page.getByRole("button", { name: "Switch to activity view", exact: true }).click();
        await expect.element(page.getByRole("button", { name: "Activity options" })).toBeVisible();
        await page
          .getByRole("navigation", { name: "Primary" })
          .getByRole("button", { name: destination, exact: true })
          .click();
        if (keepsActivity) {
          await expect
            .element(page.getByRole("button", { name: "Switch to classic view", exact: true }))
            .toBeVisible();
          await expect
            .element(page.getByRole("button", { name: "Activity options" }))
            .toBeVisible();
        } else {
          await expect
            .element(page.getByRole("button", { name: "Switch to activity view", exact: true }))
            .toBeVisible();
          await expect
            .element(page.getByRole("button", { name: "Activity options" }))
            .not.toBeInTheDocument();
        }
      } finally {
        await mounted.cleanup();
        useRailShellStore.getState().closeSpacesProject();
        useRailShellStore.getState().selectPanelItem("home");
      }
    },
  );

  it("nests multiple projects in a Space and moves a pinned project by dragging to another parent", async () => {
    const id = SpaceId.makeUnsafe("pin-work");
    const snapshot = withOpenProjectPickerFixtures(
      createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("space-pin"),
        targetText: "Space pin",
      }),
    );
    useSpacesUiStore.getState().setActiveSpaceId(id);
    const pins = usePinnedProjectsStore.getState();
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...snapshot,
        spaces: [
          {
            id,
            name: "Work",
            icon: "bag",
            sortOrder: 0,
            createdAt: NOW_ISO,
            updatedAt: NOW_ISO,
            deletedAt: null,
          },
        ],
        projects: snapshot.projects.map((project) => ({ ...project, spaceId: id })),
      },
    });
    try {
      const list = page.getByTestId("workspace-project-list");
      const work = list.getByRole("group", { name: "Work", exact: true });
      const project = work.getByText("Other Project", { exact: true });
      const parent = work.getByRole("button", { name: "Work", exact: true });
      await expect.element(project).toBeVisible();
      await expect.element(work.getByText("Project", { exact: true })).toBeVisible();
      await expect.element(work.getByText(THREAD_TITLE, { exact: true })).toBeVisible();
      await parent.click();
      await expect.element(work.getByText(THREAD_TITLE, { exact: true })).not.toBeInTheDocument();
      await expect.element(project).not.toBeInTheDocument();
      await expect.element(parent).toHaveAttribute("aria-expanded", "false");
      await parent.click();
      await project.hover();
      await list.getByRole("button", { name: "Pin Other Project", exact: true }).click();
      await expect
        .element(list.getByRole("button", { name: "Unpin Other Project", exact: true }))
        .toHaveAttribute("aria-pressed", "true");
      const picker = page.getByRole("button", { name: /^Spaces, / });
      await picker.click();
      await page.getByRole("menuitemradio", { name: /^All projects/ }).click();
      // All projects reads every pin, so a pin made inside Work still shows as pinned.
      await expect
        .element(list.getByRole("button", { name: "Unpin Other Project", exact: true }))
        .toHaveAttribute("aria-pressed", "true");
      await picker.click();
      await page.getByRole("menuitemradio", { name: /^Work/ }).click();
      await expect
        .element(list.getByRole("button", { name: "Unpin Other Project", exact: true }))
        .toHaveAttribute("aria-pressed", "true");
      await waitForLayout();
      const from = project.element().getBoundingClientRect();
      const x = from.left + 10;
      project.element().dispatchEvent(mousePointerEvent("pointerdown", x, from.top + 5));
      document.dispatchEvent(mousePointerEvent("pointermove", x, from.top - 5));
      const target = list.getByRole("button", { name: "Projects", exact: true });
      await expect.element(target).toBeVisible();
      await waitForLayout();
      const to = target.element().getBoundingClientRect();
      document.dispatchEvent(mousePointerEvent("pointermove", to.left + 20, to.top + 10));
      await waitForLayout();
      document.dispatchEvent(mousePointerEvent("pointermove", to.left + 21, to.top + 10));
      await waitForLayout();
      document.dispatchEvent(mousePointerEvent("pointerup", to.left + 21, to.top + 10));
      await vi.waitFor(() => {
        expect(wsRequests.map(readDispatchedCommand)).toContainEqual(
          expect.objectContaining({
            type: "project.meta.update",
            projectId: OTHER_PROJECT_ID,
            spaceId: null,
          }),
        );
      });
    } finally {
      document.dispatchEvent(mousePointerEvent("pointerup", 0, 0));
      await mounted.cleanup();
      usePinnedProjectsStore.setState(pins, true);
    }
  });

  it.each([true, false])(
    "shows all four combined project pins with Spaces enabled=%s",
    async (enabled) => {
      const snapshot = createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("combined-pins"),
        targetText: "Combined pins",
      });
      const spaces = ["Work", "Personal"].map((name, sortOrder) => ({
        id: SpaceId.makeUnsafe(name),
        name,
        sortOrder,
        icon: "bag" as const,
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
        deletedAt: null,
      }));
      const projects = ["A", "B", "C", "D"].map((name, i) => ({
        ...snapshot.projects[0]!,
        id: i === 0 ? PROJECT_ID : ProjectId.makeUnsafe(name),
        title: name,
        workspaceRoot: `/tmp/${name}`,
        spaceId: spaces[i === 3 ? 1 : 0]!.id,
      }));
      const pins = usePinnedProjectsStore.getState();
      useSpacesUiStore.getState().setAllProjects();
      localStorage.setItem("synara:app-settings:v1", JSON.stringify({ spacesEnabled: enabled }));
      for (const project of projects) pins.toggleSpaceProjectPin(project.spaceId, project.id);
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: { ...snapshot, spaces, projects },
      });
      try {
        const list = page.getByTestId("workspace-project-list");
        const fourth = list.getByRole("button", { name: "Unpin D", exact: true });
        await expect.element(fourth).toHaveAttribute("aria-pressed", "true");
        await fourth.click();
        await expect
          .element(list.getByRole("button", { name: "Pin D", exact: true }))
          .toBeInTheDocument();
        await expect
          .element(list.getByRole("button", { name: "Unpin A", exact: true }))
          .toBeInTheDocument();
      } finally {
        await mounted.cleanup();
        usePinnedProjectsStore.setState(pins, true);
      }
    },
  );

  it("shows every project when Spaces are disabled and restores assignments when enabled", async () => {
    const id = SpaceId.makeUnsafe("existing-space");
    const snapshot = withOpenProjectPickerFixtures(
      createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("optional-spaces"),
        targetText: "Optional spaces",
      }),
    );
    const key = "synara:app-settings:v1";
    localStorage.setItem(
      key,
      JSON.stringify({ spacesEnabled: false, railShortcuts: ["space:void"] }),
    );
    useSpacesUiStore.getState().setActiveSpaceId(id);
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...snapshot,
        spaces: [
          {
            id,
            name: "Personal",
            icon: "bag",
            sortOrder: 0,
            createdAt: NOW_ISO,
            updatedAt: NOW_ISO,
            deletedAt: null,
          },
        ],
        projects: withHomeChatProject(snapshot).projects.map((project) =>
          project.id === PROJECT_ID ? { ...project, spaceId: id } : project,
        ),
      },
    });
    try {
      const list = page.getByTestId("workspace-project-list");
      const project = list.getByText("Project", { exact: true });
      const other = list.getByText("Other Project", { exact: true });
      const picker = page.getByRole("button", { name: /^Spaces, / });
      const rail = page.getByRole("navigation", { name: "Primary" });
      await expect.element(project).toBeVisible();
      await expect.element(other).toBeVisible();
      await expect.element(picker).not.toBeInTheDocument();
      await expect
        .element(rail.getByRole("button", { name: /^(Spaces|Unassigned)$/ }))
        .not.toBeInTheDocument();
      await rail.getByRole("button", { name: "More", exact: true }).click();
      await expect.element(page.getByRole("menuitem", { name: "Customize…" })).toBeVisible();
      await expect
        .element(page.getByRole("menuitemcheckbox", { name: "Personal" }))
        .not.toBeInTheDocument();
      await userEvent.keyboard("{Escape}");
      const update = (spacesEnabled: boolean) => {
        localStorage.setItem(
          key,
          JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? "{}"), spacesEnabled }),
        );
        window.dispatchEvent(new StorageEvent("storage", { key }));
      };
      update(true);
      await expect.element(picker).toHaveAccessibleName("Spaces, Personal");
      await expect.element(other).not.toBeInTheDocument();
      await picker.click();
      await page.getByRole("menuitemradio", { name: /^All projects/ }).click();
      await expect.element(project).toBeVisible();
      await expect.element(other).toBeVisible();
      const personal = list.getByRole("group", { name: "Personal" });
      await expect.element(personal.getByText("Project", { exact: true })).toBeVisible();
      await personal.getByRole("button", { name: "Personal", exact: true }).click();
      await expect.element(project).not.toBeInTheDocument();
      await expect.element(other).toBeVisible();
      await picker.click();
      await page.getByRole("menuitemradio", { name: /^Unassigned/ }).click();
      await expect.element(project).not.toBeInTheDocument();
      await expect.element(other).toBeVisible();
      update(false);
      await expect.element(picker).not.toBeInTheDocument();
      await expect.element(project).toBeVisible();
      await expect.element(other).toBeVisible();
      expect(useStore.getState().projects.find((p) => p.id === PROJECT_ID)?.spaceId).toBe(id);
    } finally {
      await mounted.cleanup();
    }
  });

  it("offers setup instead of creating a chat in an empty Space", async () => {
    // This host has not provided a home folder. Setup must work without creating a draft.
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: MessageId.makeUnsafe("empty-space"),
      targetText: "Return to this chat",
    });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...snapshot,
        spaces: ["Empty", "Design"].map((name, sortOrder) => ({
          id: SpaceId.makeUnsafe(name.toLowerCase()),
          name,
          icon: "bag",
          sortOrder,
          createdAt: NOW_ISO,
          updatedAt: NOW_ISO,
          deletedAt: null,
        })),
      },
    });
    try {
      const picker = page.getByRole("button", { name: /^Spaces, / });
      await picker.click();
      await page.getByRole("menuitemradio", { name: /^Empty/ }).click();
      await expect.element(page.getByRole("heading", { name: "Empty", exact: true })).toBeVisible();
      await expect.element(page.getByText("No projects yet", { exact: true })).toBeVisible();
      expect(document.querySelector(".chat-content-card .app-top-bar")).toBeVisible();
      await expect
        .element(page.getByRole("button", { name: "Add folder", exact: true }))
        .toBeVisible();
      await page.getByRole("button", { name: "Move projects here" }).click();
      await expect.element(page.getByRole("dialog")).toBeVisible();
      await userEvent.keyboard("{Escape}");
      // Switching between empty Spaces must not restore the last project in Unassigned.
      await picker.click();
      await page.getByRole("menuitemradio", { name: /^Design/ }).click();
      await expect
        .element(page.getByRole("heading", { name: "Design", exact: true }))
        .toBeVisible();
      mounted.router.history.back();
      await expect.element(page.getByRole("heading", { name: "Empty", exact: true })).toBeVisible();
      await expect.element(page.getByRole("button", { name: /^Spaces, Empty/ })).toBeVisible();
      mounted.router.history.back();
      await expect.element(page.getByTestId("composer-editor")).toBeVisible();
      await expect.element(page.getByRole("button", { name: /^Spaces, Unassigned/ })).toBeVisible();
      mounted.router.history.forward();
      await expect.element(page.getByRole("heading", { name: "Empty", exact: true })).toBeVisible();
      await expect.element(page.getByRole("button", { name: /^Spaces, Empty/ })).toBeVisible();
      mounted.router.history.forward();
      await expect
        .element(page.getByRole("heading", { name: "Design", exact: true }))
        .toBeVisible();
      await picker.click();
      await page.getByRole("menuitemradio", { name: /^Unassigned/ }).click();
      await expect.poll(() => mounted.router.state.location.pathname).toBe(`/${THREAD_ID}`);
      await expect.element(page.getByTestId("composer-editor")).toBeVisible();
    } finally {
      await mounted.cleanup();
    }
  });

  it("creates a project in the target Space from its own add button", async () => {
    const currentSpaceId = SpaceId.makeUnsafe("rail-current");
    const destinationSpaceId = SpaceId.makeUnsafe("rail-destination");
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: MessageId.makeUnsafe("rail-create"),
      targetText: "Rail create",
    });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...snapshot,
        spaces: [currentSpaceId, destinationSpaceId].map((id, index) => ({
          id,
          name: index === 0 ? "Current" : "Destination",
          icon: "bag",
          sortOrder: index,
          createdAt: NOW_ISO,
          updatedAt: NOW_ISO,
          deletedAt: null,
        })),
        projects: withOpenProjectPickerFixtures(snapshot).projects.map((project) => ({
          ...project,
          spaceId: project.id === PROJECT_ID ? destinationSpaceId : currentSpaceId,
        })),
      },
    });
    try {
      await page.getByRole("button", { name: "Add project, Destination", exact: true }).click();
      await page.getByLabelText("Project folder path").fill("/repo/rail-created");
      await page.getByRole("button", { name: "Create project", exact: true }).click();
      await vi.waitFor(() => {
        const request = wsRequests.find(
          (request) =>
            request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
            "command" in request &&
            (request.command as { workspaceRoot?: string })?.workspaceRoot === "/repo/rail-created",
        );
        expect((request?.command as { spaceId?: string })?.spaceId).toBe(destinationSpaceId);
      });
    } finally {
      await mounted.cleanup();
      useSpacesUiStore.getState().setActiveSpaceId(null);
      useRailShellStore.getState().closeSpacesProject();
      useRailShellStore.getState().selectPanelItem("home");
    }
  });

  it("keeps an empty remote project in its Space until the user confirms removal", async () => {
    const destinationSpaceId = SpaceId.makeUnsafe("remote-destination");
    const setRemotePin = vi.fn();
    onTestFinished(() => {
      useRemoteProjectSpacesStore.setState(useRemoteProjectSpacesStore.getInitialState(), true);
    });
    const hostId = "remote-project-owner";
    const projectId = ProjectId.makeUnsafe("remote-created-project");
    const projectName = "Remote created project";
    const workspaceRoot = "/remote/created-project";
    const controller = {
      environmentId: "remote-project-controller",
      label: "This computer",
      channel: "dev",
      capabilities: { remoteConnections: true },
    } as ExecutionEnvironmentDescriptor;
    vi.mocked(readExecutionContext).mockReturnValue({
      controller,
      execution: controller,
      remote: null,
    });
    vi.mocked(WorkspacePanels).mockReturnValue(null);
    onTestFinished(() => {
      vi.mocked(readExecutionContext).mockRestore();
      vi.mocked(WorkspacePanels).mockRestore();
    });
    localStorage.setItem("synara:app-settings:v1", JSON.stringify({ hiddenRailItems: [] }));
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: MessageId.makeUnsafe("remote-project-space"),
      targetText: "Remote project",
    });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...snapshot,
        spaces: [
          {
            id: destinationSpaceId,
            name: "Remote destination",
            icon: "bag",
            sortOrder: 0,
            createdAt: NOW_ISO,
            updatedAt: NOW_ISO,
            deletedAt: null,
          },
        ],
      },
    });
    const projects = [
      {
        id: projectId,
        kind: "project" as const,
        name: projectName,
        cwd: workspaceRoot,
        appearance: null,
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
        isPinned: false,
        section: "projects" as const,
      },
    ];
    const createProject = vi.fn(async () => {
      updateWorkspaceSession(hostId, {
        summary: {
          state: "open",
          path: "/remote-draft",
          activeProjectId: projectId,
          projects,
          threads: [],
        },
      });
      return { projectId, path: "/remote-draft", created: true };
    });
    const removeEmptyProject = vi.fn(async () => {
      updateWorkspaceSession(hostId, {
        summary: { state: "open", path: "/", projects: [], threads: [] },
      });
    });
    const previousNativeApi = window.nativeApi;
    const api = readNativeApi()!;
    const confirm = vi.fn(async () => false);
    Object.defineProperty(window, "nativeApi", {
      configurable: true,
      value: { ...api, dialogs: { ...api.dialogs, confirm } },
    });
    try {
      addWorkspaceSession({
        hostId,
        hostName: "Remote test computer",
        wsPath: "/ws/remote/project-owner",
        executionScope: {
          environmentId: hostId,
          accountAuthority: "https://account.example",
          userId: "alice",
          organizationId: "org",
          channel: "dev",
        },
      });
      updateWorkspaceSession(hostId, {
        navigation: {
          sidebar: {
            renameThread: vi.fn(),
            setThreadPinned: vi.fn(),
            setThreadSettled: vi.fn(),
            returnSnoozedThread: vi.fn(),
            archiveThread: vi.fn(),
            renameProject: vi.fn(),
            setProjectPinned: setRemotePin,
            removeEmptyProject,
          },
          createProject,
          navigate: vi.fn(),
          newChat: vi.fn(),
          createChat: vi.fn(),
          openTerminal: vi.fn(),
          browseFolders: vi.fn(),
          openProject: vi.fn(),
          recover: vi.fn(),
        },
        summary: { state: "open", path: "/", projects: [], threads: [] },
      });
      await page.getByRole("button", { name: /^Spaces, / }).click();
      await page.getByRole("menuitemradio", { name: /^Remote destination/ }).click();
      await expect
        .element(page.getByRole("button", { name: "Spaces, Remote destination" }))
        .toBeVisible();
      await page
        .getByRole("button", { name: "Add project, Remote destination", exact: true })
        .click();
      // The dialog focuses the name field on the next frame, which closes an open picker.
      await expect.element(page.getByRole("textbox", { name: "Project name" })).toHaveFocus();
      await page.getByRole("button", { name: "Project computer: This computer" }).click();
      await page.getByRole("menuitem", { name: /Remote test computer/ }).click();
      await page.getByLabelText("Project folder path").fill(workspaceRoot);
      await page.getByRole("button", { name: "Create project", exact: true }).click();
      await vi.waitFor(() =>
        expect(createProject).toHaveBeenCalledWith(expect.objectContaining({ workspaceRoot })),
      );
      await expect.poll(() => mounted.router.state.location.pathname).toBe("/remote");
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
      expect(mounted.router.state.location.search).toMatchObject({
        environment: hostId,
        path: "/remote-draft",
      });

      await expect
        .element(page.getByRole("button", { name: "Spaces, Remote destination" }))
        .toBeVisible();
      await page.getByRole("button", { name: "Search", exact: true }).click();
      await page.getByPlaceholder("Search chats or run a command").fill("Remote destination");
      await expect
        .element(page.getByRole("option", { name: /Remote created project/ }))
        .toBeVisible();
      await userEvent.keyboard("{Escape}");

      // Closing the fresh remote draft must not hide an explicitly assigned empty project.
      updateWorkspaceSession(hostId, {
        summary: { state: "open", path: "/", projects, threads: [] },
      });
      await expect
        .element(page.getByTestId("workspace-project-list").getByText(projectName, { exact: true }))
        .toBeVisible();
      const projectRow = page.getByRole("button", {
        name: `${projectName}, Remote test computer`,
      });
      const actions = page.getByRole("button", {
        name: `Project actions for ${projectName} on Remote test computer`,
      });
      const remove = page.getByRole("menuitem", { name: "Remove project", exact: true });
      const rename = page.getByRole("menuitem", { name: "Rename project", exact: true });
      const openProjectActions = async () => {
        await projectRow.hover();
        await actions.click();
      };
      await openProjectActions();
      await page.getByRole("menuitem", { name: "Pin project", exact: true }).click();
      const switcher = page.getByRole("button", { name: /^Spaces, / });
      await switcher.click();
      await page.getByRole("menuitemradio", { name: /^All projects/ }).click();
      await openProjectActions();
      await page.getByRole("menuitem", { name: "Unpin project", exact: true }).click();
      expect(setRemotePin).not.toHaveBeenCalled();
      await switcher.click();
      await page.getByRole("menuitemradio", { name: /^Remote destination/ }).click();
      await openProjectActions();
      await expect
        .element(page.getByRole("menuitem", { name: "Pin project", exact: true }))
        .toBeVisible();
      await remove.click();
      await expect.poll(() => confirm.mock.calls.length).toBe(1);
      expect(confirm).toHaveBeenCalledWith(
        expect.stringContaining("folder and files stay on disk"),
      );
      expect(removeEmptyProject).not.toHaveBeenCalled();
      expect(Object.values(useRemoteProjectSpacesStore.getState().spaceByCheckout)).toContain(
        destinationSpaceId,
      );
      await expect.element(remove).not.toBeInTheDocument();

      // Archived chats are reported by the owning frame even though no rows are visible.
      updateWorkspaceSession(hostId, {
        summary: {
          state: "open",
          path: "/",
          projects: [{ ...projects[0]!, hasThreads: true }],
          threads: [],
        },
      });
      await openProjectActions();
      await expect.element(rename).toBeVisible();
      await expect.element(remove).not.toBeInTheDocument();
      await userEvent.keyboard("{Escape}");
      await expect.element(rename).not.toBeInTheDocument();

      updateWorkspaceSession(hostId, {
        summary: { state: "open", path: "/", projects, threads: [] },
      });
      confirm.mockResolvedValue(true);
      await openProjectActions();
      await remove.click();
      await expect.poll(() => removeEmptyProject.mock.calls.length).toBe(1);
      expect(removeEmptyProject).toHaveBeenCalledWith(projectId);
      await expect
        .poll(() => Object.values(useRemoteProjectSpacesStore.getState().spaceByCheckout))
        .not.toContain(destinationSpaceId);
      await expect.element(actions).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(window, "nativeApi", {
        configurable: true,
        value: previousNativeApi,
      });
      await mounted.cleanup();
      removeWorkspaceSession(hostId);
      useSpacesUiStore.getState().setActiveSpaceId(null);
      useRailShellStore.getState().closeSpacesProject();
      useRailShellStore.getState().selectPanelItem("home");
    }
  });

  it("refreshes the full conversation when an approval was already answered", async () => {
    const requestId = ApprovalRequestId.makeUnsafe("approval-refresh-race");
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: MessageId.makeUnsafe("msg-approval-refresh"),
      targetText: "Run the requested command",
    });
    const thread = snapshot.threads[0]!;
    const pendingThread = {
      ...thread,
      activities: [
        {
          id: EventId.makeUnsafe("approval-refresh-request"),
          createdAt: NOW_ISO,
          kind: "approval.requested",
          summary: "Command approval requested",
          tone: "approval" as const,
          turnId: null,
          sequence: 1,
          payload: { requestId, requestKind: "command", detail: "Command: git status" },
        },
      ],
      pendingInteractions: [
        {
          interactionKind: "approval" as const,
          requestId,
          threadId: thread.id,
          turnId: null,
          lifecycleGeneration: null,
          status: "pending" as const,
          decision: null,
          responseCommandId: null,
          responseRequestedAt: null,
          createdAt: NOW_ISO,
          resolvedAt: null,
        },
      ],
    };
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: { ...snapshot, threads: [pendingThread] },
    });
    const previousNativeApi = window.nativeApi;
    const api = readNativeApi()!;
    const subscribeThread = vi.fn(api.orchestration.subscribeThread);
    const dispatchCommand = vi.fn(async () => {
      // Only the server fixture learns the winner. The client must fetch and
      // apply this snapshot through its real subscription/EventRouter path.
      fixture.snapshot = {
        ...fixture.snapshot,
        snapshotSequence: fixture.snapshot.snapshotSequence + 1,
        threads: [
          {
            ...pendingThread,
            pendingInteractions: pendingThread.pendingInteractions.map((interaction) => ({
              ...interaction,
              status: "confirmed" as const,
              decision: "accept" as const,
              resolvedAt: NOW_ISO,
            })),
          },
        ],
      };
      throw new Error(`Approval request ${requestId} was already answered.`);
    });
    Object.defineProperty(window, "nativeApi", {
      configurable: true,
      value: { ...api, orchestration: { ...api.orchestration, dispatchCommand, subscribeThread } },
    });
    try {
      setThreadDetailResumeCursor(THREAD_ID, snapshot.snapshotSequence);
      await page.getByRole("button", { name: /Approve once/u }).click();
      await vi.waitFor(() => expect(subscribeThread).toHaveBeenCalledWith({ threadId: THREAD_ID }));
      await expect
        .element(page.getByRole("button", { name: /Approve once/u }))
        .not.toBeInTheDocument();
      expect(dispatchCommand).toHaveBeenCalledTimes(1);
      await expect.element(page.getByText(/was already answered/u)).not.toBeInTheDocument();
    } finally {
      if (previousNativeApi) {
        Object.defineProperty(window, "nativeApi", {
          configurable: true,
          value: previousNativeApi,
        });
      } else {
        Reflect.deleteProperty(window, "nativeApi");
      }
      await mounted.cleanup();
    }
  });

  it.each(["manual", "auto-advance", "custom"] as const)(
    "preserves three answers (%s) on transient failure and restores expired questions without sending a message",
    async (navigation) => {
      const requestId = ApprovalRequestId.makeUnsafe("question-recovery");
      const generation = "question-generation";
      const requestKey = pendingRequestInstanceKey(requestId, generation);
      const questions = [1, 2, 3].map((id) => ({
        id: String(id),
        header: `Question ${id}`,
        question: `Choose option ${id}?`,
        ...(navigation !== "auto-advance" ? { multiSelect: true } : {}),
        options: [{ label: `Choice ${id}`, description: "Selected answer" }],
      }));
      const snapshot = createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("msg-question-recovery"),
        targetText: "Discuss the design",
      });
      const thread = snapshot.threads[0]!;
      const request = { requestId, lifecycleGeneration: generation, createdAt: NOW_ISO, questions };
      const pendingThread = {
        ...thread,
        activities: [
          {
            id: EventId.makeUnsafe("question-request"),
            createdAt: NOW_ISO,
            kind: "user-input.requested",
            summary: "Questions",
            tone: "info" as const,
            turnId: null,
            sequence: 900,
            payload: { requestId, lifecycleGeneration: generation, questions },
          },
        ],
        pendingInteractions: [
          {
            interactionKind: "userInput" as const,
            requestId,
            threadId: thread.id,
            turnId: null,
            lifecycleGeneration: generation,
            status: "pending" as const,
            decision: null,
            responseCommandId: null,
            responseRequestedAt: null,
            createdAt: NOW_ISO,
            resolvedAt: null,
          },
        ],
      };
      useComposerDraftStore.getState().setPrompt(THREAD_ID, "Keep this existing draft.");
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: { ...snapshot, threads: [pendingThread] },
      });
      const previousNativeApi = window.nativeApi;
      const api = readNativeApi()!;
      let expire = false;
      const dispatchCommand = vi.fn(async () => {
        if (!expire) throw new Error("Temporary connection failure");
        fixture.snapshot = {
          ...fixture.snapshot,
          snapshotSequence: fixture.snapshot.snapshotSequence + 1,
          threads: [
            {
              ...pendingThread,
              pendingInteractions: pendingThread.pendingInteractions.map((row) => ({
                ...row,
                status: "confirmed" as const,
                resolvedAt: NOW_ISO,
              })),
              activities: [
                ...pendingThread.activities,
                {
                  id: EventId.makeUnsafe("question-expired"),
                  createdAt: NOW_ISO,
                  kind: "provider.user-input.respond.failed",
                  summary: "Expired",
                  tone: "error" as const,
                  turnId: null,
                  sequence: 2,
                  payload: {
                    requestId,
                    lifecycleGeneration: generation,
                    detail: buildStalePendingRequestFailureDetail("user-input", requestId),
                  },
                },
              ],
            },
          ],
        };
      });
      Object.defineProperty(window, "nativeApi", {
        configurable: true,
        value: { ...api, orchestration: { ...api.orchestration, dispatchCommand } },
      });
      try {
        const autoAdvance = navigation === "auto-advance";
        for (const id of autoAdvance ? [1, 2] : [1, 2, 3]) {
          await page.getByRole("button", { name: new RegExp(`Choice ${id}`) }).click();
          // Single-choice answers advance themselves; another Next click races the timer.
          if (id < 3 && !autoAdvance)
            await page.getByRole("button", { name: "Next question", exact: true }).first().click();
        }
        if (navigation === "custom") {
          await userEvent.click(await waitForComposerEditor());
          await userEvent.keyboard("Custom answer");
        }
        const submit = page.getByRole("button", { name: "Submit answers", exact: true });
        if (autoAdvance) {
          // The last choice also submits on its own 200ms later. Pick it in the same task as
          // the Submit clicks so they always land while that submit is pending; awaiting a
          // Playwright step in between can outlast the delay on a loaded CI machine.
          const lastChoice = page.getByRole("button", { name: /Choice 3/ });
          await expect.element(lastChoice).toBeVisible();
          flushSync(() => (lastChoice.element() as HTMLButtonElement).click());
          expect((submit.element() as HTMLButtonElement).disabled).toBe(false);
        } else {
          await expect.element(submit).toBeEnabled();
        }
        const button = submit.element() as HTMLButtonElement;
        button.click();
        button.click();
        await vi.waitFor(() => expect(dispatchCommand).toHaveBeenCalledTimes(1));
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(dispatchCommand).toHaveBeenCalledTimes(1);
        await expect.element(submit).toBeEnabled();
        expect(
          useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.pendingUserInputDrafts?.[
            requestKey
          ],
        ).toEqual({
          request,
          answers: Object.fromEntries(
            [1, 2, 3].map((id) => [
              String(id),
              navigation === "custom" && id === 3
                ? { customAnswer: "Custom answer" }
                : { customAnswer: "", selectedOptionLabels: [`Choice ${id}`] },
            ]),
          ),
        });
        expire = true;
        await submit.click();
        await expect.element(page.getByRole("button", { name: "Restore answers" })).toBeVisible();
        await expect.element(submit).not.toBeInTheDocument();
        await page.getByRole("button", { name: "Restore answers" }).click();
        expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(
          `Keep this existing draft.\n\nChoose option 1?\nChoice 1\n\nChoose option 2?\nChoice 2\n\nChoose option 3?\n${navigation === "custom" ? "Custom answer" : "Choice 3"}`,
        );
        expect(dispatchCommand).toHaveBeenCalledTimes(2);
      } finally {
        if (previousNativeApi)
          Object.defineProperty(window, "nativeApi", {
            configurable: true,
            value: previousNativeApi,
          });
        else Reflect.deleteProperty(window, "nativeApi");
        await mounted.cleanup();
      }
    },
  );

  it("keeps near-cap composer work bounded while live activities arrive", async () => {
    onTestFinished(skipReactDevOwnerStacks());
    const cases = [
      { name: "short", messageCount: 10, activityCount: 20 },
      { name: "near-cap", messageCount: 81, activityCount: 1_609 },
    ] as const;
    const measure = async (benchmarkCase: (typeof cases)[number]) => {
      const commits: number[] = [];
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: createIssue550Snapshot(benchmarkCase),
        onRender: (_id, phase, actualDuration) => {
          if (phase === "update") commits.push(actualDuration);
        },
      });
      try {
        const editor = await waitForComposerEditor();
        await userEvent.click(editor);
        commits.length = 0;

        const inputToPaintMs: number[] = [];
        for (let index = 0; index < 12; index += 1) {
          const startedAt = performance.now();
          useStore.getState().applyOrchestrationEventsHotPath([
            makeDomainEvent(
              "thread.activity-appended",
              {
                threadId: THREAD_ID,
                activity: {
                  id: EventId.makeUnsafe(`activity-issue-550-live-${index}`),
                  createdAt: isoAt(
                    benchmarkCase.messageCount * 2 + benchmarkCase.activityCount + index,
                  ),
                  kind: "tool.completed",
                  summary: `live tool ${index}`,
                  tone: "tool",
                  turnId: null,
                  payload: {
                    itemType: "dynamic_tool_call",
                    toolName: `live-tool-${index}`,
                  },
                },
              },
              { sequence: benchmarkCase.activityCount + index + 1 },
            ),
          ]);
          await userEvent.keyboard("x");
          await nextFrame();
          inputToPaintMs.push(performance.now() - startedAt);
        }

        expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(
          "x".repeat(12),
        );
        expect(useStore.getState().activityIdsByThreadId?.[THREAD_ID]).toHaveLength(
          benchmarkCase.activityCount + 12,
        );
        return {
          name: benchmarkCase.name,
          inputP95Ms: percentile(inputToPaintMs, 0.95),
          reactCommitTotalMs: commits.reduce((total, duration) => total + duration, 0),
        };
      } finally {
        await mounted.cleanup();
        useComposerDraftStore.setState({ draftsByThreadId: {} });
      }
    };

    // Run the full measured path once per case first: a mount alone leaves the
    // live-activity path cold, and the first near-cap sample was the slowest.
    for (const benchmarkCase of cases) await measure(benchmarkCase);

    // Pair each short run with a near-cap run. One noisy profiler sample on a
    // shared CI worker must not decide whether the limit is met.
    const reports: Array<Awaited<ReturnType<typeof measure>> & { sample: number }> = [];
    const ratios: number[] = [];
    for (let sample = 0; sample < 3; sample += 1) {
      const short = { sample, ...(await measure(cases[0])) };
      const nearCap = { sample, ...(await measure(cases[1])) };
      reports.push(short, nearCap);
      ratios.push(nearCap.reactCommitTotalMs / short.reactCommitTotalMs);
    }

    const medianRatio = ratios.toSorted((left, right) => left - right)[1]!;
    // Preserve the existing Issue #550 regression limit after the performance changes.
    expect(
      medianRatio,
      `Issue #550 benchmark: ${JSON.stringify({ reports, ratios })}`,
    ).toBeLessThan(2.5);
  });

  it.each(["confirmed", "stale"])("cancels a multi-question (%s)", async (settlement) => {
    const requestId = ApprovalRequestId.makeUnsafe("question-cancel");
    const lifecycleGeneration = "cancel-generation";
    const questions = [1, 2].map((id) => ({
      id: String(id),
      header: `Question ${id}`,
      question: `Choose option ${id}?`,
      options: [{ label: `Choice ${id}`, description: "Selected answer" }],
    }));
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: MessageId.makeUnsafe("msg-question-cancel"),
      targetText: "Ask for a decision",
    });
    const thread = snapshot.threads[0]!;
    const pendingThread = {
      ...thread,
      activities: [
        {
          id: EventId.makeUnsafe("question-cancel-request"),
          createdAt: NOW_ISO,
          kind: "user-input.requested",
          summary: "Questions",
          tone: "info" as const,
          turnId: null,
          sequence: 900,
          payload: { requestId, lifecycleGeneration, questions },
        },
      ],
      pendingInteractions: [
        {
          interactionKind: "userInput" as const,
          requestId,
          threadId: thread.id,
          turnId: null,
          lifecycleGeneration,
          status: "pending" as const,
          decision: null,
          responseCommandId: null,
          responseRequestedAt: null,
          createdAt: NOW_ISO,
          resolvedAt: null,
        },
      ],
    };
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: { ...snapshot, threads: [pendingThread] },
    });
    const previousNativeApi = window.nativeApi;
    const api = readNativeApi()!;
    const subscribeThread = vi.fn(api.orchestration.subscribeThread);
    const dispatchCommand = vi.fn(
      async (command: Parameters<typeof api.orchestration.dispatchCommand>[0]) => {
        if (command.type !== "thread.user-input.respond") {
          throw new Error("Unexpected command in the cancellation fixture.");
        }
        // Both a provider-confirmed cancellation and an invalidated callback
        // settle durably. Acceptance alone is not settlement.
        fixture.snapshot = {
          ...fixture.snapshot,
          snapshotSequence: fixture.snapshot.snapshotSequence + 1,
          threads: [
            {
              ...pendingThread,
              ...(settlement === "stale"
                ? {
                    activities: [
                      ...pendingThread.activities,
                      {
                        id: EventId.makeUnsafe("question-cancel-expired"),
                        createdAt: NOW_ISO,
                        kind: "provider.user-input.respond.failed",
                        summary: "Questions expired",
                        tone: "error" as const,
                        turnId: null,
                        sequence: 2,
                        payload: {
                          requestId,
                          lifecycleGeneration,
                          responseCommandId: command.commandId,
                          settlementStatus: "uncertain",
                          detail: buildStalePendingRequestFailureDetail("user-input", requestId),
                        },
                      },
                    ],
                  }
                : {}),
              pendingInteractions: pendingThread.pendingInteractions.map((interaction) =>
                Object.assign({}, interaction, {
                  status: "confirmed" as const,
                  responseCommandId: command.commandId,
                  responseRequestedAt: command.createdAt,
                  resolvedAt: NOW_ISO,
                }),
              ),
            },
          ],
        };
        return { sequence: fixture.snapshot.snapshotSequence };
      },
    );
    Object.defineProperty(window, "nativeApi", {
      configurable: true,
      value: {
        ...api,
        orchestration: { ...api.orchestration, dispatchCommand, subscribeThread },
      },
    });
    try {
      setThreadDetailResumeCursor(THREAD_ID, snapshot.snapshotSequence);
      await expect.element(page.getByText("Choose option 1?")).toBeVisible();
      await page.getByRole("button", { name: /Choice 1/ }).click();
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await vi.waitFor(() => expect(dispatchCommand).toHaveBeenCalledTimes(1));
      expect(dispatchCommand).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "thread.user-input.respond",
          threadId: THREAD_ID,
          requestId,
          lifecycleGeneration,
          answers: {},
        }),
      );
      await vi.waitFor(() => expect(subscribeThread).toHaveBeenCalledWith({ threadId: THREAD_ID }));
      await new Promise((resolve) => setTimeout(resolve, 250));
      await expect.element(page.getByText("Choose option 1?")).not.toBeInTheDocument();
      await expect.element(page.getByText("Choose option 2?")).not.toBeInTheDocument();
      // A later snapshot can omit the failure and all terminal rows. The old
      // request activity must not bring the question card back.
      fixture.snapshot = {
        ...fixture.snapshot,
        snapshotSequence: fixture.snapshot.snapshotSequence + 1,
        threads: [{ ...pendingThread, pendingInteractions: [] }],
      };
      await api.orchestration.subscribeThread({ threadId: THREAD_ID });
      await expect.element(page.getByText("Choose option 1?")).not.toBeInTheDocument();
      expect(await waitForComposerEditor()).toBeDefined();
    } finally {
      if (previousNativeApi)
        Object.defineProperty(window, "nativeApi", {
          configurable: true,
          value: previousNativeApi,
        });
      else Reflect.deleteProperty(window, "nativeApi");
      await mounted.cleanup();
    }
  });

  it("hides and reopens a pending question without answering it", async () => {
    const requestId = ApprovalRequestId.makeUnsafe("question-hide");
    const lifecycleGeneration = "hide-generation";
    const requestKey = pendingRequestInstanceKey(requestId, lifecycleGeneration);
    const question = {
      id: "question",
      header: "Question 1",
      // Provider-authored RTL text: the card and the hidden capsule must both resolve
      // direction from the content, not from the app's LTR shell.
      question: "في أي اتجاه يجب أن تسير الهجرة؟",
      multiSelect: true,
      options: [
        { label: "Choice 1", description: "Forward" },
        { label: "Choice 2", description: "Backward" },
      ],
    };
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: MessageId.makeUnsafe("msg-question-hide"),
      targetText: "Plan the migration",
    });
    const thread = snapshot.threads[0]!;
    const pendingThread = {
      ...thread,
      activities: [
        {
          id: EventId.makeUnsafe("question-hide-request"),
          createdAt: NOW_ISO,
          kind: "user-input.requested",
          summary: "Questions",
          tone: "info" as const,
          turnId: null,
          sequence: 900,
          payload: { requestId, lifecycleGeneration, questions: [question] },
        },
      ],
      pendingInteractions: [
        {
          interactionKind: "userInput" as const,
          requestId,
          threadId: thread.id,
          turnId: null,
          lifecycleGeneration,
          status: "pending" as const,
          decision: null,
          responseCommandId: null,
          responseRequestedAt: null,
          createdAt: NOW_ISO,
          resolvedAt: null,
        },
      ],
    };
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: { ...snapshot, threads: [pendingThread] },
    });
    const previousNativeApi = window.nativeApi;
    const api = readNativeApi()!;
    const dispatchCommand = vi.fn(async () => ({
      sequence: fixture.snapshot.snapshotSequence,
    }));
    Object.defineProperty(window, "nativeApi", {
      configurable: true,
      value: { ...api, orchestration: { ...api.orchestration, dispatchCommand } },
    });
    try {
      setThreadDetailResumeCursor(THREAD_ID, snapshot.snapshotSequence);
      await expect.element(page.getByText(question.question)).toBeVisible();
      expect(getComputedStyle(page.getByText(question.question).element()).direction).toBe("rtl");
      await page.getByRole("button", { name: /Choice 1/ }).click();
      const draftAnswers = () =>
        useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.pendingUserInputDrafts?.[
          requestKey
        ]?.answers;
      await vi.waitFor(() =>
        expect(draftAnswers()).toEqual({
          question: { customAnswer: "", selectedOptionLabels: ["Choice 1"] },
        }),
      );

      await page.getByRole("button", { name: "Hide question" }).click();
      // The card leaves the composer overlay, but the request stays pending and the
      // picked answer stays in the composer draft.
      await expect
        .element(page.getByRole("button", { name: "Hide question" }))
        .not.toBeInTheDocument();
      await expect.element(page.getByRole("button", { name: /Choice 1/ })).not.toBeInTheDocument();
      await expect.element(page.getByRole("button", { name: "Show question" })).toBeVisible();
      // The capsule keeps the app's LTR chrome while its label follows the Arabic
      // question, so the truncation ellipsis lands on the label's logical end.
      const capsule = page.getByTestId("composer-pending-question-capsule").element();
      expect(getComputedStyle(capsule).direction).toBe("ltr");
      expect(getComputedStyle(capsule.querySelector('span[dir="auto"]')!).direction).toBe("rtl");
      expect(capsule.textContent).toContain(question.question);
      expect(dispatchCommand).not.toHaveBeenCalled();
      expect(draftAnswers()).toEqual({
        question: { customAnswer: "", selectedOptionLabels: ["Choice 1"] },
      });

      await page.getByRole("button", { name: "Show question" }).click();
      await expect.element(page.getByText(question.question)).toBeVisible();
      await expect
        .element(page.getByRole("button", { name: /Choice 1/ }))
        .toHaveAttribute("aria-pressed", "true");
      expect(draftAnswers()).toEqual({
        question: { customAnswer: "", selectedOptionLabels: ["Choice 1"] },
      });

      // A typed custom answer replaces the option selection in the same draft, and it
      // must also survive another hide and reopen.
      const editor = await waitForComposerEditor();
      await userEvent.click(editor);
      await userEvent.keyboard("Custom answer");
      await vi.waitFor(() =>
        expect(draftAnswers()).toEqual({ question: { customAnswer: "Custom answer" } }),
      );
      await page.getByRole("button", { name: "Hide question" }).click();
      await expect.element(page.getByRole("button", { name: "Show question" })).toBeVisible();
      expect(editor.textContent).toContain("Custom answer");
      expect(draftAnswers()).toEqual({ question: { customAnswer: "Custom answer" } });
      await page.getByRole("button", { name: "Show question" }).click();
      await expect.element(page.getByText(question.question)).toBeVisible();
      expect(editor.textContent).toContain("Custom answer");
      expect(dispatchCommand).not.toHaveBeenCalled();
    } finally {
      if (previousNativeApi)
        Object.defineProperty(window, "nativeApi", {
          configurable: true,
          value: previousNativeApi,
        });
      else Reflect.deleteProperty(window, "nativeApi");
      await mounted.cleanup();
    }
  });

  describe("provider handoff destination", () => {
    const withClaudeReady = (nextFixture: TestFixture) => {
      const providers: ServerConfig["providers"] = [
        ...nextFixture.serverConfig.providers,
        {
          provider: "claudeAgent",
          instanceId: "claudeAgent",
          driver: "claudeAgent",
          status: "ready",
          available: true,
          authStatus: "authenticated",
          checkedAt: NOW_ISO,
        },
      ];
      nextFixture.serverConfig = { ...nextFixture.serverConfig, providers };
      nextFixture.providerStatusesSnapshot = providers;
    };

    async function mountWithCapturedCommands(
      snapshot: OrchestrationReadModel = createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("msg-handoff-destination"),
        targetText: "Fix the flaky reconnect test",
      }),
      // Models the server's reaction to a dispatched command.
      respond?: (
        command: Parameters<
          NonNullable<typeof window.nativeApi>["orchestration"]["dispatchCommand"]
        >[0],
      ) => void,
      respondDelayMs = 50,
      // When set, holds the server reaction until the returned promise settles instead of
      // waiting respondDelayMs, so a test can release it at a known point.
      respondAfter?: (
        command: Parameters<
          NonNullable<typeof window.nativeApi>["orchestration"]["dispatchCommand"]
        >[0],
      ) => Promise<void>,
    ) {
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot,
        configureFixture: withClaudeReady,
      });
      const previousNativeApi = window.nativeApi;
      const api = readNativeApi()!;
      const commands: Array<Parameters<typeof api.orchestration.dispatchCommand>[0]> = [];
      const dispatchCommand = vi.fn(
        async (command: Parameters<typeof api.orchestration.dispatchCommand>[0]) => {
          commands.push(command);
          if (respond) {
            if (respondAfter) void respondAfter(command).then(() => respond(command));
            else setTimeout(() => respond(command), respondDelayMs);
          }
          return { sequence: fixture.snapshot.snapshotSequence };
        },
      );
      Object.defineProperty(window, "nativeApi", {
        configurable: true,
        value: { ...api, orchestration: { ...api.orchestration, dispatchCommand } },
      });
      await waitForServerConfigToApply();
      return {
        commands,
        setViewport: mounted.setViewport,
        cleanup: async () => {
          if (previousNativeApi)
            Object.defineProperty(window, "nativeApi", {
              configurable: true,
              value: previousNativeApi,
            });
          else Reflect.deleteProperty(window, "nativeApi");
          await mounted.cleanup();
        },
      };
    }

    it.each([
      {
        provider: "claudeAgent" as const,
        model: "claude-opus-4-6",
        sessionStatus: "ready" as const,
      },
      {
        provider: "codex" as const,
        model: "gpt-5.3-codex",
        sessionStatus: "ready" as const,
      },
      {
        provider: "claudeAgent" as const,
        model: "claude-opus-4-6",
        sessionStatus: "running" as const,
      },
      {
        provider: "codex" as const,
        model: "gpt-5.3-codex",
        sessionStatus: "running" as const,
      },
    ])(
      "shows a dismissible pre-send tip above the composer when leaving Claude for $provider ($sessionStatus)",
      async ({ provider, model, sessionStatus }) => {
        const snapshot = createSnapshotForTargetUser({
          targetMessageId: MessageId.makeUnsafe("msg-claude-model-switch"),
          targetText: "Continue the task",
          sessionStatus,
        });
        const thread = snapshot.threads[0]!;
        const claudeSnapshot: OrchestrationReadModel = {
          ...snapshot,
          threads: [
            {
              ...thread,
              modelSelection: { provider: "claudeAgent", model: "claude-sonnet-4-6" },
              session: { ...thread.session!, providerName: "claudeAgent" },
            },
          ],
        };
        const mounted = await mountWithCapturedCommands(
          claudeSnapshot,
          respondToHandoff("completed"),
        );
        try {
          await waitForServerConfigToApply();
          const note = page.getByTestId("composer-claude-model-switch-note");
          const send = page.getByRole("button", { name: "Send message", exact: true });
          await expect.element(note).not.toBeInTheDocument();
          const surface = document.querySelector<HTMLElement>(".chat-composer-surface")!;
          useComposerDraftStore.getState().setModelSelection(THREAD_ID, { provider, model });
          await vi.waitFor(() => expect(note.query()).not.toBeNull(), { timeout: 3_000 });
          await expect.element(note).toBeVisible();
          expect(surface.contains(note.element())).toBe(false);
          await expect
            .element(note)
            .toHaveTextContent(provider === "claudeAgent" ? "Next reply" : "new provider");
          expect(document.querySelector('[role="alertdialog"]')).toBeNull();
          expect(document.querySelector('[data-slot="menu-popup"]')).toBeNull();
          useComposerDraftStore.getState().setPrompt(THREAD_ID, "Continue the task");
          if (sessionStatus === "ready") {
            await expect.element(send).toBeEnabled();
          } else {
            await expect
              .element(page.getByRole("button", { name: "Stop generation", exact: true }))
              .toBeVisible();
          }
          await mounted.setViewport({ name: "narrow", width: 480, height: 640 });
          await expect.element(note).toBeVisible();
          expect(surface.contains(note.element())).toBe(false);
          await note.getByRole("button", { name: "Dismiss tip" }).click();
          await expect.element(note).not.toBeInTheDocument();

          useComposerDraftStore.getState().setModelSelection(THREAD_ID, {
            provider: "claudeAgent",
            model: "claude-sonnet-4-6",
            options: { effort: "high" },
          });
          await expect.element(note).not.toBeInTheDocument();
          useComposerDraftStore.getState().setModelSelection(THREAD_ID, { provider, model });
          await expect.element(note).toBeVisible();
          if (sessionStatus === "ready") {
            // Use the actionable control after resizing and changing the model again.
            await send.click();
          } else {
            document
              .querySelector<HTMLFormElement>('form[data-chat-composer-form="true"]')!
              .requestSubmit();
          }
          const handoffBlocked = sessionStatus === "running" && provider !== "claudeAgent";
          if (handoffBlocked) {
            await vi.waitFor(() =>
              expect(document.body.textContent).toContain("Cannot switch to Codex yet"),
            );
            expect(mounted.commands).toHaveLength(0);
            expect(
              useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns,
            ).toHaveLength(0);
            await expect.element(note).toBeVisible();
          } else if (sessionStatus === "running") {
            await vi.waitFor(() => {
              expect(
                useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns[0],
              ).toMatchObject({ kind: "chat", modelSelection: { provider, model } });
              expect(document.querySelector('[data-testid="queued-follow-up-row"]')).not.toBeNull();
            });
            expect(fixture.snapshot.threads[0]?.modelSelection.provider).toBe("claudeAgent");
            expect(fixture.snapshot.threads[0]?.session?.status).toBe("running");
          } else {
            await vi.waitFor(() =>
              expect(mounted.commands.some((command) => command.type === "thread.turn.start")).toBe(
                true,
              ),
            );
          }
          if (!handoffBlocked) {
            await expect.element(note).not.toBeInTheDocument();
          }
        } finally {
          await mounted.cleanup();
        }
      },
    );

    it("continues in the same thread by rebinding its provider", async () => {
      const mounted = await mountWithCapturedCommands(undefined, respondToHandoff("completed"));
      try {
        await openHandoffMenu();
        const sameThreadItem = document.querySelector<HTMLElement>(
          '[data-handoff-destination="this-thread"]',
        );
        expect(sameThreadItem?.textContent).toContain("Claude");
        sameThreadItem!.click();
        await vi.waitFor(() => expect(mounted.commands).toHaveLength(1));
        expect(mounted.commands[0]).toMatchObject({
          type: "thread.meta.update",
          threadId: THREAD_ID,
          providerHandoff: true,
          modelSelection: { provider: "claudeAgent" },
        });
        // The handoff waits for its durable outcome, not just command admission.
        // Settle it before unmounting so its timeout cannot toast over a later test.
        await vi.waitFor(() =>
          expect(fixture.snapshot.threads[0]?.modelSelection.provider).toBe("claudeAgent"),
        );
        // Same thread: no new thread, and the route stays put.
        expect(mounted.commands.some((command) => command.type === "thread.handoff.create")).toBe(
          false,
        );
      } finally {
        await mounted.cleanup();
      }
    });

    it("still hands off to a new thread with the imported transcript", async () => {
      const mounted = await mountWithCapturedCommands();
      try {
        await openHandoffMenu();
        document.querySelector<HTMLElement>('[data-handoff-destination="new-thread"]')!.click();
        await vi.waitFor(() =>
          expect(mounted.commands.some((command) => command.type === "thread.handoff.create")).toBe(
            true,
          ),
        );
        const create = mounted.commands.find((command) => command.type === "thread.handoff.create");
        expect(create).toMatchObject({
          sourceThreadId: THREAD_ID,
          projectId: PROJECT_ID,
          modelSelection: { provider: "claudeAgent" },
        });
        expect(create && "threadId" in create ? create.threadId : null).not.toBe(THREAD_ID);
        expect(
          create && "importedMessages" in create
            ? create.importedMessages.some((message) =>
                message.text.includes("Fix the flaky reconnect test"),
              )
            : false,
        ).toBe(true);
        expect(mounted.commands.some((command) => command.type === "thread.meta.update")).toBe(
          false,
        );
      } finally {
        await mounted.cleanup();
      }
    });

    // Server reaction to a same-thread handoff: the outcome row keyed by the
    // command, plus (on success) the thread rebound to the target provider.
    // "blocked": the source's background tasks refused it unless the user
    // chose to stop them.
    const respondToHandoff =
      (requestedOutcome: "completed" | "failed" | "blocked") =>
      (
        command: Parameters<
          NonNullable<typeof window.nativeApi>["orchestration"]["dispatchCommand"]
        >[0],
      ) => {
        if (command.type !== "thread.meta.update" || command.providerHandoff !== true) return;
        const blocked =
          requestedOutcome === "blocked" && command.providerHandoffStopsBackgroundTasks !== true;
        const outcome =
          requestedOutcome === "blocked" ? (blocked ? "failed" : "completed") : requestedOutcome;
        const { commandId, modelSelection } = command;
        const targetProvider = modelSelection?.provider ?? "claudeAgent";
        const targetModel = modelSelection?.model ?? "claude-sonnet-4-6";
        fixture.snapshot = {
          ...fixture.snapshot,
          snapshotSequence: fixture.snapshot.snapshotSequence + 1,
          threads: fixture.snapshot.threads.map((thread) =>
            thread.id !== THREAD_ID
              ? thread
              : {
                  ...thread,
                  ...(outcome === "completed"
                    ? {
                        modelSelection: {
                          provider: targetProvider,
                          model: targetModel,
                        },
                        session: {
                          threadId: THREAD_ID,
                          status: "ready" as const,
                          providerName: targetProvider,
                          providerInstanceId: targetProvider,
                          runtimeMode: "full-access" as const,
                          activeTurnId: null,
                          lastError: null,
                          updatedAt: NOW_ISO,
                        },
                      }
                    : {}),
                  activities: [
                    ...thread.activities,
                    {
                      id: EventId.makeUnsafe(
                        outcome === "completed"
                          ? `provider-handoff:${commandId}`
                          : `provider-handoff-failed:${commandId}`,
                      ),
                      createdAt: new Date().toISOString(),
                      kind:
                        outcome === "completed" ? "provider.handoff" : "provider.handoff.failed",
                      summary: outcome === "completed" ? "Handed off" : "Handoff failed",
                      tone: outcome === "completed" ? ("info" as const) : ("error" as const),
                      turnId: null,
                      sequence: 950,
                      payload: {
                        sourceProvider: thread.modelSelection.provider,
                        sourceModel: thread.modelSelection.model,
                        targetProvider,
                        targetModel,
                        ...(blocked
                          ? {
                              detail: "Codex still has background tasks running in this thread.",
                              reason: "background-tasks",
                            }
                          : outcome === "failed"
                            ? { detail: "Claude CLI is not signed in." }
                            : {}),
                      },
                    },
                  ],
                },
          ),
        };
        useStore.getState().syncServerReadModel(fixture.snapshot);
      };

    async function pickClaudeAndSend(text: string) {
      useComposerDraftStore.getState().setModelSelectionAndSticky(THREAD_ID, {
        provider: "claudeAgent",
        model: "claude-sonnet-4-6",
      });
      useComposerDraftStore.getState().setPrompt(THREAD_ID, text);
      const composerEditor = await waitForComposerEditor();
      await vi.waitFor(() => expect(composerEditor.textContent ?? "").toContain(text), {
        timeout: 8_000,
        interval: 16,
      });
      const sendButton = await waitForSendButton();
      await vi.waitFor(() => expect(sendButton.disabled).toBe(false), {
        timeout: 8_000,
        interval: 16,
      });
      sendButton.click();
      return composerEditor;
    }

    it("hands the thread off before sending when the composer picks another provider", async () => {
      // The target takes a while to start; the message must show meanwhile.
      const mounted = await mountWithCapturedCommands(
        undefined,
        respondToHandoff("completed"),
        1_500,
      );
      try {
        await pickClaudeAndSend("Review the reconnect fix");
        await vi.waitFor(
          () =>
            expect(
              [...document.querySelectorAll('[data-message-role="user"]')].some((row) =>
                (row.textContent ?? "").includes("Review the reconnect fix"),
              ),
            ).toBe(true),
          { timeout: 1_000, interval: 16 },
        );
        expect(mounted.commands.some((command) => command.type === "thread.turn.start")).toBe(
          false,
        );
        await vi.waitFor(
          () =>
            expect(mounted.commands.some((command) => command.type === "thread.turn.start")).toBe(
              true,
            ),
          { timeout: 8_000, interval: 16 },
        );
        const handoffIndex = mounted.commands.findIndex(
          (command) => command.type === "thread.meta.update" && "providerHandoff" in command,
        );
        const turnStartIndex = mounted.commands.findIndex(
          (command) => command.type === "thread.turn.start",
        );
        expect(mounted.commands[handoffIndex]).toMatchObject({
          threadId: THREAD_ID,
          providerHandoff: true,
          modelSelection: { provider: "claudeAgent", model: "claude-sonnet-4-6" },
        });
        // An ordinary metadata update would change the durable provider at once, making the
        // real decider refuse the later explicit handoff as a same-provider switch.
        expect(
          mounted.commands.find(
            (command) =>
              command.type === "thread.meta.update" &&
              command.modelSelection?.provider === "claudeAgent",
          ),
        ).toMatchObject({ providerHandoff: true });
        const handoffActivity = fixture.snapshot.threads
          .find((thread) => thread.id === THREAD_ID)!
          .activities.find((activity) => activity.kind === "provider.handoff")!;
        const sentTurn = mounted.commands[turnStartIndex]!;
        expect(sentTurn.type).toBe("thread.turn.start");
        if (sentTurn.type !== "thread.turn.start") throw new Error("Expected turn start");
        expect(Date.parse(sentTurn.createdAt)).toBeGreaterThan(
          Date.parse(handoffActivity.createdAt),
        );
        await vi.waitFor(() => {
          const divider = document.querySelector('[data-provider-handoff-divider="true"]')!;
          const userMessage = [...document.querySelectorAll('[data-message-role="user"]')].find(
            (row) => (row.textContent ?? "").includes("Review the reconnect fix"),
          )!;
          expect(
            divider.compareDocumentPosition(userMessage) & Node.DOCUMENT_POSITION_FOLLOWING,
          ).toBeTruthy();
        });
        // The message only goes out once the target is up, and to the target.
        expect(turnStartIndex).toBeGreaterThan(handoffIndex);
        expect(mounted.commands[turnStartIndex]).toMatchObject({
          threadId: THREAD_ID,
          modelSelection: { provider: "claudeAgent" },
        });
        expect(mounted.commands.some((command) => command.type === "thread.handoff.create")).toBe(
          false,
        );
      } finally {
        await mounted.cleanup();
      }
    });

    async function checkContinueHandoff(handoffDisabled: boolean) {
      // A Codex turn that hit a provider error, continued on Claude from its
      // banner ("Change model", then "Continue task").
      const base = createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("handoff-continue-user"),
        targetText: "Review the requested pull requests",
      });
      const turnId = TurnId.makeUnsafe("handoff-continue-failed-turn");
      const cause = "Selected model is at capacity. Please try a different model.";
      let snapshot: OrchestrationReadModel = {
        ...base,
        threads: [
          {
            ...base.threads[0]!,
            messages: [
              createUserMessage({
                id: MessageId.makeUnsafe("handoff-continue-user"),
                text: "Review the requested pull requests",
                offsetSeconds: 0,
              }),
              {
                ...createAssistantMessage({
                  id: MessageId.makeUnsafe("handoff-continue-progress"),
                  text: "I am checking the pull requests and their conflicts.",
                  offsetSeconds: 3,
                }),
                turnId,
              },
            ],
            latestTurn: {
              turnId,
              state: "error",
              requestedAt: NOW_ISO,
              startedAt: NOW_ISO,
              completedAt: isoAt(10),
              assistantMessageId: null,
            },
            activities: [
              {
                id: EventId.makeUnsafe("handoff-continue-error"),
                turnId,
                createdAt: isoAt(10),
                sequence: 1,
                kind: "runtime.error",
                tone: "error",
                summary: "Provider runtime error",
                payload: { message: cause, class: "provider_error" },
              },
              {
                id: EventId.makeUnsafe("handoff-continue-failed"),
                turnId,
                createdAt: isoAt(10),
                sequence: 2,
                kind: "turn.completed",
                tone: "error",
                summary: "Turn failed",
                payload: { state: "failed", errorMessage: cause },
              },
            ],
          },
        ],
      };
      if (handoffDisabled) {
        snapshot = {
          ...snapshot,
          threads: snapshot.threads.map((thread) => ({
            ...thread,
            handoff: {
              sourceThreadId: ThreadId.makeUnsafe("handoff-original-thread"),
              sourceProvider: "claudeAgent",
              importedAt: NOW_ISO,
              bootstrapStatus: "completed",
            },
            messages: thread.messages.map((message) => ({
              ...message,
              source: "handoff-import",
            })),
          })),
        };
      }
      const mounted = await mountWithCapturedCommands(snapshot, respondToHandoff("completed"));
      try {
        await expect.element(page.getByText("Task interrupted", { exact: true })).toBeVisible();
        useComposerDraftStore.getState().setModelSelectionAndSticky(THREAD_ID, {
          provider: "claudeAgent",
          model: "claude-sonnet-4-6",
        });
        await page.getByRole("button", { name: "Continue task", exact: true }).click();
        if (handoffDisabled) {
          await expect.element(page.getByText("Cannot switch to Claude yet")).toBeVisible();
          expect(mounted.commands).toEqual([]);
          return;
        }
        await vi.waitFor(
          () =>
            expect(mounted.commands.some((command) => command.type === "thread.turn.resume")).toBe(
              true,
            ),
          { timeout: 8_000, interval: 16 },
        );
        // The first write of Claude is the handoff itself, not a plain settings save.
        const handoffIndex = mounted.commands.findIndex(
          (command) =>
            command.type === "thread.meta.update" &&
            command.modelSelection?.provider === "claudeAgent",
        );
        expect(mounted.commands[handoffIndex]).toMatchObject({ providerHandoff: true });
        // The resume runs on the provider the handoff switched to, adding no message.
        const resumeIndex = mounted.commands.findIndex(
          (command) => command.type === "thread.turn.resume",
        );
        expect(resumeIndex).toBeGreaterThan(handoffIndex);
        expect(mounted.commands[resumeIndex]).toMatchObject({ threadId: THREAD_ID });
        expect(mounted.commands.some((command) => command.type === "thread.turn.start")).toBe(
          false,
        );
      } finally {
        await mounted.cleanup();
      }
    }

    it.each([false, true])(
      "checks handoff availability when Continue task runs on another provider (disabled=%s)",
      checkContinueHandoff,
    );

    it.each(["blocked", "completed"] as const)(
      "checks plan follow-up handoffs before saving settings (%s)",
      async (outcome) => {
        const snapshot = createSnapshotWithSettledPlanAwaitingFollowUp();
        // Hold the simulated server reply until the handoff is dispatched, so the wait below
        // starts from a known point instead of racing the upload/provider-check chain.
        const handoffDispatched = deferred<void>();
        const serverReply = deferred<void>();
        const mounted = await mountWithCapturedCommands(
          snapshot,
          respondToHandoff(outcome),
          undefined,
          async (command) => {
            if (command.type === "thread.meta.update" && command.providerHandoff === true) {
              handoffDispatched.resolve();
            }
            await serverReply.promise;
          },
        );
        // The barrier below has no deadline of its own. If the handoff is never dispatched the
        // test ends by its timeout with the body still parked, so `finally` never runs.
        onTestFinished(async () => {
          serverReply.resolve();
          await mounted.cleanup();
        });
        try {
          useComposerDraftStore.getState().setModelSelectionAndSticky(THREAD_ID, {
            provider: "claudeAgent",
            model: "claude-sonnet-4-6",
          });
          await page.getByRole("button", { name: "Implement", exact: true }).click();
          await handoffDispatched.promise;
          serverReply.resolve();
          if (outcome === "blocked") {
            await expect.element(page.getByTestId("blocked-handoff-notice")).toBeVisible();
            expect(document.body.textContent ?? "").not.toContain("cannot switch to Claude yet.");
            expect(mounted.commands).toHaveLength(1);
          } else {
            await vi.waitFor(() =>
              expect(mounted.commands.some((command) => command.type === "thread.turn.start")).toBe(
                true,
              ),
            );
          }
          expect(mounted.commands[0]).toMatchObject({
            type: "thread.meta.update",
            providerHandoff: true,
            modelSelection: { provider: "claudeAgent" },
          });
        } finally {
          serverReply.resolve();
          await mounted.cleanup();
        }
      },
    );

    it("hands off the captured selection when the picker changes during attachment upload", async () => {
      let releaseUpload: () => void = noop;
      attachmentUploadBarrier = new Promise<void>((resolve) => {
        releaseUpload = resolve;
      });
      // Hold the simulated server reply until the handoff is dispatched, so the wait below
      // starts after the upload reply and provider check instead of racing them.
      const handoffDispatched = deferred<void>();
      const serverReply = deferred<void>();
      const mounted = await mountWithCapturedCommands(
        undefined,
        respondToHandoff("completed"),
        undefined,
        async (command) => {
          if (command.type === "thread.meta.update" && command.providerHandoff === true) {
            handoffDispatched.resolve();
          }
          await serverReply.promise;
        },
      );
      // The barrier below has no deadline of its own. If the handoff is never dispatched the
      // test ends by its timeout with the body still parked, so `finally` never runs.
      onTestFinished(async () => {
        releaseUpload();
        serverReply.resolve();
        attachmentUploadBarrier = null;
        await mounted.cleanup();
      });
      try {
        useComposerDraftStore.getState().addImage(
          THREAD_ID,
          createComposerImage({
            id: "handoff-upload-image",
            previewUrl: "blob:handoff-upload-image",
          }),
        );
        await pickClaudeAndSend("Continue after uploading");
        // The optimistic row proves this send captured Claude and is now waiting
        // on its real attachment route, before preparing the provider handoff.
        await vi.waitFor(() =>
          expect(
            [...document.querySelectorAll('[data-message-role="user"]')].some((row) =>
              (row.textContent ?? "").includes("Continue after uploading"),
            ),
          ).toBe(true),
        );
        useComposerDraftStore.getState().setModelSelectionAndSticky(THREAD_ID, {
          provider: "codex",
          model: "gpt-5.5",
        });
        // The composer trigger shows the model without its family prefix ("5.5").
        await vi.waitFor(() =>
          expect(
            document.querySelector<HTMLButtonElement>(
              'button[aria-label="Change model and reasoning"]',
            )?.textContent ?? "",
          ).toContain("5.5"),
        );
        releaseUpload();
        await handoffDispatched.promise;
        serverReply.resolve();
        await vi.waitFor(() =>
          expect(mounted.commands.some((command) => command.type === "thread.turn.start")).toBe(
            true,
          ),
        );
        expect(
          mounted.commands.find(
            (command) => command.type === "thread.meta.update" && command.providerHandoff === true,
          ),
        ).toMatchObject({
          threadId: THREAD_ID,
          modelSelection: { provider: "claudeAgent", model: "claude-sonnet-4-6" },
        });
        expect(
          mounted.commands.find((command) => command.type === "thread.turn.start"),
        ).toMatchObject({ modelSelection: { provider: "claudeAgent" } });
      } finally {
        releaseUpload();
        serverReply.resolve();
        attachmentUploadBarrier = null;
        await mounted.cleanup();
      }
    });

    it("keeps the message in the composer when the picked provider cannot start", async () => {
      const mounted = await mountWithCapturedCommands(undefined, respondToHandoff("failed"));
      try {
        const composerEditor = await pickClaudeAndSend("Review the reconnect fix");
        await expect
          .element(page.getByText("Claude could not start: Claude CLI is not signed in."))
          .toBeVisible();
        expect(mounted.commands.some((command) => command.type === "thread.turn.start")).toBe(
          false,
        );
        // The send rolled back: the message left the transcript for the composer.
        await vi.waitFor(() =>
          expect(composerEditor.textContent ?? "").toContain("Review the reconnect fix"),
        );
        expect(
          [...document.querySelectorAll('[data-message-role="user"]')].some((row) =>
            (row.textContent ?? "").includes("Review the reconnect fix"),
          ),
        ).toBe(false);
      } finally {
        await mounted.cleanup();
      }
    });

    it("explains a handoff refused by background tasks and stops them on request", async () => {
      const mounted = await mountWithCapturedCommands(undefined, respondToHandoff("blocked"));
      try {
        const composerEditor = await pickClaudeAndSend("Review the reconnect fix");
        const notice = page.getByTestId("blocked-handoff-notice");
        await expect.element(notice).toBeVisible();
        await expect
          .element(notice)
          .toHaveTextContent(/Codex still has background tasks running in this thread/);
        // The notice replaces the raw refusal; the message waits in the composer.
        expect(document.body.textContent ?? "").not.toContain("could not start");
        expect(mounted.commands.some((command) => command.type === "thread.turn.start")).toBe(
          false,
        );
        await vi.waitFor(() =>
          expect(composerEditor.textContent ?? "").toContain("Review the reconnect fix"),
        );

        await page.getByRole("button", { name: "Stop tasks and switch" }).click();
        await vi.waitFor(() =>
          expect(
            mounted.commands.find(
              (command) =>
                command.type === "thread.meta.update" &&
                command.providerHandoffStopsBackgroundTasks === true,
            ),
          ).toMatchObject({
            threadId: THREAD_ID,
            providerHandoff: true,
            modelSelection: { provider: "claudeAgent", model: "claude-sonnet-4-6" },
          }),
        );
        await expect.element(notice).not.toBeInTheDocument();
      } finally {
        await mounted.cleanup();
      }
    });

    it("shows the handoff event with its source, target, and transferred context", async () => {
      const snapshot = createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("msg-handoff-event"),
        targetText: "Fix the flaky reconnect test",
      });
      const thread = snapshot.threads[0]!;
      const handedOffThread = {
        ...thread,
        modelSelection: { provider: "claudeAgent" as const, model: "claude-sonnet-4-6" },
        activities: [
          {
            id: EventId.makeUnsafe("provider-handoff:event"),
            // Mid-conversation: after an assistant reply, before the next user
            // message, where it used to fold into the settled turn's work group.
            createdAt: isoAt(124),
            kind: "provider.handoff",
            summary: "Handed off from Codex (gpt-5) to Claude (claude-sonnet-4-6)",
            tone: "info" as const,
            turnId: null,
            sequence: 900,
            payload: {
              sourceProvider: "codex",
              sourceModel: "gpt-5.5",
              targetProvider: "claudeAgent",
              targetModel: "claude-sonnet-4-6",
              contextText: "Most recent imported messages:\nUser:\nFix the flaky reconnect test",
              sourceModelSelection: {
                provider: "codex",
                model: "gpt-5.5",
                options: { reasoningEffort: "high", fastMode: true },
              },
              targetModelSelection: {
                provider: "claudeAgent",
                model: "claude-sonnet-4-6",
                options: { effort: "medium" },
              },
              contextCharacters: 66,
            },
          },
        ],
      };
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: { ...snapshot, threads: [handedOffThread] },
        configureFixture: withClaudeReady,
      });
      try {
        // A transcript boundary of its own, naming both models, not a work row.
        const divider = await vi.waitFor(() => {
          const element = document.querySelector<HTMLElement>(
            '[data-provider-handoff-divider="true"]',
          );
          expect(element).not.toBeNull();
          return element!;
        });
        expect(divider.textContent).toContain("Context handoff");
        expect(divider.textContent).toContain("GPT-5.5");
        expect(divider.textContent).toContain("Claude Sonnet 4.6");
        // Effort and fast mode read like the composer's model trigger.
        expect(divider.textContent).toContain("High");
        expect(divider.textContent).toContain("Medium");
        expect(divider.querySelector('[aria-label="Fast mode"]')).not.toBeNull();
        divider.querySelector("button")!.click();
        await expect.element(page.getByText("Transferred context", { exact: true })).toBeVisible();
        const context = document.querySelector('[data-provider-handoff-context="true"]');
        expect(context?.textContent).toContain("Fix the flaky reconnect test");
        // The transcript before the handoff stays in place.
        await expect.element(page.getByText("assistant filler 21")).toBeInTheDocument();
      } finally {
        await mounted.cleanup();
      }
    });
  });

  it("uses the persisted thread access mode instead of a stale composer draft", async () => {
    const base = createSnapshotForTargetUser({
      targetMessageId: "msg-runtime-stale-draft" as MessageId,
      targetText: "Hub worker awaiting approval",
    });
    const snapshot: OrchestrationReadModel = {
      ...base,
      threads: base.threads.map((thread) =>
        Object.assign({}, thread, {
          runtimeMode: "approval-required" as const,
          session: thread.session
            ? { ...thread.session, runtimeMode: "approval-required" as const }
            : null,
        }),
      ),
    };
    useComposerDraftStore.getState().setRuntimeMode(THREAD_ID, "full-access");
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    try {
      await expect
        .element(page.getByRole("button", { name: "Ask for approval", exact: true }))
        .toBeVisible();
      const trigger = await waitForElement(
        () => document.querySelector<HTMLButtonElement>('button[title^="Ask for approval:"]'),
        "Missing persisted access mode trigger",
      );
      trigger.click();
      const fullAccess = await waitForElement(
        () =>
          Array.from(document.querySelectorAll<HTMLElement>('[data-slot="menu-radio-item"]')).find(
            (item) => item.textContent?.trim().startsWith("Full access"),
          ) ?? null,
        "Missing Full access override",
      );
      fullAccess.click();
      await vi.waitFor(() => {
        expect(
          wsRequests
            .map(readDispatchedCommand)
            .filter((command) => command?.type === "thread.runtime-mode.set")
            .map((command) => command?.runtimeMode),
        ).toEqual(["full-access"]);
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("dispatches a rapid access-mode reversal while the server projection is stale", async () => {
    const baseSnapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-user-runtime-reversal" as MessageId,
      targetText: "runtime reversal",
    });
    const snapshot: OrchestrationReadModel = {
      ...baseSnapshot,
      threads: baseSnapshot.threads.map((thread) => ({
        ...thread,
        runtimeMode: "approval-required",
        session: thread.session
          ? {
              ...thread.session,
              runtimeMode: "approval-required",
            }
          : null,
      })),
    };
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot,
    });

    try {
      const supervisedTrigger = await waitForElement(
        () => document.querySelector<HTMLButtonElement>('button[title^="Ask for approval:"]'),
        "Unable to find the Ask for approval access-mode trigger.",
      );
      supervisedTrigger.click();
      const autoOption = await waitForElement(
        () =>
          Array.from(document.querySelectorAll<HTMLElement>('[data-slot="menu-radio-item"]')).find(
            (item) => item.textContent?.trim().startsWith("Approve for me"),
          ) ?? null,
        "Unable to find the Approve for me access-mode option.",
      );
      autoOption.click();

      const autoTrigger = await waitForElement(
        () => document.querySelector<HTMLButtonElement>('button[title^="Approve for me:"]'),
        "Approve for me did not become the acknowledged composer access mode.",
      );
      autoTrigger.click();
      const supervisedOption = await waitForElement(
        () =>
          Array.from(document.querySelectorAll<HTMLElement>('[data-slot="menu-radio-item"]')).find(
            (item) => item.textContent?.trim().startsWith("Ask for approval"),
          ) ?? null,
        "Unable to find the Ask for approval access-mode option.",
      );
      supervisedOption.click();

      await vi.waitFor(
        () => {
          const runtimeModes = wsRequests
            .map(readDispatchedCommand)
            .filter((command) => command?.type === "thread.runtime-mode.set")
            .map((command) => command?.runtimeMode);
          expect(runtimeModes).toEqual(["auto", "approval-required"]);
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  // Other widths are covered by the resize test below, which checks that the
  // collapsed row keeps the same height across the whole viewport matrix.
  it.each([TEXT_VIEWPORT_MATRIX[0]])(
    "[geometry:linux] clamps long user messages to twelve rendered lines at the $name viewport",
    async (viewport) => {
      const userText = "x".repeat(3_200);
      const targetMessageId = `msg-user-target-long-${viewport.name}` as MessageId;
      const mounted = await mountChatView({
        viewport,
        snapshot: createSnapshotForTargetUser({
          targetMessageId,
          targetText: userText,
        }),
      });

      try {
        await mounted.measureUserRow(targetMessageId);
        const row = document.querySelector<HTMLElement>(
          `[data-message-id="${targetMessageId}"][data-message-role="user"]`,
        )!;
        const clamp = row.querySelector<HTMLElement>('[data-user-message-clamp="true"]')!;
        expect(clamp).toBeTruthy();
        const text = clamp.querySelector<HTMLElement>(".chat-markdown--user")!;
        expect(text?.textContent).toBe(userText);
        const lineHeightPx = Number.parseFloat(getComputedStyle(text).lineHeight);
        expect(lineHeightPx).toBeGreaterThan(0);
        expect(clamp.scrollHeight).toBeGreaterThan(clamp.clientHeight);
        expect(
          Math.abs(clamp.getBoundingClientRect().height - 12 * lineHeightPx),
        ).toBeLessThanOrEqual(1);
        expect(row.querySelector('button[aria-expanded="false"]')?.textContent).toBe("Show more");
      } finally {
        await mounted.cleanup();
      }
    },
  );

  it("[geometry:linux] tracks wrapping parity while resizing an existing ChatView across the viewport matrix", async () => {
    const userText = "x".repeat(3_200);
    const targetMessageId = "msg-user-target-resize" as MessageId;
    const mounted = await mountChatView({
      viewport: TEXT_VIEWPORT_MATRIX[0],
      snapshot: createSnapshotForTargetUser({
        targetMessageId,
        targetText: userText,
      }),
    });

    try {
      const measurements: UserRowMeasurement[] = [];

      for (const viewport of TEXT_VIEWPORT_MATRIX) {
        await mounted.setViewport(viewport);
        const measurement = await mounted.measureUserRow(targetMessageId);
        measurements.push(measurement);
      }

      expect(
        new Set(measurements.map((measurement) => Math.round(measurement.timelineWidthMeasuredPx)))
          .size,
      ).toBeGreaterThanOrEqual(3);

      const byMeasuredWidth = measurements.toSorted(
        (left, right) => left.timelineWidthMeasuredPx - right.timelineWidthMeasuredPx,
      );
      const narrowest = byMeasuredWidth[0]!;
      const widest = byMeasuredWidth.at(-1)!;
      expect(narrowest.timelineWidthMeasuredPx).toBeLessThan(widest.timelineWidthMeasuredPx);
      // Both widths exceed the 12-line limit, so the collapsed row stays the same height.
      expect(
        Math.abs(narrowest.measuredRowHeightPx - widest.measuredRowHeightPx),
      ).toBeLessThanOrEqual(8);
    } finally {
      await mounted.cleanup();
    }
  });

  it("[geometry:linux] collapses header actions into overflow before they can overlap the thread title", async () => {
    const longTitle =
      'remove "ago" from the sidebar while the diff panel stays open on smaller viewports';
    const headerOverflowSnapshot = (() => {
      const snapshot = createSnapshotForTargetUser({
        targetMessageId: "msg-user-header-overflow-target" as MessageId,
        targetText: "header overflow",
      });

      return withProjectScripts(
        {
          ...snapshot,
          threads: snapshot.threads.map((thread) =>
            thread.id === THREAD_ID ? Object.assign({}, thread, { title: longTitle }) : thread,
          ),
        },
        [
          {
            id: "dev-server",
            name: "Dev",
            command: "bun run dev",
            icon: "play",
            runOnWorktreeCreate: false,
          },
        ],
      );
    })();
    const mounted = await mountChatView({
      viewport: { ...DEFAULT_VIEWPORT, width: 540 },
      snapshot: headerOverflowSnapshot,
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          availableEditors: ["vscode"],
        };
      },
    });

    try {
      await vi.waitFor(
        () => {
          const title = document.querySelector<HTMLElement>(`h2[title='${longTitle}']`);
          const overflowButton = document.querySelector<HTMLButtonElement>(
            'button[aria-label="Toggle environment panel"]',
          );

          expect(title, "Unable to find the chat header title.").toBeTruthy();
          expect(overflowButton, "Unable to find the header overflow trigger.").toBeTruthy();

          const titleRight = title!.getBoundingClientRect().right;
          const actionsLeft = overflowButton!.getBoundingClientRect().left;
          expect(titleRight).toBeLessThanOrEqual(actionsLeft + 1);
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it.each([false, true])(
    "[geometry:linux] keeps Environment open when the chat narrows with default open set to %s",
    async (environmentPanelDefaultOpen) => {
      localStorage.setItem(
        "synara:app-settings:v1",
        JSON.stringify({ environmentPanelDefaultOpen }),
      );
      const wide = { ...DEFAULT_VIEWPORT, width: 1_400 };
      const narrow = { ...DEFAULT_VIEWPORT, width: 800 };
      const mounted = await mountChatView({
        viewport: wide,
        snapshot: createSnapshotForTargetUser({
          targetMessageId: MessageId.makeUnsafe("environment-layout"),
          targetText: "Keep the chat readable",
        }),
      });

      try {
        if (!environmentPanelDefaultOpen) {
          await page.getByRole("button", { name: "Toggle environment panel" }).click();
        }
        await expect
          .poll(() => openEnvironmentPanel()?.getAttribute("data-environment-panel-variant"))
          .toBe("docked");
        await mounted.setViewport(narrow);
        await expect
          .poll(() => openEnvironmentPanel()?.getAttribute("data-environment-panel-variant"))
          .toBe("floating");
        await mounted.setViewport(wide);
        await expect
          .poll(() => openEnvironmentPanel()?.getAttribute("data-environment-panel-variant"))
          .toBe("docked");
      } finally {
        await mounted.cleanup();
      }
    },
  );

  it("[geometry:linux] keeps part of a long model name visible in a narrow composer", async () => {
    const model = "fixture-model-with-a-deliberately-long-name-".repeat(4) + "v1";
    const modelName = "Fixture Model With A Deliberately Long Name ".repeat(4) + "V1";
    const modelSelection = { provider: "codex", model } as const;
    useComposerDraftStore.getState().setModelSelection(THREAD_ID, modelSelection);
    const mounted = await mountChatView({
      viewport: { ...DEFAULT_VIEWPORT, width: 800 },
      snapshot: createSnapshotForTargetUser({
        modelSelection,
        targetMessageId: MessageId.makeUnsafe("long-model-label"),
        targetText: "Keep the selected model legible",
      }),
    });

    try {
      const trigger = page.getByRole("button", { name: "Change model and reasoning" });
      await expect.element(trigger).toBeVisible();
      await expect
        .poll(() => {
          const label = Array.from(trigger.element().querySelectorAll("span")).find(
            (span) => span.textContent === modelName && span.children.length === 0,
          );
          return {
            text: label?.textContent ?? trigger.element().textContent,
            legible: (label?.clientWidth ?? 0) > 50,
            truncated: label !== undefined && label.scrollWidth > label.clientWidth,
            width: label?.clientWidth,
            renderedWidth: trigger.element().getBoundingClientRect().width,
          };
        })
        .toMatchObject({ text: modelName, legible: true, truncated: true });
    } finally {
      await mounted.cleanup();
    }
  });

  it("shows transport recovery without auto-following a detached transcript", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithLongAssistantResponse(),
    });
    try {
      const scrollContainer = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
        "Unable to find message scroll container.",
      );
      await waitForLayout();
      scrollContainer.scrollTop = 100;
      scrollContainer.dispatchEvent(new Event("scroll"));
      await waitForLayout();
      const previousTop = scrollContainer.scrollTop;
      emitWsTransportState("connecting");
      await expect
        .element(page.getByRole("status").filter({ hasText: "Reconnecting to Synara…" }), {
          timeout: 4000,
        })
        .toBeVisible();
      await waitForLayout();
      expect(Math.abs(scrollContainer.scrollTop - previousTop)).toBeLessThanOrEqual(1);
      emitWsTransportState("open");
      await expect
        .element(page.getByRole("status").filter({ hasText: "Reconnecting to Synara…" }))
        .not.toBeInTheDocument();
      await waitForLayout();
      expect(Math.abs(scrollContainer.scrollTop - previousTop)).toBeLessThanOrEqual(1);
    } finally {
      emitWsTransportState("open");
      await mounted.cleanup();
    }
  });

  it("[geometry:linux] keeps the composer visible while a long assistant response forces a viewport relayout", async () => {
    const mounted = await mountChatView({
      viewport: TEXT_VIEWPORT_MATRIX[0],
      snapshot: createSnapshotWithLongAssistantResponse(),
    });

    try {
      const desktopLayout = await mounted.measureLayout();
      expect(desktopLayout.scrollClientHeightPx).toBeGreaterThan(0);
      expect(desktopLayout.scrollHeightPx).toBeGreaterThan(desktopLayout.scrollClientHeightPx);
      expect(desktopLayout.composerBottomPx).toBeLessThanOrEqual(desktopLayout.hostHeightPx + 1);

      await mounted.setViewport(TEXT_VIEWPORT_MATRIX[2]);
      const mobileLayout = await mounted.measureLayout();
      expect(mobileLayout.scrollClientHeightPx).toBeGreaterThan(0);
      expect(mobileLayout.scrollHeightPx).toBeGreaterThan(mobileLayout.scrollClientHeightPx);
      expect(mobileLayout.composerBottomPx).toBeLessThanOrEqual(mobileLayout.hostHeightPx + 1);
    } finally {
      await mounted.cleanup();
    }
  });

  it("stays pinned to the bottom after delayed attachment loads expand the timeline", async () => {
    attachmentResponseDelayMs = 160;
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithBottomAttachments(),
    });

    try {
      const scrollContainer = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
        "Unable to find message scroll container.",
      );
      scrollContainer.scrollTop = scrollContainer.scrollHeight;
      scrollContainer.dispatchEvent(new Event("scroll"));
      await waitForLayout();
      await vi.waitFor(
        () => {
          expect(document.querySelectorAll("img").length).toBeGreaterThanOrEqual(3);
        },
        { timeout: 8_000, interval: 16 },
      );
      await waitForImagesToLoad(document.body);
      await vi.waitFor(
        async () => {
          const layout = await mounted.measureLayout();
          expect(layout.scrollHeightPx).toBeGreaterThan(layout.scrollClientHeightPx);
          expect(layout.distanceFromBottomPx).toBeLessThanOrEqual(AUTO_SCROLL_BOTTOM_THRESHOLD_PX);
        },
        { timeout: 4_000, interval: 16 },
      );
    } finally {
      attachmentResponseDelayMs = 0;
      await mounted.cleanup();
    }
  });

  it("does not let delayed tail-expansion retries override a user scroll takeover", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithBottomAttachments(),
    });
    let restoreScrollTo: () => void = noop;

    try {
      const scrollContainer = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
        "Unable to find message scroll container.",
      );
      const tailImage = await waitForElement(
        () => document.querySelector<HTMLImageElement>("img[alt='bottom-attachment-3.png']"),
        "Unable to find the tail attachment image.",
      );
      await waitForImagesToLoad(document.body);
      await new Promise<void>((resolve) => window.setTimeout(resolve, 300));
      await waitForLayout();

      const scrollSpy = installImmediateScrollToSpy(scrollContainer);
      restoreScrollTo = scrollSpy.restore;

      scrollContainer.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -100 }));
      scrollContainer.scrollTo({ top: 0, behavior: "auto" });
      scrollContainer.dispatchEvent(new Event("scroll"));
      tailImage.dispatchEvent(new Event("load", { bubbles: true }));

      await new Promise<void>((resolve) => window.setTimeout(resolve, 320));
      expect(getScrollContainerDistanceFromBottom(scrollContainer)).toBeGreaterThan(
        AUTO_SCROLL_BOTTOM_THRESHOLD_PX,
      );
      expect(
        scrollSpy.calls.every(
          (call) =>
            typeof call.top !== "number" ||
            call.top <= scrollContainer.scrollTop + AUTO_SCROLL_BOTTOM_THRESHOLD_PX,
        ),
      ).toBe(true);
    } finally {
      restoreScrollTo();
      await mounted.cleanup();
    }
  });

  it("does not snap to the end when reading down from a transcript moved off its end", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithInlineToolOverflow({ active: false }),
    });

    try {
      const scrollContainer = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
        "Unable to find message scroll container.",
      );
      await vi.waitFor(() =>
        expect(getScrollContainerDistanceFromBottom(scrollContainer)).toBeLessThanOrEqual(4),
      );
      // Layout, not a reader gesture, moves the following transcript to the top.
      scrollContainer.scrollTop = 0;
      scrollContainer.dispatchEvent(new Event("scroll"));
      await waitForTranscriptLayoutToSettle(scrollContainer);
      expect(scrollContainer.scrollHeight).toBeGreaterThan(scrollContainer.clientHeight * 2);

      await userEvent.wheel(scrollContainer, { delta: { y: 40 } });
      await waitForTranscriptLayoutToSettle(scrollContainer);
      expect(scrollContainer.scrollTop).toBeGreaterThan(0);
      expect(scrollContainer.scrollTop).toBeLessThan(scrollContainer.clientHeight);
    } finally {
      await mounted.cleanup();
    }
  });

  it.each([false, true])(
    "flushes editor changes before sending and preserves the prompt on failure=%s",
    async (failSave) => {
      const restoreNativeApi = installDeterministicSendNativeApi();
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: createSnapshotWithLongAssistantResponse(),
      });
      let unsubscribe: () => void = noop;
      try {
        let finish!: () => void;
        const writeFile = vi.fn(
          () =>
            new Promise<{ relativePath: string; version: string }>((resolve, reject) => {
              finish = () =>
                failSave
                  ? reject(new Error("Editor write failed"))
                  : resolve({ relativePath: "file.ts", version: "sha256:saved" });
            }),
        );
        const api = readNativeApi()!;
        Object.defineProperty(window, "nativeApi", {
          configurable: true,
          value: { ...api, projects: { ...api.projects, writeFile } },
        });
        const session = getWorkspaceEditorSession(
          mounted.router.options.context.queryClient,
          "/repo/project",
          "file.ts",
        );
        unsubscribe = session.subscribe(() => undefined);
        session.load({
          relativePath: "file.ts",
          contents: "original",
          version: "sha256:initial",
          encoding: "utf8",
          lineEnding: "lf",
          truncated: false,
        });
        session.change("editor draft");
        const prompt = "use the saved editor changes";
        useComposerDraftStore.getState().setPrompt(THREAD_ID, prompt);
        const turnStarts = () =>
          wsRequests.filter(
            (request) =>
              request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
              (request.command as { type?: string } | undefined)?.type === "thread.turn.start",
          );
        const before = turnStarts().length;
        (await waitForSendButton()).click();
        await vi.waitFor(() => expect(writeFile).toHaveBeenCalledTimes(1));
        expect(turnStarts()).toHaveLength(before);
        finish();
        if (failSave) {
          await vi.waitFor(() =>
            expect(document.body.textContent).toContain("Could not save editor changes"),
          );
          expect(turnStarts()).toHaveLength(before);
          expect(session.getSnapshot().value).toBe("editor draft");
          expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(prompt);
        } else {
          await vi.waitFor(() => expect(turnStarts()).toHaveLength(before + 1));
          expect(session.dirty).toBe(false);
        }
      } finally {
        unsubscribe();
        restoreNativeApi();
        await mounted.cleanup();
      }
    },
  );

  // Leaving a thread you just sent in and coming back must not replay the
  // send-time anchor slide: the transcript is remounted with no scroll history,
  // so replaying it means bootstrapping at the top of the conversation and then
  // flying down through the whole history in view.
  it("reopens a thread you sent in at its anchored end without replaying the slide", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi();
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: addThreadToSnapshot(createSnapshotWithLongAssistantResponse(), OTHER_THREAD_ID),
    });

    try {
      const firstContainer = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
        "Unable to find message scroll container.",
      );
      await vi.waitFor(
        () => {
          expect(firstContainer.scrollHeight).toBeGreaterThan(firstContainer.clientHeight);
          expect(getScrollContainerDistanceFromBottom(firstContainer)).toBeLessThanOrEqual(
            AUTO_SCROLL_BOTTOM_THRESHOLD_PX,
          );
        },
        { timeout: 8_000, interval: 16 },
      );

      const prompt = "anchor me before the thread switch";
      useComposerDraftStore.getState().setPrompt(THREAD_ID, prompt);
      const sendButton = await waitForSendButton();
      expect(sendButton.disabled).toBe(false);
      sendButton.click();
      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain(prompt);
        },
        { timeout: 8_000, interval: 16 },
      );
      // Let the send's anchor slide finish before leaving.
      await new Promise<void>((resolve) => window.setTimeout(resolve, 600));

      // Leave and come back: the thread's detail stays cached, so the whole
      // transcript is present in the very first render of the remounted list.
      await mounted.router.navigate({
        to: "/$threadId",
        params: { threadId: OTHER_THREAD_ID },
      });
      await waitForURL(
        mounted.router,
        (pathname) => pathname === `/${OTHER_THREAD_ID}`,
        "Expected to navigate to the other thread.",
      );
      await waitForLayout();

      await mounted.router.navigate({
        to: "/$threadId",
        params: { threadId: THREAD_ID },
      });

      const travel = await recordTranscriptScrollTravel({
        minVisibleFrames: 11,
        maxDurationMs: 10_000,
      });
      expect(travel.visibleFrames).toBeGreaterThan(10);
      // Never painted far from the live edge, and never seen travelling there.
      expect(travel.maxDistanceFromBottomPx).toBeLessThanOrEqual(AUTO_SCROLL_BOTTOM_THRESHOLD_PX);
      expect(travel.downwardTravelPx).toBeLessThanOrEqual(AUTO_SCROLL_BOTTOM_THRESHOLD_PX);
    } finally {
      restoreNativeApi();
      await mounted.cleanup();
    }
  });

  it("settles the scroll-to-bottom arrow at the measured transcript end", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithLongAssistantResponse(),
    });
    let restoreScrollTo: () => void = noop;

    try {
      const scrollContainer = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
        "Unable to find message scroll container.",
      );
      await vi.waitFor(() => {
        expect(scrollContainer.scrollHeight).toBeGreaterThan(scrollContainer.clientHeight);
        expect(getScrollContainerDistanceFromBottom(scrollContainer)).toBeLessThanOrEqual(
          AUTO_SCROLL_BOTTOM_THRESHOLD_PX,
        );
      });
      scrollContainer.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -100 }));
      scrollContainer.scrollTo({ top: 0, behavior: "auto" });
      await vi.waitFor(() => {
        expect(getScrollContainerDistanceFromBottom(scrollContainer)).toBeGreaterThan(
          AUTO_SCROLL_BOTTOM_THRESHOLD_PX,
        );
      });
      const scrollButton = await waitForElement(
        () =>
          document.querySelector<HTMLButtonElement>(
            "button[aria-label='Scroll to bottom'][aria-hidden='false']",
          ),
        "Unable to find the visible scroll-to-bottom button.",
      );

      const scrollSpy = installImmediateScrollToSpy(scrollContainer);
      restoreScrollTo = scrollSpy.restore;

      scrollButton.click();

      await vi.waitFor(
        () => {
          expect(scrollSpy.calls.some((call) => call.behavior === "smooth")).toBe(true);
          expect(scrollSpy.calls.some((call) => call.behavior === "auto")).toBe(true);
          expect(getScrollContainerDistanceFromBottom(scrollContainer)).toBeLessThanOrEqual(
            AUTO_SCROLL_BOTTOM_THRESHOLD_PX,
          );
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      restoreScrollTo();
      await mounted.cleanup();
    }
  });

  it("stops the arrow's smooth scroll when the user scrolls upward", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithLongAssistantResponse(),
    });
    let restoreScrollTo: () => void = noop;

    try {
      const scrollContainer = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
        "Unable to find message scroll container.",
      );
      await vi.waitFor(() => {
        expect(scrollContainer.scrollHeight).toBeGreaterThan(scrollContainer.clientHeight);
      });
      // Let mount-time tail expansion retries (max 260ms) finish before
      // isolating the arrow scroll and the user's takeover gesture.
      await new Promise<void>((resolve) => window.setTimeout(resolve, 300));
      await waitForLayout();
      scrollContainer.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -100 }));
      scrollContainer.scrollTo({ top: 0, behavior: "auto" });
      await vi.waitFor(() => {
        expect(getScrollContainerDistanceFromBottom(scrollContainer)).toBeGreaterThan(
          AUTO_SCROLL_BOTTOM_THRESHOLD_PX,
        );
      });
      const scrollButton = await waitForElement(
        () =>
          document.querySelector<HTMLButtonElement>(
            "button[aria-label='Scroll to bottom'][aria-hidden='false']",
          ),
        "Unable to find the visible scroll-to-bottom button.",
      );
      const scrollSpy = installImmediateScrollToSpy(scrollContainer, {
        suspendSmoothScroll: true,
      });
      restoreScrollTo = scrollSpy.restore;

      scrollButton.click();
      await vi.waitFor(() => {
        expect(scrollSpy.calls.some((call) => call.behavior === "smooth")).toBe(true);
      });
      const takeoverOffset = scrollContainer.scrollTop;
      scrollContainer.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -100 }));

      await vi.waitFor(() => {
        expect(scrollSpy.calls.some((call) => call.behavior === "auto")).toBe(true);
      });
      await new Promise<void>((resolve) => window.setTimeout(resolve, 400));
      const smoothCalls = scrollSpy.calls.filter((call) => call.behavior === "smooth");
      const takeoverCalls = scrollSpy.calls.filter((call) => call.behavior === "auto");
      expect(smoothCalls).toHaveLength(1);
      expect(takeoverCalls.length).toBeGreaterThanOrEqual(1);
      expect(
        takeoverCalls.every(
          (call) =>
            typeof call.top === "number" &&
            call.top <= takeoverOffset + AUTO_SCROLL_BOTTOM_THRESHOLD_PX,
        ),
      ).toBe(true);
    } finally {
      restoreScrollTo();
      await mounted.cleanup();
    }
  });

  // How the transcript gets there — one motion, no bouncing — is covered by
  // "moves a sent message to its anchor once…"; this guards the outcome: a send
  // from far up the transcript ends pinned at the live edge with focus kept.
  it("re-sticks to the bottom after sending an optimistic user message", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi();
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-send-bottom-stick" as MessageId,
        targetText: "bottom stick target",
      }),
    });
    let restoreScrollTo: () => void = noop;

    try {
      const scrollContainer = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
        "Unable to find message scroll container.",
      );
      scrollContainer.scrollTop = 0;
      scrollContainer.dispatchEvent(new Event("scroll"));
      await waitForLayout();
      expect(getScrollContainerDistanceFromBottom(scrollContainer)).toBeGreaterThan(
        AUTO_SCROLL_BOTTOM_THRESHOLD_PX,
      );

      // Installed so any native smooth scroll resolves immediately; the send
      // path itself drives the container frame by frame, so this spy is here for
      // determinism rather than to observe the motion.
      const scrollSpy = installImmediateScrollToSpy(scrollContainer);
      restoreScrollTo = scrollSpy.restore;

      const prompt = "keep me pinned after send";
      useComposerDraftStore.getState().setPrompt(THREAD_ID, prompt);

      const sendButton = await waitForSendButton();
      expect(sendButton.disabled).toBe(false);
      await userEvent.click(sendButton);

      await vi.waitFor(
        async () => {
          expect(document.body.textContent).toContain(prompt);
          expect(document.activeElement).toBe(await waitForComposerEditor());
          const layout = await mounted.measureLayout();
          expect(layout.scrollHeightPx).toBeGreaterThan(layout.scrollClientHeightPx);
          expect(layout.distanceFromBottomPx).toBeLessThanOrEqual(AUTO_SCROLL_BOTTOM_THRESHOLD_PX);
        },
        { timeout: 8_000, interval: 16 },
      );
      expect(scrollContainer.scrollTop, "transcript never left the top").toBeGreaterThan(0);
    } finally {
      restoreScrollTo();
      await mounted.cleanup();
      restoreNativeApi();
    }
  });

  it.each(["Enter", "send button", "plan follow-up"])(
    "keeps sent messages at the bottom with anchoring disabled when using %s, and follows streaming text",
    async (sendMethod) => {
      localStorage.setItem(
        "synara:app-settings:v1",
        JSON.stringify({ anchorSentMessagesToTop: false }),
      );
      const restoreNativeApi = installDeterministicSendNativeApi();
      let currentSnapshot =
        sendMethod === "plan follow-up"
          ? createSnapshotWithSettledPlanAwaitingFollowUp()
          : createSnapshotForTargetUser({
              targetMessageId: "msg-user-send-no-anchor" as MessageId,
              targetText: "Previous conversation message",
            });
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: currentSnapshot,
      });

      try {
        const scrollContainer = await waitForElement(
          () => document.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
          "Unable to find message scroll container.",
        );
        // Sending must return to the live edge even if the reader was looking at history.
        scrollContainer.scrollTop = 0;
        scrollContainer.dispatchEvent(new Event("scroll"));
        await waitForLayout();

        const prompt = "Keep this message at the bottom";
        if (sendMethod === "plan follow-up") {
          useComposerDraftStore.getState().setInteractionMode(THREAD_ID, "plan");
        }
        useComposerDraftStore.getState().setPrompt(THREAD_ID, prompt);
        await vi.waitFor(async () => {
          expect((await waitForComposerEditor()).textContent).toContain(prompt);
        });
        if (sendMethod !== "send button") {
          await userEvent.click(await waitForComposerEditor());
          await userEvent.keyboard("{Enter}");
        } else {
          const sendButton = await waitForSendButton();
          expect(sendButton.disabled).toBe(false);
          await userEvent.click(sendButton);
        }

        const findSentRow = () =>
          Array.from(
            document.querySelectorAll<HTMLElement>("[data-message-id][data-message-role='user']"),
          ).find((row) => row.textContent?.includes(prompt));
        await vi.waitFor(
          () => {
            const row = findSentRow();
            expect(row, "sent user message missing").toBeTruthy();
            expect(
              row!.getBoundingClientRect().top - scrollContainer.getBoundingClientRect().top,
              "sent user message moved to the viewport top",
            ).toBeGreaterThan(scrollContainer.clientHeight / 2);
            expect(getScrollContainerDistanceFromBottom(scrollContainer)).toBeLessThanOrEqual(2);
          },
          { timeout: 8_000, interval: 16 },
        );
        if (sendMethod !== "plan follow-up") {
          expect(document.activeElement).toBe(await waitForComposerEditor());
        }

        const sentMessageId = MessageId.makeUnsafe(findSentRow()!.dataset.messageId!);
        const activeTurnId = TurnId.makeUnsafe("turn-no-anchor");
        const streamingId = MessageId.makeUnsafe("msg-assistant-no-anchor");
        for (const paragraphCount of [1, 20]) {
          currentSnapshot = {
            ...currentSnapshot,
            snapshotSequence: currentSnapshot.snapshotSequence + 1,
            threads: currentSnapshot.threads.map((thread) =>
              thread.id !== THREAD_ID
                ? thread
                : {
                    ...thread,
                    messages: [
                      ...thread.messages.filter(
                        (message) => message.id !== streamingId && message.id !== sentMessageId,
                      ),
                      {
                        id: sentMessageId,
                        role: "user" as const,
                        text: prompt,
                        turnId: activeTurnId,
                        streaming: false,
                        source: "native" as const,
                        createdAt: isoAt(1_300),
                        updatedAt: isoAt(1_300),
                      },
                      {
                        id: streamingId,
                        role: "assistant" as const,
                        text: "Streaming response paragraph.\n\n".repeat(paragraphCount),
                        turnId: activeTurnId,
                        streaming: true,
                        source: "native" as const,
                        createdAt: isoAt(1_302),
                        updatedAt: isoAt(1_302 + paragraphCount),
                      },
                    ],
                    latestTurn: {
                      turnId: activeTurnId,
                      state: "running" as const,
                      requestedAt: isoAt(1_300),
                      startedAt: isoAt(1_301),
                      completedAt: null,
                      assistantMessageId: streamingId,
                    },
                    session: thread.session
                      ? { ...thread.session, status: "running" as const, activeTurnId }
                      : null,
                  },
            ),
            updatedAt: isoAt(1_302 + paragraphCount),
          };
          fixture = { ...fixture, snapshot: currentSnapshot };
          useStore.getState().syncServerReadModel(currentSnapshot);
          await vi.waitFor(
            () => {
              expect(document.body.textContent).toContain("Streaming response paragraph.");
              expect(getScrollContainerDistanceFromBottom(scrollContainer)).toBeLessThanOrEqual(2);
            },
            { timeout: 8_000, interval: 16 },
          );
        }
      } finally {
        await mounted.cleanup();
        restoreNativeApi();
      }
    },
  );

  it("anchors a freshly sent user message at the top of the transcript viewport", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi();
    const initialSnapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-user-send-tail-anchor" as MessageId,
      targetText: "tail anchor target",
    });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: initialSnapshot,
    });
    const { syncActiveThread } = createActiveThreadSync(initialSnapshot);

    try {
      const scrollContainer = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
        "Unable to find message scroll container.",
      );
      // Start where a real conversation sits: parked at the bottom of the transcript.
      scrollContainer.scrollTop = scrollContainer.scrollHeight;
      scrollContainer.dispatchEvent(new Event("scroll"));
      await waitForLayout();

      const prompt = "anchor this message at the viewport top";
      useComposerDraftStore.getState().setPrompt(THREAD_ID, prompt);
      const sendButton = await waitForSendButton();
      expect(sendButton.disabled).toBe(false);
      sendButton.click();

      const findSentRow = () => {
        const rows = document.querySelectorAll<HTMLElement>(
          "[data-message-id][data-message-role='user']",
        );
        for (const row of rows) {
          if (row.textContent?.includes(prompt)) {
            return row;
          }
        }
        return null;
      };

      const anchorOffsetPx = () => {
        const row = findSentRow();
        if (!row) {
          return null;
        }
        return row.getBoundingClientRect().top - scrollContainer.getBoundingClientRect().top;
      };
      // The anchored message keeps the same top gap a chat's first message gets:
      // the scroll container's own top padding.
      const expectedTopGapPx = Number.parseFloat(getComputedStyle(scrollContainer).paddingTop) || 0;

      await vi.waitFor(
        () => {
          const offsetPx = anchorOffsetPx();
          expect(offsetPx, "sent user message row not rendered").not.toBeNull();
          expect(Math.abs(offsetPx! - expectedTopGapPx)).toBeLessThanOrEqual(24);
        },
        { timeout: 8_000, interval: 16 },
      );
      // Real sends ack before the turn goes live, so the transcript sits with no
      // running turn for a beat. The anchor must survive that gap instead of
      // collapsing the moment the send stops being "busy".
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 700);
      });
      const offsetAfterAckGapPx = anchorOffsetPx();
      expect(offsetAfterAckGapPx, "sent user message row missing after ack gap").not.toBeNull();
      expect(Math.abs(offsetAfterAckGapPx! - expectedTopGapPx)).toBeLessThanOrEqual(24);

      // The server acknowledges the send and the turn starts running: the durable
      // user message replaces the optimistic row and live turn chrome appears.
      const activeTurnId = TurnId.makeUnsafe("turn-tail-anchor");
      const sentMessageId = findSentRow()?.dataset.messageId;
      expect(sentMessageId, "sent user message id").toBeTruthy();
      syncActiveThread((thread) => ({
        ...thread,
        messages: [
          ...thread.messages,
          {
            id: MessageId.makeUnsafe(sentMessageId!),
            role: "user" as const,
            text: prompt,
            turnId: activeTurnId,
            streaming: false,
            source: "native" as const,
            createdAt: isoAt(1_300),
            updatedAt: isoAt(1_300),
          },
        ],
        latestTurn: {
          turnId: activeTurnId,
          state: "running",
          requestedAt: isoAt(1_300),
          startedAt: isoAt(1_301),
          completedAt: null,
          assistantMessageId: null,
        },
        session: thread.session
          ? { ...thread.session, status: "running", activeTurnId, updatedAt: isoAt(1_301) }
          : null,
        updatedAt: isoAt(1_301),
      }));
      await waitForLayout();
      await vi.waitFor(
        () => {
          const offsetPx = anchorOffsetPx();
          expect(offsetPx, "sent user message row missing after ack").not.toBeNull();
          expect(Math.abs(offsetPx! - expectedTopGapPx)).toBeLessThanOrEqual(24);
        },
        { timeout: 4_000, interval: 16 },
      );

      // The assistant response streams in below the anchored message. While it is
      // shorter than the viewport the anchored message must not move.
      const streamingId = MessageId.makeUnsafe("msg-assistant-tail-anchor-stream");
      for (const chunkCount of [1, 3, 6]) {
        syncActiveThread((thread) => ({
          ...thread,
          messages: [
            ...thread.messages.filter((message) => message.id !== streamingId),
            {
              id: streamingId,
              role: "assistant" as const,
              text: `Streaming response paragraph.\n\n`.repeat(chunkCount),
              turnId: activeTurnId,
              streaming: true,
              source: "native" as const,
              createdAt: isoAt(1_302),
              updatedAt: isoAt(1_302 + chunkCount),
            },
          ],
          updatedAt: isoAt(1_302 + chunkCount),
        }));
        await waitForLayout();
        await waitForLayout();
        const offsetPx = anchorOffsetPx();
        expect(offsetPx, `anchor row missing while streaming ${chunkCount} chunks`).not.toBeNull();
        expect(
          Math.abs(offsetPx! - expectedTopGapPx),
          `anchor drifted while streaming ${chunkCount} chunks`,
        ).toBeLessThanOrEqual(24);
      }

      // The turn completes: the reserve persists so the settled transcript does
      // not jump back to its true bottom.
      const scrollTopBeforeTurnEnd = scrollContainer.scrollTop;
      syncActiveThread((thread) => ({
        ...thread,
        messages: thread.messages.map((message) =>
          message.id === streamingId
            ? { ...message, streaming: false, updatedAt: isoAt(1_400) }
            : message,
        ),
        latestTurn: thread.latestTurn
          ? { ...thread.latestTurn, state: "completed", completedAt: isoAt(1_400) }
          : thread.latestTurn,
        session: thread.session
          ? { ...thread.session, status: "idle", activeTurnId: null, updatedAt: isoAt(1_400) }
          : null,
        updatedAt: isoAt(1_400),
      }));
      await waitForLayout();
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 700);
      });
      const offsetAfterTurnEndPx = anchorOffsetPx();
      expect(offsetAfterTurnEndPx, "sent user message row missing after turn end").not.toBeNull();
      expect(
        Math.abs(offsetAfterTurnEndPx! - expectedTopGapPx),
        "anchor jumped when the turn settled",
      ).toBeLessThanOrEqual(24);
      expect(
        Math.abs(scrollContainer.scrollTop - scrollTopBeforeTurnEnd),
        "scroll position jumped when the turn settled",
      ).toBeLessThanOrEqual(2);

      const anchoredScrollHeight = scrollContainer.scrollHeight;
      for (const enabled of [false, true]) {
        const storedSettings = JSON.parse(localStorage.getItem("synara:app-settings:v1") ?? "{}");
        localStorage.setItem(
          "synara:app-settings:v1",
          JSON.stringify({ ...storedSettings, anchorSentMessagesToTop: enabled }),
        );
        window.dispatchEvent(new StorageEvent("storage", { key: "synara:app-settings:v1" }));
        await vi.waitFor(
          () => {
            expect(
              scrollContainer.scrollHeight,
              "disabling must release the reserve; re-enabling must not resurrect the old anchor",
            ).toBeLessThan(anchoredScrollHeight - 50);
          },
          { timeout: 4_000, interval: 16 },
        );
        await waitForLayout();
      }
    } finally {
      await mounted.cleanup();
      restoreNativeApi();
    }
  });

  it("shows uncertain delivery and blocks another send without a local dispatch marker", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("msg-before-uncertain-delivery"),
        targetText: "Previous message",
      }),
    });
    const finishSettlement = trackWsTurnSettlement(THREAD_ID);
    try {
      // The ordinary loading marker can expire or be absent after navigation.
      useThreadDispatchStore.setState({ threads: {} });
      useComposerDraftStore.getState().setPrompt(THREAD_ID, "Do not duplicate this send");
      await expect.element(page.getByText("Checking message delivery…")).toBeVisible();
      const form = document.querySelector<HTMLFormElement>("[data-chat-composer-form='true']")!;
      form.requestSubmit();
      await waitForLayout();
      expect(
        wsRequests.filter(
          (request) => readDispatchedCommand(request)?.type === "thread.turn.start",
        ),
      ).toHaveLength(0);
      finishSettlement();
      await expect.element(page.getByText("Checking message delivery…")).not.toBeInTheDocument();
      const sendButton = await waitForSendButton();
      expect(sendButton.disabled).toBe(false);
    } finally {
      finishSettlement();
      await mounted.cleanup();
    }
  });

  it("keeps Thinking and queues follow-ups in the post-ack gap", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi();
    const initialSnapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-user-thinking-bridge" as MessageId,
      targetText: "thinking bridge target",
    });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: initialSnapshot,
    });
    const { syncActiveThread } = createActiveThreadSync(initialSnapshot);

    try {
      const prompt = "keep thinking through the ack gap";
      useComposerDraftStore.getState().setPrompt(THREAD_ID, prompt);
      const sendButton = await waitForSendButton();
      expect(sendButton.disabled).toBe(false);
      sendButton.click();

      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain(prompt);
          expect(document.body.textContent).toContain("Loading");
          expect(document.body.textContent).not.toContain("Thinking");
        },
        { timeout: 8_000, interval: 16 },
      );

      const findSentRow = () => {
        const rows = document.querySelectorAll<HTMLElement>(
          "[data-message-id][data-message-role='user']",
        );
        for (const row of rows) {
          if (row.textContent?.includes(prompt)) {
            return row;
          }
        }
        return null;
      };

      const sentMessageId = await vi.waitFor(
        () => {
          const id = findSentRow()?.dataset.messageId;
          expect(id, "sent user message id").toBeTruthy();
          return id!;
        },
        { timeout: 8_000, interval: 16 },
      );

      // Server ack: durable user message + turn requested, but session still ready
      // (provider session not live yet). Thinking must survive this gap.
      const requestedTurnId = TurnId.makeUnsafe("turn-thinking-bridge");
      syncActiveThread((thread) => ({
        ...thread,
        messages: [
          ...thread.messages,
          {
            id: MessageId.makeUnsafe(sentMessageId),
            role: "user" as const,
            text: prompt,
            turnId: requestedTurnId,
            streaming: false,
            source: "native" as const,
            createdAt: isoAt(1_300),
            updatedAt: isoAt(1_300),
          },
        ],
        latestTurn: {
          turnId: requestedTurnId,
          state: "running",
          requestedAt: isoAt(1_300),
          startedAt: null,
          completedAt: null,
          assistantMessageId: null,
        },
        session: thread.session
          ? {
              ...thread.session,
              status: "ready",
              activeTurnId: null,
              updatedAt: isoAt(1_300),
            }
          : null,
        updatedAt: isoAt(1_300),
      }));

      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain(prompt);
          expect(document.body.textContent).toContain("Thinking");
          expect(document.body.textContent).not.toContain("Loading");
          expect(document.querySelector("[data-turn-header='live']")).toBeNull();
        },
        { timeout: 4_000, interval: 16 },
      );

      const followUp = "Queue this after the acknowledged turn";
      await page.getByTestId("composer-editor").fill(followUp);
      await userEvent.keyboard("{Enter}");
      await expect.element(page.getByTestId("queued-follow-up-row")).toHaveTextContent(followUp);

      // Hold the gap briefly so a flicker/empty frame would be visible if the
      // bridge cleared too early.
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 400);
      });
      expect(document.body.textContent).toContain("Thinking");
      expect(document.body.textContent).not.toContain("Loading");
      expect(document.querySelector("[data-turn-header='live']")).toBeNull();

      expect(
        wsRequests
          .map(readDispatchedCommand)
          .filter((command) => command?.type === "thread.turn.start"),
      ).toHaveLength(1);

      syncActiveThread((thread) => ({
        ...thread,
        latestTurn: thread.latestTurn
          ? {
              ...thread.latestTurn,
              startedAt: isoAt(1_301),
            }
          : thread.latestTurn,
        session: thread.session
          ? {
              ...thread.session,
              status: "running",
              activeTurnId: requestedTurnId,
              updatedAt: isoAt(1_301),
            }
          : null,
        updatedAt: isoAt(1_301),
      }));

      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain("Thinking");
          const liveHeader = document.querySelector("[data-turn-header='live']");
          expect(liveHeader).not.toBeNull();
          expect(liveHeader?.textContent).toMatch(/^Working for \d/);
        },
        { timeout: 4_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
      restoreNativeApi();
    }
  });

  // Regression: the sent message must reach its anchored coordinate in one
  // motion and then stay there for the rest of the turn. The failure this guards
  // is the message visibly jumping up and down through send → Thinking →
  // Working → streaming, which is what a fixed-target scroll produces once
  // the coordinate moves under it (reserve sizing, rows above being remeasured).
  it("moves a sent message to its anchor and handles a long streamed response", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi();
    const initialSnapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-user-send-jitter" as MessageId,
      targetText: "jitter target",
    });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: initialSnapshot,
    });
    const threadSync = createActiveThreadSync(initialSnapshot);
    const { syncActiveThread } = threadSync;

    try {
      const scrollContainer = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
        "Unable to find message scroll container.",
      );
      scrollContainer.scrollTop = scrollContainer.scrollHeight;
      scrollContainer.dispatchEvent(new Event("scroll"));
      await waitForLayout();

      const prompt = "measure the anchor motion for this send";
      useComposerDraftStore.getState().setPrompt(THREAD_ID, prompt);
      const sendButton = await waitForSendButton();
      sendButton.click();

      const findSentRow = () => {
        const rows = document.querySelectorAll<HTMLElement>(
          "[data-message-id][data-message-role='user']",
        );
        for (const row of rows) {
          if (row.textContent?.includes(prompt)) return row;
        }
        return null;
      };
      const topGapPx = Number.parseFloat(getComputedStyle(scrollContainer).paddingTop) || 0;

      // Sampled every frame: the regression is a single-frame hop, so polling for
      // the settled state would not see it.
      const samples: Array<{ t: number; offset: number | null; bottom: number }> = [];
      const startedAt = performance.now();
      let sampling = true;
      const sample = () => {
        if (!sampling) return;
        const row = findSentRow();
        samples.push({
          t: performance.now() - startedAt,
          offset: row
            ? row.getBoundingClientRect().top - scrollContainer.getBoundingClientRect().top
            : null,
          bottom:
            scrollContainer.scrollHeight - scrollContainer.clientHeight - scrollContainer.scrollTop,
        });
        window.requestAnimationFrame(sample);
      };
      window.requestAnimationFrame(sample);

      const activeTurnId = TurnId.makeUnsafe("turn-jitter");
      const streamingId = MessageId.makeUnsafe("msg-assistant-jitter-stream");

      // Server ack: durable user row + running turn (Thinking appears).
      scheduleAt(140, () => {
        const sentMessageId = findSentRow()?.dataset.messageId;
        if (!sentMessageId) return;
        syncActiveThread((thread) => ({
          ...thread,
          messages: [
            ...thread.messages,
            {
              id: MessageId.makeUnsafe(sentMessageId),
              role: "user" as const,
              text: prompt,
              turnId: activeTurnId,
              streaming: false,
              source: "native" as const,
              createdAt: isoAt(1_300),
              updatedAt: isoAt(1_300),
            },
          ],
          latestTurn: {
            turnId: activeTurnId,
            state: "running" as const,
            requestedAt: isoAt(1_300),
            startedAt: null,
            completedAt: null,
            assistantMessageId: null,
          },
          session: thread.session
            ? {
                ...thread.session,
                status: "running" as const,
                activeTurnId,
                updatedAt: isoAt(1_301),
              }
            : null,
          updatedAt: isoAt(1_301),
        }));
      });
      // Turn actually starts: the Working header appears beside Thinking.
      scheduleAt(420, () => {
        syncActiveThread((thread) => ({
          ...thread,
          latestTurn: thread.latestTurn
            ? { ...thread.latestTurn, startedAt: isoAt(1_310) }
            : thread.latestTurn,
          updatedAt: isoAt(1_310),
        }));
      });
      // Rows above the anchor settle to their real height mid-slide (late image
      // loads, markdown remeasure, estimated virtualized rows mounting). Visible
      // content preservation is off while an anchor is set, so this is exactly
      // what shifts the anchored row under the in-flight slide.
      const earlierMessageId = threadSync
        .snapshot()
        .threads.find((thread) => thread.id === THREAD_ID)!
        .messages.at(-2)!.id;
      for (const [index, delayMs] of [260, 340, 430].entries()) {
        scheduleAt(delayMs, () => {
          syncActiveThread((thread) => ({
            ...thread,
            messages: thread.messages.map((message) =>
              message.id === earlierMessageId
                ? {
                    ...message,
                    text: `${message.text}\n\n${"Late-measured earlier content. ".repeat(6 * (index + 1))}`,
                    updatedAt: isoAt(1_250 + index),
                  }
                : message,
            ),
            updatedAt: isoAt(1_250 + index),
          }));
        });
      }
      // Assistant text streams in below the anchor, chunk by chunk. Depending
      // on browser fonts and render scheduling, this may exhaust the reserve.
      for (let chunk = 1; chunk <= 40; chunk += 1) {
        scheduleAt(560 + chunk * 33, () => {
          // Production streams text deltas into the active thread. Reprojecting
          // the full workspace here adds unrelated work to every measured frame.
          useStore.getState().applyOrchestrationEventsHotPath([
            makeDomainEvent(
              "thread.message-sent",
              {
                threadId: THREAD_ID,
                messageId: streamingId,
                turnId: activeTurnId,
                role: "assistant",
                source: "native",
                streaming: true,
                text: "Streaming response paragraph.\n\n",
                createdAt: isoAt(1_320),
                updatedAt: isoAt(1_320 + chunk),
              },
              { sequence: threadSync.snapshot().snapshotSequence + chunk },
            ),
          ]);
        });
      }

      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 2_200);
      });
      try {
        // Markdown rendering and row measurement can finish after the last
        // scheduled chunk. Keep sampling their motion before the final check.
        await vi.waitFor(
          () => {
            const paragraphs = scrollContainer
              .querySelector(`[data-message-id='${CSS.escape(streamingId)}']`)
              ?.querySelectorAll("p");
            expect(paragraphs?.length).toBe(40);
            expect(paragraphs?.[39]?.textContent).toBe("Streaming response paragraph.");
          },
          { timeout: 10_000, interval: 20 },
        );
        await waitForTranscriptLayoutToSettle(scrollContainer);
      } finally {
        sampling = false;
      }

      const visible = samples.filter(
        (entry): entry is { t: number; offset: number; bottom: number } => entry.offset !== null,
      );
      const firstArrivalIndex = visible.findIndex(
        (entry) => Math.abs(entry.offset - topGapPx) <= 2,
      );
      const settled = firstArrivalIndex >= 0 ? visible.slice(firstArrivalIndex) : [];
      // Once the response is taller than the remaining viewport, the list
      // intentionally hands off from the pinned send to following the live
      // tail. Validate the rigid hold before that hand-off separately from the
      // upward motion afterward. A separate small-viewport browser test always
      // forces overflow and requires the hand-off.
      const handoffIndex = settled.findIndex((entry) => entry.offset < topGapPx - 4);
      const held = handoffIndex < 0 ? settled : settled.slice(0, handoffIndex);
      let reversals = 0;
      let travelAfterArrivalPx = 0;
      let maxDownwardJumpPx = 0;
      let previousDirection = 0;
      for (let index = 1; index < settled.length; index += 1) {
        const delta = settled[index]!.offset - settled[index - 1]!.offset;
        maxDownwardJumpPx = Math.max(maxDownwardJumpPx, delta);
        if (Math.abs(delta) <= 0.5) continue;
        const direction = Math.sign(delta);
        if (previousDirection !== 0 && direction !== previousDirection) reversals += 1;
        previousDirection = direction;
      }
      for (let index = 1; index < held.length; index += 1) {
        travelAfterArrivalPx += Math.abs(held[index]!.offset - held[index - 1]!.offset);
      }
      const maxDriftAfterArrivalPx = held.reduce(
        (worst, entry) => Math.max(worst, Math.abs(entry.offset - topGapPx)),
        0,
      );
      // The approach itself must not bounce: every observed frame moves the
      // message toward the anchor, never back down and up again. The easing
      // curve is covered deterministically in transcriptScroll.test.ts;
      // browser frame sampling cannot prove the intermediate path because a
      // loaded runner may present no frames between the first move and arrival.
      const approach = firstArrivalIndex >= 0 ? visible.slice(0, firstArrivalIndex + 1) : visible;
      let approachReversals = 0;
      let approachDirection = 0;
      for (let index = 1; index < approach.length; index += 1) {
        const delta = approach[index]!.offset - approach[index - 1]!.offset;
        // Chromium can report a one-pixel layout/compositor rounding shift before
        // the anchor animation starts. Match the arrival tolerance so that noise
        // does not count as an extra change of direction.
        if (Math.abs(delta) <= 2) continue;
        const direction = Math.sign(delta);
        if (approachDirection !== 0 && direction !== approachDirection) approachReversals += 1;
        approachDirection = direction;
      }
      const trace = () =>
        visible
          .map(
            (entry) =>
              `${Math.round(entry.t)}:${Math.round(entry.offset)}:${Math.round(entry.bottom)}`,
          )
          .join(" ");
      expect(
        firstArrivalIndex,
        `sent message never reached its anchor: ${trace()}`,
      ).toBeGreaterThan(-1);
      // Promptness is not asserted against this trace: the sampler only sees the page once
      // per animation frame, so the arrival it reports trails the real one by whole frames.
      // A loaded runner delivers frames here 100-230 ms apart (the old fixed 900 ms bound was
      // exceeded by 125 ms while the slide itself stayed on its 320 ms schedule), which makes
      // any wall-clock bound on the observed arrival a test of the runner. The glide's
      // schedule is asserted deterministically in useTailAnchorScroll.browser.tsx instead;
      // what this trace guards is that the motion itself is one directed move that lands and
      // holds, which is independent of how many frames the runner sampled.
      expect(
        Math.min(...visible.slice(0, firstArrivalIndex + 1).map((entry) => entry.offset)),
        `anchor moved past its coordinate before settling on it: ${trace()}`,
      ).toBeGreaterThanOrEqual(topGapPx - 2);
      expect(approachReversals, `anchor bounced on its way up: ${trace()}`).toBeLessThanOrEqual(1);
      expect(reversals, `anchor moved back and forth after landing: ${trace()}`).toBe(0);
      expect(maxDownwardJumpPx, `anchor slid back down after landing: ${trace()}`).toBeLessThan(2);
      expect(travelAfterArrivalPx, `anchor kept moving after landing: ${trace()}`).toBeLessThan(8);
      expect(maxDriftAfterArrivalPx, `anchor drifted off its coordinate: ${trace()}`).toBeLessThan(
        4,
      );
      if (handoffIndex >= 0) {
        expect(
          settled[handoffIndex]!.t,
          `anchor released before the short response filled the reserve: ${trace()}`,
        ).toBeGreaterThan(1_000);
        expect(
          settled.at(-1)!.bottom,
          `transcript did not follow the overflowing response: ${trace()}`,
        ).toBeLessThan(8);
      }
    } finally {
      await mounted.cleanup();
      restoreNativeApi();
    }
  });

  it.each([
    "wheel near end",
    "arrow",
    "send",
    "wheel down",
    "wheel without movement",
    "nested wheel",
    "nested key",
    "layout leave",
    "keyboard ArrowUp",
    "find",
    "pointer click",
    "thread switch",
    "short transcript",
  ] as const)("restores streaming follow after %s in the full ChatView", async (action) => {
    const keyboardKey = action.startsWith("keyboard ") ? action.slice("keyboard ".length) : null;
    const streamedParagraph = "More streaming output.";
    const paragraphsPerChunk = 5;
    // Grow the transcript with paragraphs so the real reveal can fill the viewport quickly.
    const streamedChunk = Array.from({ length: paragraphsPerChunk }, () => streamedParagraph).join(
      "\n\n",
    );
    const restoreNativeApi = installDeterministicSendNativeApi();
    let snapshot = addThreadToSnapshot(createSnapshotWithLongAssistantResponse(), OTHER_THREAD_ID);
    if (action === "short transcript") {
      snapshot = {
        ...snapshot,
        threads: snapshot.threads.map((thread) =>
          thread.id === THREAD_ID ? { ...thread, messages: thread.messages.slice(0, 1) } : thread,
        ),
      };
    }
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    const messageId = MessageId.makeUnsafe("follow-live-response");
    const turnId = TurnId.makeUnsafe("follow-live-turn");
    const syncThread = (
      update: (
        thread: OrchestrationReadModel["threads"][number],
      ) => OrchestrationReadModel["threads"][number],
    ) => {
      snapshot = {
        ...snapshot,
        snapshotSequence: snapshot.snapshotSequence + 1,
        threads: snapshot.threads.map((thread) =>
          thread.id === THREAD_ID ? update(thread) : thread,
        ),
      };
      fixture = { ...fixture, snapshot };
      useStore.getState().syncServerReadModel(snapshot);
    };
    const grow = () =>
      syncThread((thread) => ({
        ...thread,
        messages: thread.messages.map((message) =>
          message.id === messageId
            ? { ...message, text: `${message.text}\n\n${streamedChunk}` }
            : message,
        ),
      }));
    try {
      let container = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
        "Transcript did not mount.",
      );
      await vi.waitFor(() =>
        expect(getScrollContainerDistanceFromBottom(container)).toBeLessThanOrEqual(4),
      );
      await new Promise<void>((resolve) => setTimeout(resolve, 350));
      if (action === "send") {
        useComposerDraftStore
          .getState()
          .setPrompt(THREAD_ID, "Continue with a long streamed response");
        (await waitForSendButton()).click();
        const sent = await waitForElement(
          () =>
            Array.from(document.querySelectorAll<HTMLElement>("[data-message-role='user']")).find(
              (row) => row.textContent?.includes("Continue with a long streamed response"),
            ) ?? null,
          "Optimistic message did not appear.",
        );
        const sentId = MessageId.makeUnsafe(sent.dataset.messageId!);
        syncThread((thread) => ({
          ...thread,
          messages: [
            ...thread.messages,
            {
              id: sentId,
              role: "user",
              source: "native",
              turnId: null,
              text: "Continue with a long streamed response",
              createdAt: isoAt(1_200),
              updatedAt: isoAt(1_200),
              streaming: false,
            },
          ],
        }));
        // The slide emits real scroll events while the provider is starting.
        await new Promise<void>((resolve) => setTimeout(resolve, 700));
      }
      syncThread((thread) => ({
        ...thread,
        session: thread.session
          ? { ...thread.session, status: "running", activeTurnId: turnId }
          : null,
        latestTurn: {
          turnId,
          state: "running",
          requestedAt: isoAt(1_200),
          startedAt: isoAt(1_201),
          completedAt: null,
          assistantMessageId: messageId,
        },
        messages: [
          ...thread.messages,
          {
            id: messageId,
            role: "assistant",
            source: "native",
            text: "The response begins.",
            turnId,
            streaming: true,
            createdAt: isoAt(1_202),
            updatedAt: isoAt(1_202),
          },
        ],
      }));
      if (action === "short transcript") {
        await waitForLayout();
        expect(container.scrollHeight).toBeLessThanOrEqual(container.clientHeight + 1);
        await userEvent.wheel(container, { delta: { y: -100 } });
      }
      const initialChunks = 12;
      for (let index = 0; index < initialChunks; index += 1) {
        grow();
        await waitForLayout();
      }
      // The prepared response still reveals text gradually after delivery.
      // Finish rendering and measuring it before giving the reader control.
      await vi.waitFor(
        () => {
          const paragraphs = container
            .querySelector(`[data-message-id='${CSS.escape(messageId)}']`)
            ?.querySelectorAll("p");
          expect(paragraphs?.length).toBe(1 + initialChunks * paragraphsPerChunk);
          expect(paragraphs?.[initialChunks * paragraphsPerChunk]?.textContent).toBe(
            streamedParagraph,
          );
        },
        { timeout: 10_000, interval: 20 },
      );
      await waitForTranscriptLayoutToSettle(container);
      await vi.waitFor(() =>
        expect(getScrollContainerDistanceFromBottom(container)).toBeLessThanOrEqual(4),
      );

      if (action === "wheel down") {
        await userEvent.wheel(container, { delta: { y: 100 } });
      } else if (action === "layout leave") {
        const height = container.clientHeight;
        container.style.maxHeight = `${height - 180}px`;
        await vi.waitFor(() => expect(container.clientHeight).toBeLessThan(height));
        await waitForLayout();
        await userEvent.wheel(container, { delta: { y: 100 } });
      } else if (action === "wheel without movement") {
        container.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -0.1 }));
        grow();
        container.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -0.1 }));
        await waitForLayout();
      } else if (action === "nested wheel" || action === "nested key") {
        if (action === "nested key") {
          // The first native input activates the test iframe and replays pending
          // composer focus. Settle that activation before testing a nested key.
          await page.getByTestId("composer-editor").click();
          await waitForLayout();
        }
        const nested = document.createElement("div");
        const bounds = container.getBoundingClientRect();
        nested.style.cssText = `position: fixed; left: ${bounds.left + 20}px; top: ${bounds.top + 20}px; width: 180px; height: 96px; overflow: auto; overscroll-behavior: contain; z-index: 100;`;
        nested.textContent = "Nested scrollable content. ".repeat(100);
        container.append(nested);
        try {
          nested.scrollTop = 100;
          if (action === "nested key") {
            nested.tabIndex = 0;
            // Focus through native input so Chromium directs keyboard scrolling
            // to this nested viewport as it would after a reader clicks it.
            await userEvent.click(nested);
            expect(document.activeElement).toBe(nested);
            let keyTarget: EventTarget | null = null;
            const captureKeyTarget = (event: KeyboardEvent) => {
              if (event.key === "ArrowUp") keyTarget = event.target;
            };
            nested.addEventListener("keydown", captureKeyTarget);
            try {
              await userEvent.keyboard("{ArrowUp}");
            } finally {
              nested.removeEventListener("keydown", captureKeyTarget);
            }
            expect(keyTarget).toBe(nested);
          } else {
            await userEvent.wheel(nested, { delta: { y: -30 } });
          }
          await vi.waitFor(() => expect(nested.scrollTop).toBeLessThan(100));
          await waitForLayout();
          await vi.waitFor(() =>
            expect(getScrollContainerDistanceFromBottom(container)).toBeLessThanOrEqual(4),
          );
        } finally {
          nested.remove();
        }
      } else if (action === "pointer click") {
        container.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        container.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      } else if (action !== "send" && action !== "short transcript") {
        if (keyboardKey !== null) {
          container.tabIndex = 0;
          container.focus();
          expect(document.activeElement).toBe(container);
          // Streaming can advance while the browser input command is in transit.
          // Compare against the offset at keydown, when the gesture takes ownership.
          let initialTop: number | null = null;
          const captureInitialTop = (event: KeyboardEvent) => {
            if (event.key === keyboardKey) initialTop = container.scrollTop;
          };
          container.addEventListener("keydown", captureInitialTop, { capture: true });
          try {
            await userEvent.keyboard(`{${keyboardKey}}`);
          } finally {
            container.removeEventListener("keydown", captureInitialTop, { capture: true });
          }
          expect(initialTop).not.toBeNull();
          await vi.waitFor(() => expect(container.scrollTop).toBeLessThan(initialTop! - 1));
        } else if (action === "find") {
          await dispatchConfiguredShortcutWhenReady(window, { key: "f" });
          await page.getByLabelText("Find in thread").fill("assistant filler 0");
          await vi.waitFor(() => {
            const match = document.querySelector<HTMLElement>('[data-chat-find-match="active"]');
            expect(match).not.toBeNull();
            const bounds = match!.getBoundingClientRect();
            const viewport = container.getBoundingClientRect();
            expect(bounds.top).toBeGreaterThanOrEqual(viewport.top);
            expect(bounds.bottom).toBeLessThanOrEqual(viewport.bottom);
          });
          await new Promise<void>((resolve) => setTimeout(resolve, 350));
        } else {
          await userEvent.wheel(container, {
            delta: { y: action === "wheel near end" ? -12 : -350 },
          });
        }
        await vi.waitFor(() =>
          expect(getScrollContainerDistanceFromBottom(container)).toBeGreaterThanOrEqual(10),
        );
        await waitForLayout();
        // Native wheel and key scrolling may continue after the input command
        // resolves. Record the reader position only once the viewport is quiet.
        await waitForTranscriptLayoutToSettle(container);
        const viewport = container.getBoundingClientRect();
        const readingAnchor = Array.from(
          container.querySelectorAll<HTMLElement>("[data-message-id] p, [data-message-id] li"),
        ).find((paragraph) => {
          const bounds = paragraph.getBoundingClientRect();
          return bounds.bottom > viewport.top && bounds.top < viewport.bottom;
        });
        expect(readingAnchor, "Visible text must anchor the reader position").toBeDefined();
        const anchorMessage = readingAnchor!.closest<HTMLElement>("[data-message-id]")!;
        const anchorIndex = Array.from(anchorMessage.querySelectorAll("p, li")).indexOf(
          readingAnchor!,
        );
        const anchorSelector = `[data-message-id='${CSS.escape(anchorMessage.dataset.messageId!)}']`;
        const readAnchorTop = () =>
          container
            .querySelector(anchorSelector)!
            .querySelectorAll("p, li")
            .item(anchorIndex)!
            .getBoundingClientRect().top;
        const detachedTop = readAnchorTop();
        for (let index = 0; index < 3; index += 1) {
          grow();
          await waitForLayout();
        }
        if (keyboardKey !== null || action === "find") {
          syncThread((thread) => ({
            ...thread,
            messages: [
              ...thread.messages,
              {
                id: MessageId.makeUnsafe("remote-follow-message"),
                role: "user",
                source: "native",
                turnId: null,
                text: "Another message arrived while reading earlier output.",
                streaming: false,
                createdAt: isoAt(1_203),
                updatedAt: isoAt(1_203),
              },
            ],
          }));
          await waitForLayout();
        }
        // The list may compensate scrollTop as estimated rows settle. The text
        // the reader is looking at must remain at the same viewport position.
        expect(readAnchorTop()).toBeCloseTo(detachedTop, 0);
        if (action === "thread switch") {
          await mounted.router.navigate({
            to: "/$threadId",
            params: { threadId: OTHER_THREAD_ID },
          });
          // Router navigation can finish before React commits the new transcript.
          // Wait for the old list to unmount so the return cannot race that commit.
          await vi.waitFor(() => expect(container.isConnected).toBe(false));
          await mounted.router.navigate({ to: "/$threadId", params: { threadId: THREAD_ID } });
          container = await waitForElement(() => {
            const next = document.querySelector<HTMLElement>("[data-chat-scroll-container='true']");
            return next?.querySelector(`[data-message-id='${messageId}']`) ? next : null;
          }, "Streaming transcript did not remount.");
          await waitForLayout();
        } else if (action === "arrow" || keyboardKey !== null || action === "find") {
          const arrow = await waitForElement(
            () =>
              document.querySelector<HTMLButtonElement>(
                "button[aria-label='Scroll to bottom'][aria-hidden='false']",
              ),
            "Scroll-to-bottom arrow did not appear.",
          );
          arrow.click();
        } else {
          container.scrollTop = container.scrollHeight;
          container.dispatchEvent(new Event("scroll"));
        }
        await vi.waitFor(
          () =>
            expect(getScrollContainerDistanceFromBottom(container)).toBeLessThanOrEqual(
              action === "thread switch" ? AUTO_SCROLL_BOTTOM_THRESHOLD_PX : 4,
            ),
          { timeout: 3_000 },
        );
        await new Promise<void>((resolve) => setTimeout(resolve, 250));
      }
      for (let index = 0; index < 8; index += 1) {
        grow();
        await waitForLayout();
      }
      // Check the actual final text and settled layout, not a transient line
      // growth while smooth reveal is still draining the delivered buffer.
      const expectedText = snapshot.threads
        .find((thread) => thread.id === THREAD_ID)!
        .messages.find((message) => message.id === messageId)!.text;
      await vi.waitFor(
        () => {
          const paragraphs = container
            .querySelector(`[data-message-id='${CSS.escape(messageId)}']`)
            ?.querySelectorAll("p");
          expect(
            Array.from(paragraphs ?? [], (paragraph) => paragraph.textContent?.trim()),
          ).toEqual(expectedText.split("\n\n").map((paragraph) => paragraph.trim()));
        },
        { timeout: 10_000, interval: 20 },
      );
      await waitForTranscriptLayoutToSettle(container);
      await vi.waitFor(() =>
        expect(getScrollContainerDistanceFromBottom(container)).toBeLessThanOrEqual(4),
      );
    } finally {
      await mounted.cleanup();
      restoreNativeApi();
    }
  });

  it("follows the final text batch when the assistant turn settles", async () => {
    let snapshot = createSnapshotWithLongAssistantResponse();
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    const messageId = MessageId.makeUnsafe("msg-final-text-batch");
    const turnId = TurnId.makeUnsafe("turn-final-text-batch");
    const syncReply = (text: string, streaming: boolean) => {
      snapshot = {
        ...snapshot,
        snapshotSequence: snapshot.snapshotSequence + 1,
        threads: snapshot.threads.map((thread) =>
          thread.id !== THREAD_ID
            ? thread
            : {
                ...thread,
                session: thread.session
                  ? {
                      ...thread.session,
                      status: streaming ? "running" : "ready",
                      activeTurnId: streaming ? turnId : null,
                    }
                  : null,
                latestTurn: {
                  turnId,
                  state: streaming ? "running" : "completed",
                  requestedAt: isoAt(1_200),
                  startedAt: isoAt(1_201),
                  completedAt: streaming ? null : isoAt(1_204),
                  assistantMessageId: messageId,
                },
                messages: [
                  ...thread.messages.filter((message) => message.id !== messageId),
                  {
                    id: messageId,
                    role: "assistant",
                    source: "native",
                    text,
                    turnId,
                    streaming,
                    createdAt: isoAt(1_202),
                    updatedAt: isoAt(1_203),
                    ...(streaming ? {} : { completedAt: isoAt(1_204) }),
                  },
                ],
              },
        ),
      };
      fixture = { ...fixture, snapshot };
      useStore.getState().syncServerReadModel(snapshot);
    };
    try {
      const container = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
        "Transcript did not mount.",
      );
      await vi.waitFor(() =>
        expect(getScrollContainerDistanceFromBottom(container)).toBeLessThanOrEqual(4),
      );
      syncReply("The reply starts.", true);
      await vi.waitFor(() => expect(container.textContent).toContain("The reply starts."));
      await waitForTranscriptLayoutToSettle(container);
      expect(getScrollContainerDistanceFromBottom(container)).toBeLessThanOrEqual(4);
      syncReply(
        `${Array.from(
          { length: 40 },
          (_, index) => `Paragraph ${index}. ${"Delivered assistant output. ".repeat(8)}`,
        ).join("\n\n")}\n\nEnd of reply.`,
        false,
      );
      await vi.waitFor(() => expect(container.textContent).toContain("End of reply."));
      await waitForTranscriptLayoutToSettle(container);
      await vi.waitFor(() =>
        expect(getScrollContainerDistanceFromBottom(container)).toBeLessThanOrEqual(4),
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps following work after assistant text finishes streaming", async () => {
    let snapshot = createSnapshotWithInlineToolOverflow({ active: true });
    const messageId = MessageId.makeUnsafe("msg-assistant-inline-tools");
    const turnId = TurnId.makeUnsafe("turn-inline-tools");
    snapshot = {
      ...snapshot,
      threads: snapshot.threads.map((thread) => ({
        ...thread,
        messages: thread.messages.map((message) =>
          message.id === messageId
            ? { ...message, text: "I will check the transcript layout.", streaming: true }
            : message,
        ),
      })),
    };
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    const syncThread = (
      update: (
        thread: OrchestrationReadModel["threads"][number],
      ) => OrchestrationReadModel["threads"][number],
    ) => {
      snapshot = {
        ...snapshot,
        snapshotSequence: snapshot.snapshotSequence + 1,
        threads: snapshot.threads.map((thread) =>
          thread.id === THREAD_ID ? update(thread) : thread,
        ),
      };
      fixture = { ...fixture, snapshot };
      useStore.getState().syncServerReadModel(snapshot);
    };
    const appendWork = (index: number) =>
      syncThread((thread) => ({
        ...thread,
        activities: [
          ...thread.activities,
          {
            id: EventId.makeUnsafe(`activity-after-commentary-${index}`),
            createdAt: isoAt(1_110 + index),
            kind: "tool.started",
            summary: `Checking transcript layout ${index}`,
            tone: "tool",
            turnId,
            payload: {
              itemType: "command_execution",
              status: "inProgress",
              title: "Run transcript checks",
              detail: `bun run test transcript-layout-${index}`,
            },
          },
        ],
      }));
    try {
      const container = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
        "Transcript did not mount.",
      );
      await vi.waitFor(() =>
        expect(getScrollContainerDistanceFromBottom(container)).toBeLessThanOrEqual(4),
      );
      syncThread((thread) => ({
        ...thread,
        messages: thread.messages.map((message) =>
          message.id === messageId
            ? { ...message, streaming: false, completedAt: isoAt(1_110) }
            : message,
        ),
      }));
      await waitForTranscriptLayoutToSettle(container);
      expect(getScrollContainerDistanceFromBottom(container)).toBeLessThanOrEqual(4);
      for (let index = 0; index < 4; index += 1) {
        appendWork(index);
        await waitForLayout();
      }
      await waitForTranscriptLayoutToSettle(container);
      // The run of the moment rides in the working indicator, not the history.
      expect(
        document.querySelector("[data-working-tool-call='true']")?.textContent ?? "",
      ).toContain("transcript-layout-3");
      expect(getScrollContainerDistanceFromBottom(container)).toBeLessThanOrEqual(4);

      // Reading earlier output releases follow even between text messages.
      await userEvent.wheel(container, { delta: { y: -350 } });
      await vi.waitFor(() =>
        expect(getScrollContainerDistanceFromBottom(container)).toBeGreaterThan(100),
      );
      await waitForTranscriptLayoutToSettle(container);
      const readerTop = container.scrollTop;
      appendWork(4);
      syncThread((thread) => ({
        ...thread,
        messages: [
          ...thread.messages,
          {
            id: MessageId.makeUnsafe("msg-after-commentary-work"),
            role: "assistant",
            source: "native",
            text: "The layout checks have completed.",
            turnId,
            streaming: false,
            createdAt: isoAt(1_120),
            updatedAt: isoAt(1_120),
            completedAt: isoAt(1_120),
          },
        ],
      }));
      await waitForTranscriptLayoutToSettle(container);
      expect(container.scrollTop).toBeCloseTo(readerTop, 0);
      expect(getScrollContainerDistanceFromBottom(container)).toBeGreaterThan(100);
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps the previous turn folded while a follow-up send awaits its new turn", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithInlineToolOverflow({ active: false }),
    });
    let releaseSend!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    const restoreApi = installDeterministicSendNativeApi({ beforeTurnStart: () => barrier });
    try {
      await vi.waitFor(() =>
        expect(findInlineToolsTurnDisclosure()?.getAttribute("aria-expanded")).toBe("false"),
      );
      useComposerDraftStore.getState().setPrompt(THREAD_ID, "Thanks");
      (await waitForSendButton()).click();
      await vi.waitFor(() => expect(hasDispatchedCommandType("thread.turn.start")).toBe(true));
      // Inspect the whole pending-send window: an unfold followed by a fold
      // changes transcript height even if the final settled state looks right.
      for (let frame = 0; frame < 20; frame += 1) {
        await nextFrame();
        expect(findInlineToolsTurnDisclosure()?.getAttribute("aria-expanded")).toBe("false");
        expect(document.querySelector("[data-settled-turn-collapse-transition='true']")).toBeNull();
        expect(document.body.textContent).not.toContain("Used 6 tools");
      }
    } finally {
      releaseSend();
      restoreApi();
      await mounted.cleanup();
    }
  });

  it("does not rearm detached reading for non-message activity", async () => {
    const initialSnapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-user-auto-follow-wiring" as MessageId,
      targetText: "auto-follow wiring target",
    });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: initialSnapshot,
    });
    const { syncActiveThread } = createActiveThreadSync(initialSnapshot);
    let restoreScrollTo: () => void = noop;

    try {
      const scrollContainer = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
        "Unable to find message scroll container.",
      );
      scrollContainer.scrollTop = scrollContainer.scrollHeight;
      scrollContainer.dispatchEvent(new Event("scroll"));
      await waitForLayout();

      const scrollSpy = installImmediateScrollToSpy(scrollContainer);
      restoreScrollTo = scrollSpy.restore;
      // The virtual list's bootstrap initial-scroll session can stay armed
      // past mount — or re-arm on the next layout change after an abort — and
      // dispatches a one-shot correction scroll once its reveal settles. Drive
      // one real transition, then stay quiet so its rAF-driven passes settle
      // without the resolved offset moving; repeat once in case the first
      // session aborted silently and only re-arms on this change. The
      // dispatch is captured by the spy and cleared instead of landing inside
      // the assertions below.
      for (const warmStatus of ["starting", "ready"] as const) {
        syncActiveThread((thread) => ({
          ...thread,
          session: thread.session ? { ...thread.session, status: warmStatus } : null,
        }));
        await waitForLayout();
        // Quiet window: also covers mount-time tail/image expansion retries
        // (scheduled at up to 260ms, possibly late under load).
        for (let attempt = 0; attempt < 8; attempt += 1) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 300));
          await waitForLayout();
          if (scrollSpy.calls.length === 0) {
            break;
          }
          scrollSpy.calls.length = 0;
        }
      }
      scrollSpy.calls.length = 0;

      await userEvent.wheel(scrollContainer, { delta: { y: -350 } });
      await vi.waitFor(() =>
        expect(getScrollContainerDistanceFromBottom(scrollContainer)).toBeGreaterThan(100),
      );
      await waitForTranscriptLayoutToSettle(scrollContainer);
      scrollSpy.calls.length = 0;

      // Buffering/connecting changes turn chrome but must not reclaim the
      // viewport from someone reading earlier messages.
      syncActiveThread((thread) => ({
        ...thread,
        session: thread.session
          ? {
              ...thread.session,
              status: "starting",
              updatedAt: isoAt(1_201),
            }
          : null,
        updatedAt: isoAt(1_201),
      }));
      await waitForLayout();
      expect(scrollSpy.calls).toHaveLength(0);

      for (const status of ["error", "starting", "ready"] as const) {
        syncActiveThread((thread) => ({
          ...thread,
          session: thread.session
            ? {
                ...thread.session,
                status,
                lastError: status === "error" ? "Provider connection failed" : null,
              }
            : null,
        }));
        await waitForLayout();
        expect(scrollSpy.calls).toHaveLength(0);
      }

      const activeTurnId = TurnId.makeUnsafe("turn-auto-follow-wiring");
      syncActiveThread((thread) => ({
        ...thread,
        latestTurn: {
          turnId: activeTurnId,
          state: "running",
          requestedAt: isoAt(1_202),
          startedAt: isoAt(1_203),
          completedAt: null,
          assistantMessageId: null,
        },
        session: thread.session
          ? {
              ...thread.session,
              status: "running",
              activeTurnId,
              updatedAt: isoAt(1_204),
            }
          : null,
        activities: [
          ...thread.activities,
          {
            id: EventId.makeUnsafe("activity-auto-follow-approval"),
            createdAt: isoAt(1_204),
            kind: "approval.requested",
            summary: "Command approval requested",
            tone: "approval",
            turnId: activeTurnId,
            payload: {
              requestId: "request-auto-follow",
              requestKind: "command",
              detail: "inspect the unchanged transcript tail",
            },
          },
        ],
        updatedAt: isoAt(1_204),
      }));
      await waitForLayout();
      expect(scrollSpy.calls).toHaveLength(0);

      syncActiveThread((thread) => ({
        ...thread,
        activities: [
          ...thread.activities,
          {
            id: EventId.makeUnsafe("activity-auto-follow-tool"),
            createdAt: isoAt(1_205),
            kind: "tool.completed",
            summary: "scroll-only tool activity",
            tone: "tool",
            turnId: activeTurnId,
            payload: {
              itemType: "dynamic_tool_call",
              toolName: "inspect-scroll-tail",
            },
          },
        ],
        updatedAt: isoAt(1_205),
      }));
      await waitForLayout();
      expect(scrollSpy.calls).toHaveLength(0);

      scrollContainer.scrollTop = scrollContainer.scrollHeight;
      scrollContainer.dispatchEvent(new Event("scroll"));
      scrollSpy.calls.length = 0;
      const liveAssistantMessage = {
        ...createAssistantMessage({
          id: MessageId.makeUnsafe("msg-assistant-auto-follow-live"),
          text: "A real live assistant tail",
          offsetSeconds: 1_206,
        }),
        turnId: activeTurnId,
        streaming: true,
      };
      syncActiveThread((thread) => ({
        ...thread,
        messages: [...thread.messages, liveAssistantMessage],
        updatedAt: isoAt(1_206),
      }));
      await vi.waitFor(() => expect(scrollSpy.calls.length).toBeGreaterThan(0), {
        timeout: 4_000,
        interval: 16,
      });

      scrollSpy.calls.length = 0;
      syncActiveThread((thread) => ({
        ...thread,
        messages: thread.messages.map((message) =>
          message.id === liveAssistantMessage.id
            ? {
                ...message,
                text: `${message.text}\n\nA second streamed chunk that grows the live response.`,
                updatedAt: isoAt(1_207),
              }
            : message,
        ),
        updatedAt: isoAt(1_207),
      }));
      await vi.waitFor(() => expect(scrollSpy.calls.length).toBeGreaterThan(0), {
        timeout: 4_000,
        interval: 16,
      });

      scrollSpy.calls.length = 0;
      syncActiveThread((thread) => ({
        ...thread,
        messages: thread.messages.map((message) =>
          message.id === liveAssistantMessage.id
            ? {
                ...message,
                streaming: false,
                completedAt: isoAt(1_208),
                updatedAt: isoAt(1_208),
              }
            : message,
        ),
        updatedAt: isoAt(1_208),
      }));
      await vi.waitFor(() => expect(scrollSpy.calls.length).toBeGreaterThan(0), {
        timeout: 4_000,
        interval: 16,
      });
    } finally {
      restoreScrollTo();
      await mounted.cleanup();
    }
  });

  it("creates composer automations as heartbeat runs on the current chat", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-current-chat-automation" as MessageId,
        targetText: "current chat automation target",
      }),
    });

    try {
      await submitAutomationPrompt("/automation say hi every 15 seconds 3 times total");

      await vi.waitFor(
        () => {
          const automationCreateRequest = wsRequests.find(
            (request) => request._tag === WS_METHODS.automationCreate,
          );
          expect(automationCreateRequest).toMatchObject(HEARTBEAT_AUTOMATION_REQUEST);
        },
        { timeout: 8_000, interval: 16 },
      );
      await waitForLayout();

      expect(hasDispatchedCommandType("thread.create")).toBe(false);
      expect(hasDispatchedCommandType("thread.turn.start")).toBe(false);
      expect(wsRequests.some((request) => request._tag === WS_METHODS.gitCreateWorktree)).toBe(
        false,
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("promotes draft chats before creating composer heartbeat automations", async () => {
    useComposerDraftStore.setState({
      draftThreadsByThreadId: {
        [THREAD_ID]: {
          projectId: PROJECT_ID,
          createdAt: NOW_ISO,
          runtimeMode: "full-access",
          interactionMode: "default",
          entryPoint: "chat",
          branch: "feature/draft-automation",
          worktreePath: "/repo/worktrees/draft-automation",
          envMode: "worktree",
        },
      },
      projectDraftThreadIdByProjectId: {
        [PROJECT_ID]: THREAD_ID,
      },
    });
    useComposerDraftStore.getState().setModelSelection(THREAD_ID, {
      provider: "codex",
      model: "gpt-5.4",
      options: {
        reasoningEffort: "low",
      },
    });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createDraftOnlySnapshot(),
    });

    try {
      await submitAutomationPrompt("/automation say hi every 15 seconds for 3 times");

      await vi.waitFor(
        () => {
          const createThreadIndex = wsRequests.findIndex((request) => {
            const command = readDispatchedCommand(request);
            return command?.type === "thread.create" && command.threadId === THREAD_ID;
          });
          const automationCreateIndex = wsRequests.findIndex(
            (request) => request._tag === WS_METHODS.automationCreate,
          );
          expect(createThreadIndex).toBeGreaterThanOrEqual(0);
          expect(automationCreateIndex).toBeGreaterThan(createThreadIndex);

          const createThreadCommand = readDispatchedCommand(wsRequests[createThreadIndex]!);
          expect(createThreadCommand).toMatchObject({
            type: "thread.create",
            threadId: THREAD_ID,
            createdAt: expect.any(String),
            envMode: "worktree",
            branch: "feature/draft-automation",
            worktreePath: "/repo/worktrees/draft-automation",
            associatedWorktreePath: "/repo/worktrees/draft-automation",
            associatedWorktreeBranch: "feature/draft-automation",
            associatedWorktreeRef: "feature/draft-automation",
            modelSelection: {
              provider: "codex",
              model: "gpt-5.4",
              options: {
                reasoningEffort: "low",
              },
            },
            runtimeMode: "full-access",
            interactionMode: "default",
          });
          expect(createThreadCommand?.createdAt).not.toBe(NOW_ISO);

          expect(wsRequests[automationCreateIndex]).toMatchObject(HEARTBEAT_AUTOMATION_REQUEST);
        },
        { timeout: 8_000, interval: 16 },
      );
      await waitForLayout();

      expect(hasDispatchedCommandType("thread.turn.start")).toBe(false);
      expect(wsRequests.some((request) => request._tag === WS_METHODS.gitCreateWorktree)).toBe(
        false,
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("does not promote draft chats until a reviewed automation is submitted", async () => {
    useComposerDraftStore.setState({
      draftThreadsByThreadId: {
        [THREAD_ID]: {
          projectId: PROJECT_ID,
          createdAt: NOW_ISO,
          runtimeMode: "full-access",
          interactionMode: "default",
          entryPoint: "chat",
          branch: null,
          worktreePath: null,
          envMode: "local",
        },
      },
      projectDraftThreadIdByProjectId: {
        [PROJECT_ID]: THREAD_ID,
      },
    });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createDraftOnlySnapshot(),
    });

    try {
      await submitAutomationPrompt("/automation say hi every 15 seconds");

      await expect.element(page.getByText("Fast recurring loop")).toBeInTheDocument();
      expect(hasDispatchedCommandType("thread.create")).toBe(false);
      expect(wsRequests.some((request) => request._tag === WS_METHODS.automationCreate)).toBe(
        false,
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("opens the project cwd for draft threads without a worktree path", async () => {
    useComposerDraftStore.setState({
      draftThreadsByThreadId: {
        [THREAD_ID]: {
          projectId: PROJECT_ID,
          createdAt: NOW_ISO,
          runtimeMode: "full-access",
          interactionMode: "default",
          entryPoint: "chat",
          branch: null,
          worktreePath: null,
          envMode: "local",
        },
      },
      projectDraftThreadIdByProjectId: {
        [PROJECT_ID]: THREAD_ID,
      },
    });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createDraftOnlySnapshot(),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          availableEditors: ["vscode"],
        };
      },
    });

    try {
      const openInVsCodeTrigger = await waitForElement(
        () =>
          Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
            (button) => button.textContent?.trim() === "Open in VS Code",
          ) ?? null,
        "Unable to find Open in VS Code environment row.",
      );
      openInVsCodeTrigger.click();

      const vscodeOption = await waitForElement(
        () =>
          Array.from(document.querySelectorAll<HTMLElement>('[data-slot="menu-radio-item"]')).find(
            (item) => item.textContent?.trim() === "VS Code",
          ) ?? null,
        "Unable to find VS Code editor option.",
      );
      vscodeOption.click();

      await vi.waitFor(
        () => {
          const openRequest = wsRequests.find(
            (request) => request._tag === WS_METHODS.shellOpenInEditor,
          );
          expect(openRequest).toMatchObject({
            _tag: WS_METHODS.shellOpenInEditor,
            cwd: "/repo/project",
            editor: "vscode",
          });
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("resets branch selector state when switching threads", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: addThreadToSnapshot(
        createSnapshotForTargetUser({
          targetMessageId: "msg-user-branch-selector-switch" as MessageId,
          targetText: "branch selector switch",
        }),
        OTHER_THREAD_ID,
      ),
    });

    try {
      const branchTrigger = await waitForElement(
        () => document.querySelector<HTMLButtonElement>('button[data-slot="combobox-trigger"]'),
        "Unable to find branch selector trigger.",
      );
      await vi.waitFor(() => expect(branchTrigger.disabled).toBe(false), {
        timeout: 8_000,
        interval: 16,
      });
      branchTrigger.click();

      const branchSearch = await waitForElement(
        () => document.querySelector<HTMLInputElement>('input[placeholder="Search branches..."]'),
        "Unable to find branch selector search input.",
      );
      await page.getByPlaceholder("Search branches...").fill("stale-query");
      expect(branchSearch.value).toBe("stale-query");

      await mounted.router.navigate({
        to: "/$threadId",
        params: { threadId: OTHER_THREAD_ID },
      });
      await waitForURL(
        mounted.router,
        (pathname) => pathname === `/${OTHER_THREAD_ID}`,
        "Thread route did not switch.",
      );
      await waitForLayout();

      await vi.waitFor(
        () => {
          expect(
            document.querySelector('input[placeholder="Search branches..."]'),
            "Branch selector state remained open after switching threads.",
          ).toBeNull();
        },
        { timeout: 8_000, interval: 16 },
      );

      const nextBranchTrigger = await waitForElement(
        () => document.querySelector<HTMLButtonElement>('button[data-slot="combobox-trigger"]'),
        "Unable to find branch selector after switching threads.",
      );
      nextBranchTrigger.click();
      const resetSearch = await waitForElement(
        () => document.querySelector<HTMLInputElement>('input[placeholder="Search branches..."]'),
        "Unable to reopen branch selector after switching threads.",
      );
      expect(resetSearch.value).toBe("");
    } finally {
      await mounted.cleanup();
    }
  });

  it("creates a branch without sending the draft from the composer tray", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      initialEntry: `/${THREAD_ID}?view=editor`,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-create-branch-with-draft" as MessageId,
        targetText: "existing message",
      }),
    });
    const git = readNativeApi()!.git;
    const createBranch = vi.spyOn(git, "createBranch").mockResolvedValue(undefined);
    const checkout = vi.spyOn(git, "checkout").mockResolvedValue(undefined);

    try {
      const editor = page.getByTestId("composer-editor");
      const draft = "keep this draft unsent";
      await userEvent.fill(editor, draft);
      await expect.element(page.getByRole("button", { name: "Send message" })).toBeEnabled();
      const trigger = await waitForElement(
        () =>
          document.querySelector<HTMLButtonElement>(
            '[data-chat-composer-status-row] button[data-slot="combobox-trigger"]',
          ),
        "Unable to find the composer branch selector.",
      );
      await vi.waitFor(() => expect(trigger.disabled).toBe(false));
      trigger.click();
      await page
        .getByRole("button", { name: "Create and checkout new branch", exact: false })
        .click();
      await page.getByLabelText("Branch name").fill("feature/keep-draft");
      const escapedSubmit = vi.fn();
      // Observe the submit before any asynchronous composer dispatch can hide a leak.
      window.addEventListener("submit", escapedSubmit);
      try {
        await page.getByRole("button", { name: "Create and switch", exact: true }).click();
      } finally {
        window.removeEventListener("submit", escapedSubmit);
      }

      expect(escapedSubmit).not.toHaveBeenCalled();
      await expect.poll(() => checkout.mock.calls.length).toBe(1);
      expect(createBranch).toHaveBeenCalledWith(
        expect.objectContaining({ branch: "feature/keep-draft" }),
      );
      expect(hasDispatchedCommandType("thread.turn.start")).toBe(false);
      expect(editor.element().textContent).toContain(draft);
    } finally {
      createBranch.mockRestore();
      checkout.mockRestore();
      await mounted.cleanup();
    }
  });

  it("warns before sending from a settled thread on another branch", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withSettledThreadBranch(
        createSnapshotForTargetUser({
          targetMessageId: "msg-user-settled-branch-warning" as MessageId,
          targetText: "settled branch warning",
        }),
        "feature/finished",
      ),
      configureFixture: (nextFixture) => {
        nextFixture.gitBranchByCwd["/repo/project"] = "feature/current";
      },
    });

    try {
      await expect
        .element(page.getByTestId("composer-branch-mismatch-warning"))
        .toBeInTheDocument();
      const branchWarning = page.getByTestId("composer-branch-mismatch-warning").element();
      expect(branchWarning.textContent).toContain(
        "Sending a message will move this thread to the current branch",
      );
      const threadBranchLabel = branchWarning.querySelector<HTMLElement>(
        '[title="Thread branch: feature/finished"]',
      );
      const currentBranchLabel = branchWarning.querySelector<HTMLElement>(
        '[title="Current branch: feature/current"]',
      );
      expect(threadBranchLabel).not.toBeNull();
      expect(currentBranchLabel).not.toBeNull();
      expect(document.body.textContent).toContain("feature/finished");
      expect(document.body.textContent).toContain("feature/current");

      // Simulate an out-of-band checkout after the cached branch query resolved. The send
      // path must refresh Git status instead of trusting the stale composer warning.
      fixture.gitBranchByCwd["/repo/project"] = "feature/latest";
      useComposerDraftStore.getState().setPrompt(THREAD_ID, "resume settled thread");
      const composerEditor = await waitForComposerEditor();
      await vi.waitFor(
        () => expect(composerEditor.textContent ?? "").toContain("resume settled thread"),
        { timeout: 8_000, interval: 16 },
      );
      wsRequests.length = 0;
      const sendButton = await waitForSendButton();
      await vi.waitFor(() => expect(sendButton.disabled).toBe(false), {
        timeout: 8_000,
        interval: 16,
      });
      await page.getByRole("button", { name: "Send message" }).click();

      await vi.waitFor(
        () => {
          const branchUpdate = wsRequests
            .map(readDispatchedCommand)
            .find(
              (command) =>
                command?.type === "thread.meta.update" &&
                command.threadId === THREAD_ID &&
                command.branch === "feature/latest",
            );
          expect(branchUpdate).toBeTruthy();
          const branchUpdateIndex = wsRequests.findIndex((request) => {
            const command = readDispatchedCommand(request);
            return (
              command?.type === "thread.meta.update" &&
              command.threadId === THREAD_ID &&
              command.branch === "feature/latest"
            );
          });
          const turnStartIndex = wsRequests.findIndex(
            (request) => readDispatchedCommand(request)?.type === "thread.turn.start",
          );
          expect(turnStartIndex).toBeGreaterThan(branchUpdateIndex);
        },
        { timeout: 8_000, interval: 16 },
      );
      await vi.waitFor(
        () =>
          expect(
            document.querySelector('[data-testid="composer-branch-mismatch-warning"]'),
          ).toBeNull(),
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("restores a settled thread branch when turn start fails", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi({ rejectTurnStart: true });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withSettledThreadBranch(
        createSnapshotForTargetUser({
          targetMessageId: "msg-user-settled-branch-failed-send" as MessageId,
          targetText: "settled branch failed send",
        }),
        "feature/finished",
      ),
      configureFixture: (nextFixture) => {
        nextFixture.gitBranchByCwd["/repo/project"] = "feature/current";
      },
    });

    try {
      await expect
        .element(page.getByTestId("composer-branch-mismatch-warning"))
        .toBeInTheDocument();
      useComposerDraftStore.getState().setPrompt(THREAD_ID, "retry after failed turn start");
      const sendButton = await waitForSendButton();
      await vi.waitFor(() => expect(sendButton.disabled).toBe(false), {
        timeout: 8_000,
        interval: 16,
      });
      wsRequests.length = 0;
      sendButton.click();

      await vi.waitFor(
        () => {
          const branchUpdates = wsRequests
            .map(readDispatchedCommand)
            .filter((command) => command?.type === "thread.meta.update" && "branch" in command)
            .map((command) => command?.branch);
          expect(branchUpdates).toEqual(["feature/current", "feature/finished"]);
          expect(useStore.getState().threadShellById?.[THREAD_ID]?.branch).toBe("feature/finished");
        },
        { timeout: 8_000, interval: 16 },
      );
      await expect
        .element(page.getByTestId("composer-branch-mismatch-warning"))
        .toBeInTheDocument();
      expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(
        "retry after failed turn start",
      );
    } finally {
      restoreNativeApi();
      await mounted.cleanup();
    }
  });

  it("retains the opened terminal identity when path navigation fails", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("path-terminal-retry"),
        targetText: "Path navigation",
      }),
    });
    const previousNativeApi = window.nativeApi;
    const nativeApi = readNativeApi()!;
    const writes: Array<Parameters<typeof nativeApi.terminal.write>[0]> = [];
    Object.defineProperty(window, "nativeApi", {
      configurable: true,
      value: {
        ...nativeApi,
        terminal: {
          ...nativeApi.terminal,
          write: async (input: Parameters<typeof nativeApi.terminal.write>[0]) => {
            if (input.onlyIfIdle) {
              writes.push(input);
              throw new Error("Activity check unavailable");
            }
            return nativeApi.terminal.write(input);
          },
        },
      },
    });
    try {
      const row = await waitForElement<HTMLElement>(
        () => document.querySelector("[data-thread-item] [data-thread-entry-point]"),
        "Expected sidebar thread row",
      );
      row.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 120, clientY: 160 }),
      );
      (
        await waitForElement<HTMLButtonElement>(
          () =>
            contextMenuRows().find((button) =>
              button.textContent?.includes("Open Path in Terminal"),
            ) ?? null,
          "Expected path action",
        )
      ).click();
      await expect.poll(() => writes.length).toBe(1);
      await expect
        .element(page.getByText("Unable to open terminal", { exact: true }))
        .toBeVisible();
      const state = useTerminalStateStore.getState().terminalStateByThreadId[THREAD_ID]!;
      expect(state.terminalOpen).toBe(false);
      expect(state.activeTerminalId).toBe(writes[0]!.terminalId);
      expect(state.hasSession).toBe(true);
      useTerminalStateStore.getState().setTerminalOpen(THREAD_ID, true);
      expect(
        useTerminalStateStore.getState().terminalStateByThreadId[THREAD_ID]?.activeTerminalId,
      ).toBe(writes[0]!.terminalId);
    } finally {
      if (previousNativeApi)
        Object.defineProperty(window, "nativeApi", {
          configurable: true,
          value: previousNativeApi,
        });
      else Reflect.deleteProperty(window, "nativeApi");
      await mounted.cleanup();
    }
  });

  it.each(["button", "draft shortcut", "split button"] as const)(
    "runs project scripts in the right dock at the worktree cwd via %s",
    async (entryPoint) => {
      useComposerDraftStore.setState({
        draftThreadsByThreadId: {
          [THREAD_ID]: {
            projectId: PROJECT_ID,
            createdAt: NOW_ISO,
            runtimeMode: "full-access",
            interactionMode: "default",
            entryPoint: "chat",
            branch: "feature/draft",
            worktreePath: "/repo/worktrees/feature-draft",
            envMode: "worktree",
          },
        },
        projectDraftThreadIdByProjectId: {
          [PROJECT_ID]: THREAD_ID,
        },
      });

      const baseSnapshot =
        entryPoint === "draft shortcut"
          ? createDraftOnlySnapshot()
          : createSnapshotForTargetUser({
              targetMessageId: MessageId.makeUnsafe("action-button-worktree"),
              targetText: "Keep this chat visible",
            });
      const snapshot: OrchestrationReadModel = {
        ...baseSnapshot,
        threads: baseSnapshot.threads.map((thread) => ({
          ...thread,
          envMode: "worktree",
          worktreePath: "/repo/worktrees/feature-draft",
        })),
      };
      useRightDockStore.setState({ dockStateByThreadId: {} });

      const mounted = await mountChatView({
        viewport: { ...DEFAULT_VIEWPORT, width: 1_800 },
        snapshot: withProjectScripts(
          entryPoint === "split button" ? addThreadToSnapshot(snapshot, OTHER_THREAD_ID) : snapshot,
          [
            {
              id: "test",
              name: "Test",
              command: "bun run test",
              icon: "test",
              runOnWorktreeCreate: false,
            },
          ],
        ),
        // The empty landing runs minimal chrome with no scripts control, so drafts
        // reach scripts through their keybindings; drive the same runProjectScript
        // path the way a user would.
        configureFixture: (nextFixture) => {
          nextFixture.serverConfig = {
            ...nextFixture.serverConfig,
            keybindings: [
              {
                command: "script.test.run",
                shortcut: {
                  key: "t",
                  metaKey: false,
                  ctrlKey: false,
                  shiftKey: true,
                  altKey: true,
                  modKey: true,
                },
              },
            ],
          };
        },
      });

      try {
        await waitForServerConfigToApply();
        if (entryPoint === "split button") {
          const splitViewId = useSplitViewStore.getState().createFromDrop({
            sourceThreadId: THREAD_ID,
            ownerProjectId: PROJECT_ID,
            droppedThreadId: OTHER_THREAD_ID,
            direction: "horizontal",
            side: "second",
          });
          const splitView = useSplitViewStore.getState().splitViewsById[splitViewId]!;
          const actionPaneId = resolveSplitViewPaneIdForThread(splitView, THREAD_ID)!;
          useSplitViewStore
            .getState()
            .setPanePanelState(splitViewId, actionPaneId, { panel: "diff" });
          await mounted.router.navigate({
            to: "/$threadId",
            params: { threadId: THREAD_ID },
            search: () => ({ splitViewId }),
          });
          await vi.waitFor(() =>
            expect(document.querySelectorAll('[contenteditable="true"]')).toHaveLength(2),
          );
        }
        if (entryPoint !== "draft shortcut") {
          await page.getByRole("button", { name: "Run Test", exact: true }).first().click();
        } else {
          await dispatchConfiguredShortcutWhenReady(window, {
            key: "t",
            shiftKey: true,
            altKey: true,
          });
        }

        await vi.waitFor(
          () => {
            const openRequest = wsRequests.find(
              (request) =>
                request._tag === WS_METHODS.terminalOpen &&
                request.cwd === "/repo/worktrees/feature-draft",
            );
            expect(openRequest).toMatchObject({
              _tag: WS_METHODS.terminalOpen,
              threadId: dockTerminalThreadId(THREAD_ID),
              cwd: "/repo/worktrees/feature-draft",
              env: {
                SYNARA_PROJECT_ROOT: "/repo/project",
                SYNARA_WORKTREE_PATH: "/repo/worktrees/feature-draft",
              },
            });
          },
          { timeout: 8_000, interval: 16 },
        );

        await vi.waitFor(
          () => {
            const writeRequest = wsRequests.find(
              (request) => request._tag === WS_METHODS.terminalWrite,
            );
            expect(writeRequest).toMatchObject({
              _tag: WS_METHODS.terminalWrite,
              threadId: dockTerminalThreadId(THREAD_ID),
              data: "bun run test\r",
            });
          },
          { timeout: 8_000, interval: 16 },
        );
        await expect.element(page.getByRole("complementary", { name: "Terminal" })).toBeVisible();
        const terminalSelector =
          entryPoint === "split button"
            ? '[data-split-pane-focused] aside[aria-label="Terminal"]'
            : '[data-right-dock-content] aside[aria-label="Terminal"]';
        expect(document.querySelector(terminalSelector)).not.toBeNull();
        if (entryPoint === "split button") {
          expect(mounted.router.state.location.search.splitViewId).toBeDefined();
          expect(document.querySelectorAll('[contenteditable="true"]')).toHaveLength(2);
        }
        expect((await waitForComposerEditor()).getBoundingClientRect().width).toBeGreaterThan(0);
        if (entryPoint === "split button") {
          const openedSessionIds = new Set(
            wsRequests
              .filter((request) => request._tag === WS_METHODS.terminalOpen)
              .map((request) => request.terminalId),
          );
          await page.getByRole("button", { name: "Hide terminal", exact: true }).click();
          await expect
            .element(page.getByRole("complementary", { name: "Terminal" }))
            .not.toBeInTheDocument();
          await page
            .getByRole("button", { name: "Toggle right sidebar", exact: true })
            .first()
            .click();
          await expect.element(page.getByRole("complementary", { name: "Terminal" })).toBeVisible();
          expect(
            new Set(
              wsRequests
                .filter((request) => request._tag === WS_METHODS.terminalOpen)
                .map((request) => request.terminalId),
            ),
          ).toEqual(openedSessionIds);
          const splitViewId = mounted.router.state.location.search.splitViewId!;
          const splitView = useSplitViewStore.getState().splitViewsById[splitViewId]!;
          expect(
            collectLeaves(splitView.root).find((leaf) => leaf.threadId === THREAD_ID)?.panel.panel,
          ).toBe("diff");
        }
      } finally {
        await mounted.cleanup();
      }
    },
  );

  it("cycles model effort with Shift+Tab in the existing model picker", async () => {
    localStorage.setItem("synara:app-settings:v1", JSON.stringify({ composerEffortSlider: true }));
    localStorage.setItem(
      STARRED_MODELS_STORAGE_KEY,
      JSON.stringify([
        { provider: "codex", model: "gpt-5.4", effort: "medium", fastMode: true, thinking: null },
      ]),
    );
    // A started chat's composer shows the selection stored on the thread.
    const storedSelection = {
      provider: "codex",
      model: "gpt-5.4",
      options: { reasoningEffort: "medium", fastMode: true },
    } as const;
    useComposerDraftStore.getState().setModelSelection(THREAD_ID, storedSelection);
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        modelSelection: storedSelection,
        targetMessageId: "msg-user-target-hotkey" as MessageId,
        targetText: "hotkey target",
      }),
    });
    const focusTarget = document.createElement("button");
    focusTarget.type = "button";
    focusTarget.textContent = "Focus sink";
    document.body.appendChild(focusTarget);

    try {
      await waitForServerConfigToApply();
      const readInteractionMode = () =>
        useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.interactionMode ?? "default";
      const readModelSelection = () =>
        useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.modelSelectionByProvider
          .codex;
      expect(readInteractionMode()).toBe("default");

      focusTarget.focus();
      focusTarget.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      await waitForLayout();

      expect(readInteractionMode()).toBe("default");
      expect(readModelSelection()).toMatchObject({ options: { reasoningEffort: "medium" } });
      expect(document.querySelector('[data-slot="effort-slider-card"]')).toBeNull();

      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();
      const slider = page.getByRole("menu").getByRole("slider", { name: "Reasoning effort" });
      const searchbox = page.getByRole("searchbox", { name: "Search models" });
      composerEditor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      await waitForLayout();
      expect(readModelSelection()).toMatchObject({ options: { reasoningEffort: "medium" } });
      expect(document.querySelector('[data-slot="effort-slider-card"]')).toBeNull();
      let shortcutTarget: HTMLElement = composerEditor;
      for (const [effort, label] of [
        ["high", "High"],
        ["xhigh", "Extra High"],
        ["low", "Low"],
      ] as const) {
        const event = new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        });
        shortcutTarget.dispatchEvent(event);
        await expect.element(searchbox, { timeout: 1_000 }).toBeVisible();
        await expect.element(page.getByRole("tablist", { name: "Model sources" })).toBeVisible();
        await expect
          .element(page.getByRole("tab", { name: "Starred", exact: true }))
          .toHaveAttribute("aria-selected", "true");
        await expect.element(page.getByRole("menuitem", { name: /^GPT-5\.4/u })).toBeVisible();
        expect(
          page.getByRole("dialog", { name: "Model effort", exact: true }).elements(),
        ).toHaveLength(0);
        await expect.element(slider).toHaveAttribute("aria-valuetext", label);
        expect(event.defaultPrevented).toBe(true);
        expect(readModelSelection()).toMatchObject({
          provider: "codex",
          model: "gpt-5.4",
          options: { reasoningEffort: effort, fastMode: true },
        });
        expect(readInteractionMode()).toBe("default");
        await vi.waitFor(() => expect(document.activeElement).toBe(searchbox.element()));
        shortcutTarget = searchbox.element() as HTMLElement;
      }
    } finally {
      focusTarget.remove();
      await mounted.cleanup();
    }
  });

  it("keeps the model picker open for 1500ms after the latest Shift+Tab press", async () => {
    localStorage.setItem("synara:app-settings:v1", JSON.stringify({ composerEffortSlider: true }));
    // A started chat's composer shows the selection stored on the thread.
    const storedSelection = {
      provider: "codex",
      model: "gpt-5.4",
      options: { reasoningEffort: "low" },
    } as const;
    useComposerDraftStore.getState().setModelSelection(THREAD_ID, storedSelection);
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        modelSelection: storedSelection,
        targetMessageId: "msg-user-effort-preview-timer" as MessageId,
        targetText: "effort preview timer",
      }),
    });

    try {
      await waitForServerConfigToApply();
      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();
      let shortcutTarget: HTMLElement = composerEditor;
      const pressShortcut = () =>
        shortcutTarget.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Tab",
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      const slider = page.getByRole("menu").getByRole("slider", { name: "Reasoning effort" });
      const searchbox = page.getByRole("searchbox", { name: "Search models" });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      pressShortcut();
      await expect.element(searchbox, { timeout: 1_000 }).toBeVisible();
      await expect.element(slider).toHaveAttribute("aria-valuetext", "Medium");
      await vi.waitFor(() => expect(document.activeElement).toBe(searchbox.element()));
      shortcutTarget = searchbox.element() as HTMLElement;
      await vi.advanceTimersByTimeAsync(900);
      pressShortcut();
      await expect.element(slider).toHaveAttribute("aria-valuetext", "High");
      // Cross the original deadline, then reach the renewed deadline.
      await vi.advanceTimersByTimeAsync(900);
      await expect.element(slider).toBeVisible();
      await vi.advanceTimersByTimeAsync(600);
      await vi.waitFor(
        () => {
          expect(document.querySelector('[data-slot="menu-popup"]')).toBeNull();
        },
        { timeout: 1_500, interval: 16 },
      );
      await vi.waitFor(() => expect(document.activeElement).toBe(composerEditor));
    } finally {
      vi.useRealTimers();
      await mounted.cleanup();
    }
  });

  it("keeps a manually opened model picker open after the effort shortcut timer expires", async () => {
    localStorage.setItem("synara:app-settings:v1", JSON.stringify({ composerEffortSlider: true }));
    // A started chat's composer shows the selection stored on the thread.
    const storedSelection = {
      provider: "codex",
      model: "gpt-5.4",
      options: { reasoningEffort: "medium" },
    } as const;
    useComposerDraftStore.getState().setModelSelection(THREAD_ID, storedSelection);
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        modelSelection: storedSelection,
        targetMessageId: "msg-user-effort-preview-manual-picker" as MessageId,
        targetText: "manual model picker",
      }),
    });

    try {
      await waitForServerConfigToApply();
      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      composerEditor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      await expect
        .element(page.getByRole("menu").getByRole("slider", { name: "Reasoning effort" }))
        .toHaveAttribute("aria-valuetext", "High");
      const searchbox = page.getByRole("searchbox", { name: "Search models" });
      await expect.element(searchbox, { timeout: 1_000 }).toBeVisible();
      await vi.waitFor(() => expect(document.activeElement).toBe(searchbox.element()));
      dispatchComposerPickerShortcut(searchbox.element(), "m");
      await waitForComposerPickerSurfaceOpen();
      await vi.advanceTimersByTimeAsync(1_700);
      await expect
        .element(page.getByRole("searchbox", { name: "Search models" }), { timeout: 1_000 })
        .toBeVisible();
    } finally {
      vi.useRealTimers();
      await mounted.cleanup();
    }
  });

  it("keeps the existing slider menu open when choosing another model after Shift+Tab", async () => {
    localStorage.setItem("synara:app-settings:v1", JSON.stringify({ composerEffortSlider: true }));
    // A started chat's composer shows the selection stored on the thread.
    const storedSelection = {
      provider: "codex",
      model: "gpt-5.4",
      options: { reasoningEffort: "medium" },
    } as const;
    useComposerDraftStore.getState().setModelSelection(THREAD_ID, storedSelection);
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        modelSelection: storedSelection,
        targetMessageId: "msg-user-effort-shortcut-model-selection" as MessageId,
        targetText: "choose model from effort shortcut",
      }),
    });

    try {
      await waitForServerConfigToApply();
      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      composerEditor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      const searchbox = page.getByRole("searchbox", { name: "Search models" });
      const slider = page.getByRole("menu").getByRole("slider", { name: "Reasoning effort" });
      await expect.element(searchbox, { timeout: 1_000 }).toBeVisible();
      await expect.element(slider, { timeout: 1_000 }).toHaveAttribute("aria-valuetext", "High");
      await page.getByRole("menuitem", { name: /^GPT-5\.5/u }).click();
      await vi.waitFor(() => {
        expect(
          useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.modelSelectionByProvider
            .codex,
        ).toMatchObject({ model: "gpt-5.5" });
      });
      await waitForLayout();
      await expect.element(searchbox, { timeout: 1_000 }).toBeVisible();
      await expect.element(slider, { timeout: 1_000 }).toHaveAttribute("aria-valuetext", "High");
      slider
        .element()
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }),
        );
      await expect.element(slider, { timeout: 1_000 }).toHaveAttribute("aria-valuetext", "Medium");
      expect(
        useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.modelSelectionByProvider
          .codex,
      ).toMatchObject({ model: "gpt-5.5", options: { reasoningEffort: "medium" } });
      await vi.advanceTimersByTimeAsync(1_700);
      await expect.element(searchbox, { timeout: 1_000 }).toBeVisible();
      await expect.element(slider, { timeout: 1_000 }).toBeVisible();
    } finally {
      vi.useRealTimers();
      await mounted.cleanup();
    }
  });

  it("opens the existing model picker effort menu when its slider setting is disabled", async () => {
    localStorage.setItem("synara:app-settings:v1", JSON.stringify({ composerEffortSlider: false }));
    // A started chat's composer shows the selection stored on the thread.
    const storedSelection = {
      provider: "codex",
      model: "gpt-5.4",
      options: { reasoningEffort: "medium" },
    } as const;
    useComposerDraftStore.getState().setModelSelection(THREAD_ID, storedSelection);
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        modelSelection: storedSelection,
        targetMessageId: "msg-user-effort-shortcut-menu-setting" as MessageId,
        targetText: "effort menu setting",
      }),
    });

    try {
      await waitForServerConfigToApply();
      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();
      composerEditor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(
        useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.modelSelectionByProvider
          .codex,
      ).toMatchObject({ options: { reasoningEffort: "high" } });
      await expect
        .element(page.getByRole("searchbox", { name: "Search models" }), { timeout: 1_000 })
        .toBeVisible();
      await expect.element(page.getByRole("menuitem", { name: /^Effort.*High/u })).toBeVisible();
      expect(
        page.getByRole("menu").getByRole("slider", { name: "Reasoning effort" }).elements(),
      ).toHaveLength(0);
      expect(
        page.getByRole("dialog", { name: "Model effort", exact: true }).elements(),
      ).toHaveLength(0);
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps composer extras and plan mode usable in a narrow editor chat with a long branch", async () => {
    const longBranch =
      "feature/verify-the-composer-in-a-very-narrow-editor-sidebar-with-a-long-branch-name";
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: MessageId.makeUnsafe("msg-narrow-composer-branch"),
      targetText: "Narrow editor composer",
    });
    const mounted = await mountChatView({
      viewport: { ...DEFAULT_VIEWPORT, width: 1280, height: 720 },
      strictMode: true,
      snapshot: {
        ...snapshot,
        threads: snapshot.threads.map((thread) => ({
          ...thread,
          modelSelection: {
            provider: "claudeAgent",
            model: "claude-sonnet-4-6",
            options: { effort: "high" },
          },
          session: { ...thread.session!, providerName: "claudeAgent" },
        })),
      },
      initialEntry: `/${THREAD_ID}?view=editor`,
      configureFixture: (state) => {
        state.gitBranchByCwd["/repo/project"] = longBranch;
      },
    });
    try {
      await waitForComposerEditor();
      const row = document.querySelector<HTMLElement>("[data-chat-composer-status-row]")!;
      const branch = row.querySelector<HTMLElement>('[data-slot="combobox-trigger"]')!;
      await vi.waitFor(() => expect(branch.textContent).toContain(longBranch));
      await userEvent.fill(page.getByTestId("composer-editor"), "Bozza breve");
      await page.getByRole("button", { name: "Composer extras", exact: true }).click();
      await expect
        .element(page.getByRole("option", { name: "Files and folders", exact: true }))
        .toBeVisible();
      await page.getByRole("option", { name: "Plan mode Turn plan mode on", exact: true }).click();
      await expect.element(page.getByRole("button", { name: "Plan", exact: true })).toBeVisible();
    } finally {
      await mounted.cleanup();
    }
  });

  it("protects typed drafts while preserving history browsing from an empty composer", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("msg-prompt-history"),
        targetText: "Earlier submitted prompt",
      }),
    });
    try {
      const editor = await waitForComposerEditor();
      await userEvent.click(editor);
      const draft = "Keep this unsent draft while moving the caret. ".repeat(8);
      // Set up the draft in one input action. Use real keys for the caret and history.
      await userEvent.fill(editor, draft);
      await userEvent.keyboard("{Shift>}{Enter}{/Shift}Second line");
      const prompt = useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt;
      await userEvent.keyboard("{ArrowUp>10/}");
      expect(editor.textContent).toContain(draft);
      expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(prompt);

      await userEvent.clear(editor);
      await userEvent.keyboard("{ArrowUp}");
      await vi.waitFor(() => expect(editor.textContent).toBe("filler user message 21"));
      await userEvent.keyboard("{ArrowUp}");
      await vi.waitFor(() => expect(editor.textContent).toBe("filler user message 20"));
      await userEvent.keyboard("{ArrowDown}{ArrowDown}");
      await vi.waitFor(() => expect(editor.textContent).toBe(""));

      await userEvent.keyboard("{ArrowUp}");
      await vi.waitFor(() => expect(editor.textContent).toBe("filler user message 21"));
      await userEvent.keyboard(" edited");
      await userEvent.keyboard("{ArrowUp>3/}{ArrowDown}");
      expect(editor.textContent).toBe("filler user message 21 edited");
    } finally {
      await mounted.cleanup();
    }
  });

  it("toggles composer focus with Cmd+L", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-composer-focus-shortcut" as MessageId,
        targetText: "composer focus shortcut",
      }),
    });
    const focusTarget = document.createElement("button");
    focusTarget.type = "button";
    focusTarget.textContent = "Focus sink";
    document.body.appendChild(focusTarget);

    try {
      await waitForServerConfigToApply();
      const composerEditor = await waitForComposerEditor();
      focusTarget.focus();
      expect(document.activeElement).toBe(focusTarget);

      const focusEvent = dispatchComposerFocusToggleShortcut();
      expect(focusEvent.defaultPrevented).toBe(true);
      await vi.waitFor(() => {
        expect(document.activeElement).toBe(composerEditor);
      });

      const blurEvent = dispatchComposerFocusToggleShortcut();
      expect(blurEvent.defaultPrevented).toBe(true);
      await vi.waitFor(() => {
        expect(document.activeElement).not.toBe(composerEditor);
      });
    } finally {
      focusTarget.remove();
      await mounted.cleanup();
    }
  });

  it("cycles the active provider model without opening the picker", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-model-cycle-shortcut" as MessageId,
        targetText: "model cycle shortcut",
      }),
    });

    try {
      await waitForServerConfigToApply();
      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();

      await dispatchModelCycleShortcutWhenReady(composerEditor, "]");
      await vi.waitFor(() => {
        expect(
          useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.modelSelectionByProvider
            .codex,
        ).toMatchObject({ provider: "codex", model: DEFAULT_MODEL_BY_PROVIDER.codex });
      });
      expect(document.querySelector('[data-slot="menu-popup"]')).toBeNull();

      await dispatchModelCycleShortcutWhenReady(composerEditor, "[");
      await vi.waitFor(() => {
        expect(
          useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.modelSelectionByProvider
            .codex,
        ).toMatchObject({ provider: "codex", model: "gpt-5.2" });
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it.each([
    { picker: "model", label: "Change model and reasoning", terminalDock: false },
    { picker: "permissions", label: "Full access", terminalDock: false },
    {
      picker: "model with a restored terminal dock",
      label: "Change model and reasoning",
      terminalDock: true,
    },
    {
      picker: "permissions with a restored terminal dock",
      label: "Full access",
      terminalDock: true,
    },
  ])("preserves the $picker picker on first window activation", async ({ label, terminalDock }) => {
    // The first restored dock may still be loading the terminal module when
    // the composer appears. Synchronize on the RPC itself before activating.
    const terminalOpenStarted = deferred<void>();
    const terminalOpenBarrier = deferred<void>();
    const terminalOpenSettled = deferred<void>();
    const restoreNativeApi = terminalDock
      ? installDeterministicSendNativeApi({
          beforeTerminalOpen: async () => {
            terminalOpenStarted.resolve();
            await terminalOpenBarrier.promise;
            terminalOpenSettled.resolve();
          },
        })
      : () => {};
    if (terminalDock) {
      // The dock's drawer is lazy (DockTerminalPane), so a cold mount spends the
      // barriered open's wait on the module transform instead of on the app. Warm
      // it first, as mountChatView warms the route chunks, so the terminal open
      // starts from the mount's own work and not from a first-use compile.
      await import("./ThreadTerminalDrawer");
      useRightDockStore.getState().openPane(THREAD_ID, { kind: "terminal" });
    }
    // Vitest hosts the real app in a same-origin frame. Give its parent actual
    // focus before mounting, so the app must defer its initial composer focus.
    // No focus result, event, requestAnimationFrame, or production callback is mocked.
    expect(window.parent).not.toBe(window);
    const parentBody = window.parent.document.body;
    const originalTabIndex = parentBody.getAttribute("tabindex");
    parentBody.tabIndex = -1;
    parentBody.focus();
    let mounted: MountedChatView | undefined;
    try {
      await expect.poll(() => document.hasFocus()).toBe(false);
      localStorage.setItem(
        "synara:app-settings:v1",
        JSON.stringify({ composerEffortSlider: true }),
      );
      mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: createSnapshotForTargetUser({
          targetMessageId: MessageId.makeUnsafe("first-window-picker"),
          targetText: "Keep the picker I click when this window becomes active.",
        }),
      });
      const editor = await waitForComposerEditor();
      const trigger = page.getByRole("button", { name: label, exact: true });
      await expect.element(trigger).toBeVisible();
      if (terminalDock) {
        await terminalOpenStarted.promise;
      }
      await waitForLayout();
      expect(document.hasFocus()).toBe(false);
      expect(document.activeElement).not.toBe(editor);

      await trigger.click();
      await expect.element(trigger).toHaveAttribute("aria-expanded", "true");
      await expect.poll(() => document.hasFocus()).toBe(true);
      if (terminalDock) {
        // The terminal starts in the background, then finishes opening only
        // after the activation click has chosen the picker instead.
        terminalOpenBarrier.resolve();
        await terminalOpenSettled.promise;
      }
      // Let both the activation frame and subsequent popup work settle; a
      // fleeting visible popup during its close transition cannot satisfy this.
      for (let frame = 0; frame < 4; frame += 1) {
        await waitForLayout();
        await expect.element(trigger).toHaveAttribute("aria-expanded", "true");
        expect(document.activeElement).not.toBe(editor);
        if (terminalDock) expect(document.activeElement?.closest(".xterm")).toBeNull();
      }
      await expect.element(page.getByRole("menu")).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
    } finally {
      terminalOpenBarrier.resolve();
      await mounted?.cleanup();
      restoreNativeApi();
      if (originalTabIndex === null) parentBody.removeAttribute("tabindex");
      else parentBody.setAttribute("tabindex", originalTabIndex);
    }
  });

  it("opens the composer model picker with configured keybinding labels loaded", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-model-picker-configured-shortcut" as MessageId,
        targetText: "configured model picker shortcut",
      }),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          keybindings: [
            {
              command: "modelPicker.toggle",
              shortcut: {
                key: "m",
                metaKey: false,
                ctrlKey: false,
                shiftKey: false,
                altKey: true,
                modKey: true,
              },
            },
          ],
        };
      },
    });

    try {
      const composerEditor = await waitForComposerEditor();
      await waitForServerConfigToApply();
      composerEditor.focus();
      dispatchConfiguredShortcut(composerEditor, { key: "m", altKey: true });

      await waitForComposerPickerSurfaceOpen();
    } finally {
      await mounted.cleanup();
    }
  });

  it("toggles the sidebar with the save chord outside the editor", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-save-chord-sidebar" as MessageId,
        targetText: "save chord toggles the sidebar",
      }),
      // No configured rules: the composer runs the shipped defaults, which is where
      // Mod+S has to resolve to the sidebar rather than to editor.file.save.
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = { ...nextFixture.serverConfig, keybindings: [] };
      },
    });

    try {
      await waitForServerConfigToApply();
      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();
      const sidebarState = () =>
        document.querySelector('[data-slot="sidebar"]')?.getAttribute("data-state");

      await vi.waitFor(() => expect(sidebarState()).toBe("expanded"));

      await dispatchConfiguredShortcutWhenReady(composerEditor, { key: "s" });
      await vi.waitFor(() => expect(sidebarState()).toBe("collapsed"));

      await dispatchConfiguredShortcutWhenReady(composerEditor, { key: "s" });
      await vi.waitFor(() => expect(sidebarState()).toBe("expanded"));
    } finally {
      await mounted.cleanup();
    }
  });

  it("opens the composer effort picker surface", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-effort-picker-shortcut" as MessageId,
        targetText: "effort picker shortcut",
      }),
      configureFixture: (nextFixture) => {
        const providers: ServerConfig["providers"] = [
          ...nextFixture.serverConfig.providers,
          {
            provider: "claudeAgent",
            instanceId: "claudeAgent",
            driver: "claudeAgent",
            status: "ready",
            available: true,
            authStatus: "authenticated",
            checkedAt: NOW_ISO,
          },
        ];
        nextFixture.serverConfig = { ...nextFixture.serverConfig, providers };
        nextFixture.providerStatusesSnapshot = providers;
      },
    });

    try {
      const composerEditor = await waitForComposerEditor();
      await waitForServerConfigToApply();
      const queryClient = mounted.router.options.context.queryClient;
      const catalogKey = ["provider-discovery", "models", "claudeAgent"];
      await vi.waitFor(() => expect(queryClient.isFetching({ queryKey: catalogKey })).toBe(0));
      // Simulate a cold non-selected catalog after any route-level prewarming.
      queryClient.removeQueries({ queryKey: catalogKey });
      wsRequests.length = 0;
      composerEditor.focus();
      dispatchComposerPickerShortcut(composerEditor, "e");

      await waitForComposerPickerSurfaceOpen();
      expect(
        wsRequests.filter(
          (request) =>
            request._tag === WS_METHODS.providerListModels && request.provider === "claudeAgent",
        ),
      ).toEqual([]);
      expect(
        page.getByRole("button", { name: "Refresh models", exact: true }).elements(),
      ).toHaveLength(0);
      await vi.waitFor(() => {
        expect(wsRequests).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              _tag: WS_METHODS.providerListModels,
              provider: "codex",
              instanceId: "codex",
              refresh: "if-stale",
            }),
          ]),
        );
      });
      expect(
        wsRequests.filter(
          (request) =>
            request._tag === WS_METHODS.providerListModels && request.provider === "claudeAgent",
        ),
      ).toEqual([]);
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps removed terminal context pills removed when a new one is added", async () => {
    const removedLabel = "Terminal 1 lines 1-2";
    const addedLabel = "Terminal 2 lines 9-10";
    useComposerDraftStore.getState().addTerminalContext(
      THREAD_ID,
      createTerminalContext({
        id: "ctx-removed",
        terminalLabel: "Terminal 1",
        lineStart: 1,
        lineEnd: 2,
        text: "bun i\nno changes",
      }),
    );

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-terminal-pill-backspace" as MessageId,
        targetText: "terminal pill backspace target",
      }),
    });

    try {
      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain(removedLabel);
        },
        { timeout: 8_000, interval: 16 },
      );

      const store = useComposerDraftStore.getState();
      const currentPrompt = store.draftsByThreadId[THREAD_ID]?.prompt ?? "";
      const nextPrompt = removeInlineTerminalContextPlaceholder(currentPrompt, 0);
      store.setPrompt(THREAD_ID, nextPrompt.prompt);
      store.removeTerminalContext(THREAD_ID, "ctx-removed");

      await vi.waitFor(
        () => {
          expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]).toBeUndefined();
          expect(document.body.textContent).not.toContain(removedLabel);
        },
        { timeout: 8_000, interval: 16 },
      );

      useComposerDraftStore.getState().addTerminalContext(
        THREAD_ID,
        createTerminalContext({
          id: "ctx-added",
          terminalLabel: "Terminal 2",
          lineStart: 9,
          lineEnd: 10,
          text: "git status\nOn branch main",
        }),
      );

      await vi.waitFor(
        () => {
          const draft = useComposerDraftStore.getState().draftsByThreadId[THREAD_ID];
          expect(draft?.terminalContexts.map((context) => context.id)).toEqual(["ctx-added"]);
          expect(document.body.textContent).toContain(addedLabel);
          expect(document.body.textContent).not.toContain(removedLabel);
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("warns when sending text while omitting expired terminal pills", async () => {
    const expiredLabel = "Terminal 1 line 4";
    useComposerDraftStore.getState().addTerminalContext(
      THREAD_ID,
      createTerminalContext({
        id: "ctx-expired-send-warning",
        terminalLabel: "Terminal 1",
        lineStart: 4,
        lineEnd: 4,
        text: "",
      }),
    );
    useComposerDraftStore
      .getState()
      .setPrompt(THREAD_ID, `yoo${INLINE_TERMINAL_CONTEXT_PLACEHOLDER}waddup`);

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-expired-pill-warning" as MessageId,
        targetText: "expired pill warning target",
      }),
    });

    try {
      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain(expiredLabel);
        },
        { timeout: 8_000, interval: 16 },
      );

      const sendButton = await waitForSendButton();
      expect(sendButton.disabled).toBe(false);
      sendButton.click();

      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain(
            "Expired terminal context omitted from message",
          );
          expect(document.body.textContent).not.toContain(expiredLabel);
          expect(document.body.textContent).toContain("yoowaddup");
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("sends every browser annotation as prompt context without upload attachments", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi();
    const prompt = "Delete everything I annotated.";
    const store = useComposerDraftStore.getState();
    store.setPrompt(THREAD_ID, prompt);
    expect(
      store.addBrowserAnnotation(THREAD_ID, {
        id: "annotation-without-comment",
        tabId: "tab-a",
        source: {
          url: "https://example.test/landing",
          pageTitle: "Landing page",
        },
        selector: "#hero-title",
        tagName: "h1",
        role: null,
        name: null,
        text: "Build faster",
        fingerprint: "fnv1a64:0123456789abcdef",
        comment: null,
        capturedAt: NOW_ISO,
      }),
    ).toBe(true);
    expect(
      store.addBrowserAnnotation(THREAD_ID, {
        id: "annotation-with-comment",
        tabId: "tab-a",
        source: {
          url: "https://example.test/pricing",
          pageTitle: "Pricing",
        },
        selector: "#legacy-plan",
        tagName: "section",
        role: "region",
        name: "Legacy plan",
        text: "Legacy",
        fingerprint: "fnv1a64:fedcba9876543210",
        comment: "This one is obsolete.",
        capturedAt: NOW_ISO,
      }),
    ).toBe(true);

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-browser-annotations-send" as MessageId,
        targetText: "browser annotations send target",
      }),
    });

    try {
      await vi.waitFor(() => {
        expect(document.querySelectorAll('[data-testid="browser-annotation-chip"]')).toHaveLength(
          2,
        );
      });

      const sendButton = await waitForSendButton();
      expect(sendButton.disabled).toBe(false);
      sendButton.click();

      await vi.waitFor(
        () => {
          const request = wsRequests.find(
            (candidate) =>
              candidate._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
              typeof candidate.command === "object" &&
              candidate.command !== null &&
              "type" in candidate.command &&
              candidate.command.type === "thread.turn.start",
          );
          expect(request).toBeTruthy();
          const command = request!.command as {
            message?: { messageId?: unknown; text?: unknown; attachments?: unknown[] };
          };
          expect(typeof command.message?.messageId).toBe("string");
          expect(typeof command.message?.text).toBe("string");
          const serializedPayload = (command.message!.text as string).split("\n").at(-2);
          expect(serializedPayload).toBeTruthy();
          expect(JSON.parse(serializedPayload!)?.messageId).toBe(command.message!.messageId);
          const extracted = extractTrailingBrowserAnnotations(
            command.message!.text as string,
            MessageId.makeUnsafe(command.message!.messageId as string),
          );
          expect(extracted.promptText).toBe(prompt);
          expect(
            extracted.annotations.map(({ id, ordinal, comment, source }) => ({
              id,
              ordinal,
              comment,
              url: source.url,
            })),
          ).toEqual([
            {
              id: "annotation-without-comment",
              ordinal: 1,
              comment: null,
              url: "https://example.test/landing",
            },
            {
              id: "annotation-with-comment",
              ordinal: 2,
              comment: "This one is obsolete.",
              url: "https://example.test/pricing",
            },
          ]);
          expect(command.message?.attachments ?? []).toHaveLength(0);
          expect(
            useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.browserAnnotations ?? [],
          ).toHaveLength(0);
          expect(document.body.textContent).not.toContain("<browser_annotations>");
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
      restoreNativeApi();
    }
  });

  it("steers a running turn when Follow-up behavior is set to Steer", async () => {
    localStorage.setItem("synara:app-settings:v1", JSON.stringify({ followUpBehavior: "steer" }));
    useComposerDraftStore.getState().setPrompt(THREAD_ID, "steer this running turn");

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-running-steer-setting" as MessageId,
        targetText: "running steer setting target",
        sessionStatus: "running",
      }),
    });

    try {
      const composerForm = await waitForElement(
        () => document.querySelector<HTMLFormElement>('form[data-chat-composer-form="true"]'),
        "Unable to find composer form.",
      );
      composerForm.requestSubmit();

      await vi.waitFor(
        () => {
          const turnStart = wsRequests
            .map(readDispatchedCommand)
            .find(
              (command) =>
                command?.type === "thread.turn.start" &&
                command.dispatchMode === "steer" &&
                typeof command.message === "object" &&
                command.message !== null &&
                "text" in command.message &&
                typeof command.message.text === "string" &&
                command.message.text.includes("steer this running turn"),
            );
          expect(turnStart).toBeTruthy();
          expect(document.querySelector('[data-testid="queued-follow-up-row"]')).toBeNull();
          expect(document.body.textContent).toContain("Steering conversation");
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("queues a send-while-running as one row and hands it to the transcript without a duplicate", async () => {
    const prompt = "queued mid-turn prompt";
    const dispatchBarrier = deferred<void>();
    const restoreNativeApi = installDeterministicSendNativeApi({
      beforeTurnStart: () => dispatchBarrier.promise,
    });
    type Sample = { rows: number; bubbles: number; stopButtons: number };
    const samples: Sample[] = [];
    let sampleOnCommit = false;
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-queued-mid-turn-target" as MessageId,
        targetText: "queued mid-turn target",
        sessionStatus: "running",
      }),
      onRender: () => {
        if (!sampleOnCommit) return;
        // Runs after each commit, so this sees every state the user could have seen.
        samples.push({
          rows: document.querySelectorAll('[data-testid="queued-follow-up-row"]').length,
          bubbles: [...document.querySelectorAll('[data-message-role="user"]')].filter((row) =>
            (row.textContent ?? "").includes(prompt),
          ).length,
          stopButtons: document.querySelectorAll('button[aria-label="Stop generation"]').length,
        });
      },
    });
    const sync = createActiveThreadSync(fixture.snapshot);

    try {
      const composerForm = await waitForElement(
        () => document.querySelector<HTMLFormElement>('form[data-chat-composer-form="true"]'),
        "Unable to find composer form.",
      );
      const composerEditor = await waitForComposerEditor();
      useComposerDraftStore.getState().setPrompt(THREAD_ID, prompt);
      await vi.waitFor(() => expect(composerEditor.textContent ?? "").toContain(prompt), {
        timeout: 8_000,
        interval: 16,
      });

      sampleOnCommit = true;
      composerForm.requestSubmit();

      // Sending mid-turn only queues: one row, nothing in the transcript yet, and the
      // running turn keeps its Stop control.
      await vi.waitFor(
        () => {
          expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(1);
          expect(
            useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns,
          ).toHaveLength(1);
        },
        { timeout: 8_000, interval: 16 },
      );
      expect(
        [...document.querySelectorAll('[data-message-role="user"]')].filter((row) =>
          (row.textContent ?? "").includes(prompt),
        ),
      ).toHaveLength(0);
      expect(document.querySelector('button[aria-label="Stop generation"]')).not.toBeNull();

      // The turn ends: the queue drains the row into the transcript.
      sync.syncActiveThread((thread) => ({
        ...thread,
        session: thread.session
          ? { ...thread.session, status: "ready", activeTurnId: null, updatedAt: isoAt(1_200) }
          : null,
        latestTurn: {
          turnId: TurnId.makeUnsafe("turn-queued-mid-turn"),
          state: "completed",
          requestedAt: isoAt(1_100),
          startedAt: isoAt(1_100),
          completedAt: isoAt(1_200),
          assistantMessageId: null,
        },
        updatedAt: isoAt(1_200),
      }));

      await vi.waitFor(
        () => {
          expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(0);
          expect(
            [...document.querySelectorAll('[data-message-role="user"]')].filter((row) =>
              (row.textContent ?? "").includes(prompt),
            ),
          ).toHaveLength(1);
        },
        { timeout: 8_000, interval: 16 },
      );
      // A page hide can flush storage before the server acknowledges the send.
      flushComposerDraftStorage();
      const persistedBeforeAck = executionStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY);
      expect(persistedBeforeAck).toContain(prompt);
      expect(
        useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns,
      ).toHaveLength(1);

      dispatchBarrier.resolve();
      await vi.waitFor(() => {
        expect(
          useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns ?? [],
        ).toHaveLength(0);
      });
      expect(executionStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).not.toContain(prompt);
      sampleOnCommit = false;

      const queuedRowAndBubble = samples.filter((sample) => sample.rows > 0 && sample.bubbles > 0);
      expect(
        queuedRowAndBubble,
        `message rendered in the composer and the transcript at once: ${JSON.stringify(samples)}`,
      ).toHaveLength(0);
      // The transcript row appears exactly once, and the queued row leaves exactly once.
      expect(
        samples.filter(
          (sample, index) => index > 0 && sample.bubbles > samples[index - 1]!.bubbles,
        ),
      ).toHaveLength(1);
      expect(
        samples.filter((sample, index) => index > 0 && sample.rows < samples[index - 1]!.rows),
      ).toHaveLength(1);
      // The send never drops the running turn's Stop control.
      expect(samples.every((sample) => sample.stopButtons <= 1)).toBe(true);
      expect(samples.some((sample) => sample.stopButtons === 1)).toBe(true);

      // Nothing remounted: the composer form and editor are the original nodes.
      expect(composerForm.isConnected).toBe(true);
      expect(composerEditor.isConnected).toBe(true);
      expect(document.querySelectorAll('form[data-chat-composer-form="true"]')).toHaveLength(1);
    } finally {
      dispatchBarrier.resolve();
      await mounted.cleanup();
      restoreNativeApi();
    }
  });

  describe("a Cursor mate's chat", () => {
    const cursorSelection = { provider: "cursor", model: "auto" } as const;
    const mateSnapshot = (): OrchestrationReadModel => {
      const snapshot = createSnapshotForTargetUser({
        targetMessageId: "msg-user-cursor-mate-target" as MessageId,
        targetText: "cursor mate target",
        sessionStatus: "running",
        modelSelection: cursorSelection,
      });
      return {
        ...snapshot,
        threads: snapshot.threads.map((thread) =>
          thread.id === THREAD_ID && thread.session
            ? {
                ...thread,
                modelSelection: cursorSelection,
                session: { ...thread.session, providerName: "cursor" },
              }
            : thread,
        ),
      };
    };
    const withCursorProvider = (nextFixture: TestFixture) => {
      const providers: ServerConfig["providers"] = [
        ...nextFixture.serverConfig.providers,
        {
          provider: "cursor",
          instanceId: "cursor",
          driver: "cursor",
          status: "ready",
          available: true,
          authStatus: "authenticated",
          checkedAt: NOW_ISO,
        },
      ];
      nextFixture.serverConfig = { ...nextFixture.serverConfig, providers };
      nextFixture.providerStatusesSnapshot = providers;
    };
    // The Mates page's pane: Synara's ChatView with the mate's rows in its transcript's place.
    const MateChat = () => (
      <DeferredChatView
        threadId={THREAD_ID}
        hideHeader
        paneScopeId="mates:cursor-mate"
        deferMount={false}
        surfaceMode="single"
        isFocusedPane
        panelState={EMBEDDED_CHAT_PANEL_STATE}
        onToggleDiff={noopChatSurfaceAction}
        onToggleBrowser={noopChatSurfaceAction}
        onOpenBrowserUrl={noopChatSurfaceAction}
        onOpenTurnDiff={noopChatSurfaceAction}
        renderTranscript={() => <div data-testid="mate-rows" />}
      />
    );
    const mountMateChat = () =>
      mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: mateSnapshot(),
        configureFixture: withCursorProvider,
        routeComponent: MateChat,
      });
    const queuedRowTexts = () =>
      [...document.querySelectorAll('[data-testid="queued-follow-up-row"]')].map(
        (row) => row.textContent ?? "",
      );
    const commands = () =>
      wsRequests.map(readDispatchedCommand).filter((command) => command !== null);
    const turnStarts = () => commands().filter((command) => command.type === "thread.turn.start");
    const startedTexts = () =>
      wsRequests.map(turnStartText).filter((text): text is string => text !== null);
    const expectNoSteerOrInterrupt = () => {
      expect(turnStarts().filter((command) => command.dispatchMode === "steer")).toHaveLength(0);
      expect(commands().filter((command) => command.type === "thread.turn.interrupt")).toHaveLength(
        0,
      );
    };
    const submit = async (form: HTMLFormElement, editor: HTMLElement, prompt: string) => {
      useComposerDraftStore.getState().setPrompt(THREAD_ID, prompt);
      await vi.waitFor(() => expect(editor.textContent ?? "").toContain(prompt), {
        timeout: 8_000,
        interval: 16,
      });
      form.requestSubmit();
    };
    const endTurn = (sync: ReturnType<typeof createActiveThreadSync>, turnId: string, at: number) =>
      sync.syncActiveThread((thread) => ({
        ...thread,
        session: thread.session
          ? { ...thread.session, status: "ready", activeTurnId: null, updatedAt: isoAt(at) }
          : null,
        latestTurn: {
          turnId: TurnId.makeUnsafe(turnId),
          state: "completed",
          requestedAt: isoAt(at - 100),
          startedAt: isoAt(at - 100),
          completedAt: isoAt(at),
          assistantMessageId: null,
        },
        updatedAt: isoAt(at),
      }));
    const startTurn = (
      sync: ReturnType<typeof createActiveThreadSync>,
      turnId: string,
      at: number,
    ) =>
      sync.syncActiveThread((thread) => ({
        ...thread,
        session: thread.session
          ? {
              ...thread.session,
              status: "running",
              activeTurnId: TurnId.makeUnsafe(turnId),
              updatedAt: isoAt(at),
            }
          : null,
        latestTurn: {
          turnId: TurnId.makeUnsafe(turnId),
          state: "running",
          requestedAt: isoAt(at),
          startedAt: isoAt(at),
          completedAt: null,
          assistantMessageId: null,
        },
        updatedAt: isoAt(at),
      }));

    it("queues messages sent back to back while it works and sends them in order after each turn", async () => {
      // Even with Steer as the follow-up setting, a Cursor mate's turn is never restarted.
      localStorage.setItem("synara:app-settings:v1", JSON.stringify({ followUpBehavior: "steer" }));
      const restoreNativeApi = installDeterministicSendNativeApi();
      const mounted = await mountMateChat();
      const sync = createActiveThreadSync(fixture.snapshot);
      try {
        const form = await waitForElement(
          () => document.querySelector<HTMLFormElement>('form[data-chat-composer-form="true"]'),
          "Unable to find composer form.",
        );
        const editor = await waitForComposerEditor();
        await submit(form, editor, "first cursor follow-up");
        await vi.waitFor(() => expect(queuedRowTexts()).toHaveLength(1), {
          timeout: 8_000,
          interval: 16,
        });
        await submit(form, editor, "second cursor follow-up");
        await vi.waitFor(
          () => {
            const rows = queuedRowTexts();
            expect(rows).toHaveLength(2);
            expect(rows[0]).toContain("first cursor follow-up");
            expect(rows[1]).toContain("second cursor follow-up");
          },
          { timeout: 8_000, interval: 16 },
        );
        // The running turn keeps going: nothing sent, nothing stopped, Stop still there.
        expect(turnStarts()).toHaveLength(0);
        expectNoSteerOrInterrupt();
        expect(document.querySelector('button[aria-label="Stop generation"]')).not.toBeNull();

        // The turn ends: only the first message goes out, as a plain turn.
        endTurn(sync, "turn-cursor-running", 1_200);
        await vi.waitFor(
          () => {
            expect(startedTexts()).toHaveLength(1);
            expect(startedTexts()[0]).toContain("first cursor follow-up");
            expect(queuedRowTexts()).toHaveLength(1);
          },
          { timeout: 8_000, interval: 16 },
        );
        expect(turnStarts()[0]?.dispatchMode).toBe("queue");

        // Its turn runs and ends: then the second.
        startTurn(sync, "turn-cursor-first", 1_300);
        await new Promise<void>((resolve) => window.setTimeout(resolve, 200));
        expect(startedTexts()).toHaveLength(1);
        endTurn(sync, "turn-cursor-first", 1_400);
        await vi.waitFor(
          () => {
            expect(startedTexts()).toHaveLength(2);
            expect(startedTexts()[1]).toContain("second cursor follow-up");
            expect(queuedRowTexts()).toHaveLength(0);
          },
          { timeout: 8_000, interval: 16 },
        );
        expect(turnStarts().map((command) => command.dispatchMode)).toEqual(["queue", "queue"]);
        expectNoSteerOrInterrupt();
      } finally {
        await mounted.cleanup();
        restoreNativeApi();
      }
    });

    it("sends a message once when the turn ends while it is being sent", async () => {
      const restoreNativeApi = installDeterministicSendNativeApi();
      const mounted = await mountMateChat();
      const sync = createActiveThreadSync(fixture.snapshot);
      try {
        const form = await waitForElement(
          () => document.querySelector<HTMLFormElement>('form[data-chat-composer-form="true"]'),
          "Unable to find composer form.",
        );
        const editor = await waitForComposerEditor();
        await submit(form, editor, "cursor follow-up at turn end");
        endTurn(sync, "turn-cursor-running", 1_200);
        await vi.waitFor(
          () => {
            expect(startedTexts()).toHaveLength(1);
            expect(startedTexts()[0]).toContain("cursor follow-up at turn end");
            expect(queuedRowTexts()).toHaveLength(0);
          },
          { timeout: 8_000, interval: 16 },
        );
        await new Promise<void>((resolve) => window.setTimeout(resolve, 300));
        expect(startedTexts()).toHaveLength(1);
        expect(turnStarts()[0]?.dispatchMode).toBe("queue");
        expectNoSteerOrInterrupt();
      } finally {
        await mounted.cleanup();
        restoreNativeApi();
      }
    });

    it("sends right away while it is idle", async () => {
      const restoreNativeApi = installDeterministicSendNativeApi();
      const mounted = await mountMateChat();
      const sync = createActiveThreadSync(fixture.snapshot);
      try {
        endTurn(sync, "turn-cursor-running", 1_200);
        const form = await waitForElement(
          () => document.querySelector<HTMLFormElement>('form[data-chat-composer-form="true"]'),
          "Unable to find composer form.",
        );
        const editor = await waitForComposerEditor();
        await vi.waitFor(
          () => expect(document.querySelector('button[aria-label="Stop generation"]')).toBeNull(),
          { timeout: 8_000, interval: 16 },
        );
        await submit(form, editor, "idle cursor message");
        await vi.waitFor(
          () => {
            expect(startedTexts()).toHaveLength(1);
            expect(startedTexts()[0]).toContain("idle cursor message");
          },
          { timeout: 8_000, interval: 16 },
        );
        expect(queuedRowTexts()).toHaveLength(0);
        expect(turnStarts()[0]?.dispatchMode).toBe("queue");
      } finally {
        await mounted.cleanup();
        restoreNativeApi();
      }
    });
  });

  it("keeps the composer's Stop control through a steer's interrupt gap", async () => {
    localStorage.setItem("synara:app-settings:v1", JSON.stringify({ followUpBehavior: "steer" }));
    const prompt = "steer mid-turn prompt";
    // A live session on a provider without native mid-turn steering: the server
    // interrupts the running turn before it re-dispatches the steer, and the
    // client holds the queue through that gap.
    const cursorSelection = { provider: "cursor", model: "auto" } as const;
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-user-steer-gap-target" as MessageId,
      targetText: "steer gap target",
      sessionStatus: "running",
      modelSelection: cursorSelection,
    });
    const restoreNativeApi = installDeterministicSendNativeApi();
    type Sample = { stopButtons: number; sendButtons: number; rowCount: number };
    const samples: Sample[] = [];
    let sampleOnCommit = false;
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...snapshot,
        threads: snapshot.threads.map((thread) =>
          thread.id === THREAD_ID && thread.session
            ? {
                ...thread,
                modelSelection: cursorSelection,
                session: { ...thread.session, providerName: "cursor" },
              }
            : thread,
        ),
      },
      configureFixture: (nextFixture) => {
        const providers: ServerConfig["providers"] = [
          ...nextFixture.serverConfig.providers,
          {
            provider: "cursor",
            instanceId: "cursor",
            driver: "cursor",
            status: "ready",
            available: true,
            authStatus: "authenticated",
            checkedAt: NOW_ISO,
          },
        ];
        nextFixture.serverConfig = { ...nextFixture.serverConfig, providers };
        nextFixture.providerStatusesSnapshot = providers;
      },
      onRender: () => {
        if (!sampleOnCommit) return;
        samples.push({
          stopButtons: document.querySelectorAll('button[aria-label="Stop generation"]').length,
          sendButtons: document.querySelectorAll('button[aria-label="Send message"]').length,
          rowCount: document.querySelectorAll('[data-testid="queued-follow-up-row"]').length,
        });
      },
    });
    const sync = createActiveThreadSync(fixture.snapshot);

    try {
      const composerForm = await waitForElement(
        () => document.querySelector<HTMLFormElement>('form[data-chat-composer-form="true"]'),
        "Unable to find composer form.",
      );
      const composerEditor = await waitForComposerEditor();
      useComposerDraftStore.getState().setPrompt(THREAD_ID, prompt);
      await vi.waitFor(() => expect(composerEditor.textContent ?? "").toContain(prompt), {
        timeout: 8_000,
        interval: 16,
      });

      sampleOnCommit = true;
      composerForm.requestSubmit();

      await vi.waitFor(
        () => {
          expect(
            wsRequests.some((request) => readDispatchedCommand(request)?.dispatchMode === "steer"),
            "steer should dispatch a steered turn start",
          ).toBe(true);
        },
        { timeout: 8_000, interval: 16 },
      );

      // The steer interrupt lands: no live turn for a moment while the provider
      // restarts. The composer must keep Stop instead of flashing an idle Send.
      sync.syncActiveThread((thread) => ({
        ...thread,
        session: thread.session
          ? { ...thread.session, status: "ready", activeTurnId: null, updatedAt: isoAt(1_250) }
          : null,
        latestTurn: {
          turnId: TurnId.makeUnsafe("turn-steer-before"),
          state: "completed",
          requestedAt: isoAt(1_100),
          startedAt: isoAt(1_100),
          completedAt: isoAt(1_250),
          assistantMessageId: null,
        },
        updatedAt: isoAt(1_250),
      }));
      await new Promise<void>((resolve) => window.setTimeout(resolve, 300));
      expect(document.querySelector('button[aria-label="Stop generation"]')).not.toBeNull();
      expect(document.querySelector('button[aria-label="Send message"]')).toBeNull();

      // The steered turn goes live; Stop stays put.
      sync.syncActiveThread((thread) => ({
        ...thread,
        session: thread.session
          ? {
              ...thread.session,
              status: "running",
              activeTurnId: TurnId.makeUnsafe("turn-steer-after"),
              updatedAt: isoAt(1_300),
            }
          : null,
        latestTurn: {
          turnId: TurnId.makeUnsafe("turn-steer-after"),
          state: "running",
          requestedAt: isoAt(1_300),
          startedAt: isoAt(1_300),
          completedAt: null,
          assistantMessageId: null,
        },
        updatedAt: isoAt(1_300),
      }));
      await new Promise<void>((resolve) => window.setTimeout(resolve, 300));
      sampleOnCommit = false;

      expect(document.querySelector('button[aria-label="Stop generation"]')).not.toBeNull();
      expect(
        samples.filter((sample) => sample.sendButtons > 0),
        `an idle send button appeared mid-steer: ${JSON.stringify(samples)}`,
      ).toHaveLength(0);
      expect(samples.every((sample) => sample.stopButtons > 0)).toBe(true);
      // The steer never re-enters the queue it came from.
      expect(samples.every((sample) => sample.rowCount === 0)).toBe(true);
      expect(composerForm.isConnected).toBe(true);
      expect(composerEditor.isConnected).toBe(true);
    } finally {
      await mounted.cleanup();
      restoreNativeApi();
      localStorage.removeItem("synara:app-settings:v1");
    }
  });

  it("keeps queued follow-ups when you switch threads and come back", async () => {
    useComposerDraftStore.getState().setPrompt(THREAD_ID, "queue survives thread switch");

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: addThreadToSnapshot(
        createSnapshotForTargetUser({
          targetMessageId: "msg-user-running-queue-switch" as MessageId,
          targetText: "running queue switch target",
          sessionStatus: "running",
        }),
        OTHER_THREAD_ID,
      ),
    });
    try {
      const composerForm = await waitForElement(
        () => document.querySelector<HTMLFormElement>('form[data-chat-composer-form="true"]'),
        "Unable to find composer form.",
      );
      composerForm.requestSubmit();

      await vi.waitFor(
        () => {
          expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(1);
          expect(document.body.textContent).toContain("queue survives thread switch");
          expect(document.body.textContent).toContain("Steer");
          expect(document.querySelector('button[aria-label="Stop generation"]')).not.toBeNull();
        },
        { timeout: 8_000, interval: 16 },
      );

      await mounted.router.navigate({
        to: "/$threadId",
        params: { threadId: OTHER_THREAD_ID },
      });
      await waitForLayout();

      await vi.waitFor(
        () => {
          expect(mounted.router.state.location.pathname).toBe(`/${OTHER_THREAD_ID}`);
          expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(0);
        },
        { timeout: 8_000, interval: 16 },
      );

      await mounted.router.navigate({
        to: "/$threadId",
        params: { threadId: THREAD_ID },
      });
      await waitForLayout();

      await vi.waitFor(
        () => {
          expect(mounted.router.state.location.pathname).toBe(`/${THREAD_ID}`);
          expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(1);
          expect(document.body.textContent).toContain("queue survives thread switch");
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("marks a chat back from snooze as seen once it is opened", async () => {
    const base = createSnapshotForTargetUser({
      targetMessageId: "msg-snooze-return" as MessageId,
      targetText: "Snoozed chat",
    });
    const finishedTurn = {
      turnId: TurnId.makeUnsafe("turn-snooze-return"),
      state: "completed" as const,
      requestedAt: isoAt(-700),
      startedAt: isoAt(-690),
      completedAt: isoAt(-600),
      assistantMessageId: null,
    };
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: addThreadToSnapshot(
        {
          ...base,
          threads: base.threads.map((thread) =>
            thread.id === THREAD_ID ? { ...thread, latestTurn: finishedTurn } : thread,
          ),
        },
        OTHER_THREAD_ID,
      ),
      initialEntry: `/${OTHER_THREAD_ID}`,
    });
    try {
      await waitForLayout();
      // The reminder fires while another chat is open: THREAD_ID returns unread. The server
      // clock is ahead of this one, so a visit stamped with this clock's now stays before it.
      const reminderAt = new Date(Date.now() + 60_000).toISOString();
      fixture.snapshot = {
        ...fixture.snapshot,
        snapshotSequence: fixture.snapshot.snapshotSequence + 1,
        threads: fixture.snapshot.threads.map((thread) =>
          thread.id === THREAD_ID
            ? { ...thread, snoozedUntil: null, snoozeReminderAt: reminderAt, updatedAt: reminderAt }
            : thread,
        ),
      };
      useStore.getState().syncServerReadModel(fixture.snapshot);
      const returnedChat = () => useStore.getState().sidebarThreadSummaryById[THREAD_ID]!;
      expect(hasUnseenSnoozeReturn(returnedChat())).toBe(true);

      await mounted.router.navigate({ to: "/$threadId", params: { threadId: THREAD_ID } });
      await vi.waitFor(() => expect(hasUnseenSnoozeReturn(returnedChat())).toBe(false));
    } finally {
      await mounted.cleanup();
    }
  });

  it.each(["ready", "running"] as const)(
    "preserves the prompt and attachments when image storage is unavailable (%s session)",
    async (sessionStatus) => {
      const restoreNativeApi = installDeterministicSendNativeApi();
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: createSnapshotForTargetUser({
          targetMessageId: "msg-user-unavailable-image-storage" as MessageId,
          targetText: "image storage failure target",
          sessionStatus,
        }),
      });
      const open = indexedDB.open.bind(indexedDB);
      const blobStorage =
        sessionStatus === "running"
          ? vi.spyOn(indexedDB, "open").mockImplementation((name, version) => {
              if (name.includes("synara-composer-images")) {
                throw new DOMException("Temporary image storage failure", "UnknownError");
              }
              return open(name, version);
            })
          : undefined;
      const draftStore = useComposerDraftStore.getState();
      const prompt = "Keep this draft when image storage fails";
      const image = createComposerImage({
        id: "live-image-storage-failure",
        previewUrl: "blob:live-image-storage-failure",
      });
      const restored = {
        id: "pending-image-storage-failure",
        name: "pending.png",
        mimeType: "image/png",
        sizeBytes: 3,
        blobKey: "pending-image-storage-failure",
      };

      try {
        draftStore.setPrompt(THREAD_ID, prompt);
        if (sessionStatus === "ready") {
          const blobKey = await persistComposerImageBlob({
            threadId: THREAD_ID,
            imageId: image.id,
            file: image.file,
          });
          useComposerDraftStore.setState((state) => ({
            draftsByThreadId: {
              ...state.draftsByThreadId,
              [THREAD_ID]: {
                ...state.draftsByThreadId[THREAD_ID]!,
                persistedAttachments: [
                  {
                    id: image.id,
                    name: image.name,
                    mimeType: image.mimeType,
                    sizeBytes: image.sizeBytes,
                    blobKey,
                  },
                  restored,
                ],
              },
            },
          }));
          // The coordinator has restored the available image; the other must
          // remain visible and removable despite having no bytes.
          await vi.waitFor(() =>
            expect(
              useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.images,
            ).toHaveLength(1),
          );
        } else {
          draftStore.addImage(THREAD_ID, image);
        }
        const form = await waitForElement(
          () => document.querySelector<HTMLFormElement>('form[data-chat-composer-form="true"]'),
          "Unable to find composer form.",
        );
        form.requestSubmit();

        await vi.waitFor(() => {
          expect(document.body.textContent).toContain(
            sessionStatus === "ready"
              ? "Could not restore saved images."
              : "Could not save queued images.",
          );
          const draft = useComposerDraftStore.getState().draftsByThreadId[THREAD_ID];
          expect(draft?.prompt).toBe(prompt);
          expect(draft?.images.map((image) => image.id)).toEqual([image.id]);
          expect(draft?.queuedTurns).toHaveLength(0);
          expect(wsRequests.some((request) => turnStartText(request)?.includes(prompt))).toBe(
            false,
          );
          if (sessionStatus === "ready")
            expect(draft?.persistedAttachments).toContainEqual(restored);
        });

        if (sessionStatus === "ready") {
          await page.getByRole("button", { name: "Remove pending.png" }).click();
          form.requestSubmit();
          await vi.waitFor(() => {
            const request = wsRequests.find((candidate) =>
              turnStartText(candidate)?.includes(prompt),
            );
            expect(request && readDispatchedCommand(request)).toMatchObject({
              message: { attachments: [expect.objectContaining({ name: image.name })] },
            });
          });
        }
      } finally {
        blobStorage?.mockRestore();
        await mounted.cleanup();
        restoreNativeApi();
      }
    },
  );

  async function checkQueuedFollowUpRestore(handedOff: boolean, missingImage = false) {
    const queuedImage = createComposerImage({
      id: "queued-image-1",
      previewUrl: "blob:queued-image-1",
      name: "queued-image.png",
    });
    const firstQueuedPrompt = "first queued prompt with image";
    const secondQueuedPrompt = "second queued prompt stays queued";

    const baseSnapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-user-running-edit-queue" as MessageId,
      targetText: "running edit queue target",
      sessionStatus: "running",
    });
    const snapshot: OrchestrationReadModel = handedOff
      ? {
          ...baseSnapshot,
          threads: baseSnapshot.threads.map((thread) => ({
            ...thread,
            modelSelection: { provider: "opencode", model: "opencode-model" },
            session: { ...thread.session!, providerName: "opencode" },
          })),
        }
      : baseSnapshot;
    const restoredRuntimeModes: Array<string | null | undefined> = [];
    const unsubscribe = useComposerDraftStore.subscribe((state) => {
      const draft = state.draftsByThreadId[THREAD_ID];
      if (draft?.prompt === firstQueuedPrompt) restoredRuntimeModes.push(draft.runtimeMode);
    });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot,
    });

    try {
      useComposerDraftStore.getState().enqueueQueuedTurn(THREAD_ID, {
        ...createQueuedChatTurn({
          id: "queued-turn-1",
          prompt: firstQueuedPrompt,
          images: [queuedImage],
          runtimeMode: handedOff ? "auto" : "full-access",
        }),
        ...(missingImage
          ? {
              pendingBlobImages: [
                {
                  id: "missing",
                  name: "missing.png",
                  mimeType: "image/png",
                  sizeBytes: 8,
                  blobKey: "missing-key",
                },
              ],
              missingBlobImageKeys: ["missing-key"],
            }
          : {}),
      });
      useComposerDraftStore
        .getState()
        .enqueueQueuedTurn(
          THREAD_ID,
          createQueuedChatTurn({ id: "queued-turn-2", prompt: secondQueuedPrompt }),
        );

      await vi.waitFor(
        () => {
          expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(2);
        },
        { timeout: 8_000, interval: 16 },
      );

      const actionButtons = document.querySelectorAll<HTMLButtonElement>(
        'button[aria-label="Queued follow-up actions"]',
      );
      await page.getByRole("button", { name: "Steer", exact: true }).first().hover();
      await expect
        .element(page.getByText("Send this follow-up now to redirect the current work."))
        .toHaveTextContent(
          "Send this follow-up now to redirect the current work. If native steering is unavailable, stop the current turn and start a new one.",
        );
      expect(
        document.querySelectorAll('button[aria-label="Delete queued follow-up"]'),
      ).toHaveLength(2);
      actionButtons[0]?.click();

      const editMenuItem = await waitForElement(
        () =>
          Array.from(document.querySelectorAll<HTMLElement>('[data-slot="menu-item"]')).find(
            (item) => item.textContent?.trim() === "Edit queued follow-up",
          ) ?? null,
        "Unable to find edit queued follow-up menu item.",
      );
      expect(document.querySelectorAll('[data-slot="menu-item"]')).toHaveLength(1);
      editMenuItem.click();

      await vi.waitFor(
        () => {
          const queuedRows = document.querySelectorAll<HTMLElement>(
            '[data-testid="queued-follow-up-row"]',
          );
          expect(queuedRows).toHaveLength(1);
          expect(queuedRows[0]?.textContent ?? "").toContain(secondQueuedPrompt);
          expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(
            firstQueuedPrompt,
          );
          expect(
            useComposerDraftStore
              .getState()
              .draftsByThreadId[THREAD_ID]?.images.map((image) => image.name),
          ).toEqual(["queued-image.png"]);
          // The restored image renders as a thumbnail chip whose filename lives in
          // its accessible label/title, not in text content.
          expect(document.querySelector('[aria-label="Preview queued-image.png"]')).not.toBeNull();
          if (handedOff) {
            expect(
              useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.activeProvider,
            ).toBe("opencode");
            expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.runtimeMode).toBe(
              "approval-required",
            );
            expect(restoredRuntimeModes).not.toContain("auto");
          }
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      unsubscribe();
      await mounted.cleanup();
    }
  }

  it.each([false, true])(
    "editing a queued follow-up restores its content and compatible settings (handed off=%s)",
    checkQueuedFollowUpRestore,
  );

  it("editing a queued follow-up can recover the prompt and surviving image after a missing blob", async () => {
    await checkQueuedFollowUpRestore(false, true);
  });

  it("auto-dispatches a queued turn without wiping the live composer draft", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi();
    const queuedPrompt = "queued prompt that should auto-send";
    const draftBeingTyped = "draft the user is still typing";

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-auto-dispatch-target" as MessageId,
        targetText: "auto dispatch target",
        // Idle session so the auto-dispatch effect (gated on phase !== "running")
        // drains the queue, mirroring a turn that just finished.
        sessionStatus: "ready",
      }),
    });

    try {
      // The user is mid-draft in the composer while a turn-completion drain fires.
      useComposerDraftStore.getState().setPrompt(THREAD_ID, draftBeingTyped);
      useComposerDraftStore
        .getState()
        .enqueueQueuedTurn(
          THREAD_ID,
          createQueuedChatTurn({ id: "queued-turn-auto", prompt: queuedPrompt }),
        );

      await vi.waitFor(
        () => {
          const turnStartRequest = wsRequests.find(
            (request) =>
              request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
              typeof request.command === "object" &&
              request.command !== null &&
              "type" in request.command &&
              request.command.type === "thread.turn.start" &&
              "threadId" in request.command &&
              request.command.threadId === THREAD_ID &&
              "message" in request.command &&
              typeof request.command.message === "object" &&
              request.command.message !== null &&
              "text" in request.command.message &&
              typeof request.command.message.text === "string" &&
              request.command.message.text.includes(queuedPrompt),
          );
          expect(turnStartRequest).toBeTruthy();
          // Queue drained...
          expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(0);
          // ...but the in-progress composer draft is left untouched.
          expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(
            draftBeingTyped,
          );
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
      restoreNativeApi();
    }
  });

  describe("queue paused by Stop", () => {
    const queuedPrompt = "queued prompt held after stop";
    const stoppedTurnId = TurnId.makeUnsafe("turn-stopped-by-user");

    const sentQueuedPrompt = () =>
      wsRequests.some((request) => turnStartText(request)?.includes(queuedPrompt) === true);

    async function mountPausedQueue(
      kind: "chat" | "plan-follow-up" = "chat",
      sessionStatus: OrchestrationSessionStatus = "ready",
    ) {
      const baseSnapshot =
        kind === "plan-follow-up"
          ? createSnapshotWithSettledPlanAwaitingFollowUp()
          : createSnapshotForTargetUser({
              targetMessageId: "msg-user-paused-queue-target" as MessageId,
              targetText: "paused queue target",
              sessionStatus,
            });
      const snapshot: OrchestrationReadModel = {
        ...baseSnapshot,
        threads: baseSnapshot.threads.map((thread) =>
          thread.id === THREAD_ID
            ? {
                ...thread,
                // A stopped provider process leaves its turn failed and session closed.
                latestTurn: {
                  turnId: stoppedTurnId,
                  state: sessionStatus === "stopped" ? "error" : "completed",
                  requestedAt: NOW_ISO,
                  startedAt: NOW_ISO,
                  completedAt: NOW_ISO,
                  assistantMessageId: null,
                },
              }
            : thread,
        ),
      };
      const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
      const queuedTurn = createQueuedChatTurn({ id: randomUUID(), prompt: queuedPrompt });
      useComposerDraftStore
        .getState()
        .enqueueQueuedTurn(
          THREAD_ID,
          kind === "plan-follow-up"
            ? { ...queuedTurn, kind, text: queuedPrompt, interactionMode: "plan" }
            : queuedTurn,
        );
      if (kind === "plan-follow-up") {
        useComposerDraftStore.getState().setInteractionMode(THREAD_ID, "plan");
      }
      if (sessionStatus !== "stopped") {
        // Same tick as the enqueue: the Stop action recorded this turn before it settled.
        useComposerDraftStore.getState().pauseQueuedTurnsAfterStop(THREAD_ID, stoppedTurnId);
      }

      await vi.waitFor(
        () => {
          const notice = document.querySelector('[data-testid="queued-follow-up-paused-notice"]');
          expect(notice?.textContent).toContain("Queue paused");
          expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(1);
        },
        { timeout: 8_000, interval: 16 },
      );
      // Give the drain a few frames: a held queue must not send on its own.
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(sentQueuedPrompt()).toBe(false);
      return mounted;
    }

    it("holds the queue with a notice and sends it after Resume", async () => {
      const restoreNativeApi = installDeterministicSendNativeApi();
      const mounted = await mountPausedQueue();
      try {
        await page.getByRole("button", { name: "Resume", exact: true }).click();

        await vi.waitFor(
          () => {
            expect(sentQueuedPrompt()).toBe(true);
            expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(
              0,
            );
          },
          { timeout: 8_000, interval: 16 },
        );
        expect(
          useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queueStoppedTurnId ?? null,
        ).toBe(null);
      } finally {
        await mounted.cleanup();
        restoreNativeApi();
      }
    });

    it("restarts a queued turn after the provider session closed and only after Resume", async () => {
      const restoreNativeApi = installDeterministicSendNativeApi();
      const mounted = await mountPausedQueue("chat", "stopped");
      try {
        emitWsTransportState("closed");
        await page.getByRole("button", { name: "Resume", exact: true }).click();
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(wsRequests.some((request) => turnStartText(request)?.includes(queuedPrompt))).toBe(
          false,
        );
        expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(1);

        emitWsTransportState("open");
        await vi.waitFor(() => {
          expect(
            wsRequests.filter((request) => turnStartText(request)?.includes(queuedPrompt)),
          ).toHaveLength(1);
          expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(0);
        });
      } finally {
        emitWsTransportState("open");
        await mounted.cleanup();
        restoreNativeApi();
      }
    });

    it.each(["chat", "plan-follow-up"] as const)(
      "sends a %s typed by hand first and releases the stop pause",
      async (kind) => {
        const restoreNativeApi = installDeterministicSendNativeApi();
        const mounted = await mountPausedQueue(kind);
        const manualPrompt = "message typed while the queue is paused";
        try {
          useComposerDraftStore.getState().setPrompt(THREAD_ID, manualPrompt);
          const composerEditor = await waitForComposerEditor();
          await vi.waitFor(() => expect(composerEditor.textContent ?? "").toContain(manualPrompt), {
            timeout: 8_000,
            interval: 16,
          });
          if (kind === "plan-follow-up") {
            await userEvent.click(composerEditor);
            await userEvent.keyboard("{Enter}");
          } else {
            const sendButton = await waitForSendButton();
            await vi.waitFor(() => expect(sendButton.disabled).toBe(false), {
              timeout: 8_000,
              interval: 16,
            });
            sendButton.click();
          }

          await vi.waitFor(() => {
            expect(
              wsRequests.some((request) => turnStartText(request)?.includes(manualPrompt) === true),
            ).toBe(true);
          });
          await vi.waitFor(
            () => {
              expect(
                wsRequests.some(
                  (request) => turnStartText(request)?.includes(manualPrompt) === true,
                ),
              ).toBe(true);
              expect(
                useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queueStoppedTurnId ??
                  null,
              ).toBe(null);
            },
            { timeout: 8_000, interval: 16 },
          );
          // The typed message goes first; the queued one waits for that turn to end.
          expect(sentQueuedPrompt()).toBe(false);
        } finally {
          await mounted.cleanup();
          restoreNativeApi();
        }
      },
    );

    it("preserves the last queued item and stop hold when Steer fails", async () => {
      const sendBarrier = deferred<void>();
      let rejectFirstStart = true;
      const restoreNativeApi = installDeterministicSendNativeApi({
        beforeTurnStart: async () => {
          await sendBarrier.promise;
          if (rejectFirstStart) {
            rejectFirstStart = false;
            throw new Error("Turn start failed for test.");
          }
        },
      });
      const mounted = await mountPausedQueue();
      const readDraft = () => useComposerDraftStore.getState().draftsByThreadId[THREAD_ID];
      const originalQueue = readDraft()!.queuedTurns;
      const queuedRows = () => document.querySelectorAll('[data-testid="queued-follow-up-row"]');
      const transcriptRows = () =>
        [...document.querySelectorAll('[data-message-role="user"]')].filter((row) =>
          (row.textContent ?? "").includes(queuedPrompt),
        );
      const matchingStarts = () =>
        wsRequests.filter((request) => turnStartText(request)?.includes(queuedPrompt));
      try {
        const steer = page.getByRole("button", { name: "Steer", exact: true }).first();
        await steer.click();
        await vi.waitFor(() => {
          expect(matchingStarts()).toHaveLength(1);
          expect(queuedRows()).toHaveLength(0);
          expect(transcriptRows()).toHaveLength(1);
        });
        // Keep the backing queue and Stop hold until the in-flight steer is acknowledged.
        expect(readDraft()?.queuedTurns).toEqual(originalQueue);
        expect(readDraft()?.queueStoppedTurnId).toBe(stoppedTurnId);
        flushComposerDraftStorage();
        expect(executionStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).toContain(queuedPrompt);
        const acquired = tryBeginQueuedComposerAutoDispatch(THREAD_ID);
        if (acquired) endQueuedComposerAutoDispatch(THREAD_ID);
        expect(acquired).toBe(false);

        sendBarrier.resolve();
        await vi.waitFor(() => {
          expect(document.body.textContent).toContain("Turn start failed for test.");
          expect(queuedRows()).toHaveLength(1);
          expect(transcriptRows()).toHaveLength(0);
        });
        expect(readDraft()?.queuedTurns).toEqual(originalQueue);
        expect(readDraft()?.queueStoppedTurnId).toBe(stoppedTurnId);
        expect(matchingStarts()).toHaveLength(1);

        await page.getByRole("button", { name: "Resume", exact: true }).click();
        await vi.waitFor(
          () => {
            expect(matchingStarts()).toHaveLength(2);
            expect(readDraft()?.queuedTurns ?? []).toHaveLength(0);
            expect(readDraft()?.queueStoppedTurnId ?? null).toBeNull();
            expect(queuedRows()).toHaveLength(0);
            expect(transcriptRows()).toHaveLength(1);
          },
          { timeout: 8_000, interval: 16 },
        );
        expect(executionStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).not.toContain(queuedPrompt);
      } finally {
        sendBarrier.resolve();
        await mounted.cleanup();
        restoreNativeApi();
      }
    });

    it("releases the stop hold after a queued plan follow-up Steer succeeds", async () => {
      const restoreNativeApi = installDeterministicSendNativeApi();
      const mounted = await mountPausedQueue("plan-follow-up");
      const queuedTurn =
        useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]!.queuedTurns[0]!;
      useComposerDraftStore
        .getState()
        .enqueueQueuedTurn(THREAD_ID, { ...queuedTurn, id: "remaining-plan-follow-up" });
      try {
        await page.getByRole("button", { name: "Steer", exact: true }).first().click();
        await vi.waitFor(() => {
          expect(
            useComposerDraftStore
              .getState()
              .draftsByThreadId[THREAD_ID]?.queuedTurns.map((turn) => turn.id),
          ).toEqual(["remaining-plan-follow-up"]);
          expect(
            useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queueStoppedTurnId ??
              null,
          ).toBe(null);
        });
        expect(
          wsRequests.filter((request) => turnStartText(request)?.includes(queuedPrompt)),
        ).toHaveLength(1);
      } finally {
        await mounted.cleanup();
        restoreNativeApi();
      }
    });

    it("restores a rejected mid-queue steer to its place", async () => {
      let releaseSend!: () => void;
      const sendBarrier = new Promise<void>((resolve) => {
        releaseSend = resolve;
      });
      const restoreNativeApi = installDeterministicSendNativeApi({
        beforeTurnStart: () => sendBarrier,
        rejectTurnStart: true,
      });
      const mounted = await mountPausedQueue();
      const firstQueued =
        useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]!.queuedTurns[0]!;
      const secondEntry = createQueuedChatTurn({ id: "queue-mid-2", prompt: "second queued item" });
      const thirdEntry = createQueuedChatTurn({ id: "queue-mid-3", prompt: "third queued item" });
      try {
        useComposerDraftStore.getState().enqueueQueuedTurn(THREAD_ID, secondEntry);
        useComposerDraftStore.getState().enqueueQueuedTurn(THREAD_ID, thirdEntry);
        await vi.waitFor(
          () =>
            expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(
              3,
            ),
          { timeout: 8_000, interval: 16 },
        );

        await page.getByRole("button", { name: "Steer", exact: true }).nth(2).click();
        await vi.waitFor(
          () =>
            expect(
              wsRequests.some(
                (request) => turnStartText(request)?.includes("third queued item") === true,
              ),
            ).toBe(true),
          { timeout: 8_000, interval: 16 },
        );
        expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(2);

        releaseSend();
        await vi.waitFor(() =>
          expect(document.body.textContent).toContain("Turn start failed for test."),
        );

        // The rejected turn returns to its own place, not to the head of the queue.
        expect(
          useComposerDraftStore
            .getState()
            .draftsByThreadId[THREAD_ID]?.queuedTurns.map((turn) => turn.id),
        ).toEqual([firstQueued.id, secondEntry.id, thirdEntry.id]);
      } finally {
        releaseSend();
        await mounted.cleanup();
        restoreNativeApi();
      }
    });

    it("preserves a newer Stop and a replacement queued item while Steer completes", async () => {
      let releaseSend!: () => void;
      const sendBarrier = new Promise<void>((resolve) => {
        releaseSend = resolve;
      });
      const restoreNativeApi = installDeterministicSendNativeApi({
        beforeTurnStart: () => sendBarrier,
      });
      const mounted = await mountPausedQueue();
      const queuedTurn =
        useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]!.queuedTurns[0]!;
      const newerStoppedTurnId = TurnId.makeUnsafe("newer-stop-while-steering");
      try {
        await page.getByRole("button", { name: "Steer", exact: true }).first().click();
        await vi.waitFor(() => expect(sentQueuedPrompt()).toBe(true));
        useComposerDraftStore
          .getState()
          .enqueueQueuedTurn(THREAD_ID, { ...queuedTurn, id: "edited-queued-turn" });
        useComposerDraftStore.getState().removeQueuedTurn(THREAD_ID, queuedTurn.id);
        useComposerDraftStore.getState().pauseQueuedTurnsAfterStop(THREAD_ID, newerStoppedTurnId);
        releaseSend();
        await vi.waitFor(() => {
          const acquired = tryBeginQueuedComposerAutoDispatch(THREAD_ID);
          if (acquired) endQueuedComposerAutoDispatch(THREAD_ID);
          expect(acquired).toBe(true);
        });
        // Let the accepted turn and its draft effects settle before inspecting newer controls.
        await waitForLayout();
        expect(
          useComposerDraftStore
            .getState()
            .draftsByThreadId[THREAD_ID]?.queuedTurns.map((turn) => turn.id),
        ).toEqual(["edited-queued-turn"]);
        expect(
          useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queueStoppedTurnId,
        ).toBe(newerStoppedTurnId);
        expect(
          wsRequests.filter((request) => turnStartText(request)?.includes(queuedPrompt)),
        ).toHaveLength(1);
      } finally {
        releaseSend();
        await mounted.cleanup();
        restoreNativeApi();
      }
    });
  });

  it("auto-dispatches a queued chat turn as a chat message even while a plan follow-up is pending", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi();
    const queuedPrompt = "queued chat turn that must stay a chat message";
    const queuedImage = createComposerImage({
      id: "queued-plan-image-1",
      previewUrl: "blob:queued-plan-image-1",
      name: "queued-plan-image.png",
    });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      // Plan mode, settled turn, actionable proposed plan -> the live composer is
      // showing the plan follow-up prompt at the moment the queue drains.
      snapshot: createSnapshotWithSettledPlanAwaitingFollowUp(),
    });

    try {
      await waitForComposerEditor();
      // Make the live composer's interaction mode explicitly "plan" so the
      // plan-follow-up branch in onSend is live. The queued chat turn below
      // carries its own "default" mode and an image attachment, both of which the
      // misroute (onSubmitPlanFollowUp) would discard.
      useComposerDraftStore.getState().setInteractionMode(THREAD_ID, "plan");
      useComposerDraftStore.getState().enqueueQueuedTurn(
        THREAD_ID,
        createQueuedChatTurn({
          id: "queued-turn-plan-chat",
          prompt: queuedPrompt,
          images: [queuedImage],
        }),
      );

      await vi.waitFor(
        () => {
          const turnStartRequest = wsRequests.find(
            (request) =>
              request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
              typeof request.command === "object" &&
              request.command !== null &&
              "type" in request.command &&
              request.command.type === "thread.turn.start" &&
              "threadId" in request.command &&
              request.command.threadId === THREAD_ID &&
              "message" in request.command &&
              typeof request.command.message === "object" &&
              request.command.message !== null &&
              "text" in request.command.message &&
              typeof request.command.message.text === "string" &&
              request.command.message.text.includes(queuedPrompt),
          );
          expect(turnStartRequest).toBeTruthy();
          const command = turnStartRequest!.command as {
            interactionMode?: unknown;
            message?: { attachments?: Array<{ type?: unknown; name?: unknown }> };
          };
          // Dispatched as a normal chat turn: it keeps the queued turn's own
          // "default" interaction mode rather than being coerced to "plan" by the
          // plan-follow-up path.
          expect(command.interactionMode).toBe("default");
          // ...and the queued image survives instead of being dropped to [].
          const attachments = command.message?.attachments ?? [];
          expect(attachments).toHaveLength(1);
          expect(attachments[0]?.type).toBe("image");
          expect(attachments[0]?.name).toBe("queued-plan-image.png");
          // Queue drained.
          expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(0);
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
      restoreNativeApi();
    }
  });

  it("auto-dispatches only the queue head until the previous turn is live", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi();
    const firstQueuedPrompt = "queued follow-up A stays the only dispatch";
    const secondQueuedPrompt = "queued follow-up B must wait for the live turn";
    let currentSnapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-user-queued-gap-target" as MessageId,
      targetText: "queued gap target",
      sessionStatus: "running",
    });

    const enqueueQueuedChatTurn = (id: string, prompt: string) => {
      useComposerDraftStore
        .getState()
        .enqueueQueuedTurn(THREAD_ID, createQueuedChatTurn({ id, prompt }));
    };

    const turnStartCommands = () =>
      wsRequests.flatMap((request) => {
        if (request._tag !== ORCHESTRATION_WS_METHODS.dispatchCommand) {
          return [];
        }
        const command = request.command;
        if (
          typeof command !== "object" ||
          command === null ||
          !("type" in command) ||
          command.type !== "thread.turn.start"
        ) {
          return [];
        }
        return [
          command as {
            threadId?: unknown;
            message?: { messageId?: unknown; text?: unknown };
          },
        ];
      });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: currentSnapshot,
    });

    const syncActiveThread = (
      update: (
        thread: OrchestrationReadModel["threads"][number],
      ) => OrchestrationReadModel["threads"][number],
    ) => {
      currentSnapshot = {
        ...currentSnapshot,
        snapshotSequence: currentSnapshot.snapshotSequence + 1,
        threads: currentSnapshot.threads.map((thread) =>
          thread.id === THREAD_ID ? update(thread) : thread,
        ),
        updatedAt: isoAt(currentSnapshot.snapshotSequence + 1_200),
      };
      fixture = { ...fixture, snapshot: currentSnapshot };
      useStore.getState().syncServerReadModel(currentSnapshot);
    };

    try {
      enqueueQueuedChatTurn("queued-turn-gap-a", firstQueuedPrompt);
      enqueueQueuedChatTurn("queued-turn-gap-b", secondQueuedPrompt);

      await vi.waitFor(
        () => {
          expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(2);
        },
        { timeout: 8_000, interval: 16 },
      );

      syncActiveThread((thread) => ({
        ...thread,
        session: thread.session
          ? {
              ...thread.session,
              status: "ready",
              activeTurnId: null,
              updatedAt: isoAt(1_200),
            }
          : null,
        updatedAt: isoAt(1_200),
      }));

      const firstCommand = await vi.waitFor(
        () => {
          const match = turnStartCommands().find((command) =>
            String(command.message?.text ?? "").includes(firstQueuedPrompt),
          );
          expect(match, "first queued turn should auto-dispatch").toBeTruthy();
          return match!;
        },
        { timeout: 8_000, interval: 16 },
      );
      const sentMessageId = String(firstCommand.message?.messageId ?? "");
      expect(sentMessageId, "dispatched user message id").not.toBe("");

      const requestedTurnId = TurnId.makeUnsafe("turn-queued-gap");
      syncActiveThread((thread) => ({
        ...thread,
        messages: [
          ...thread.messages,
          {
            id: MessageId.makeUnsafe(sentMessageId),
            role: "user" as const,
            text: firstQueuedPrompt,
            turnId: requestedTurnId,
            streaming: false,
            source: "native" as const,
            createdAt: isoAt(1_300),
            updatedAt: isoAt(1_300),
          },
        ],
        latestTurn: {
          turnId: requestedTurnId,
          state: "running",
          requestedAt: isoAt(1_300),
          startedAt: null,
          completedAt: null,
          assistantMessageId: null,
        },
        session: thread.session
          ? {
              ...thread.session,
              status: "ready",
              activeTurnId: null,
              updatedAt: isoAt(1_300),
            }
          : null,
        updatedAt: isoAt(1_300),
      }));

      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 500);
      });

      expect(turnStartCommands()).toHaveLength(1);
      expect(String(turnStartCommands()[0]?.message?.text ?? "")).toContain(firstQueuedPrompt);
      expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(1);
      expect(document.body.textContent).toContain(secondQueuedPrompt);

      syncActiveThread((thread) => ({
        ...thread,
        latestTurn: thread.latestTurn
          ? {
              ...thread.latestTurn,
              startedAt: isoAt(1_301),
            }
          : thread.latestTurn,
        session: thread.session
          ? {
              ...thread.session,
              status: "running",
              activeTurnId: requestedTurnId,
              updatedAt: isoAt(1_301),
            }
          : null,
        updatedAt: isoAt(1_301),
      }));

      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 400);
      });

      expect(turnStartCommands()).toHaveLength(1);
      expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(1);
      expect(document.body.textContent).toContain(secondQueuedPrompt);
    } finally {
      await mounted.cleanup();
      restoreNativeApi();
    }
  });

  it.each([
    { envMode: "local", intent: "send" },
    { envMode: "worktree", intent: "send" },
    { envMode: "worktree", intent: "compose" },
  ] as const)(
    "moves a selected quote through the mini composer ($envMode, $intent)",
    async ({ envMode, intent }) => {
      const restoreNativeApi = installDeterministicSendNativeApi();
      const snapshot = createSnapshotForTargetUser({
        targetMessageId: "msg-user-selection-composer" as MessageId,
        targetText: "Selection composer test",
      });
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: {
          ...snapshot,
          threads: snapshot.threads.map((thread) => ({
            ...thread,
            messages: thread.messages.slice(-2),
          })),
        },
      });
      try {
        useComposerDraftStore.getState().setPrompt(THREAD_ID, "Keep the current draft");
        const composerEditor = await waitForComposerEditor();
        await vi.waitFor(() =>
          expect(composerEditor.textContent).toContain("Keep the current draft"),
        );
        await waitForLayout();
        const source = page.getByText("assistant filler 21", { exact: true });
        await expect.element(source).toBeVisible();
        expect(source.element().closest("[data-assistant-message-id]")).not.toBeNull();
        await source.click();
        const sourceNode = source.element();
        const range = document.createRange();
        range.selectNodeContents(sourceNode);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
        const rect = range.getBoundingClientRect();
        sourceNode.dispatchEvent(
          new MouseEvent("mouseup", {
            bubbles: true,
            clientX: rect.right,
            clientY: rect.bottom,
          }),
        );
        await expect
          .element(page.getByRole("button", { name: "Add to new Chat", exact: true }))
          .toBeVisible();
        await page.getByRole("button", { name: "Add to new Chat", exact: true }).click();
        const miniInput = page.getByRole("textbox", { name: "Message for new chat" });
        await expect.element(miniInput).toHaveFocus();
        await miniInput.fill("Explain this selected passage");
        const miniComposer = page.getByRole("dialog", { name: "New chat from selection" });
        const environmentChip = miniComposer.getByRole("button", { name: /^(Local|Worktree)$/ });
        await environmentChip.click();
        await page
          .getByRole("menuitem", {
            name: envMode === "local" ? "Local project" : "New worktree",
            exact: true,
          })
          .click();
        wsRequests.length = 0;
        await page
          .getByRole("button", {
            name: intent === "send" ? "Send to new chat" : "Open in chat",
            exact: true,
          })
          .click();
        if (intent === "compose") {
          const path = await waitForURL(
            mounted.router,
            (path) => UUID_ROUTE_RE.test(path),
            "Open in chat should select a fresh draft.",
          );
          const draftId = ThreadId.makeUnsafe(path.slice(1));
          const editor = await waitForComposerEditor();
          await vi.waitFor(() => {
            expect(editor.textContent).toBe("Explain this selected passage");
            expect(document.activeElement).toBe(editor);
            const drafts = useComposerDraftStore.getState();
            expect(drafts.draftsByThreadId[draftId]?.assistantSelections[0]?.text).toBe(
              "assistant filler 21",
            );
            expect(drafts.getDraftThread(draftId)?.envMode).toBe(envMode);
            expect(drafts.draftsByThreadId[draftId]?.queuedTurns).toHaveLength(0);
          });
          expect(
            wsRequests
              .map(readDispatchedCommand)
              .some((command) => command?.type === "thread.turn.start"),
          ).toBe(false);
        } else
          await vi.waitFor(
            () => {
              const commands = wsRequests
                .map(readDispatchedCommand)
                .filter((command) => command !== null);
              const create = commands.find((command) => command.type === "thread.create");
              const send = commands.find((command) => command.type === "thread.turn.start");
              expect(create).toMatchObject({ projectId: PROJECT_ID, envMode });
              expect(create?.threadId).not.toBe(THREAD_ID);
              expect(send).toMatchObject({ threadId: create?.threadId });
              const message = send?.message as { text?: string } | undefined;
              const text = String(message?.text ?? "");
              expect(text).toContain("Explain this selected passage");
              expect(text).toContain("assistant filler 21");
              expect(text).toContain("<assistant_selection>");
              expect(
                commands.filter((command) => command.type === "thread.turn.start"),
              ).toHaveLength(1);
              expect(
                wsRequests.some((request) => request._tag === WS_METHODS.gitCreateDetachedWorktree),
              ).toBe(envMode === "worktree");
              if (envMode === "worktree") {
                expect(create?.worktreePath).toBeNull();
                const linkedWorkspace = commands.find(
                  (command) =>
                    command.type === "thread.meta.update" &&
                    command.threadId === create?.threadId &&
                    typeof command.worktreePath === "string",
                );
                expect(linkedWorkspace?.worktreePath).toContain("/repo/.codex/worktrees/");
                expect(commands.indexOf(linkedWorkspace!)).toBeLessThan(commands.indexOf(send!));
              } else {
                expect(create?.worktreePath).toBeNull();
              }
            },
            { timeout: 15_000 },
          );
        expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(
          "Keep the current draft",
        );
        expect(useProjectEnvironmentStore.getState().envModeByProjectId[PROJECT_ID]).toBe(envMode);
      } finally {
        window.getSelection()?.removeAllRanges();
        await mounted.cleanup();
        restoreNativeApi();
      }
    },
  );

  it("keeps a failed selection send queued without a stale optimistic message", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi({ rejectTurnStart: true });
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-user-selection-composer-failed-send" as MessageId,
      targetText: "Selection composer failed send test",
    });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...snapshot,
        threads: snapshot.threads.map((thread) => ({
          ...thread,
          messages: thread.messages.slice(-2),
        })),
      },
    });

    try {
      useComposerDraftStore.getState().setPrompt(THREAD_ID, "Keep the source draft");
      await waitForLayout();
      const source = page.getByText("assistant filler 21", { exact: true });
      await expect.element(source).toBeVisible();
      await source.click();
      const sourceNode = source.element();
      const range = document.createRange();
      range.selectNodeContents(sourceNode);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      const rect = range.getBoundingClientRect();
      sourceNode.dispatchEvent(
        new MouseEvent("mouseup", {
          bubbles: true,
          clientX: rect.right,
          clientY: rect.bottom,
        }),
      );

      await page.getByRole("button", { name: "Add to new Chat", exact: true }).click();
      const prompt = "Retry this selected passage";
      await page.getByRole("textbox", { name: "Message for new chat" }).fill(prompt);
      wsRequests.length = 0;
      await page.getByRole("button", { name: "Send to new chat", exact: true }).click();

      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "A failed selection send should remain on its fresh draft.",
      );
      const newThreadId = ThreadId.makeUnsafe(newThreadPath.slice(1));
      await vi.waitFor(
        () => {
          const draft = useComposerDraftStore.getState().draftsByThreadId[newThreadId];
          expect(draft?.queuedTurns).toHaveLength(1);
          expect(draft?.queuedTurns[0]).toMatchObject({
            kind: "chat",
            prompt,
            assistantSelections: [{ text: "assistant filler 21" }],
          });
          expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(
            "Keep the source draft",
          );
          expect(
            wsRequests
              .map(readDispatchedCommand)
              .filter((command) => command?.type === "thread.turn.start"),
          ).toHaveLength(1);
          expect(document.querySelectorAll('[data-testid="queued-follow-up-row"]')).toHaveLength(1);
          const staleOptimisticRows = Array.from(
            document.querySelectorAll<HTMLElement>('[data-message-role="user"]'),
          ).filter((row) => row.textContent?.includes(prompt));
          expect(staleOptimisticRows).toHaveLength(0);
        },
        { timeout: 8_000, interval: 16 },
      );
      await new Promise<void>((resolve) => window.setTimeout(resolve, 500));
      expect(
        wsRequests
          .map(readDispatchedCommand)
          .filter((command) => command?.type === "thread.turn.start"),
      ).toHaveLength(1);
    } finally {
      window.getSelection()?.removeAllRanges();
      await mounted.cleanup();
      restoreNativeApi();
    }
  });

  it("keeps a new draft out of horizontal tabs until it becomes a saved thread", async () => {
    useOpenThreadTabsStore.setState({ threadIds: [] });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-new-thread-test" as MessageId,
        targetText: "new thread selection test",
      }),
    });

    try {
      // Wait for the sidebar to render with the project.
      const newThreadButton = page.getByLabelText("Create new thread in Project");
      await expect.element(newThreadButton).toBeInTheDocument();

      await newThreadButton.click();

      // The route should change to a new draft thread ID.
      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new draft thread UUID.",
      );
      const newThreadId = newThreadPath.slice(1) as ThreadId;

      // The composer editor should be present for the new draft thread.
      await waitForComposerEditor();

      await vi.waitFor(() => {
        const tabs = document.querySelectorAll('nav[aria-label="Open threads"] [data-surface-tab]');
        expect(tabs).toHaveLength(1);
        expect(
          document.querySelector('nav[aria-label="Open threads"] button[title="New thread"]'),
        ).toBeNull();
        expect(
          document.querySelector('nav[aria-label="Open threads"] button[aria-current="page"]'),
        ).toBeNull();
      });

      // Simulate the snapshot sync arriving from the server after the draft
      // thread has been promoted to a server thread (thread.create + turn.start
      // succeeded). The snapshot now includes the new thread, and the sync
      // should clear the draft without disrupting the route.
      const { syncServerReadModel } = useStore.getState();
      syncServerReadModel(addThreadToSnapshot(fixture.snapshot, newThreadId));

      // Clear the draft now that the server thread exists (mirrors EventRouter behavior).
      useComposerDraftStore.getState().clearDraftThread(newThreadId);

      // The route should still be on the new thread — not redirected away.
      await waitForURL(
        mounted.router,
        (path) => path === newThreadPath,
        "New thread should remain selected after snapshot sync clears the draft.",
      );

      await vi.waitFor(() => {
        expect(
          document.querySelectorAll('nav[aria-label="Open threads"] [data-surface-tab]'),
        ).toHaveLength(2);
        expect(
          document.querySelector('nav[aria-label="Open threads"] button[aria-current="page"]'),
        ).not.toBeNull();
      });

      // The empty thread view and composer should still be visible.
      await expect.element(page.getByTestId("composer-editor")).toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it("uses the latest ordinary project from Home when the global New thread button is clicked", async () => {
    useLatestProjectStore.setState({ latestProjectId: PROJECT_ID });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withActiveHomeChatThread(
        createSnapshotForTargetUser({
          targetMessageId: "msg-user-global-new-thread-latest-project" as MessageId,
          targetText: "global new thread latest project",
        }),
      ),
    });

    try {
      const newThreadButton = page.getByRole("button", { name: "New thread", exact: true });
      await expect.element(newThreadButton).toBeInTheDocument();
      await newThreadButton.click();

      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Global New thread should create a draft in the latest ordinary project.",
      );
      const newThreadId = newThreadPath.slice(1) as ThreadId;
      expect(useComposerDraftStore.getState().getDraftThread(newThreadId)?.projectId).toBe(
        PROJECT_ID,
      );
      await expect.element(page.getByText("Type path", { exact: true })).not.toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it("opens a thread in the latest project from the Home tab strip", async () => {
    useLatestProjectStore.setState({ latestProjectId: PROJECT_ID });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withActiveHomeChatThread(
        createSnapshotForTargetUser({
          targetMessageId: "msg-home-tab-new-thread" as MessageId,
          targetText: "Home conversation",
        }),
      ),
    });

    try {
      await page.getByRole("button", { name: "New thread in this workspace" }).click();
      const path = await waitForURL(
        mounted.router,
        (value) => UUID_ROUTE_RE.test(value),
        "The tab strip should open a draft in the latest project.",
      );
      expect(
        useComposerDraftStore.getState().getDraftThread(path.slice(1) as ThreadId)?.projectId,
      ).toBe(PROJECT_ID);
      await expect
        .element(page.getByRole("button", { name: "New thread in this workspace" }))
        .toBeVisible();
    } finally {
      await mounted.cleanup();
    }
  });

  it("opens project creation from the Home tab strip when no project is available", async () => {
    const snapshot = withActiveHomeChatThread(
      createSnapshotForTargetUser({
        targetMessageId: "msg-home-tab-no-project" as MessageId,
        targetText: "Home conversation",
      }),
    );
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...snapshot,
        projects: snapshot.projects.filter((project) => project.kind !== "project"),
      },
    });
    try {
      await page.getByRole("button", { name: "New thread in this workspace" }).click();
      await expect
        .element(page.getByRole("heading", { name: "Create project" }))
        .toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps the project environment when global New thread creates a draft from Home", async () => {
    useLatestProjectStore.setState({ latestProjectId: PROJECT_ID });
    useProjectEnvironmentStore.setState({ envModeByProjectId: { [PROJECT_ID]: "worktree" } });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withActiveHomeChatThread(
        createSnapshotForTargetUser({
          targetMessageId: "msg-user-global-new-thread-project-environment" as MessageId,
          targetText: "global new thread project environment",
        }),
      ),
    });

    try {
      await page.getByRole("button", { name: "New thread", exact: true }).click();
      const path = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Global New thread should use the project's saved Worktree choice.",
      );
      const draftId = ThreadId.makeUnsafe(path.slice(1));
      await vi.waitFor(() =>
        expect(useComposerDraftStore.getState().getDraftThread(draftId)).toMatchObject({
          projectId: PROJECT_ID,
          envMode: "worktree",
          worktreePath: null,
        }),
      );
      await expect.element(await waitForWorktreeCheckbox()).toHaveAttribute("aria-checked", "true");
      expect(useProjectEnvironmentStore.getState().envModeByProjectId[PROJECT_ID]).toBe("worktree");
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps the stored draft environment when global New thread reopens it from Home", async () => {
    const draftId = ThreadId.makeUnsafe("00000000-0000-4000-8000-000000000369");
    useLatestProjectStore.setState({ latestProjectId: PROJECT_ID });
    useProjectEnvironmentStore.setState({ envModeByProjectId: { [PROJECT_ID]: "local" } });
    useComposerDraftStore.getState().setProjectDraftThreadId(PROJECT_ID, draftId, {
      entryPoint: "chat",
      envMode: "worktree",
    });
    useComposerDraftStore.getState().setPrompt(draftId, "Preserve this Worktree draft");
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withActiveHomeChatThread(
        createSnapshotForTargetUser({
          targetMessageId: "msg-user-global-new-thread-draft-environment" as MessageId,
          targetText: "global new thread draft environment",
        }),
      ),
    });

    try {
      await page.getByRole("button", { name: "New thread", exact: true }).click();
      await waitForURL(
        mounted.router,
        (path) => path === `/${draftId}`,
        "Global New thread should reopen the existing project draft.",
      );
      expect(
        useComposerDraftStore.getState().getDraftThreadByProjectId(PROJECT_ID, "chat"),
      ).toMatchObject({
        threadId: draftId,
        envMode: "worktree",
      });
      const composerEditor = await waitForComposerEditor();
      await vi.waitFor(() =>
        expect(composerEditor.textContent).toBe("Preserve this Worktree draft"),
      );
      await expect.element(await waitForWorktreeCheckbox()).toHaveAttribute("aria-checked", "true");
      expect(useProjectEnvironmentStore.getState().envModeByProjectId[PROJECT_ID]).toBe("local");
    } finally {
      await mounted.cleanup();
    }
  });

  it("opens Add project when the global New thread action has no usable project target", async () => {
    useLatestProjectStore.setState({ latestProjectId: PROJECT_ID });
    const snapshot = withActiveHomeChatThread(
      createSnapshotForTargetUser({
        targetMessageId: "msg-user-global-new-thread-no-project" as MessageId,
        targetText: "global new thread no project",
      }),
    );
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...snapshot,
        projects: snapshot.projects.filter((project) => project.kind !== "project"),
      },
    });

    try {
      const initialPath = mounted.router.state.location.pathname;
      const newThreadButton = page.getByRole("button", { name: "New thread", exact: true });
      await expect.element(newThreadButton).toBeInTheDocument();
      await newThreadButton.click();

      await expect
        .element(page.getByRole("heading", { name: "Create project" }))
        .toBeInTheDocument();
      await expect
        .element(page.getByRole("dialog").getByRole("button", { name: "New space", exact: true }))
        .not.toBeInTheDocument();
      await expect.element(page.getByRole("button", { name: /^Spaces, / })).not.toBeInTheDocument();
      expect(mounted.router.state.location.pathname).toBe(initialPath);
    } finally {
      await mounted.cleanup();
    }
  });

  it("does not open Add project before project hydration completes", async () => {
    useLatestProjectStore.setState({ latestProjectId: PROJECT_ID });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withActiveHomeChatThread(
        createSnapshotForTargetUser({
          targetMessageId: "msg-user-global-new-thread-before-hydration" as MessageId,
          targetText: "global new thread before hydration",
        }),
      ),
    });

    try {
      // Neutralize the WS fixture so an in-flight getShellSnapshot cannot restore
      // projects and defeat the pre-hydration guard under CI load.
      fixture = buildFixture({
        ...fixture.snapshot,
        projects: [],
        updatedAt: NOW_ISO,
      });
      useStore.setState({ projects: [], threadsHydrated: false });
      await waitForLayout();
      // Wait until Sidebar has committed the loading empty-state from the cleared store.
      await expect.element(page.getByLabelText("Loading projects")).toBeInTheDocument();
      const initialPath = mounted.router.state.location.pathname;
      expect(initialPath).toBe(`/${THREAD_ID}`);
      const newThreadButton = page.getByRole("button", { name: "New thread", exact: true });
      await expect.element(newThreadButton).toBeInTheDocument();
      await newThreadButton.click();
      await waitForLayout();

      await expect
        .element(page.getByRole("heading", { name: "Create project" }))
        .not.toBeInTheDocument();
      expect(mounted.router.state.location.pathname).toBe(initialPath);
    } finally {
      await mounted.cleanup();
    }
  });

  it("lets an empty project draft switch to another open project", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withOpenProjectPickerFixtures(
        createSnapshotForTargetUser({
          targetMessageId: "msg-user-project-picker-switch-test" as MessageId,
          targetText: "project picker switch test",
        }),
      ),
    });

    try {
      const newThreadButton = page.getByLabelText("Create new thread in Project");
      await expect.element(newThreadButton).toBeInTheDocument();
      await newThreadButton.click();

      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new draft thread UUID.",
      );
      const newThreadId = newThreadPath.slice(1) as ThreadId;

      useComposerDraftStore.getState().setDraftThreadContext(newThreadId, {
        envMode: "worktree",
        branch: "feature/keep-out",
        worktreePath: "/repo/project/.worktrees/feature-keep-out",
      });
      useComposerDraftStore.getState().setProjectDraftThreadId(OTHER_PROJECT_ID, OTHER_THREAD_ID);
      useComposerDraftStore.getState().setPrompt(OTHER_THREAD_ID, "replace this other draft");

      const projectPickerTrigger = page.getByTestId("project-picker-trigger");
      await expect.element(projectPickerTrigger).toHaveTextContent("project");
      const inlineResetButton = page.getByTestId("project-picker-reset-trigger");
      // Opening the draft autofocuses the composer on a later frame; let that settle so it
      // cannot steal focus back between focusing the trigger and pressing Tab.
      await vi.waitFor(() => {
        expect(page.getByTestId("composer-editor").element().contains(document.activeElement)).toBe(
          true,
        );
      });
      projectPickerTrigger.element().focus();
      await userEvent.keyboard("{Tab}");
      await vi.waitFor(() => {
        expect(document.activeElement).toBe(inlineResetButton.element());
      });
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
      await vi.waitFor(() => {
        expect(document.activeElement).toBe(projectPickerTrigger.element());
      });
      await userEvent.keyboard("{Enter}");

      await expect.element(page.getByText("New project")).toBeInTheDocument();
      await expect.element(page.getByText("Don't work in a project")).toBeInTheDocument();
      await expect.element(page.getByText(/Folders on this/)).not.toBeInTheDocument();

      const currentProjectOption = await waitForElement(
        () =>
          Array.from(document.querySelectorAll<HTMLElement>('[data-slot="combobox-item"]')).find(
            (item) => item.textContent?.trim() === "project",
          ) ?? null,
        "Unable to find current project option.",
      );
      currentProjectOption.click();
      await vi.waitFor(
        () => {
          expect(useComposerDraftStore.getState().getDraftThread(newThreadId)).toMatchObject({
            projectId: PROJECT_ID,
            envMode: "worktree",
            branch: "feature/keep-out",
            worktreePath: "/repo/project/.worktrees/feature-keep-out",
          });
        },
        { timeout: 8_000, interval: 16 },
      );

      await projectPickerTrigger.click();
      await page.getByText("other", { exact: true }).click();

      await vi.waitFor(
        () => {
          expect(useComposerDraftStore.getState().getDraftThread(newThreadId)).toMatchObject({
            projectId: OTHER_PROJECT_ID,
            envMode: "local",
            branch: null,
            worktreePath: null,
          });
          expect(useComposerDraftStore.getState().getDraftThread(OTHER_THREAD_ID)).toBeNull();
          expect(
            useComposerDraftStore.getState().draftsByThreadId[OTHER_THREAD_ID],
          ).toBeUndefined();
        },
        { timeout: 8_000, interval: 16 },
      );
      expect(mounted.router.state.location.pathname).toBe(newThreadPath);
    } finally {
      await mounted.cleanup();
    }
  });

  it("focuses and keyboard-selects from the new-thread project picker", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withOpenProjectPickerFixtures(
        createSnapshotForTargetUser({
          targetMessageId: "msg-user-project-picker-keyboard-test" as MessageId,
          targetText: "project picker keyboard test",
        }),
      ),
    });

    try {
      await page.getByLabelText("Create new thread in Project").click();
      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new draft thread UUID.",
      );
      const newThreadId = newThreadPath.slice(1) as ThreadId;

      await page.getByTestId("project-picker-trigger").click();
      const searchInput = page.getByPlaceholder("Search projects");
      await vi.waitFor(() => {
        expect(document.activeElement).toBe(searchInput.element());
      });

      await searchInput.fill("oth");
      // The picker filters on a deferred copy of the query, so Enter would act on the stale
      // unfiltered list until React commits the filtered one. Wait for that list first.
      await vi.waitFor(() => {
        const optionLabels = Array.from(
          document.querySelectorAll<HTMLElement>('[data-slot="combobox-item"]'),
        ).map((item) => item.textContent?.trim());
        expect(optionLabels[0]).toBe("other");
        expect(optionLabels).not.toContain("project");
      });
      await userEvent.keyboard("{ArrowDown}{Enter}");

      await vi.waitFor(() => {
        expect(useComposerDraftStore.getState().getDraftThread(newThreadId)).toMatchObject({
          projectId: OTHER_PROJECT_ID,
        });
      });
      expect(mounted.router.state.location.pathname).toBe(newThreadPath);
    } finally {
      await mounted.cleanup();
    }
  });

  it.each(["/hubs", "/groups", "/studio"])(
    "restores the saved hub draft from %s and coalesces repeated new-chat clicks",
    async (initialEntry) => {
      useComposerDraftStore.setState({
        draftThreadsByThreadId: {
          [STUDIO_DRAFT_THREAD_ID]: {
            projectId: STUDIO_PROJECT_ID,
            createdAt: NOW_ISO,
            runtimeMode: "full-access",
            interactionMode: "default",
            entryPoint: "chat",
            branch: null,
            worktreePath: null,
            envMode: "local",
          },
        },
        projectDraftThreadIdByProjectId: {
          [STUDIO_PROJECT_ID]: STUDIO_DRAFT_THREAD_ID,
        },
      });

      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        // Keep one non-group server thread in the snapshot. This matches the real failure: Groups
        // has no persisted chats, while the global missing-thread recovery sees known threads and
        // immediately redirects a transiently-cleared group draft to the home index.
        snapshot: withStudioProject(
          withHomeChatProject(
            createSnapshotForTargetUser({
              targetMessageId: "msg-user-studio-draft-regression" as MessageId,
              targetText: "projects-side thread",
            }),
          ),
        ),
        initialEntry,
        configureFixture: (nextFixture) => {
          nextFixture.welcome = {
            ...nextFixture.welcome,
            homeDir: "/Users/tester",
            chatWorkspaceRoot: "/Users/tester/Documents/Synara",
            studioWorkspaceRoot: "/Users/tester/Documents/Synara/Studio",
            groupsWorkspaceRoot: "/Users/tester/Documents/Synara/Groups",
          };
        },
      });

      try {
        expect(mounted.router.state.location.pathname).toBe(`/${STUDIO_DRAFT_THREAD_ID}`);
        expect(
          useComposerDraftStore.getState().getDraftThread(STUDIO_DRAFT_THREAD_ID)?.projectId,
        ).toBe(STUDIO_PROJECT_ID);
        // Fire the surface-aware new-chat chord twice: on the Groups segment it maps to
        // the group chat create path, and the second fire must coalesce with the first.
        await dispatchConfiguredShortcutWhenReady(window, { key: "n", altKey: true });
        await dispatchConfiguredShortcutWhenReady(window, { key: "n", altKey: true });

        const newThreadPath = await waitForURL(
          mounted.router,
          (path) => UUID_ROUTE_RE.test(path),
          "A fresh hub chat should navigate to a new draft UUID.",
        );
        const newThreadId = newThreadPath.slice(1) as ThreadId;

        await vi.waitFor(
          () => {
            expect(useComposerDraftStore.getState().getDraftThread(newThreadId)).toMatchObject({
              projectId: STUDIO_PROJECT_ID,
              entryPoint: "chat",
              envMode: "local",
              branch: null,
              worktreePath: null,
              workingDirectory: null,
            });
            expect(
              document.querySelector('[data-testid="workspace-picker-trigger"]'),
            ).not.toBeNull();
            expect(
              useComposerDraftStore.getState().projectDraftThreadIdByProjectId[HOME_PROJECT_ID],
            ).toBeUndefined();
            expect(mounted.router.state.location.pathname).toBe(newThreadPath);
          },
          { timeout: 8_000, interval: 16 },
        );

        await page.getByTestId("workspace-picker-trigger").click();
        const projectFolderOption = await waitForElement(
          () =>
            Array.from(document.querySelectorAll<HTMLElement>('[data-slot="combobox-item"]')).find(
              (item) => item.textContent?.trim() === "project",
            ) ?? null,
          "Unable to find the reference folder option.",
        );
        projectFolderOption.click();
        await vi.waitFor(
          () => {
            expect(useComposerDraftStore.getState().getDraftThread(newThreadId)).toMatchObject({
              projectId: STUDIO_PROJECT_ID,
              envMode: "local",
              branch: null,
              worktreePath: null,
              workingDirectory: "/repo/project",
            });
          },
          { timeout: 8_000, interval: 16 },
        );

        // A superseded navigation resolves the older navigate() promise before the newer route has
        // committed. Give route effects enough time to expose a late Home redirect, then assert the
        // stable final state and cleanup of the displaced group draft.
        await new Promise<void>((resolve) => window.setTimeout(resolve, 100));
        await vi.waitFor(
          () => {
            const state = useComposerDraftStore.getState();
            const studioDraftIds = Object.entries(state.draftThreadsByThreadId)
              .filter(([, draft]) => draft.projectId === STUDIO_PROJECT_ID)
              .map(([threadId]) => threadId);
            expect(mounted.router.state.status).toBe("idle");
            expect(mounted.router.state.location.pathname).toBe(newThreadPath);
            expect(state.getDraftThread(STUDIO_DRAFT_THREAD_ID)).toBeNull();
            expect(studioDraftIds).toEqual([newThreadId]);
            expect(state.projectDraftThreadIdByProjectId[STUDIO_PROJECT_ID]).toBe(newThreadId);
            expect(state.projectDraftThreadIdByProjectId[HOME_PROJECT_ID]).toBeUndefined();
          },
          { timeout: 8_000, interval: 16 },
        );
      } finally {
        await mounted.cleanup();
      }
    },
  );

  it("keeps hub suggestions above the composer as image attachments change", async () => {
    const previousSummaries = useProjectAgentSummariesStore.getState();
    const previousClosedPanels = useGroupPanelClosedStore.getState();
    const snapshot = withStudioProject(
      createSnapshotForTargetUser({
        targetMessageId: "msg-hub-welcome" as MessageId,
        targetText: "Welcome to your Hub",
      }),
    );
    const hubSnapshot = {
      ...snapshot,
      threads: snapshot.threads.map((thread) =>
        thread.id === THREAD_ID
          ? {
              ...thread,
              projectId: STUDIO_PROJECT_ID,
              messages: [
                createAssistantMessage({
                  id: "msg-hub-welcome" as MessageId,
                  text: "Welcome to your Hub. Connect repositories, set a goal, or add instructions to get started.",
                  offsetSeconds: 0,
                }),
              ],
            }
          : thread,
      ),
    };
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: hubSnapshot,
      configureFixture: (nextFixture) => {
        nextFixture.welcome = {
          ...nextFixture.welcome,
          studioWorkspaceRoot: "/Users/tester/Documents/Synara/Studio",
        };
        nextFixture.projectAgentOverviews[STUDIO_PROJECT_ID] = createCoordinatorOverview(
          STUDIO_PROJECT_ID,
          THREAD_ID,
        );
      },
    });
    try {
      useProjectAgentSummariesStore
        .getState()
        .applyOverview(fixture.projectAgentOverviews[STUDIO_PROJECT_ID] as ProjectAgentOverview);
      await page.getByRole("button", { name: "Close hub panel", exact: true }).click();
      for (const viewport of [DEFAULT_VIEWPORT, { name: "narrow", width: 480, height: 640 }]) {
        await mounted.setViewport(viewport);
        for (const count of [0, 4]) {
          useComposerDraftStore.getState().clearComposerContent(THREAD_ID);
          for (let index = 0; index < count; index += 1) {
            useComposerDraftStore.getState().addImage(
              THREAD_ID,
              createComposerImage({
                id: `hub-image-${index}`,
                name: `reference-${index + 1}.png`,
                previewUrl: `data:image/svg+xml,${encodeURIComponent(ATTACHMENT_SVG)}`,
              }),
            );
          }
          await vi.waitFor(() => {
            expect(document.querySelectorAll('img[alt^="reference-"]')).toHaveLength(count);
            const surface = document.querySelector(".chat-composer-surface")!;
            const top = surface.getBoundingClientRect().top;
            for (const label of ["Connect repositories", "Add a goal", "Write instructions"]) {
              const button = [...document.querySelectorAll("button")].find(
                (node) => node.textContent === label,
              );
              expect(button).toBeDefined();
              const rect = button!.getBoundingClientRect();
              expect(rect.top).toBeGreaterThanOrEqual(0);
              expect(rect.bottom).toBeLessThanOrEqual(top - 4);
              expect(
                button!.contains(
                  document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
                ),
              ).toBe(true);
            }
          });
          if (count === 4) {
            for (const label of ["Connect repositories", "Add a goal", "Write instructions"]) {
              const button = page.getByRole("button", { name: label, exact: true });
              (button.element() as HTMLButtonElement).focus();
              expect(document.activeElement).toBe(button.element());
              if (label === "Connect repositories") await button.click();
              else await userEvent.keyboard("{Enter}");
              await expect.element(page.getByRole("dialog")).toBeVisible();
              await userEvent.keyboard("{Escape}");
              await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
            }
          }
        }
      }
    } finally {
      await mounted.cleanup();
      useProjectAgentSummariesStore.setState(previousSummaries);
      useGroupPanelClosedStore.setState(previousClosedPanels);
    }
  });

  it("seeds a fresh hub chat draft from the hub's workerRouting", async () => {
    useComposerDraftStore.setState({
      draftThreadsByThreadId: {
        [STUDIO_DRAFT_THREAD_ID]: {
          projectId: STUDIO_PROJECT_ID,
          createdAt: NOW_ISO,
          runtimeMode: "full-access",
          interactionMode: "default",
          entryPoint: "chat",
          branch: null,
          worktreePath: null,
          envMode: "local",
        },
      },
      projectDraftThreadIdByProjectId: {
        [STUDIO_PROJECT_ID]: STUDIO_DRAFT_THREAD_ID,
      },
    });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withStudioProject(
        withHomeChatProject(
          createSnapshotForTargetUser({
            targetMessageId: "msg-user-group-routing" as MessageId,
            targetText: "projects-side thread",
          }),
        ),
      ),
      initialEntry: `/${STUDIO_DRAFT_THREAD_ID}`,
      configureFixture: (nextFixture) => {
        nextFixture.welcome = {
          ...nextFixture.welcome,
          homeDir: "/Users/tester",
          chatWorkspaceRoot: "/Users/tester/Documents/Synara",
          studioWorkspaceRoot: "/Users/tester/Documents/Synara/Studio",
        };
        nextFixture.projectAgentOverviews[STUDIO_PROJECT_ID] = createCoordinatorOverview(
          STUDIO_PROJECT_ID,
          ThreadId.makeUnsafe("thread-studio-coordinator"),
        );
      },
    });

    try {
      await dispatchConfiguredShortcutWhenReady(window, { key: "n", altKey: true });

      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "A fresh hub chat should navigate to a new draft UUID.",
      );
      const newThreadId = newThreadPath.slice(1) as ThreadId;

      // The group's coordinator workerRouting beats the app-level sticky/default
      // selection: the fresh draft dispatches on the group's configured provider.
      await vi.waitFor(
        () => {
          const draft = useComposerDraftStore.getState().draftsByThreadId[newThreadId];
          expect(draft?.activeProvider).toBe("claudeAgent");
          expect(draft?.modelSelectionByProvider.claudeAgent?.model).toBe("claude-opus-4-5");
          expect(draft?.providerOptionsForDispatch).toEqual({
            claudeAgent: { enableArtifacts: true },
          });
          expect(useComposerDraftStore.getState().getDraftThread(newThreadId)?.projectId).toBe(
            STUDIO_PROJECT_ID,
          );
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps a hub thread open when the Hubs section is hidden", async () => {
    localStorage.setItem("synara:app-settings:v1", JSON.stringify({ showGroupsSection: false }));
    const groupProjectId = "project-group-alpha" as ProjectId;
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-group-thread-hidden-tab" as MessageId,
      targetText: "hub thread",
    });
    const groupSnapshot: OrchestrationReadModel = {
      ...snapshot,
      projects: [
        ...snapshot.projects,
        {
          id: groupProjectId,
          kind: "group",
          title: "Team Alpha",
          workspaceRoot: "/Users/tester/Groups/team-alpha",
          defaultModelSelection: { provider: "codex", model: "gpt-5" },
          scripts: [],
          createdAt: NOW_ISO,
          updatedAt: NOW_ISO,
          deletedAt: null,
        },
      ],
      threads: snapshot.threads.map((thread) =>
        thread.id === THREAD_ID ? Object.assign({}, thread, { projectId: groupProjectId }) : thread,
      ),
    };

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: groupSnapshot,
      initialEntry: `/${THREAD_ID}`,
      configureFixture: (nextFixture) => {
        nextFixture.welcome = {
          ...nextFixture.welcome,
          homeDir: "/Users/tester",
          chatWorkspaceRoot: "/Users/tester/Documents/Synara",
          studioWorkspaceRoot: "/Users/tester/Documents/Synara/Studio",
          groupsWorkspaceRoot: "/Users/tester/Groups",
        };
      },
    });
    try {
      // The hidden-section guard belongs to the /hubs route alone: a hub
      // thread opened from search, split view, or a link stays on its route.
      await new Promise<void>((resolve) => window.setTimeout(resolve, 400));
      await vi.waitFor(
        () => {
          expect(mounted.router.state.status).toBe("idle");
          expect(mounted.router.state.location.pathname).toBe(`/${THREAD_ID}`);
        },
        { timeout: 8_000, interval: 16 },
      );
      await expect.element(page.getByRole("navigation", { name: "Open threads" })).toBeVisible();
      await expect
        .element(page.getByRole("button", { name: "New thread in this workspace" }))
        .not.toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it("can detach an empty project draft back to a normal chat before first send", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withHomeChatProject(
        createSnapshotForTargetUser({
          targetMessageId: "msg-user-project-picker-home-test" as MessageId,
          targetText: "project picker home test",
        }),
      ),
      configureFixture: (nextFixture) => {
        nextFixture.welcome = {
          ...nextFixture.welcome,
          homeDir: "/Users/tester",
          chatWorkspaceRoot: "/Users/tester/Documents/Synara",
        };
      },
    });

    try {
      const newThreadButton = page.getByLabelText("Create new thread in Project");
      await expect.element(newThreadButton).toBeInTheDocument();
      await newThreadButton.click();

      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new draft thread UUID.",
      );
      const newThreadId = newThreadPath.slice(1) as ThreadId;

      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();
      expect(document.activeElement).toBe(composerEditor);
      const projectPickerTrigger = page.getByTestId("project-picker-trigger");
      await expect.element(projectPickerTrigger).toBeInTheDocument();
      const resetProjectButton = page.getByTestId("project-picker-reset-trigger");
      const settledComposerEditor = composerEditor;
      await projectPickerTrigger.hover();
      await waitForLayout();

      const originalRequestAnimationFrame = window.requestAnimationFrame;
      let frameRequestCount = 0;
      window.requestAnimationFrame = (callback) => {
        frameRequestCount += 1;
        return originalRequestAnimationFrame(callback);
      };
      try {
        await resetProjectButton.click();
        await vi.waitFor(
          () => {
            expect(useComposerDraftStore.getState().getDraftThread(newThreadId)).toMatchObject({
              projectId: HOME_PROJECT_ID,
              envMode: "local",
              branch: null,
              worktreePath: null,
            });
          },
          { timeout: 8_000, interval: 16 },
        );
      } finally {
        window.requestAnimationFrame = originalRequestAnimationFrame;
      }

      expect(frameRequestCount).toBe(0);
      expect(document.activeElement).toBe(settledComposerEditor);
      await expect.element(page.getByText("Don't work in a project")).not.toBeInTheDocument();
      await expect.element(page.getByTestId("workspace-picker-trigger")).toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it("moves a home draft into an existing project from the home picker without carrying branch", async () => {
    useComposerDraftStore.setState({
      draftThreadsByThreadId: {
        [THREAD_ID]: {
          projectId: HOME_PROJECT_ID,
          createdAt: NOW_ISO,
          runtimeMode: "full-access",
          interactionMode: "default",
          entryPoint: "chat",
          branch: null,
          worktreePath: null,
          envMode: "local",
        },
      },
      projectDraftThreadIdByProjectId: {
        [HOME_PROJECT_ID]: THREAD_ID,
      },
    });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withStudioProject(withHomeChatProject(createDraftOnlySnapshot())),
      configureFixture: (nextFixture) => {
        nextFixture.welcome = {
          ...nextFixture.welcome,
          homeDir: "/Users/tester",
          chatWorkspaceRoot: "/Users/tester/Documents/Synara",
        };
        nextFixture.gitBranchByCwd = {
          "/Users/tester": "home-main",
          "/repo/project": "main",
        };
      },
    });

    try {
      const workspacePickerTrigger = page.getByTestId("workspace-picker-trigger");
      await expect.element(workspacePickerTrigger).toBeInTheDocument();
      await workspacePickerTrigger.click();

      const projectOption = await waitForElement(
        () =>
          Array.from(document.querySelectorAll<HTMLElement>('[data-slot="combobox-item"]')).find(
            (item) => item.textContent?.trim() === "project",
          ) ?? null,
        "Unable to find existing project option.",
      );
      projectOption.click();

      await vi.waitFor(
        () => {
          expect(useComposerDraftStore.getState().getDraftThread(THREAD_ID)).toMatchObject({
            projectId: PROJECT_ID,
            envMode: "local",
            branch: null,
            worktreePath: null,
          });
        },
        { timeout: 8_000, interval: 16 },
      );
      await expect.element(page.getByTestId("project-picker-trigger")).toBeInTheDocument();
      await expect.element(page.getByRole("checkbox", { name: "Worktree" })).toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it("creates and selects a new project from an empty project draft without navigating away", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-project-picker-new-test" as MessageId,
        targetText: "project picker new test",
      }),
    });
    const previousNativeApi = window.nativeApi;
    const wsNativeApi = readNativeApi();
    expect(wsNativeApi).toBeDefined();
    const pickFolder = vi.fn(async () => "/repo/new-project");
    let createdProjectId: ProjectId | null = null;
    const dispatchCommand = vi.fn(async (command: unknown) => {
      wsRequests.push({
        _tag: ORCHESTRATION_WS_METHODS.dispatchCommand,
        command,
      });
      if (recordProjectCreateCommand(command)) {
        if (command && typeof command === "object" && "projectId" in command) {
          createdProjectId = command.projectId as ProjectId;
        }
        return { sequence: fixture.snapshot.snapshotSequence };
      }
      return { sequence: fixture.snapshot.snapshotSequence + 1 };
    });
    Object.defineProperty(window, "nativeApi", {
      configurable: true,
      value: {
        ...wsNativeApi,
        dialogs: {
          ...wsNativeApi?.dialogs,
          pickFolder,
        },
        orchestration: {
          ...wsNativeApi?.orchestration,
          dispatchCommand,
          getShellSnapshot: vi.fn(async () => createShellSnapshotFromReadModel(fixture.snapshot)),
        },
      },
    });

    try {
      const newThreadButton = page.getByLabelText("Create new thread in Project");
      await expect.element(newThreadButton).toBeInTheDocument();
      await newThreadButton.click();

      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new draft thread UUID.",
      );
      const newThreadId = newThreadPath.slice(1) as ThreadId;

      const projectPickerTrigger = page.getByTestId("project-picker-trigger");
      await expect.element(projectPickerTrigger).toBeInTheDocument();
      await projectPickerTrigger.click();
      await page.getByText("New project").click();
      await vi.waitFor(() => {
        expect(pickFolder).toHaveBeenCalledTimes(1);
      });

      await vi.waitFor(
        () => {
          const projectCreateRequest = wsRequests.find(
            (request) =>
              request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
              "command" in request &&
              request.command &&
              typeof request.command === "object" &&
              "type" in request.command &&
              request.command.type === "project.create" &&
              "workspaceRoot" in request.command &&
              request.command.workspaceRoot === "/repo/new-project",
          );
          expect(projectCreateRequest).toBeDefined();
          expect(createdProjectId).not.toBeNull();
        },
        { timeout: 8_000, interval: 16 },
      );

      await vi.waitFor(
        () => {
          expect(useComposerDraftStore.getState().getDraftThread(newThreadId)).toMatchObject({
            projectId: createdProjectId,
            envMode: "local",
            branch: null,
            worktreePath: null,
          });
        },
        { timeout: 8_000, interval: 16 },
      );
      expect(mounted.router.state.location.pathname).toBe(newThreadPath);
    } finally {
      if (previousNativeApi) {
        Object.defineProperty(window, "nativeApi", {
          configurable: true,
          value: previousNativeApi,
        });
      } else {
        Reflect.deleteProperty(window, "nativeApi");
      }
      await mounted.cleanup();
    }
  });

  it.each([
    { attentionFirst: false, reminderSeen: false, newerClientCompletion: false },
    { attentionFirst: true, reminderSeen: true, newerClientCompletion: false },
    { attentionFirst: true, reminderSeen: false, newerClientCompletion: false },
    { attentionFirst: true, reminderSeen: true, newerClientCompletion: true },
  ])(
    "reopens a snapshot project with attentionFirst=$attentionFirst and reminderSeen=$reminderSeen, newerClientCompletion=$newerClientCompletion",
    async ({ attentionFirst, reminderSeen, newerClientCompletion }) => {
      const base = createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("snapshot-project-order"),
        targetText: "Open the existing project",
      });
      const neutral = {
        ...base.threads[0]!,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        messages: [],
        latestUserMessageAt: "2026-01-01T00:00:00.000Z",
      };
      const reminderId = OTHER_THREAD_ID;
      const newestId = ThreadId.makeUnsafe("snapshot-project-newest");
      const reminder = {
        ...neutral,
        id: reminderId,
        title: "Returned reminder",
        session: { ...neutral.session!, threadId: reminderId },
        createdAt: "2026-02-01T00:00:00.000Z",
        updatedAt: "2026-02-01T00:00:00.000Z",
        latestUserMessageAt: "2026-02-01T00:00:00.000Z",
        snoozeReminderAt: "2026-02-02T00:00:00.000Z",
      };
      const newest = {
        ...neutral,
        id: newestId,
        title: "Latest project chat",
        session: { ...neutral.session!, threadId: newestId },
        createdAt: "2026-03-01T00:00:00.000Z",
        updatedAt: "2026-03-01T00:00:00.000Z",
        latestUserMessageAt: "2026-03-01T00:00:00.000Z",
      };
      const childId = ThreadId.makeUnsafe("snapshot-project-hidden-child");
      const child = {
        ...newest,
        id: childId,
        parentThreadId: newestId,
        title: "Newest hidden subagent",
        session: { ...neutral.session!, threadId: childId },
        createdAt: "2026-04-01T00:00:00.000Z",
        updatedAt: "2026-04-01T00:00:00.000Z",
        latestUserMessageAt: "2026-04-01T00:00:00.000Z",
      };
      localStorage.setItem(
        "synara:app-settings:v1",
        JSON.stringify({
          sidebarThreadSortOrder: "updated_at",
          sidebarThreadAttentionFirst: attentionFirst,
        }),
      );
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: { ...base, threads: [neutral, reminder, newest, child] },
      });
      try {
        if (reminderSeen)
          useStore.getState().markThreadVisited(reminderId, "2026-02-03T00:00:00.000Z");
        if (newerClientCompletion) {
          // This update arrives after the response snapshot was captured. The
          // stale response must not overwrite the client's newer completed turn.
          useStore.getState().syncServerReadModel({
            ...base,
            snapshotSequence: base.snapshotSequence + 1,
            threads: [
              neutral,
              {
                ...reminder,
                latestTurn: {
                  turnId: TurnId.makeUnsafe("new-client-completion"),
                  state: "completed",
                  requestedAt: "2026-02-04T00:00:00.000Z",
                  startedAt: "2026-02-04T00:00:01.000Z",
                  completedAt: "2026-02-04T00:01:00.000Z",
                  assistantMessageId: null,
                },
              },
              newest,
              child,
            ],
          });
        }
        await page.getByRole("button", { name: "Add project", exact: true }).click();
        await page.getByLabelText("Project folder path").fill("/repo/project");
        await page.getByRole("button", { name: "Create project", exact: true }).click();
        const expectedId =
          attentionFirst && (!reminderSeen || newerClientCompletion) ? reminderId : newestId;
        await waitForURL(
          mounted.router,
          (path) => path === `/${expectedId}`,
          "Snapshot project opening ignored the attention preference or visited reminder state.",
        );
      } finally {
        await mounted.cleanup();
      }
    },
  );

  it("creates a project from the sidebar Create Project dialog and shows it in the sidebar", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-create-project-dialog-test" as MessageId,
        targetText: "create project dialog test",
      }),
    });

    try {
      await page.getByRole("button", { name: "Add project", exact: true }).click();
      await expect
        .element(page.getByRole("heading", { name: "Create project" }))
        .toBeInTheDocument();

      await page.getByLabelText("Project folder path").fill("/repo/new-project");
      await page.getByRole("button", { name: "Create project", exact: true }).click();

      await vi.waitFor(
        () => {
          const projectCreateRequest = wsRequests.find(
            (request) =>
              request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
              "command" in request &&
              request.command &&
              typeof request.command === "object" &&
              "type" in request.command &&
              request.command.type === "project.create" &&
              "workspaceRoot" in request.command &&
              request.command.workspaceRoot === "/repo/new-project",
          );
          expect(projectCreateRequest).toBeDefined();
        },
        { timeout: 8_000, interval: 16 },
      );

      // The dialog closes only after the new project's draft route commits.
      await expect
        .element(page.getByRole("heading", { name: "Create project" }))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByText("new-project", { exact: true }).first())
        .toBeInTheDocument();
      const draftPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Project creation should land on a draft thread route.",
      );
      expect(
        useComposerDraftStore.getState().getDraftThread(ThreadId.makeUnsafe(draftPath.slice(1))),
      ).toMatchObject({
        projectId: expect.any(String),
      });
      await expect.element(page.getByTestId("composer-editor")).toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps the prior route and exposes an error when project draft navigation is superseded", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-create-project-superseded" as MessageId,
        targetText: "create project superseded navigation",
      }),
    });
    const previousPath = mounted.router.state.location.pathname;
    const previousNativeApi = window.nativeApi;
    const wsNativeApi = readNativeApi();
    expect(wsNativeApi).toBeDefined();
    Object.defineProperty(window, "nativeApi", {
      configurable: true,
      value: {
        ...wsNativeApi,
        orchestration: {
          ...wsNativeApi?.orchestration,
          dispatchCommand: vi.fn(async (command: unknown) => {
            if (recordProjectCreateCommand(command)) {
              return { sequence: fixture.snapshot.snapshotSequence };
            }
            return { sequence: fixture.snapshot.snapshotSequence + 1 };
          }),
          getShellSnapshot: vi.fn(async () => createShellSnapshotFromReadModel(fixture.snapshot)),
        },
      },
    });
    const navigateSpy = vi.spyOn(mounted.router, "navigate").mockImplementation(async (options) => {
      const targetThreadId =
        typeof options === "object" && options && "params" in options
          ? (options.params as { threadId?: string } | undefined)?.threadId
          : undefined;
      if (targetThreadId) return;
      return undefined;
    });

    try {
      await page.getByRole("button", { name: "Add project", exact: true }).click();
      await page.getByLabelText("Project folder path").fill("/repo/superseded-project");
      await page.getByRole("button", { name: "Create project", exact: true }).click();

      await expect
        .element(page.getByRole("alert"))
        .toHaveTextContent("Project creation was superseded before its chat opened.");
      expect(mounted.router.state.location.pathname).toBe(previousPath);
      await expect.element(page.getByTestId("composer-editor")).toBeInTheDocument();
    } finally {
      navigateSpy.mockRestore();
      if (previousNativeApi) {
        Object.defineProperty(window, "nativeApi", {
          configurable: true,
          value: previousNativeApi,
        });
      } else {
        Reflect.deleteProperty(window, "nativeApi");
      }
      await mounted.cleanup();
    }
  });

  it("starts with top-level projects and offers the first Space directly in the sidebar", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("first-space"),
        targetText: "First space",
      }),
    });
    try {
      const list = page.getByTestId("workspace-project-list");
      await expect.element(list.getByText("Project", { exact: true })).toBeVisible();
      await expect.element(list.getByText(/^(Unassigned|Void)$/)).not.toBeInTheDocument();
      await expect.element(page.getByRole("button", { name: /^Spaces, / })).not.toBeInTheDocument();
      await page.getByRole("button", { name: "New space", exact: true }).click();
      await expect.element(page.getByRole("heading", { name: "New space" })).toBeVisible();
      await page.getByLabelText("Name", { exact: true }).fill("Research");
      await page.getByRole("button", { name: "Create space", exact: true }).click();
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
      const create = wsRequests
        .map(readDispatchedCommand)
        .find((cmd) => cmd?.type === "space.create");
      expect(create?.name).toBe("Research");
      const id = create?.spaceId as SpaceId;
      expect(useSpacesUiStore.getState().pendingActiveSpace?.spaceId).toBe(id);
      useStore.getState().syncServerShellSnapshot(
        createShellSnapshotFromReadModel({
          ...fixture.snapshot,
          snapshotSequence: fixture.snapshot.snapshotSequence + 1,
          spaces: [
            {
              id,
              name: "Research",
              icon: "bag",
              sortOrder: 0,
              createdAt: NOW_ISO,
              updatedAt: NOW_ISO,
              deletedAt: null,
            },
          ],
        }),
      );
      await expect
        .element(page.getByRole("heading", { name: "Research", exact: true }))
        .toBeVisible();
      await expect
        .element(page.getByRole("button", { name: "Spaces, All projects" }))
        .toBeVisible();
      const ordinary = list.getByRole("group", { name: "Projects", exact: true });
      await expect.element(ordinary.getByText("Project", { exact: true })).toBeVisible();
      await expect.element(ordinary.getByText(THREAD_TITLE, { exact: true })).toBeVisible();
      await expect
        .element(list.getByRole("button", { name: "Add project, Research" }))
        .toBeVisible();
    } finally {
      await mounted.cleanup();
    }
  });

  it("creates a Space inline from the Create Project dialog and files the project into it", async () => {
    localStorage.setItem("synara:app-settings:v1", JSON.stringify({ spacesEnabled: true }));
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-create-project-inline-space" as MessageId,
        targetText: "create project inline space",
      }),
    });

    const findDispatchedCommand = (
      type: string,
      matches: (command: Record<string, unknown>) => boolean,
    ) =>
      wsRequests
        .map(readDispatchedCommand)
        .find((command) => command?.type === type && matches(command));

    try {
      await expect.element(page.getByRole("button", { name: /^Spaces, / })).not.toBeInTheDocument();
      await page.getByRole("button", { name: "Add project", exact: true }).click();
      await expect
        .element(page.getByRole("heading", { name: "Create project" }))
        .toBeInTheDocument();

      await page
        .getByRole("dialog")
        .getByRole("button", { name: "New space", exact: true })
        .click();
      await expect.element(page.getByRole("heading", { name: "New space" })).toBeInTheDocument();
      await page.getByLabelText("Name", { exact: true }).fill("Focus");
      await page.getByRole("button", { name: "Create space", exact: true }).click();

      // The nested editor closes, the space.create command is dispatched, and
      // the fresh space is preselected as the project's destination.
      await expect
        .element(page.getByRole("heading", { name: "New space" }))
        .not.toBeInTheDocument();
      let createdSpaceId: unknown;
      await vi.waitFor(
        () => {
          const spaceCreateCommand = findDispatchedCommand(
            "space.create",
            (command) => command.name === "Focus",
          );
          expect(spaceCreateCommand).toBeDefined();
          createdSpaceId = spaceCreateCommand?.spaceId;
        },
        { timeout: 8_000, interval: 16 },
      );
      await expect.element(page.getByText("Focus", { exact: true }).first()).toBeInTheDocument();

      await page.getByLabelText("Project folder path").fill("/repo/spaced-project");
      await page.getByRole("button", { name: "Create project", exact: true }).click();

      await vi.waitFor(
        () => {
          const projectCreateCommand = findDispatchedCommand(
            "project.create",
            (command) => command.workspaceRoot === "/repo/spaced-project",
          );
          expect(projectCreateCommand).toBeDefined();
          expect(projectCreateCommand?.spaceId).toBe(createdSpaceId);
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("rolls back the provisional Space when project creation fails", async () => {
    const currentSpaceId = SpaceId.makeUnsafe("space-current");
    const destinationSpaceId = SpaceId.makeUnsafe("space-destination");
    const baseSnapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-user-create-project-space-rollback" as MessageId,
      targetText: "create project space rollback",
    });
    useSpacesUiStore.getState().setActiveSpaceId(currentSpaceId);
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...baseSnapshot,
        spaces: [
          {
            id: currentSpaceId,
            name: "Current",
            icon: "bag",
            sortOrder: 0,
            createdAt: NOW_ISO,
            updatedAt: NOW_ISO,
            deletedAt: null,
          },
          {
            id: destinationSpaceId,
            name: "Destination",
            icon: "target",
            sortOrder: 1,
            createdAt: NOW_ISO,
            updatedAt: NOW_ISO,
            deletedAt: null,
          },
        ],
        projects: baseSnapshot.projects.map((project) => ({
          ...project,
          spaceId: currentSpaceId,
        })),
      },
    });
    const previousNativeApi = window.nativeApi;
    const wsNativeApi = readNativeApi();
    expect(wsNativeApi).toBeDefined();
    Object.defineProperty(window, "nativeApi", {
      configurable: true,
      value: {
        ...wsNativeApi,
        orchestration: {
          ...wsNativeApi?.orchestration,
          dispatchCommand: vi.fn(async () => {
            throw new Error("Project creation failed for test.");
          }),
        },
      },
    });

    try {
      await page.getByRole("button", { name: "Add project, Current", exact: true }).click();
      await page.getByLabelText("Project folder path").fill("/repo/failing-project");
      const spaceTrigger = await waitForElement(
        () =>
          document.querySelector<HTMLButtonElement>(
            '[data-slot="dialog-popup"] [data-slot="select-trigger"]',
          ),
        "Unable to find the Create Project Space selector.",
      );
      spaceTrigger.click();
      const destinationOption = await waitForElement(
        () =>
          Array.from(document.querySelectorAll<HTMLElement>('[data-slot="select-item"]')).find(
            (item) => item.textContent?.trim() === "Destination",
          ) ?? null,
        "Unable to find the destination Space option.",
      );
      destinationOption.click();
      await page.getByRole("button", { name: "Create project", exact: true }).click();

      await expect
        .element(page.getByRole("alert"))
        .toHaveTextContent("Project creation failed for test.");
      expect(useSpacesUiStore.getState().activeSpaceId).toBe(currentSpaceId);
      await expect
        .element(page.getByRole("heading", { name: "Create project" }))
        .toBeInTheDocument();
    } finally {
      useSpacesUiStore.getState().setActiveSpaceId(null);
      if (previousNativeApi) {
        Object.defineProperty(window, "nativeApi", {
          configurable: true,
          value: previousNativeApi,
        });
      } else {
        Reflect.deleteProperty(window, "nativeApi");
      }
      await mounted.cleanup();
    }
  });

  it("opens a new chat on the project's branch instead of the worktree chat on screen", async () => {
    useProjectEnvironmentStore.setState({ envModeByProjectId: { [PROJECT_ID]: "worktree" } });
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-user-worktree-chat-default" as MessageId,
      targetText: "worktree chat",
    });
    const worktreeThread = {
      ...snapshot.threads[0]!,
      envMode: "worktree" as const,
      branch: "synara/feature-work",
      worktreePath: "/repo/project/.worktrees/feature-work",
    };
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: { ...snapshot, threads: [worktreeThread] },
      configureFixture: (nextFixture) => {
        nextFixture.gitBranchByCwd["/repo/project"] = "main";
      },
    });

    try {
      await page.getByRole("button", { name: "New thread in this workspace" }).click();
      const path = await waitForURL(
        mounted.router,
        (value) => UUID_ROUTE_RE.test(value),
        "The tab strip should open a chat draft.",
      );
      const draftId = ThreadId.makeUnsafe(path.slice(1));
      await vi.waitFor(() => {
        expect(useComposerDraftStore.getState().getDraftThread(draftId)).toMatchObject({
          projectId: PROJECT_ID,
          envMode: "worktree",
          branch: "main",
          worktreePath: null,
        });
      });
      await expect.element(await waitForWorktreeCheckbox()).toHaveAttribute("aria-checked", "true");
      // The picker shows the same branch the draft will use.
      await vi.waitFor(() =>
        expect(trayPickerLabels().some((label) => label.includes("main"))).toBe(true),
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("remembers the Worktree checkbox choice for subsequent project chats", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-empty-worktree-test" as MessageId,
        targetText: "empty worktree test",
      }),
    });

    try {
      const newThreadButton = page.getByTestId("new-thread-button");
      await expect.element(newThreadButton).toBeInTheDocument();
      await newThreadButton.click();

      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new draft thread UUID.",
      );
      const newThreadId = newThreadPath.slice(1) as ThreadId;

      await vi.waitFor(
        () => {
          expect(
            useComposerDraftStore.getState().getDraftThreadByProjectId(PROJECT_ID)?.threadId,
          ).toBe(newThreadId);
          expect(mounted.router.state.location.pathname).toBe(newThreadPath);
          expect(mounted.router.state.status).toBe("idle");
        },
        { timeout: 8_000, interval: 16 },
      );
      (await waitForWorktreeCheckbox()).click();

      await vi.waitFor(
        () => {
          expect(useComposerDraftStore.getState().getDraftThread(newThreadId)?.envMode).toBe(
            "worktree",
          );
        },
        { timeout: 8_000, interval: 16 },
      );
      expect(useProjectEnvironmentStore.getState().envModeByProjectId[PROJECT_ID]).toBe("worktree");

      let previousDraftId = newThreadId;
      for (const expectedMode of ["worktree", "local"] as const) {
        await mounted.router.navigate({ to: "/$threadId", params: { threadId: THREAD_ID } });
        useComposerDraftStore.getState().clearDraftThread(previousDraftId);
        await newThreadButton.click();
        const nextPath = await waitForURL(
          mounted.router,
          (path) => UUID_ROUTE_RE.test(path) && path !== `/${previousDraftId}`,
          "The next chat should open a fresh draft.",
        );
        previousDraftId = nextPath.slice(1) as ThreadId;
        await vi.waitFor(() => {
          expect(useComposerDraftStore.getState().getDraftThread(previousDraftId)).toMatchObject({
            projectId: PROJECT_ID,
            envMode: expectedMode,
            worktreePath: null,
          });
        });

        if (expectedMode === "worktree") {
          const worktreeCheckbox = await waitForWorktreeCheckbox();
          expect(worktreeCheckbox.getAttribute("aria-checked")).toBe("true");
          worktreeCheckbox.click();
          await vi.waitFor(() => {
            expect(useProjectEnvironmentStore.getState().envModeByProjectId[PROJECT_ID]).toBe(
              "local",
            );
          });
        }
      }
    } finally {
      await mounted.cleanup();
    }
  });

  it.each(["board", "chat"] as const)(
    "dispatches a draft once when %s owns the send before the other surface",
    async (firstOwner) => {
      let releaseTurn!: () => void;
      const turnGate = new Promise<void>((resolve) => {
        releaseTurn = resolve;
      });
      const restoreNativeApi = installDeterministicSendNativeApi({
        projectThreadCommands: true,
        beforeTurnStart: () => turnGate,
      });
      useKanbanUiStore.setState({ optimisticDispatchByThreadId: {} });
      useComposerDraftStore.getState().setProjectDraftThreadId(PROJECT_ID, THREAD_ID);
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: createDraftOnlySnapshot(),
      });
      let boardSend: ReturnType<typeof dispatchKanbanDraftThread> | undefined;
      const turnCommands = () =>
        wsRequests
          .map(readDispatchedCommand)
          .filter((command) => command?.type === "thread.turn.start");
      const sendFromBoard = () =>
        dispatchKanbanDraftThread({
          threadId: THREAD_ID,
          projectId: PROJECT_ID,
          thread: null,
          newChatDefault: { defaultProvider: "codex", defaultProviderInstanceId: null },
          assistantDeliveryMode: "buffered",
        });
      try {
        const prompt = "Send this shared draft once";
        const newerPrompt = "Keep this newer edit for my next turn";
        await page.getByTestId("composer-editor").fill(prompt);
        const sendButton = await waitForSendButton();
        await vi.waitFor(() => expect(sendButton.disabled).toBe(false));
        if (firstOwner === "board") boardSend = sendFromBoard();
        else sendButton.click();
        await vi.waitFor(() => expect(turnCommands()).toHaveLength(1));
        if (firstOwner === "board") {
          sendButton.click();
          await expect.element(page.getByText("Still sending your last message")).toBeVisible();
          expect(turnCommands()).toHaveLength(1);
          expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(prompt);
        } else {
          boardSend = sendFromBoard();
          expect(await boardSend).toMatchObject({ kind: "dispatched", deferred: true });
          expect(
            useKanbanUiStore.getState().optimisticDispatchByThreadId[THREAD_ID],
          ).toBeUndefined();
        }
        await page.getByTestId("composer-editor").fill(newerPrompt);
        if (firstOwner === "chat") {
          await userEvent.keyboard("{Enter}");
          await expect.element(page.getByText("Still sending your last message")).toBeVisible();
          expect(turnCommands()).toHaveLength(1);
          expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(
            newerPrompt,
          );
        }
        releaseTurn();
        expect(await boardSend).toMatchObject({ kind: "dispatched" });
        await vi.waitFor(() => expect(turnCommands()).toHaveLength(1));
        const command = turnCommands()[0]!;
        const message = command.message as { messageId: MessageId; text: string };
        expect(message.text).toBe(prompt);
        const created = addThreadToSnapshot(fixture.snapshot, THREAD_ID);
        const startedThread = {
          ...created.threads.find((thread) => thread.id === THREAD_ID)!,
          messages: [
            createUserMessage({ id: message.messageId, text: message.text, offsetSeconds: 1 }),
          ],
          session: {
            ...createSnapshotForTargetUser({
              targetMessageId: message.messageId,
              targetText: prompt,
            }).threads[0]!.session!,
            threadId: THREAD_ID,
            status: "ready" as const,
            activeTurnId: null,
          },
          latestTurn: {
            turnId: TurnId.makeUnsafe("board-chat-race-turn"),
            state: "completed" as const,
            requestedAt: NOW_ISO,
            startedAt: NOW_ISO,
            completedAt: NOW_ISO,
            assistantMessageId: null,
          },
        };
        fixture.snapshot = {
          ...created,
          threads: [startedThread],
          snapshotSequence: created.snapshotSequence + 1,
        };
        useStore.getState().syncServerReadModel(fixture.snapshot);
        useStore.getState().syncServerThreadDetailHotPath(startedThread);
        await vi.waitFor(() => {
          expect(useThreadDispatchStore.getState().threads[THREAD_ID]?.localDispatch).toBeFalsy();
          expect(document.querySelectorAll('[data-message-role="user"]')).toHaveLength(1);
          expect(page.getByTestId("composer-editor").element().textContent).toContain(newerPrompt);
          expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(
            newerPrompt,
          );
        });
        // Real board reconciliation consumes the runtime acknowledgement and drops its optimistic move.
        await mounted.router.navigate({
          to: "/kanban/$projectId",
          params: { projectId: PROJECT_ID },
        });
        await vi.waitFor(() =>
          expect(
            useKanbanUiStore.getState().optimisticDispatchByThreadId[THREAD_ID],
          ).toBeUndefined(),
        );
        await mounted.router.navigate({ to: "/$threadId", params: { threadId: THREAD_ID } });
        await vi.waitFor(() => {
          expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(
            newerPrompt,
          );
          expect(page.getByTestId("composer-editor").element().textContent).toContain(newerPrompt);
          expect(
            document.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')
              ?.disabled,
          ).toBe(false);
        });
        (await waitForSendButton()).click();
        await vi.waitFor(() => expect(turnCommands()).toHaveLength(2));
        expect((turnCommands()[1]!.message as { text: string }).text).toBe(newerPrompt);
      } finally {
        releaseTurn();
        await boardSend;
        await mounted.cleanup();
        restoreNativeApi();
      }
    },
  );

  it("keeps the first sent message visible throughout draft promotion", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi();
    useComposerDraftStore.getState().setProjectDraftThreadId(PROJECT_ID, THREAD_ID);
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createDraftOnlySnapshot(),
    });

    try {
      const prompt = "Keep the first message on screen";
      const draftCreatedAt = useComposerDraftStore.getState().getDraftThread(THREAD_ID)?.createdAt;
      expect(draftCreatedAt).toBeDefined();
      useComposerDraftStore.getState().setPrompt(THREAD_ID, prompt);
      const sendButton = await waitForSendButton();
      expect(sendButton.disabled).toBe(false);
      sendButton.click();
      const startCommand = await vi.waitFor(() => {
        const command = wsRequests
          .map(readDispatchedCommand)
          .find((candidate) => candidate?.type === "thread.turn.start");
        expect(command).toBeDefined();
        return command!;
      });
      const createCommand = wsRequests
        .map(readDispatchedCommand)
        .find((command) => command?.type === "thread.create");
      expect(createCommand?.createdAt).toBe(startCommand.createdAt);
      expect(createCommand?.createdAt).not.toBe(draftCreatedAt);
      const message = startCommand.message as { messageId: MessageId; text: string };
      const messageSelector = `[data-message-id="${message.messageId}"][data-message-role="user"]`;
      const expectTranscript = async () => {
        await waitForLayout();
        expect(document.querySelectorAll(messageSelector)).toHaveLength(1);
        expect(document.querySelector(messageSelector)?.textContent).toContain(prompt);
        expect(document.querySelector('[data-empty-landing-composer-block="true"]')).toBeNull();
        expect(mounted.router.state.location.pathname).toBe(`/${THREAD_ID}`);
      };
      await expectTranscript();

      const createdSnapshot = addThreadToSnapshot(fixture.snapshot, THREAD_ID);
      const createdThread = { ...createdSnapshot.threads[0]!, session: null };
      fixture.snapshot = { ...createdSnapshot, threads: [createdThread] };
      useStore
        .getState()
        .syncServerShellSnapshot(createShellSnapshotFromReadModel(fixture.snapshot));
      await expectTranscript();
      useStore.getState().syncServerThreadDetailHotPath(createdThread);
      await expectTranscript();

      const startedThread = {
        ...createdThread,
        messages: [
          {
            ...createUserMessage({ id: message.messageId, text: message.text, offsetSeconds: 1 }),
            createdAt: startCommand.createdAt as string,
            updatedAt: startCommand.createdAt as string,
          },
        ],
      };
      fixture.snapshot = {
        ...fixture.snapshot,
        snapshotSequence: fixture.snapshot.snapshotSequence + 1,
        threads: [startedThread],
      };
      useStore.getState().syncServerThreadDetailHotPath(startedThread);
      useComposerDraftStore.getState().finalizePromotedDraftThread(THREAD_ID);
      await expectTranscript();

      // A creation snapshot can finish after the first message echo.
      useStore.getState().syncServerThreadDetailHotPath(createdThread);
      await expectTranscript();
    } finally {
      await mounted.cleanup();
      restoreNativeApi();
    }
  });

  it("shows a rejected first send on the empty landing and restores the original draft", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi({ rejectTurnStart: true });
    useComposerDraftStore.getState().setProjectDraftThreadId(PROJECT_ID, THREAD_ID);
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createDraftOnlySnapshot(),
    });
    try {
      const prompt = "Keep the draft when the first send fails";
      await page.getByTestId("composer-editor").fill(prompt);
      const sendButton = await waitForSendButton();
      await vi.waitFor(() => expect(sendButton.disabled).toBe(false));
      sendButton.click();
      await vi.waitFor(() => {
        expect(
          wsRequests
            .map(readDispatchedCommand)
            .some((command) => command?.type === "thread.turn.start"),
        ).toBe(true);
        expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(prompt);
        expect(hasActiveComposerSend(THREAD_ID)).toBe(false);
      });
      await expect.element(page.getByTestId("empty-landing-heading")).toBeVisible();
      await expect
        .element(page.getByText("Turn start failed for test.", { exact: true }))
        .toBeVisible();
    } finally {
      restoreNativeApi();
      await mounted.cleanup();
    }
  });

  it("preserves a promoted chat and reconciles its exact late first message on retry", async () => {
    const turnStarts = () =>
      wsRequests
        .map(readDispatchedCommand)
        .filter((command) => command?.type === "thread.turn.start");
    const restoreNativeApi = installDeterministicSendNativeApi({
      beforeTurnStart: async () => {
        throw Object.assign(new Error("Delivery could not be checked."), {
          _tag: "WsTransportRequestInterruptedError",
          code: "WS_TURN_SETTLEMENT_UNAVAILABLE",
          delivery: "unknown",
        });
      },
    });
    useComposerDraftStore.getState().setProjectDraftThreadId(PROJECT_ID, THREAD_ID);
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createDraftOnlySnapshot(),
    });
    try {
      const prompt = "Reconcile the exact original message";
      await page.getByTestId("composer-editor").fill(prompt);
      const sendButton = await waitForSendButton();
      await vi.waitFor(() => expect(sendButton.disabled).toBe(false));
      sendButton.click();
      await vi.waitFor(() => {
        expect(turnStarts()).toHaveLength(1);
        expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(prompt);
        expect(hasActiveComposerSend(THREAD_ID)).toBe(false);
      });
      expect(
        wsRequests.map(readDispatchedCommand).some((command) => command?.type === "thread.delete"),
      ).toBe(false);

      const original = turnStarts()[0]!;
      const message = original.message as { messageId: MessageId; text: string };
      const createdSnapshot = addThreadToSnapshot(fixture.snapshot, THREAD_ID);
      const startedThread = {
        ...createdSnapshot.threads[0]!,
        session: null,
        messages: [
          {
            ...createUserMessage({ id: message.messageId, text: message.text, offsetSeconds: 1 }),
            createdAt: original.createdAt as string,
            updatedAt: original.createdAt as string,
          },
        ],
      };
      fixture.snapshot = { ...createdSnapshot, threads: [startedThread] };
      useStore
        .getState()
        .syncServerShellSnapshot(createShellSnapshotFromReadModel(fixture.snapshot));
      useStore.getState().syncServerThreadDetailHotPath(startedThread);
      await vi.waitFor(() => {
        expect(useStore.getState().messageByThreadId?.[THREAD_ID]?.[message.messageId]?.id).toBe(
          message.messageId,
        );
      });
      await waitForLayout();

      const retryButton = await waitForSendButton();
      await vi.waitFor(() => expect(retryButton.disabled).toBe(false));
      retryButton.click();
      await vi.waitFor(
        () => {
          expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt ?? "").toBe(
            "",
          );
        },
        { timeout: 8_000 },
      );
      expect(turnStarts()).toEqual([original]);
    } finally {
      restoreNativeApi();
      await mounted.cleanup();
    }
  });

  it("keeps a sent draft prompt out of the composer once the server recorded it", async () => {
    const turnStartCommand = () =>
      wsRequests
        .map(readDispatchedCommand)
        .find((command) => command?.type === "thread.turn.start");
    // The server records the first message, then the acknowledgement fails.
    const restoreNativeApi = installDeterministicSendNativeApi({
      rejectTurnStart: true,
      beforeTurnStart: async () => {
        const command = turnStartCommand()!;
        const message = command.message as { messageId: MessageId; text: string };
        const createdSnapshot = addThreadToSnapshot(fixture.snapshot, THREAD_ID);
        const startedThread = {
          ...createdSnapshot.threads[0]!,
          session: null,
          messages: [
            {
              ...createUserMessage({ id: message.messageId, text: message.text, offsetSeconds: 1 }),
              createdAt: command.createdAt as string,
              updatedAt: command.createdAt as string,
            },
          ],
        };
        fixture.snapshot = { ...createdSnapshot, threads: [startedThread] };
        useStore
          .getState()
          .syncServerShellSnapshot(createShellSnapshotFromReadModel(fixture.snapshot));
        useStore.getState().syncServerThreadDetailHotPath(startedThread);
      },
    });
    useComposerDraftStore.getState().setProjectDraftThreadId(PROJECT_ID, THREAD_ID);
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createDraftOnlySnapshot(),
    });

    try {
      useComposerDraftStore.getState().setPrompt(THREAD_ID, "Send this only once");
      const sendButton = await waitForSendButton();
      await vi.waitFor(() => expect(sendButton.disabled).toBe(false));
      sendButton.click();
      await vi.waitFor(() => expect(turnStartCommand()).toBeDefined());
      await vi.waitFor(() => expect(hasActiveComposerSend(THREAD_ID)).toBe(false), {
        timeout: 8_000,
        interval: 16,
      });
      await waitForLayout();

      expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt ?? "").toBe("");
      expect(
        wsRequests.map(readDispatchedCommand).some((command) => command?.type === "thread.delete"),
      ).toBe(false);
    } finally {
      restoreNativeApi();
      await mounted.cleanup();
    }
  });

  it.each([
    "stored project draft",
    "active project",
    "temporary project draft",
    "sending project draft",
  ] as const)("opens a chat in the project environment alongside a %s", async (workspaceSource) => {
    const activeWorkspace = "/repo/worktrees/header-active";
    const draftWorkspace = "/repo/worktrees/header-draft";
    useProjectEnvironmentStore.setState({ envModeByProjectId: { [PROJECT_ID]: "worktree" } });
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: MessageId.makeUnsafe("header-new-thread-workspace"),
      targetText: "Saved chat in the active workspace",
    });
    const mounted = await mountChatView({
      viewport: { ...DEFAULT_VIEWPORT, width: 1_800 },
      snapshot: {
        ...snapshot,
        threads: snapshot.threads.map((thread) => ({
          ...thread,
          branch: "feature/active",
          worktreePath: activeWorkspace,
          envMode: "worktree",
        })),
      },
    });
    let releaseSend: (() => void) | undefined;
    let pendingSend: Promise<boolean> | undefined;
    try {
      const reusesDraft = workspaceSource === "stored project draft";
      if (workspaceSource !== "active project") {
        useComposerDraftStore.getState().setProjectDraftThreadId(PROJECT_ID, OTHER_THREAD_ID, {
          branch: "feature/draft",
          worktreePath: draftWorkspace,
          envMode: "worktree",
          isTemporary: workspaceSource === "temporary project draft",
        });
        useComposerDraftStore.getState().setPrompt(OTHER_THREAD_ID, "Keep this unsent work");
        if (workspaceSource === "sending project draft") {
          pendingSend = runComposerSendOnce(
            OTHER_THREAD_ID,
            () =>
              new Promise<boolean>((resolve) => {
                releaseSend = () => resolve(true);
              }),
          );
        }
      }

      await page.getByRole("button", { name: "New thread in this workspace" }).click();
      await waitForURL(
        mounted.router,
        (path) => path !== `/${THREAD_ID}`,
        "The thread-strip + should open the project draft.",
      );
      const targetId = ThreadId.makeUnsafe(mounted.router.state.location.pathname.slice(1));
      if (reusesDraft) expect(targetId).toBe(OTHER_THREAD_ID);
      else expect(targetId).not.toBe(OTHER_THREAD_ID);
      // A reopened draft keeps the workspace it already had. A new chat takes the project's
      // environment — its saved local/worktree choice and the branch its checkout is on —
      // and never the worktree of the chat on screen.
      await vi.waitFor(() =>
        expect(useComposerDraftStore.getState().getDraftThread(targetId)).toMatchObject({
          projectId: PROJECT_ID,
          ...(reusesDraft
            ? { branch: "feature/draft", worktreePath: draftWorkspace, envMode: "worktree" }
            : { branch: "main", worktreePath: null, envMode: "worktree" }),
        }),
      );
      if (reusesDraft) {
        expect(useComposerDraftStore.getState().draftsByThreadId[targetId]?.prompt).toBe(
          "Keep this unsent work",
        );
        await expect
          .poll(async () => (await waitForComposerEditor()).textContent)
          .toContain("Keep this unsent work");
      }
    } finally {
      releaseSend?.();
      await pendingSend;
      await mounted.cleanup();
    }
  });

  it("keeps composer edits made while New thread reopens a stored draft", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("stored-draft-reopen"),
        targetText: "Stored draft reopen",
      }),
    });

    try {
      useComposerDraftStore.getState().setProjectDraftThreadId(PROJECT_ID, OTHER_THREAD_ID);
      useComposerDraftStore.getState().setPrompt(OTHER_THREAD_ID, "Older stored draft");
      const newThreadButton = page.getByLabelText("Create new thread in Project").element();
      (newThreadButton as HTMLElement).click();
      // Type into the reopened draft as soon as its route is active, while the
      // New thread navigation is still settling.
      await new Promise<void>((resolve) => {
        let microtaskChecks = 0;
        const editWhenRouted = () => {
          if (mounted.router.state.location.pathname === `/${OTHER_THREAD_ID}`) {
            useComposerDraftStore.getState().setPrompt(OTHER_THREAD_ID, "Newer typed text");
            resolve();
            return;
          }
          microtaskChecks += 1;
          if (microtaskChecks < 10_000) queueMicrotask(editWhenRouted);
          else window.setTimeout(editWhenRouted, 0);
        };
        editWhenRouted();
      });
      await vi.waitFor(() =>
        expect(document.querySelector('[data-testid="empty-landing-heading"]')).not.toBeNull(),
      );
      await waitForLayout();

      expect(useComposerDraftStore.getState().draftsByThreadId[OTHER_THREAD_ID]?.prompt).toBe(
        "Newer typed text",
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it.each([
    { kind: "forked", envMode: "local", started: false },
    { kind: "forked", envMode: "worktree", started: false },
    { kind: "forked", envMode: "local", started: true },
    { kind: "forked", envMode: "worktree", started: true },
    { kind: "standalone", envMode: "local", started: false },
    { kind: "standalone", envMode: "local", started: true },
  ] as const)(
    "keeps $kind sidechat composer free of workspace controls ($envMode, started=$started)",
    async ({ kind, envMode, started }) => {
      const snapshot = addThreadToSnapshot(createDraftOnlySnapshot(), THREAD_ID);
      const sidechat = {
        ...snapshot.threads[0]!,
        session: null,
        envMode,
        worktreePath: envMode === "worktree" ? "/repo-sidechat-worktree" : null,
        workingDirectory: "/repo-sidechat-worktree/packages",
        ...(kind === "forked"
          ? { sidechatSourceThreadId: OTHER_THREAD_ID }
          : {
              sidechatContext: {
                kind: "github-item" as const,
                itemKind: "pullRequest" as const,
                repository: "acme/widgets",
                number: 1368,
                url: "https://github.com/acme/widgets/pull/1368",
              },
            }),
        messages: started
          ? [
              createUserMessage({
                id: MessageId.makeUnsafe("sidechat-follow-up"),
                text: "Keep discussing this context",
                offsetSeconds: 0,
              }),
            ]
          : [],
      };
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: { ...snapshot, threads: [sidechat] },
      });

      try {
        const editor = await waitForComposerEditor();
        expect(document.querySelector('[data-testid="empty-landing-heading"]')).toBeNull();
        expect(document.querySelector('[data-empty-landing-controls="true"]')).toBeNull();
        expect(document.body.textContent).not.toContain("Import your Claude Code");
        expect(document.body.textContent).not.toContain("Let's build");
        await expect
          .element(page.getByRole("button", { name: "Local", exact: true }))
          .not.toBeInTheDocument();
        await expect
          .element(page.getByRole("button", { name: "Temporary chat", exact: true }))
          .not.toBeInTheDocument();
        if (kind === "standalone" && !started) {
          expect(editor.getAttribute("aria-placeholder")).toBe("Ask about this pull request");
        }
        if (started) {
          await expect
            .element(page.getByText("Keep discussing this context", { exact: true }))
            .toBeVisible();
        }
        await page.getByRole("button", { name: "Toggle environment panel" }).click();
        await expect
          .element(page.getByRole("button", { name: "Local", exact: true }))
          .not.toBeInTheDocument();
        await expect
          .element(page.getByRole("combobox", { name: "main", exact: true }))
          .not.toBeInTheDocument();
      } finally {
        await mounted.cleanup();
      }
    },
  );

  it("counts the system-font preference and the inactive theme pack toward Restore defaults", async () => {
    const previousTheme = localStorage.getItem("synara:theme");
    // Stay in System mode so only the inactive pack and the font switch differ from defaults.
    const inactiveVariant = window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "light"
      : "dark";
    localStorage.setItem(
      "synara:theme",
      JSON.stringify({
        ...DEFAULT_THEME_STATE,
        systemUiFont: false,
        codeThemeIds: { ...DEFAULT_THEME_STATE.codeThemeIds, [inactiveVariant]: "codex" },
        chromeThemes: {
          ...DEFAULT_THEME_STATE.chromeThemes,
          [inactiveVariant]: getCodeThemeSeed("codex", inactiveVariant),
        },
      }),
    );
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: addThreadToSnapshot(createDraftOnlySnapshot(), THREAD_ID),
    });
    window.dispatchEvent(new StorageEvent("storage", { key: "synara:theme" }));
    const previousNativeApi = window.nativeApi;
    const api = readNativeApi()!;
    const confirm = vi.fn(async () => false);
    Object.defineProperty(window, "nativeApi", {
      configurable: true,
      value: { ...api, dialogs: { ...api.dialogs, confirm } },
    });
    try {
      await mounted.router.navigate({ to: "/settings", search: { section: "appearance" } });
      await expect
        .element(page.getByRole("switch", { name: "Use system UI font", exact: true }))
        .not.toBeChecked();
      const restoreDefaults = page.getByRole("button", { name: "Restore defaults", exact: true });
      await expect.element(restoreDefaults).toBeEnabled();
      await restoreDefaults.click();
      await expect.poll(() => confirm.mock.calls.length).toBe(1);
      expect(confirm).toHaveBeenCalledWith(
        expect.stringContaining(
          inactiveVariant === "dark" ? "Dark theme pack" : "Light theme pack",
        ),
      );
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Use system UI font"));
      expect(confirm).not.toHaveBeenCalledWith(expect.stringContaining("settings:"));
    } finally {
      Object.defineProperty(window, "nativeApi", {
        configurable: true,
        value: previousNativeApi,
      });
      if (previousTheme === null) localStorage.removeItem("synara:theme");
      else localStorage.setItem("synara:theme", previousTheme);
      window.dispatchEvent(new StorageEvent("storage", { key: "synara:theme" }));
      await mounted.cleanup();
    }
  });

  it("switches the empty chat backdrop style from Appearance and releases it on the terminal tab", async () => {
    const snapshot = addThreadToSnapshot(createDraftOnlySnapshot(), THREAD_ID);
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: { ...snapshot, threads: [{ ...snapshot.threads[0]!, session: null }] },
    });
    const goToSettings = () =>
      mounted.router.navigate({ to: "/settings", search: { section: "appearance" } });
    const goToChat = () =>
      mounted.router.navigate({ to: "/$threadId", params: { threadId: THREAD_ID } });
    try {
      await expect.poll(emptyChatBackdropStyle).toBe("temple");
      await expect.poll(emptyLandingTrayControls, { timeout: 3_000 }).not.toBeNull();
      expect(getComputedStyle(emptyLandingTrayControls()!).textShadow).toBe("none");
      await goToSettings();
      await expect.element(appearanceRadio("Temple")).toHaveAttribute("aria-checked", "true");
      const intensity = page.getByRole("slider", { name: "Backdrop intensity" });
      await expect.element(intensity).toHaveAttribute("aria-valuenow", "100");
      (intensity.element() as HTMLElement).focus();
      await userEvent.keyboard("{Home}");
      await expect.poll(() => readStoredAppSettings().emptyChatBackdropIntensity).toBe(10);
      await goToChat();
      await expect
        .poll(
          () => emptyChatBackdropElement() && getComputedStyle(emptyChatBackdropElement()!).opacity,
          { timeout: 3_000 },
        )
        .toBe("0.1");
      await goToSettings();
      await expect.element(intensity).toHaveAttribute("aria-valuenow", "10");
      await appearanceRadio("Gradient").click();
      await expect.poll(() => readStoredAppSettings().emptyChatBackdropStyle).toBe("gradient");
      await goToChat();
      await expect.poll(emptyChatBackdropStyle).toBe("gradient");
      await expect
        .poll(
          () => emptyChatBackdropElement() && getComputedStyle(emptyChatBackdropElement()!).opacity,
          { timeout: 3_000 },
        )
        .toBe("0.1");
      await goToSettings();
      await appearanceRadio("Off").click();
      await expect.poll(() => readStoredAppSettings().showAsciiBackground).toBe(false);
      await goToChat();
      await expect.element(page.getByTestId("empty-landing-heading")).toBeVisible();
      expect(emptyChatBackdropElement()).toBeNull();
      await goToSettings();
      await expect.element(appearanceRadio("Off")).toHaveAttribute("aria-checked", "true");
      await expect.element(intensity).toBeDisabled();
      await page.getByRole("button", { name: "Reset Backdrop intensity to default" }).click();
      await page.getByRole("button", { name: "Reset Empty chat background to default" }).click();
      await expect.element(intensity).toHaveAttribute("aria-valuenow", "100");
      await expect.element(appearanceRadio("Temple")).toHaveAttribute("aria-checked", "true");
      await goToChat();
      await expect.poll(emptyChatBackdropStyle).toBe("temple");
      useTerminalStateStore.getState().openTerminalThreadPage(THREAD_ID, { terminalOnly: false });
      await expect.poll(emptyChatBackdropElement).toBeNull();
      useTerminalStateStore.getState().setTerminalWorkspaceTab(THREAD_ID, "chat");
      await expect.poll(emptyChatBackdropElement).not.toBeNull();
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps the transcript open while the first turn starts before its message arrives", async () => {
    const snapshot = addThreadToSnapshot(createDraftOnlySnapshot(), THREAD_ID);
    const emptyThread = { ...snapshot.threads[0]!, session: null };
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: { ...snapshot, threads: [emptyThread] },
    });

    try {
      await expect.element(page.getByTestId("empty-landing-heading")).toBeInTheDocument();
      // The project name sits in a combobox, which must not drop out of the heading's name.
      expect(
        page.getByTestId("empty-landing-heading").element().getAttribute("aria-label"),
      ).toMatch(/^What should we do in \S.*\?$/);
      const pendingTurn = {
        turnId: TurnId.makeUnsafe("first-turn-starting"),
        state: "running" as const,
        requestedAt: new Date().toISOString(),
        startedAt: null,
        completedAt: null,
        assistantMessageId: null,
      };
      const pendingThread = { ...emptyThread, latestTurn: pendingTurn };
      fixture.snapshot = { ...fixture.snapshot, threads: [pendingThread] };
      useStore.getState().syncServerThreadDetailHotPath(pendingThread);
      await waitForLayout();
      expect(document.querySelector('[data-testid="empty-landing-heading"]')).toBeNull();
      const transcriptPane = document.querySelector('[data-chat-transcript-pane="true"]');
      expect(transcriptPane).not.toBeNull();
      expect(transcriptPane?.textContent).not.toContain("What should");
      expect(transcriptPane?.textContent).not.toContain(
        "Send a message to start the conversation.",
      );

      for (const status of ["starting", "running"] as const) {
        const thread = {
          ...pendingThread,
          session: { ...snapshot.threads[0]!.session!, status },
        };
        fixture.snapshot = { ...fixture.snapshot, threads: [thread] };
        useStore.getState().syncServerThreadDetailHotPath(thread);
        await waitForLayout();
        expect(document.querySelector('[data-testid="empty-landing-heading"]')).toBeNull();
        expect(document.querySelector('[data-chat-transcript-pane="true"]')).toBe(transcriptPane);
      }

      const startedThread = {
        ...pendingThread,
        messages: [
          createUserMessage({
            id: MessageId.makeUnsafe("first-turn-message"),
            text: "Start the first turn",
            offsetSeconds: 1,
          }),
        ],
      };
      fixture.snapshot = { ...fixture.snapshot, threads: [startedThread] };
      useStore.getState().syncServerThreadDetailHotPath(startedThread);
      await expect
        .element(page.getByText("Start the first turn", { exact: true }))
        .toBeInTheDocument();
      expect(document.querySelector('[data-testid="empty-landing-heading"]')).toBeNull();
      expect(document.querySelector('[data-chat-transcript-pane="true"]')).toBe(transcriptPane);
    } finally {
      await mounted.cleanup();
    }
  });

  it.each(["interrupted"] as const)(
    "shows the empty landing for terminal state %s without a start timestamp",
    async (state) => {
      const snapshot = addThreadToSnapshot(createDraftOnlySnapshot(), THREAD_ID);
      const emptyThread = {
        ...snapshot.threads[0]!,
        session: null,
        latestTurn: {
          turnId: TurnId.makeUnsafe("restored-terminal-turn"),
          state,
          requestedAt: isoAt(0),
          startedAt: null,
          completedAt: isoAt(1),
          assistantMessageId: null,
        },
      };
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: { ...snapshot, threads: [emptyThread] },
      });

      try {
        expect(document.querySelector('[data-testid="empty-landing-heading"]')).not.toBeNull();
        expect(document.querySelector('[data-empty-landing-composer-block="true"]')).not.toBeNull();
      } finally {
        await mounted.cleanup();
      }
    },
  );

  it.each(["success", "failure", "revisit", "cancel"] as const)(
    "opens another draft during worktree creation and preserves the original send on %s",
    async (outcome) => {
      let finishCreation!: () => void;
      const creationGate = new Promise<void>((resolve) => {
        finishCreation = resolve;
      });
      const restoreNativeApi = installDeterministicSendNativeApi({
        projectThreadCommands: true,
        beforeWorktreeCreation: async () => {
          await creationGate;
          if (outcome !== "success") throw new Error("Worktree creation failed for test.");
        },
      });
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: createSnapshotForTargetUser({
          targetMessageId: MessageId.makeUnsafe("worktree-new-thread-shortcut"),
          targetText: "worktree shortcut",
        }),
      });

      try {
        useProjectEnvironmentStore.getState().setProjectEnvMode(PROJECT_ID, "worktree");
        await page.getByTestId("new-thread-button").click();
        const sendingPath = await waitForURL(
          mounted.router,
          (path) => UUID_ROUTE_RE.test(path),
          "Expected a worktree draft.",
        );
        const sendingId = sendingPath.slice(1) as ThreadId;
        useComposerDraftStore.getState().setPrompt(sendingId, "Create while I start another task");
        await vi.waitFor(() => {
          expect(useComposerDraftStore.getState().getDraftThread(sendingId)?.branch).toBe("main");
        });
        const sendButton = await waitForSendButton();
        await vi.waitFor(() => expect(sendButton.disabled).toBe(false));
        sendButton.click();
        await vi.waitFor(() => {
          expect(
            wsRequests.some((request) => request._tag === WS_METHODS.gitCreateDetachedWorktree),
          ).toBe(true);
        });

        // The real sidebar must display the durable thread while the git RPC is pending.
        await vi.waitFor(
          () => {
            expect(
              document.querySelector(
                '[role="button"][aria-label="Open Create while I start another task"]',
              ),
            ).toBeTruthy();
            expect(
              document.querySelector('[role="img"][aria-label="Preparing worktree"]'),
            ).toBeTruthy();
          },
          { timeout: 8_000, interval: 16 },
        );
        expect(
          wsRequests
            .map(readDispatchedCommand)
            .filter((command) => command?.type === "thread.turn.start"),
        ).toHaveLength(0);

        // Use the actual default mod+N shortcut while the worktree RPC is unresolved.
        await dispatchConfiguredShortcutWhenReady(window, { key: "n" });
        const nextPath = await waitForURL(
          mounted.router,
          (path) => UUID_ROUTE_RE.test(path) && path !== sendingPath,
          "New thread must remain available during worktree creation.",
        );
        const nextId = nextPath.slice(1) as ThreadId;
        expect(useComposerDraftStore.getState().getDraftThread(sendingId)).not.toBeNull();
        expect(
          useComposerDraftStore.getState().getDraftThreadByProjectId(PROJECT_ID)?.threadId,
        ).toBe(nextId);
        useComposerDraftStore.getState().setPrompt(nextId, "Independent draft");
        const nextPlanSource = {
          threadId: THREAD_ID,
          planId: OrchestrationProposedPlanId.makeUnsafe("independent-draft-plan"),
        };
        if (outcome === "success") {
          useComposerDraftStore.getState().setRestoredSourceProposedPlan(nextId, {
            threadId: nextId,
            restoredPrompt: "Independent draft",
            sourceProposedPlan: nextPlanSource,
          });
          await vi.waitFor(() =>
            expect(document.querySelector('[contenteditable="true"]')?.textContent).toContain(
              "Independent draft",
            ),
          );
        }
        if (outcome === "revisit" || outcome === "cancel") {
          await page
            .getByRole("button", { name: "Open Create while I start another task", exact: true })
            .click();
          await vi.waitFor(
            () =>
              expect(
                Array.from(document.querySelectorAll("button")).find(
                  (button) => button.textContent?.trim() === "Cancel",
                ),
              ).toBeTruthy(),
            { timeout: 8_000 },
          );
        }
        if (outcome === "cancel") {
          const cancel = Array.from(document.querySelectorAll("button")).find(
            (button) => button.textContent?.trim() === "Cancel",
          );
          cancel?.click();
          await vi.waitFor(() =>
            expect(useComposerDraftStore.getState().draftsByThreadId[sendingId]?.prompt).toBe(
              "Create while I start another task",
            ),
          );
        }
        if (outcome === "revisit") {
          await mounted.router.navigate({ to: "/$threadId", params: { threadId: THREAD_ID } });
          useComposerDraftStore.getState().setPrompt(THREAD_ID, "Existing task draft");
          await vi.waitFor(() =>
            expect(document.querySelector('[contenteditable="true"]')?.textContent).toContain(
              "Existing task draft",
            ),
          );
        }
        finishCreation();

        await vi.waitFor(
          () => {
            if (outcome === "success") {
              const turns = wsRequests
                .map(readDispatchedCommand)
                .filter((command) => command?.type === "thread.turn.start");
              expect(turns).toHaveLength(1);
              expect(turns[0]).toMatchObject({ threadId: sendingId });
            } else {
              expect(useComposerDraftStore.getState().draftsByThreadId[sendingId]?.prompt).toBe(
                "Create while I start another task",
              );
              expect(
                wsRequests
                  .map(readDispatchedCommand)
                  .filter((command) => command?.type === "thread.turn.start"),
              ).toHaveLength(0);
            }
            expect(mounted.router.state.location.pathname).toBe(
              outcome === "revisit"
                ? `/${THREAD_ID}`
                : outcome === "cancel"
                  ? sendingPath
                  : nextPath,
            );
            expect(useComposerDraftStore.getState().draftsByThreadId[nextId]?.prompt).toBe(
              "Independent draft",
            );
          },
          { timeout: 8_000, interval: 16 },
        );
        if (outcome === "success") {
          const worktreeCheckbox = await waitForWorktreeCheckbox();
          worktreeCheckbox.click();
          await vi.waitFor(() =>
            expect(worktreeCheckbox.getAttribute("aria-checked")).toBe("false"),
          );
          const nextSend = await waitForSendButton();
          await vi.waitFor(() => expect(nextSend.disabled).toBe(false));
          nextSend.click();
          await vi.waitFor(() => {
            const nextTurn = wsRequests
              .map(readDispatchedCommand)
              .find(
                (command) => command?.type === "thread.turn.start" && command.threadId === nextId,
              );
            expect(nextTurn).toMatchObject({ sourceProposedPlan: nextPlanSource });
          });
        }
      } finally {
        finishCreation();
        await mounted.cleanup();
        restoreNativeApi();
      }
    },
  );

  it("creates one detached worktree and one message after repeated first sends", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi();
    let releaseBranchRead: () => void = noop;
    const branchReadGate = new Promise<void>((resolve) => {
      releaseBranchRead = resolve;
    });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-new-worktree-send-test" as MessageId,
        targetText: "new worktree send test",
      }),
    });

    try {
      const newThreadButton = page.getByTestId("new-thread-button");
      await expect.element(newThreadButton).toBeInTheDocument();
      await newThreadButton.click();

      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new draft thread UUID.",
      );
      const newThreadId = newThreadPath.slice(1) as ThreadId;

      await vi.waitFor(
        () => {
          expect(
            useComposerDraftStore.getState().getDraftThreadByProjectId(PROJECT_ID)?.threadId,
          ).toBe(newThreadId);
          expect(mounted.router.state.location.pathname).toBe(newThreadPath);
          expect(mounted.router.state.status).toBe("idle");
        },
        { timeout: 8_000, interval: 16 },
      );
      (await waitForWorktreeCheckbox()).click();

      await vi.waitFor(
        () => {
          expect(useComposerDraftStore.getState().getDraftThread(newThreadId)?.envMode).toBe(
            "worktree",
          );
        },
        { timeout: 8_000, interval: 16 },
      );

      useComposerDraftStore.getState().setPrompt(newThreadId, "Ship it");
      await vi.waitFor(
        () => {
          expect(useComposerDraftStore.getState().getDraftThread(newThreadId)).toMatchObject({
            envMode: "worktree",
            branch: "main",
          });
        },
        { timeout: 8_000, interval: 16 },
      );
      const composerEditor = await waitForComposerEditor();
      await vi.waitFor(
        () => {
          expect(composerEditor.textContent ?? "").toContain("Ship it");
        },
        { timeout: 8_000, interval: 16 },
      );

      const sendButton = await waitForSendButton();
      expect(sendButton.disabled).toBe(false);
      const gitApi = window.nativeApi!.git;
      const listBranchesForSend = gitApi.listBranches;
      const listBranches = vi
        .spyOn(gitApi, "listBranches")
        .mockImplementationOnce(async (input) => {
          await branchReadGate;
          return listBranchesForSend(input);
        });
      onTestFinished(() => {
        listBranches.mockRestore();
      });
      sendButton.click();
      await vi.waitFor(() => expect(listBranches).toHaveBeenCalled());
      sendButton.click();
      await waitForLayout();
      releaseBranchRead();

      await vi.waitFor(
        () => {
          const createWorktreeRequest = wsRequests.find(
            (request) =>
              request._tag === WS_METHODS.gitCreateDetachedWorktree &&
              request.cwd === "/repo/project" &&
              request.ref === "main" &&
              request.copyChangesFrom === "/repo/project" &&
              request.seedDependencies === true,
          );
          expect(createWorktreeRequest).toBeTruthy();
          const temporaryBranch = createWorktreeRequest?.newBranch;
          expect(typeof temporaryBranch).toBe("string");
          expect(temporaryBranch).toMatch(/^synara\/[0-9a-f]{8}$/);

          const createThreadRequest = wsRequests.find(
            (request) =>
              request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
              typeof request.command === "object" &&
              request.command !== null &&
              "type" in request.command &&
              "threadId" in request.command &&
              request.command.type === "thread.create" &&
              request.command.threadId === newThreadId,
          );
          expect(createThreadRequest).toBeTruthy();
          expect(createThreadRequest?.command).toMatchObject({
            envMode: "worktree",
            branch: "main",
            worktreePath: null,
          });
          const linkedWorkspace = wsRequests
            .map(readDispatchedCommand)
            .find(
              (command) =>
                command?.type === "thread.meta.update" &&
                command.threadId === newThreadId &&
                command.worktreePath === "/repo/.codex/worktrees/generated/synara",
            );
          expect(linkedWorkspace).toMatchObject({
            envMode: "worktree",
            branch: temporaryBranch,
            worktreePath: "/repo/.codex/worktrees/generated/synara",
            associatedWorktreePath: "/repo/.codex/worktrees/generated/synara",
            associatedWorktreeBranch: temporaryBranch,
            associatedWorktreeRef: "0123456789abcdef0123456789abcdef01234567",
          });
        },
        { timeout: 8_000, interval: 16 },
      );
      const sentRows = Array.from(document.querySelectorAll('[data-message-role="user"]')).filter(
        (row) => row.textContent?.includes("Ship it"),
      );
      expect(sentRows).toHaveLength(1);
    } finally {
      releaseBranchRead();
      await mounted.cleanup();
      restoreNativeApi();
    }
  });

  it("keeps worktree setup resolvable while attachments upload", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi();
    let releaseAttachmentUpload: () => void = noop;
    let releaseAttachmentCancel: () => void = noop;
    attachmentUploadBarrier = new Promise<void>((resolve) => {
      releaseAttachmentUpload = resolve;
    });
    attachmentCancelBarrier = new Promise<void>((resolve) => {
      releaseAttachmentCancel = resolve;
    });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-new-worktree-cancel-upload-test" as MessageId,
        targetText: "new worktree cancel upload test",
      }),
    });

    try {
      await page.getByTestId("new-thread-button").click();
      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new draft thread UUID.",
      );
      const newThreadId = newThreadPath.slice(1) as ThreadId;

      const worktreeCheckbox = await waitForWorktreeCheckbox();
      worktreeCheckbox.click();
      await vi.waitFor(() => {
        expect(worktreeCheckbox.getAttribute("aria-checked")).toBe("true");
      });

      useComposerDraftStore.getState().setPrompt(newThreadId, "Cancel before upload finishes");
      useComposerDraftStore.getState().addImage(
        newThreadId,
        createComposerImage({
          id: "new-worktree-cancel-upload-image",
          previewUrl: "blob:new-worktree-cancel-upload-image",
        }),
      );
      const composerForm = document.querySelector<HTMLFormElement>(
        'form[data-chat-composer-form="true"]',
      );
      expect(composerForm).not.toBeNull();
      composerForm!.requestSubmit();

      await expect
        .poll(
          () =>
            document.querySelector<HTMLElement>('[data-timeline-row-kind="worktree-setup"]')
              ?.textContent,
        )
        .toContain("Linking thread workspace");
      const cancelButton = page.getByRole("button", { name: "Cancel" });
      await expect.element(cancelButton).toBeInTheDocument();
      expect(
        wsRequests.some(
          (candidate) => readDispatchedCommand(candidate)?.type === "thread.turn.start",
        ),
      ).toBe(false);

      await cancelButton.click();
      releaseAttachmentCancel();
      attachmentCancelBarrier = null;
      releaseAttachmentUpload();
      attachmentUploadBarrier = null;

      await vi.waitFor(
        () => {
          expect(
            wsRequests.some(
              (candidate) => readDispatchedCommand(candidate)?.type === "thread.turn.start",
            ),
          ).toBe(false);
          expect(
            wsRequests.some(
              (candidate) =>
                candidate._tag === WS_METHODS.gitRemoveWorktree &&
                candidate.path === "/repo/.codex/worktrees/generated/synara" &&
                candidate.force === true &&
                candidate.reclaimTemporaryBranch === true,
            ),
          ).toBe(true);
          expect(document.querySelector('[data-timeline-row-kind="worktree-setup"]')).toBeNull();
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      releaseAttachmentCancel();
      attachmentCancelBarrier = null;
      releaseAttachmentUpload();
      attachmentUploadBarrier = null;
      await mounted.cleanup();
      restoreNativeApi();
    }
  });

  it("runs the setup action from the newly-created worktree before starting the turn", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi();
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withProjectScripts(
        withStudioProject(
          withHomeChatProject(
            createSnapshotForTargetUser({
              targetMessageId: "msg-user-new-worktree-setup-action-test" as MessageId,
              targetText: "new worktree setup action test",
            }),
          ),
        ),
        [
          {
            id: "setup",
            name: "Setup",
            command: "printf setup",
            icon: "configure",
            runOnWorktreeCreate: true,
          },
        ],
      ),
    });

    try {
      const newThreadButton = page.getByTestId("new-thread-button");
      await expect.element(newThreadButton).toBeInTheDocument();
      await newThreadButton.click();

      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new draft thread UUID.",
      );
      const newThreadId = newThreadPath.slice(1) as ThreadId;

      await vi.waitFor(
        () => {
          expect(
            useComposerDraftStore.getState().getDraftThreadByProjectId(PROJECT_ID)?.threadId,
          ).toBe(newThreadId);
          expect(mounted.router.state.location.pathname).toBe(newThreadPath);
          expect(mounted.router.state.status).toBe("idle");
        },
        { timeout: 8_000, interval: 16 },
      );
      (await waitForWorktreeCheckbox()).click();

      useComposerDraftStore.getState().setPrompt(newThreadId, "Ship it with setup");
      await vi.waitFor(
        () => {
          expect(useComposerDraftStore.getState().getDraftThread(newThreadId)).toMatchObject({
            envMode: "worktree",
            branch: "main",
          });
        },
        { timeout: 8_000, interval: 16 },
      );
      const composerEditor = await waitForComposerEditor();
      await vi.waitFor(
        () => {
          expect(composerEditor.textContent ?? "").toContain("Ship it with setup");
        },
        { timeout: 8_000, interval: 16 },
      );

      const sendButton = await waitForSendButton();
      expect(sendButton.disabled).toBe(false);
      const composerForm = document.querySelector<HTMLFormElement>(
        'form[data-chat-composer-form="true"]',
      );
      expect(composerForm).not.toBeNull();
      composerForm!.requestSubmit();

      const createWorktreeRequest = await vi.waitFor(
        () => {
          const request = wsRequests.find(
            (candidate) =>
              candidate._tag === WS_METHODS.gitCreateDetachedWorktree &&
              candidate.cwd === "/repo/project" &&
              candidate.ref === "main",
          );
          expect(request).toBeTruthy();
          if (!request || request._tag !== WS_METHODS.gitCreateDetachedWorktree) {
            throw new Error("Expected create worktree request.");
          }
          return request;
        },
        { timeout: 10_000, interval: 16 },
      );
      const createWorktreeIndex = wsRequests.indexOf(createWorktreeRequest);
      const worktreePath = "/repo/.codex/worktrees/generated/synara";

      const terminalOpenRequest = await vi.waitFor(
        () => {
          const request = wsRequests.find(
            (candidate) =>
              candidate._tag === WS_METHODS.terminalOpen &&
              candidate.threadId === dockTerminalThreadId(newThreadId) &&
              candidate.cwd === worktreePath,
          );
          expect(request).toBeTruthy();
          return request;
        },
        { timeout: 10_000, interval: 16 },
      );
      const terminalOpenIndex = wsRequests.indexOf(terminalOpenRequest!);
      expect(terminalOpenIndex).toBeGreaterThan(createWorktreeIndex);
      expect(terminalOpenRequest).toMatchObject({
        _tag: WS_METHODS.terminalOpen,
        cwd: worktreePath,
        env: {
          SYNARA_PROJECT_ROOT: "/repo/project",
          SYNARA_WORKTREE_PATH: worktreePath,
        },
      });

      const terminalWriteRequest = await vi.waitFor(
        () => {
          const request = wsRequests.find(
            (candidate) =>
              candidate._tag === WS_METHODS.terminalWrite &&
              candidate.threadId === dockTerminalThreadId(newThreadId) &&
              candidate.data === "printf setup\r",
          );
          expect(request).toBeTruthy();
          return request;
        },
        { timeout: 10_000, interval: 16 },
      );
      const terminalWriteIndex = wsRequests.indexOf(terminalWriteRequest!);
      expect(terminalWriteIndex).toBeGreaterThan(terminalOpenIndex);

      const turnStartRequest = await vi.waitFor(
        () => {
          const request = wsRequests.find((candidate) => {
            const command = readDispatchedCommand(candidate);
            return command?.type === "thread.turn.start" && command.threadId === newThreadId;
          });
          expect(request).toBeTruthy();
          return request;
        },
        { timeout: 10_000, interval: 16 },
      );
      expect(wsRequests.indexOf(turnStartRequest!)).toBeGreaterThan(terminalWriteIndex);
    } finally {
      await mounted.cleanup();
      restoreNativeApi();
    }
  });

  it("restores a usable sticky claude model on fresh chat", async () => {
    useComposerDraftStore.setState({
      stickyModelSelectionByProvider: {
        claudeAgent: {
          provider: "claudeAgent",
          model: "claude-opus-4-6",
          options: {
            effort: "max",
            fastMode: true,
          },
        },
      },
      stickyActiveProvider: "claudeAgent",
    });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-sticky-claude-model-test" as MessageId,
        targetText: "sticky claude model test",
      }),
      configureFixture: (nextFixture) => {
        const providers: ServerConfig["providers"] = [
          ...nextFixture.serverConfig.providers,
          {
            provider: "claudeAgent",
            instanceId: "claudeAgent",
            driver: "claudeAgent",
            status: "ready",
            available: true,
            authStatus: "authenticated",
            checkedAt: NOW_ISO,
          },
        ];
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          providers,
        };
        nextFixture.providerStatusesSnapshot = providers;
      },
    });

    try {
      await vi.waitFor(() => {
        expect(
          hasReconciledServerProviderStatuses(mounted.router.options.context.queryClient),
        ).toBe(true);
      });
      const newThreadButton = page.getByTestId("new-thread-button");
      await expect.element(newThreadButton).toBeInTheDocument();

      await newThreadButton.click();

      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new sticky claude draft thread UUID.",
      );
      const newThreadId = newThreadPath.slice(1) as ThreadId;

      expect(useComposerDraftStore.getState().draftsByThreadId[newThreadId]).toMatchObject({
        modelSelectionByProvider: {
          claudeAgent: {
            provider: "claudeAgent",
            model: "claude-opus-4-6",
            options: {
              effort: "max",
              fastMode: true,
            },
          },
        },
        activeProvider: "claudeAgent",
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("falls back from an unauthenticated sticky provider on fresh chat", async () => {
    useComposerDraftStore.setState({
      stickyModelSelectionByProvider: {
        claudeAgent: {
          provider: "claudeAgent",
          model: "claude-opus-4-6",
          options: {
            effort: "max",
            fastMode: true,
          },
        },
      },
      stickyActiveProvider: "claudeAgent",
    });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-unavailable-sticky-claude-test" as MessageId,
        targetText: "unavailable sticky claude test",
      }),
      configureFixture: (nextFixture) => {
        const providers: ServerConfig["providers"] = [
          ...nextFixture.serverConfig.providers,
          {
            provider: "claudeAgent",
            instanceId: "claudeAgent",
            driver: "claudeAgent",
            status: "warning",
            available: true,
            authStatus: "unauthenticated",
            checkedAt: NOW_ISO,
          },
        ];
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          providers,
        };
        nextFixture.providerStatusesSnapshot = providers;
      },
    });

    try {
      await vi.waitFor(() => {
        expect(
          hasReconciledServerProviderStatuses(mounted.router.options.context.queryClient),
        ).toBe(true);
      });
      const newThreadButton = page.getByTestId("new-thread-button");
      await expect.element(newThreadButton).toBeInTheDocument();

      await newThreadButton.click();

      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a healthy fallback draft thread UUID.",
      );
      const newThreadId = newThreadPath.slice(1) as ThreadId;

      expect(useComposerDraftStore.getState().draftsByThreadId[newThreadId]).toMatchObject({
        modelSelectionByProvider: {
          codex: {
            provider: "codex",
            model: "gpt-5",
          },
        },
        activeProvider: "codex",
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("leaves the project default implicit when no sticky composer settings exist", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-default-codex-traits-test" as MessageId,
        targetText: "default codex traits test",
      }),
    });

    try {
      const newThreadButton = page.getByTestId("new-thread-button");
      await expect.element(newThreadButton).toBeInTheDocument();

      await newThreadButton.click();

      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new draft thread UUID.",
      );
      const newThreadId = newThreadPath.slice(1) as ThreadId;

      expect(useComposerDraftStore.getState().draftsByThreadId[newThreadId]).toBeUndefined();
    } finally {
      await mounted.cleanup();
    }
  });

  it("reuses the existing draft thread when the user clicks new thread again", async () => {
    useComposerDraftStore.setState({
      stickyModelSelectionByProvider: {
        codex: {
          provider: "codex",
          model: "gpt-5.3-codex",
          options: {
            reasoningEffort: "medium",
            fastMode: true,
          },
        },
      },
      stickyActiveProvider: "codex",
    });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-draft-codex-traits-precedence-test" as MessageId,
        targetText: "draft codex traits precedence test",
      }),
    });

    try {
      const newThreadButton = page.getByTestId("new-thread-button");
      await expect.element(newThreadButton).toBeInTheDocument();

      await newThreadButton.click();

      const threadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a sticky draft thread UUID.",
      );
      const threadId = threadPath.slice(1) as ThreadId;

      expect(useComposerDraftStore.getState().draftsByThreadId[threadId]).toMatchObject({
        modelSelectionByProvider: {
          codex: {
            provider: "codex",
            model: "gpt-5.3-codex",
            options: {
              reasoningEffort: "medium",
              fastMode: true,
            },
          },
        },
        activeProvider: "codex",
      });

      useComposerDraftStore.getState().setModelSelection(threadId, {
        provider: "codex",
        model: "gpt-5.4",
        options: {
          reasoningEffort: "low",
          fastMode: true,
        },
      });

      await newThreadButton.click();
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 64);
      });

      expect(mounted.router.state.location.pathname).toBe(threadPath);
      expect(useComposerDraftStore.getState().projectDraftThreadIdByProjectId[PROJECT_ID]).toBe(
        threadId,
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("preserves a new-chat draft when switching to another thread and back via New chat", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withActiveHomeChatThread(
        addThreadToSnapshot(
          createSnapshotForTargetUser({
            targetMessageId: "msg-user-home-draft-switch" as MessageId,
            targetText: "home draft switch target",
          }),
          OTHER_THREAD_ID,
        ),
      ),
      configureFixture: (nextFixture) => {
        nextFixture.welcome = {
          ...nextFixture.welcome,
          homeDir: "/Users/tester",
          chatWorkspaceRoot: "/Users/tester/Documents/Synara",
          studioWorkspaceRoot: "/Users/tester/Documents/Synara/Studio",
        };
      },
    });

    try {
      // Start a brand-new home chat (draft thread)
      const newChatButton = page.getByLabelText("Open new chat home");
      await expect.element(newChatButton).toBeInTheDocument();
      await newChatButton.click();
      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new draft thread UUID.",
      );
      const newThreadId = newThreadPath.slice(1) as ThreadId;

      // Type a draft in the new chat
      const prompt = "draft typed in a brand-new home chat";
      useComposerDraftStore.getState().setPrompt(newThreadId, prompt);
      const composerEditor = await waitForComposerEditor();
      await vi.waitFor(
        () => {
          expect(composerEditor.textContent ?? "").toContain(prompt);
        },
        { timeout: 8_000, interval: 16 },
      );

      // Switch to another thread to check on it
      await mounted.router.navigate({
        to: "/$threadId",
        params: { threadId: OTHER_THREAD_ID },
      });
      await waitForLayout();
      await vi.waitFor(
        () => {
          expect(mounted.router.state.location.pathname).toBe(`/${OTHER_THREAD_ID}`);
        },
        { timeout: 8_000, interval: 16 },
      );

      // Come back via "New chat" — must return to the SAME draft thread with the draft intact
      const newChatButtonAgain = page.getByLabelText("Open new chat home");
      await expect.element(newChatButtonAgain).toBeInTheDocument();
      await newChatButtonAgain.click();
      const returnedPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a draft thread UUID.",
      );

      await vi.waitFor(
        () => {
          expect(returnedPath).toBe(newThreadPath);
        },
        { timeout: 8_000, interval: 16 },
      );

      const composerEditorAfter = await waitForComposerEditor();
      await vi.waitFor(
        () => {
          expect(composerEditorAfter.textContent ?? "").toContain(prompt);
        },
        { timeout: 8_000, interval: 16 },
      );

      // The original draft thread must still be registered with its content
      expect(useComposerDraftStore.getState().draftsByThreadId[newThreadId]?.prompt).toBe(prompt);
    } finally {
      await mounted.cleanup();
    }
  });

  it.each(["shortcut", "palette", "native terminal"] as const)(
    "keeps the selected remote owner for the outer %s action",
    async (action) => {
      const controller = {
        environmentId: "controller-test",
        label: "This computer",
        channel: "dev",
        capabilities: { remoteConnections: true },
      } as ExecutionEnvironmentDescriptor;
      vi.mocked(readExecutionContext).mockReturnValue({
        controller,
        execution: controller,
        remote: null,
      });
      // Keep the real controlling shell and router; the remote execution boundary is
      // represented by its registered owner actions instead of loading a second app.
      vi.mocked(WorkspacePanels).mockReturnValue(null);
      const menuListeners = new Set<(action: string) => void>();
      const previousBridge = Object.getOwnPropertyDescriptor(window, "desktopBridge");
      let restored = false;
      const restoreBridges = () => {
        if (restored) return;
        restored = true;
        vi.mocked(readExecutionContext).mockRestore();
        vi.mocked(WorkspacePanels).mockRestore();
        if (previousBridge) Object.defineProperty(window, "desktopBridge", previousBridge);
        else delete window.desktopBridge;
      };
      onTestFinished(restoreBridges);
      const snapshot = createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("remote-owner-action"),
        targetText: "Preserve the selected computer",
      });
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot,
        configureFixture: (nextFixture) => {
          nextFixture.serverConfig = {
            ...nextFixture.serverConfig,
            keybindings: [
              {
                command: "chat.new",
                shortcut: {
                  key: "o",
                  metaKey: false,
                  ctrlKey: false,
                  shiftKey: true,
                  altKey: false,
                  modKey: true,
                },
              },
            ],
          };
        },
      });
      const navigation = {
        newChat: vi.fn().mockResolvedValue("/remote-draft"),
        createChat: vi.fn().mockResolvedValue(undefined),
        openTerminal: vi.fn(),
        browseFolders: vi.fn(),
        createProject: vi.fn(),
        openProject: vi.fn(),
        navigate: vi.fn(),
        recover: vi.fn(),
      };
      try {
        await waitForServerConfigToApply();
        Object.defineProperty(window, "desktopBridge", {
          configurable: true,
          value: {
            ...window.desktopBridge,
            getWsUrl: () => "",
            setTheme: async () => {},
            browser: { ...window.desktopBridge?.browser },
            onMenuAction: (listener: (action: string) => void) => {
              menuListeners.add(listener);
              return () => menuListeners.delete(listener);
            },
          },
        });
        addWorkspaceSession({
          hostId: "remote-owner-test",
          hostName: "Remote computer",
          wsPath: "/ws/remote/owner-test",
          executionScope: {
            environmentId: "remote-owner-test",
            accountAuthority: "https://account.example",
            userId: "alice",
            organizationId: "org",
            channel: "dev",
          },
        });
        updateWorkspaceSession("remote-owner-test", {
          navigation,
          summary: { state: "open", path: "/remote-thread", projects: [], threads: [] },
        });
        await mounted.router.navigate({
          to: "/remote",
          search: { environment: "remote-owner-test", path: "/remote-thread" },
        });
        await waitForLayout();
        if (action === "shortcut") {
          document.querySelector<HTMLElement>('[data-testid="new-thread-button"]')!.focus();
          await dispatchConfiguredShortcutWhenReady(window, { key: "o", shiftKey: true });
        } else if (action === "palette") {
          await page.getByRole("button", { name: "Search", exact: true }).click();
          await page.getByPlaceholder("Search chats or run a command").fill("New chat");
          await page.getByRole("option", { name: /^New chat/ }).click();
        } else {
          for (const listener of menuListeners) listener("new-terminal-tab");
        }
        await vi.waitFor(() => {
          expect(mounted.router.state.location.pathname).toBe("/remote");
          if (action === "native terminal") expect(navigation.openTerminal).toHaveBeenCalledOnce();
          else
            expect(navigation.createChat).toHaveBeenCalledWith(
              action === "shortcut" ? "chat.new" : "chat.newChat",
            );
        });
        expect(useComposerDraftStore.getState().draftThreadsByThreadId).toEqual({});
      } finally {
        await mounted.cleanup();
        removeWorkspaceSession("remote-owner-test");
        restoreBridges();
      }
    },
  );

  it("keeps remote settings off the local computer after a disconnect", async () => {
    const controller = {
      environmentId: "controller-test",
      label: "This computer",
      channel: "dev",
      capabilities: { remoteConnections: true },
    } as ExecutionEnvironmentDescriptor;
    vi.mocked(readExecutionContext).mockReturnValue({
      controller,
      execution: controller,
      remote: null,
    });
    vi.mocked(WorkspacePanels).mockReturnValue(null);
    onTestFinished(() => {
      vi.mocked(readExecutionContext).mockRestore();
      vi.mocked(WorkspacePanels).mockRestore();
    });
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("remote-settings-owner"),
        targetText: "Remote settings owner",
      }),
    });

    const environment = "disconnected-settings-host";
    await mounted.router.navigate({
      to: "/settings",
      search: { section: "providers", computer: environment },
    });
    await expect
      .element(page.getByText("This computer is not connected.", { exact: false }))
      .toBeVisible();
    expect(mounted.router.state.location.search).toMatchObject({
      environment,
      path: "/settings?section=providers",
    });
    expect(page.getByRole("heading", { name: "Providers", exact: true }).query()).toBeNull();

    await mounted.router.navigate({
      to: "/remote",
      search: { environment, path: "/settings?section=appearance" },
    });
    await expect
      .element(page.getByRole("heading", { name: "Appearance", exact: true }))
      .toBeVisible();
    expect(mounted.router.state.location.pathname).toBe("/settings");
  });

  it("creates a new thread from the global chat.new shortcut", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-chat-shortcut-test" as MessageId,
        targetText: "chat shortcut test",
      }),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          keybindings: [
            {
              command: "chat.new",
              shortcut: {
                key: "o",
                metaKey: false,
                ctrlKey: false,
                shiftKey: true,
                altKey: false,
                modKey: true,
              },
              whenAst: {
                type: "not",
                node: { type: "identifier", name: "terminalFocus" },
              },
            },
          ],
        };
      },
    });

    try {
      useProjectEnvironmentStore.getState().setProjectEnvMode(PROJECT_ID, "worktree");
      await waitForNewThreadShortcutLabel();
      await waitForServerConfigToApply();
      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();
      await waitForLayout();
      const nextPath = await triggerChatNewShortcutUntilPath(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new draft thread UUID from the shortcut.",
      );
      expect(
        useComposerDraftStore.getState().getDraftThread(nextPath.slice(1) as ThreadId),
      ).toMatchObject({ envMode: "worktree", worktreePath: null });
    } finally {
      await mounted.cleanup();
    }
  });

  it("focuses the new draft's composer before the next frame after the chat.new shortcut", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-chat-shortcut-focus" as MessageId,
        targetText: "chat shortcut focus",
      }),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          keybindings: [
            {
              command: "chat.new",
              shortcut: {
                key: "o",
                metaKey: false,
                ctrlKey: false,
                shiftKey: true,
                altKey: false,
                modKey: true,
              },
              whenAst: {
                type: "not",
                node: { type: "identifier", name: "terminalFocus" },
              },
            },
          ],
        };
      },
    });
    // Text typed right behind the shortcut is dispatched before any frame runs, so the
    // composer has to own focus without one.
    const heldFrames: FrameRequestCallback[] = [];
    let holdFrames = false;
    const requestFrame = window.requestAnimationFrame.bind(window);
    const requestFrameSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        if (!holdFrames) return requestFrame(callback);
        heldFrames.push(callback);
        return 0;
      });

    try {
      await waitForNewThreadShortcutLabel();
      await waitForServerConfigToApply();
      const seededEditor = await waitForComposerEditor();
      seededEditor.focus();
      await waitForLayout();
      const seededPath = mounted.router.state.location.pathname;

      holdFrames = true;
      const deadline = Date.now() + 8_000;
      while (mounted.router.state.location.pathname === seededPath && Date.now() < deadline) {
        dispatchChatNewShortcut();
        await new Promise((resolve) => window.setTimeout(resolve, 50));
      }

      expect(mounted.router.state.location.pathname).toMatch(UUID_ROUTE_RE);
      expect(mounted.router.state.location.pathname).not.toBe(seededPath);
      const focusedEditor = document.activeElement?.closest('[data-testid="composer-editor"]');
      expect(focusedEditor?.isConnected).toBe(true);
    } finally {
      holdFrames = false;
      requestFrameSpy.mockRestore();
      for (const callback of heldFrames) requestFrame(callback);
      await mounted.cleanup();
    }
  });

  it("closes a worktree handoff dialog when navigating to a draft thread", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("handoff-owner"),
        targetText: "Saved thread handoff",
      }),
    });
    try {
      useComposerDraftStore.getState().setProjectDraftThreadId(PROJECT_ID, OTHER_THREAD_ID, {});
      useComposerDraftStore.getState().setPrompt(OTHER_THREAD_ID, "Destination draft");
      await page.getByRole("button", { name: "Toggle environment panel", exact: true }).click();
      await expect.element(page.getByRole("button", { name: "Local", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Local", exact: true }).click();
      await expect
        .element(page.getByRole("menuitem", { name: "Hand off to new worktree" }))
        .toBeVisible();
      await page.getByRole("menuitem", { name: "Hand off to new worktree" }).click();
      await expect
        .element(page.getByRole("dialog", { name: "Hand off to worktree" }))
        .toBeVisible();
      await page.getByRole("textbox", { name: "Worktree name" }).fill("source-thread-worktree");
      // Browser/history navigation remains possible while the dialog makes background clicks inert.
      await mounted.router.navigate({ to: "/$threadId", params: { threadId: OTHER_THREAD_ID } });
      await vi.waitFor(() => {
        expect(mounted.router.state.location.pathname).toBe(`/${OTHER_THREAD_ID}`);
        expect(document.querySelector('[contenteditable="true"]')?.textContent).toBe(
          "Destination draft",
        );
      });
      await expect
        .element(page.getByRole("dialog", { name: "Hand off to worktree" }), { timeout: 2_000 })
        .not.toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it.each(["saved", "promoted-draft", "terminal"] as const)(
    "reorders a background horizontal tab across navigation and persists the order (%s)",
    async (kind) => {
      const thirdId = ThreadId.makeUnsafe("drag-tab-third");
      let snapshot = createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("drag-tabs"),
        targetText: "Drag tabs",
      });
      snapshot = addThreadToSnapshot(snapshot, thirdId);
      if (kind !== "promoted-draft") snapshot = addThreadToSnapshot(snapshot, OTHER_THREAD_ID);
      snapshot = {
        ...snapshot,
        threads: snapshot.threads.map((thread) =>
          thread.id === thirdId ? Object.assign({}, thread, { title: "Destination tab" }) : thread,
        ),
      };
      const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
      try {
        if (kind === "promoted-draft") {
          useComposerDraftStore.getState().registerDraftThread(OTHER_THREAD_ID, {
            projectId: PROJECT_ID,
          });
          useOpenThreadTabsStore.setState({ threadIds: [THREAD_ID, OTHER_THREAD_ID, thirdId] });
          await vi.waitFor(() =>
            expect(
              document.querySelectorAll('nav[aria-label="Open threads"] [data-surface-tab]'),
            ).toHaveLength(2),
          );
          fixture.snapshot = addThreadToSnapshot(fixture.snapshot, OTHER_THREAD_ID);
          useStore.getState().syncServerReadModel(fixture.snapshot);
          useComposerDraftStore.getState().clearDraftThread(OTHER_THREAD_ID);
        } else if (kind === "terminal") {
          useTerminalStateStore.getState().openTerminalThreadPage(OTHER_THREAD_ID);
        }
        useOpenThreadTabsStore.setState({ threadIds: [THREAD_ID, OTHER_THREAD_ID, thirdId] });
        await vi.waitFor(() =>
          expect(
            document.querySelectorAll('nav[aria-label="Open threads"] [data-surface-tab]'),
          ).toHaveLength(3),
        );
        await waitForLayout();
        const labels = document.querySelectorAll<HTMLButtonElement>(
          'nav[aria-label="Open threads"] [data-surface-tab] > button:not([aria-label])',
        );
        const source = labels[1]!.getBoundingClientRect();
        const x = source.left + source.width / 2;
        const y = source.top + source.height / 2;
        labels[1]!.dispatchEvent(mousePointerEvent("pointerdown", x, y));
        document.dispatchEvent(mousePointerEvent("pointermove", x + 8, y));
        await waitForLayout();
        expect(mounted.router.state.location.pathname).toBe(`/${THREAD_ID}`);
        expect(labels[1]!.getAttribute("aria-current")).toBeNull();
        // Navigation may still arrive while dragging; it must preserve the sortable strip.
        await mounted.router.navigate({
          to: "/$threadId",
          params: { threadId: OTHER_THREAD_ID },
        });
        await vi.waitFor(() =>
          expect(mounted.router.state.location.pathname).toBe(`/${OTHER_THREAD_ID}`),
        );
        const currentLabels = document.querySelectorAll<HTMLButtonElement>(
          'nav[aria-label="Open threads"] [data-surface-tab] > button:not([aria-label])',
        );
        const target = currentLabels[2]!.getBoundingClientRect();
        const targetX = target.left + target.width / 2;
        document.dispatchEvent(mousePointerEvent("pointermove", targetX, y));
        await waitForLayout();
        document.dispatchEvent(mousePointerEvent("pointermove", targetX + 1, y));
        await nextFrame();
        document.dispatchEvent(mousePointerEvent("pointerup", targetX + 1, y));
        await vi.waitFor(() =>
          expect(useOpenThreadTabsStore.getState().threadIds).toEqual([
            THREAD_ID,
            thirdId,
            OTHER_THREAD_ID,
          ]),
        );
        expect(
          JSON.parse(localStorage.getItem("synara:open-thread-tabs:v1")!).state.threadIds,
        ).toEqual([THREAD_ID, thirdId, OTHER_THREAD_ID]);
        await vi.waitFor(() =>
          expect(mounted.router.state.location.pathname).toBe(`/${OTHER_THREAD_ID}`),
        );
        expect(
          document.querySelector('nav[aria-label="Open threads"] button[aria-current="page"]')
            ?.textContent,
        ).toBe("New thread");
        expect(
          [
            ...document.querySelectorAll(
              'nav[aria-label="Open threads"] [data-surface-tab] > button:not([aria-label])',
            ),
          ].map((label) => label.textContent),
        ).toEqual([THREAD_TITLE, "Destination tab", "New thread"]);
      } finally {
        await mounted.cleanup();
      }
    },
  );

  it("keeps close-button pointer travel from starting a horizontal tab drag", async () => {
    const snapshot = addThreadToSnapshot(
      createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("drag-close"),
        targetText: "Close a tab",
      }),
      OTHER_THREAD_ID,
    );
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    try {
      useOpenThreadTabsStore.setState({ threadIds: [THREAD_ID, OTHER_THREAD_ID] });
      await vi.waitFor(() =>
        expect(
          document.querySelectorAll('nav[aria-label="Open threads"] [data-surface-tab]'),
        ).toHaveLength(2),
      );
      const button = document.querySelectorAll<HTMLButtonElement>(
        'nav[aria-label="Open threads"] button[aria-label^="Close "]',
      )[0]!;
      await userEvent.hover(button);
      await userEvent.dragAndDrop(button, button, {
        sourcePosition: { x: 12, y: 12 },
        targetPosition: { x: 19, y: 12 },
      });
      await vi.waitFor(
        () => expect(useOpenThreadTabsStore.getState().threadIds).not.toContain(THREAD_ID),
        {
          timeout: 2_000,
        },
      );
      expect(useOpenThreadTabsStore.getState().threadIds).toEqual([OTHER_THREAD_ID]);
    } finally {
      await mounted.cleanup();
    }
  });

  it("opens the thread menu on a tab right-click and closes the tabs its close row names", async () => {
    const thirdId = ThreadId.makeUnsafe("tab-menu-third");
    const snapshot = addThreadToSnapshot(
      addThreadToSnapshot(
        createSnapshotForTargetUser({
          targetMessageId: MessageId.makeUnsafe("tab-menu"),
          targetText: "Tab menu",
        }),
        OTHER_THREAD_ID,
      ),
      thirdId,
    );
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    try {
      useOpenThreadTabsStore.setState({ threadIds: [THREAD_ID, OTHER_THREAD_ID, thirdId] });
      await vi.waitFor(() =>
        expect(
          document.querySelectorAll('nav[aria-label="Open threads"] [data-surface-tab]'),
        ).toHaveLength(3),
      );
      // The last tab, while the first one is on screen.
      document
        .querySelectorAll('nav[aria-label="Open threads"] [data-surface-tab]')[2]!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 320, clientY: 24 }));
      await vi.waitFor(() =>
        expect(contextMenuRows().map((row) => row.textContent)).toEqual(
          expect.arrayContaining(["Rename thread", "Pin thread", "Archive", "Delete"]),
        ),
      );
      // Nothing sits to the right of the last tab, so that row is left out.
      expect(
        contextMenuRows()
          .map((row) => row.textContent)
          .filter((label) => label?.startsWith("Close ")),
      ).toEqual(["Close Tabs to the Left", "Close Other Tabs"]);
      contextMenuRows()
        .find((row) => row.textContent === "Close Tabs to the Left")!
        .click();

      // The thread on screen was among the closed tabs, so the kept tab takes over.
      await vi.waitFor(() =>
        expect(useOpenThreadTabsStore.getState().threadIds).toEqual([thirdId]),
      );
      expect(mounted.router.state.location.pathname).toBe(`/${thirdId}`);
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps the saved editor chat reachable while an unsent draft is on screen", async () => {
    useOpenThreadTabsStore.setState({ threadIds: [] });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("editor-draft-return"),
        targetText: "Saved editor chat",
      }),
      initialEntry: `/${THREAD_ID}?view=editor`,
    });
    try {
      // A lone active saved chat still needs no redundant rail tab.
      expect(page.getByRole("button", { name: "Chat 1", exact: true }).elements()).toHaveLength(0);
      const draftId = ThreadId.makeUnsafe("019f88ab-cdea-7100-8b00-000000000022");
      useComposerDraftStore.getState().setProjectDraftThreadId(PROJECT_ID, draftId, {});
      useComposerDraftStore.getState().setPrompt(draftId, "Keep this unsent prompt");
      await mounted.router.navigate({
        to: "/$threadId",
        params: { threadId: draftId },
        search: () => ({ view: "editor" as const }),
      });
      await vi.waitFor(() =>
        expect(document.querySelector('[contenteditable="true"]')?.textContent).toBe(
          "Keep this unsent prompt",
        ),
      );
      const savedTab = page.getByRole("button", { name: "Chat 1", exact: true });
      await expect.element(savedTab, { timeout: 2_000 }).toBeVisible();
      expect(savedTab.element().getAttribute("aria-pressed")).toBe("false");
      expect(page.getByRole("button", { name: "Chat 2", exact: true }).elements()).toHaveLength(0);
      await savedTab.click();
      await waitForURL(
        mounted.router,
        (path) => path === `/${THREAD_ID}`,
        "The saved tab should return to its chat from the draft.",
      );
      expect(mounted.router.state.location.search.view).toBe("editor");
      expect(useComposerDraftStore.getState().draftsByThreadId[draftId]?.prompt).toBe(
        "Keep this unsent prompt",
      );
      await expect.element(page.getByTestId("composer-editor")).toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it.each(["terminal", "close", "navigation", "navigation-back", "inflight"] as const)(
    "cancels a pending editor chat tab switch after %s",
    async (action) => {
      const laterThreadId = ThreadId.makeUnsafe("editor-tab-later-navigation");
      const snapshot = addThreadToSnapshot(
        addThreadToSnapshot(
          createSnapshotForTargetUser({
            targetMessageId: MessageId.makeUnsafe("editor-tab-cancel"),
            targetText: "Editor chat",
          }),
          OTHER_THREAD_ID,
        ),
        laterThreadId,
      );
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot,
        initialEntry: `/${THREAD_ID}?view=editor`,
      });
      try {
        const laterNavigation =
          action === "navigation" || action === "navigation-back" || action === "inflight";
        useOpenThreadTabsStore.setState({
          threadIds: [THREAD_ID, OTHER_THREAD_ID, ...(laterNavigation ? [laterThreadId] : [])],
        });
        useTerminalStateStore.getState().setTerminalOpen(THREAD_ID, true);
        await expect
          .element(page.getByRole("button", { name: "Terminal", exact: true }))
          .toBeVisible();
        await page.getByRole("button", { name: "Chat 1", exact: true }).click();
        await waitForLayout();
        // Hold deferred activation until the later terminal, close or navigation action.
        const frames: FrameRequestCallback[] = [];
        const animationFrame = vi
          .spyOn(window, "requestAnimationFrame")
          .mockImplementation((callback) => {
            frames.push(callback);
            return frames.length;
          });
        let pressedLaterTab = false;
        let firstNavigation: Promise<void> | null = null;
        if (action === "inflight") {
          const navigate = mounted.router.navigate;
          vi.spyOn(mounted.router, "navigate").mockImplementation((options) => {
            const result = navigate(options);
            if (
              !pressedLaterTab &&
              options.to === "/$threadId" &&
              options.params &&
              typeof options.params === "object" &&
              "threadId" in options.params &&
              (options.params as { threadId?: string }).threadId === OTHER_THREAD_ID
            ) {
              firstNavigation = result;
              // The second click happens after activate returns, before React commits
              // the first route. Use the actual router, without a synthetic loader.
              queueMicrotask(() => {
                pressedLaterTab = true;
                (
                  page
                    .getByRole("button", { name: "Chat 3", exact: true })
                    .element() as HTMLButtonElement
                ).click();
              });
            }
            return result;
          });
        }
        (
          page.getByRole("button", { name: "Chat 2", exact: true }).element() as HTMLButtonElement
        ).click();
        if (action === "terminal") {
          (
            page
              .getByRole("button", { name: "Terminal", exact: true })
              .element() as HTMLButtonElement
          ).click();
        } else if (action === "inflight") {
          const firstFrames = frames.slice();
          for (const callback of firstFrames) callback(performance.now());
          await vi.waitFor(() => expect(pressedLaterTab).toBe(true), { timeout: 2_000 });
          await firstNavigation;
          await new Promise((resolve) => window.setTimeout(resolve, 0));
          frames.splice(0, firstFrames.length);
        } else if (laterNavigation) {
          await mounted.router.navigate({
            to: "/$threadId",
            params: { threadId: laterThreadId },
            search: () => ({ view: "editor" as const }),
          });
          await expect
            .element(page.getByRole("button", { name: "Chat 3", exact: true }))
            .toHaveAttribute("aria-pressed", "true");
          if (action === "navigation-back") {
            await mounted.router.navigate({
              to: "/$threadId",
              params: { threadId: THREAD_ID },
              search: () => ({ view: "editor" as const }),
            });
            expect(mounted.router.state.location.pathname).toBe(`/${THREAD_ID}`);
            await new Promise((resolve) => window.setTimeout(resolve, 0));
          }
        } else {
          const targetTab = page.getByRole("button", { name: "Chat 2", exact: true }).element();
          const closeButton = targetTab
            .closest("[data-surface-tab]")!
            .querySelector<HTMLButtonElement>("button[aria-label^='Close ']")!;
          closeButton.click();
          await vi.waitFor(() => {
            expect(useOpenThreadTabsStore.getState().threadIds).not.toContain(OTHER_THREAD_ID);
          });
        }
        animationFrame.mockRestore();
        for (const callback of frames) callback(performance.now());
        await new Promise((resolve) => window.setTimeout(resolve, 550));
        expect(mounted.router.state.location.pathname).toBe(
          `/${action === "navigation" || action === "inflight" ? laterThreadId : THREAD_ID}`,
        );
        if (action === "terminal") {
          await expect
            .element(page.getByRole("button", { name: "Terminal", exact: true }))
            .toHaveAttribute("aria-pressed", "true");
        } else if (action === "inflight") {
          expect(
            page
              .getByRole("button", { name: "Chat 3", exact: true })
              .element()
              .getAttribute("aria-pressed"),
          ).toBe("true");
        } else if (action === "navigation-back") {
          expect(
            page
              .getByRole("button", { name: "Chat 1", exact: true })
              .element()
              .getAttribute("aria-pressed"),
          ).toBe("true");
        } else if (action === "close") {
          expect(useOpenThreadTabsStore.getState().threadIds).not.toContain(OTHER_THREAD_ID);
        }
      } finally {
        vi.restoreAllMocks();
        await mounted.cleanup();
      }
    },
  );

  it.each([false, true])(
    "keeps the trailing sidebar PR state accessible (pinned: %s)",
    async (pinned) => {
      const snapshot = createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("sidebar-pr-chip"),
        targetText: "Review the linked pull request",
      });
      const pr = {
        number: 841,
        title: "Fix session recovery",
        url: "https://github.com/acme/synara/pull/841",
        baseBranch: "main",
        headBranch: "fix/session-recovery",
        state: "open" as const,
        isDraft: false,
        mergeability: "mergeable" as const,
      };
      const previousPins = usePinnedThreadsStore.getState().pinnedThreadIds;
      usePinnedThreadsStore.setState({ pinnedThreadIds: pinned ? [THREAD_ID] : [] });
      onTestFinished(() => {
        usePinnedThreadsStore.setState({ pinnedThreadIds: previousPins });
      });
      const mounted = await mountChatView({
        viewport: { ...DEFAULT_VIEWPORT, width: 1280, height: 800 },
        snapshot: {
          ...snapshot,
          threads: snapshot.threads.map((thread) => ({ ...thread, lastKnownPr: pr })),
        },
      });
      try {
        const row = page.getByRole("button", { name: `Open ${THREAD_TITLE}`, exact: true });
        await vi.waitFor(() =>
          expect(useStore.getState().sidebarThreadSummaryById[THREAD_ID]?.lastKnownPr?.number).toBe(
            841,
          ),
        );
        await expect
          .element(row, { timeout: 2_000 })
          .toHaveAccessibleDescription("#841 PR open: Fix session recovery");
        const rowElement = row.element() as HTMLElement;
        expect(rowElement.querySelector('button[aria-label*="#841"]')).toBeNull();
      } finally {
        await mounted.cleanup();
      }
    },
  );

  it("steps through horizontal tabs with the previous/next tab shortcuts, wrapping at the ends", async () => {
    useOpenThreadTabsStore.setState({ threadIds: [] });
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: MessageId.makeUnsafe("tab-shortcuts"),
      targetText: "Tab shortcuts conversation",
    });
    const thirdId = ThreadId.makeUnsafe("tab-shortcuts-third");
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: addThreadToSnapshot(addThreadToSnapshot(snapshot, OTHER_THREAD_ID), thirdId),
    });
    const expectRoute = (threadId: ThreadId) =>
      vi.waitFor(() => expect(mounted.router.state.location.pathname).toBe(`/${threadId}`));
    try {
      useOpenThreadTabsStore.setState({ threadIds: [THREAD_ID, OTHER_THREAD_ID, thirdId] });
      await vi.waitFor(() =>
        expect(
          document.querySelectorAll('nav[aria-label="Open threads"] [data-surface-tab]'),
        ).toHaveLength(3),
      );

      document.querySelector<HTMLElement>('[contenteditable="true"]')!.focus();
      await userEvent.keyboard("Unsent source draft");
      await pressTabShortcut("next");
      await expectRoute(OTHER_THREAD_ID);
      await pressTabShortcut("next");
      await expectRoute(thirdId);
      await pressTabShortcut("next");
      await expectRoute(THREAD_ID);
      expect(document.querySelector('[contenteditable="true"]')?.textContent).toContain(
        "Unsent source draft",
      );
      await pressTabShortcut("previous");
      await expectRoute(thirdId);
    } finally {
      await mounted.cleanup();
    }
  });

  it("switches horizontal tabs without blanking the header or composer", async () => {
    onTestFinished(skipReactDevOwnerStacks());
    useOpenThreadTabsStore.setState({ threadIds: [] });
    let snapshot = createSnapshotForTargetUser({
      targetMessageId: MessageId.makeUnsafe("horizontal-tabs"),
      targetText: "Horizontal tabs conversation",
    });
    {
      const source = snapshot.threads[0]!;
      snapshot = {
        ...snapshot,
        threads: [
          ...snapshot.threads,
          {
            ...source,
            id: OTHER_THREAD_ID,
            title: "Other tab",
            session: source.session ? { ...source.session, threadId: OTHER_THREAD_ID } : null,
            messages: source.messages.map((message) => ({
              ...message,
              id: MessageId.makeUnsafe(`other-${message.id}`),
            })),
          },
        ],
      };
    }
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    try {
      useComposerDraftStore.getState().setPrompt(THREAD_ID, "Draft in first tab");
      useComposerDraftStore.getState().setPrompt(OTHER_THREAD_ID, "Draft in second tab");
      useOpenThreadTabsStore.setState({ threadIds: [THREAD_ID, OTHER_THREAD_ID] });
      await vi.waitFor(() =>
        expect(document.querySelector('[contenteditable="true"]')?.textContent).toContain(
          "Draft in first tab",
        ),
      );
      await waitForLayout();

      let missingFrames = 0;
      let tabWrites = 0;
      const storageWrites = vi.spyOn(Storage.prototype, "setItem");
      onTestFinished(() => storageWrites.mockRestore());
      // The first round trip warms both targets.
      for (let index = 0; index < 4; index += 1) {
        const toSecond = index % 2 === 0;
        const targetId = toSecond ? OTHER_THREAD_ID : THREAD_ID;
        const expectedPrompt = toSecond ? "Draft in second tab" : "Draft in first tab";
        const tabButtons = document.querySelectorAll<HTMLButtonElement>(
          'nav[aria-label="Open threads"] [data-surface-tab] > button:not([aria-label])',
        );
        expect(tabButtons).toHaveLength(2);
        storageWrites.mockClear();
        const startedAt = performance.now();
        tabButtons[toSecond ? 1 : 0]!.click();
        let ready = false;
        while (performance.now() - startedAt < 5_000) {
          await nextFrame();
          const activeTab = document.querySelector(
            'nav[aria-label="Open threads"] button[aria-current="page"]',
          );
          const editor = document.querySelector(
            '[data-chat-composer-form="true"] [contenteditable="true"]',
          );
          if (!activeTab || !editor) missingFrames += 1;
          if (
            mounted.router.state.location.pathname === `/${targetId}` &&
            activeTab &&
            editor?.textContent === expectedPrompt &&
            document.querySelector(
              `[data-assistant-message-id="${toSecond ? "other-" : ""}msg-assistant-21"]`,
            )
          ) {
            const scrollContainer = document.querySelector<HTMLElement>(
              '[data-chat-scroll-container="true"]',
            );
            // A row in the DOM can still be transparent while LegendList
            // settles its initial scroll. Include that work in opening time.
            if (scrollContainer && isTranscriptContentVisible(scrollContainer)) {
              ready = true;
              break;
            }
          }
        }
        expect(ready, "Target tab must show its own composer and transcript").toBe(true);
        tabWrites += storageWrites.mock.calls.filter(
          ([key]) => key === "synara:open-thread-tabs:v1",
        ).length;
        await waitForLayout();
      }
      expect(missingFrames).toBe(0);
      expect(tabWrites).toBe(0);
      expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(
        "Draft in first tab",
      );
      expect(useComposerDraftStore.getState().draftsByThreadId[OTHER_THREAD_ID]?.prompt).toBe(
        "Draft in second tab",
      );
      // Retaining the surrounding composer must not retain another chat's
      // Lexical undo history or route its edits into the destination draft.
      const firstEditor = await waitForComposerEditor();
      await userEvent.click(firstEditor);
      await userEvent.keyboard("{End} private text");
      await vi.waitFor(() =>
        expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toContain(
          "private text",
        ),
      );
      const secondTab = document.querySelectorAll<HTMLButtonElement>(
        'nav[aria-label="Open threads"] [data-surface-tab] > button:not([aria-label])',
      )[1]!;
      secondTab.click();
      await vi.waitFor(() =>
        expect(document.querySelector('[contenteditable="true"]')?.textContent).toBe(
          "Draft in second tab",
        ),
      );
      const secondEditor = await waitForComposerEditor();
      await userEvent.click(secondEditor);
      await userEvent.keyboard(
        isMacNavigatorPlatform() ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}",
      );
      await waitForLayout();
      expect(secondEditor.textContent).toBe("Draft in second tab");
      expect(useComposerDraftStore.getState().draftsByThreadId[OTHER_THREAD_ID]?.prompt).toBe(
        "Draft in second tab",
      );
    } finally {
      await mounted.cleanup();
      useOpenThreadTabsStore.setState({ threadIds: [] });
    }
  });

  it("Cmd/Ctrl+W follows route changes, restores the hidden draft, and yields without a tab", async () => {
    const snapshot = addThreadToSnapshot(
      createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("shortcut-close-route"),
        targetText: "Close the visible conversation",
      }),
      OTHER_THREAD_ID,
    );
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    try {
      const draftId = ThreadId.makeUnsafe("shortcut-hidden-draft");
      useComposerDraftStore.getState().setProjectDraftThreadId(PROJECT_ID, draftId, {});
      useComposerDraftStore.getState().setPrompt(draftId, "Keep this unsent draft");
      useOpenThreadTabsStore.setState({ threadIds: [draftId, THREAD_ID, OTHER_THREAD_ID] });
      await mounted.router.navigate({ to: "/$threadId", params: { threadId: OTHER_THREAD_ID } });
      await vi.waitFor(() =>
        expect(
          document.querySelector('nav[aria-label="Open threads"] button[aria-current="page"]')
            ?.textContent,
        ).toBe("New thread"),
      );
      await userEvent.click(await waitForComposerEditor());
      expect(
        dispatchConfiguredShortcut(document.activeElement!, { key: "w" }).defaultPrevented,
      ).toBe(true);
      await waitForURL(mounted.router, (path) => path === `/${THREAD_ID}`, "Close the current tab");
      expect(useOpenThreadTabsStore.getState().threadIds).toEqual([draftId, THREAD_ID]);
      await userEvent.click(await waitForComposerEditor());
      expect(
        dispatchConfiguredShortcut(document.activeElement!, { key: "w" }).defaultPrevented,
      ).toBe(true);
      await waitForURL(
        mounted.router,
        (path) => path === `/${draftId}`,
        "Restore the hidden draft",
      );
      expect(useComposerDraftStore.getState().draftsByThreadId[draftId]?.prompt).toBe(
        "Keep this unsent draft",
      );
      await vi.waitFor(() =>
        expect(
          document.querySelector('nav[aria-label="Open threads"] [data-surface-tab]'),
        ).toBeNull(),
      );
      expect(dispatchConfiguredShortcut(window, { key: "w" }).defaultPrevented).toBe(false);
    } finally {
      await mounted.cleanup();
      useOpenThreadTabsStore.setState({ threadIds: [] });
    }
  });

  it("Cmd/Ctrl+W preserves a busy dock terminal on Cancel and closes its own session on confirmation", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("shortcut-close-dock"),
        targetText: "Close the focused terminal",
      }),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          keybindings: [
            {
              command: "terminal.close",
              shortcut: {
                key: "w",
                modKey: true,
                metaKey: false,
                ctrlKey: false,
                altKey: false,
                shiftKey: false,
              },
              whenAst: { type: "identifier", name: "terminalFocus" },
            },
          ],
        };
      },
    });
    const previousNativeApi = window.nativeApi;
    const api = readNativeApi()!;
    const confirm = vi.fn(async () => false);
    const close = vi.fn(async () => {});
    Object.defineProperty(window, "nativeApi", {
      configurable: true,
      value: { ...api, dialogs: { ...api.dialogs, confirm }, terminal: { ...api.terminal, close } },
    });
    const paneId = "shortcut-close-dock-pane";
    const scopeId = dockTerminalThreadId(THREAD_ID);
    try {
      useRightDockStore.getState().openPane(THREAD_ID, { kind: "terminal", paneId });
      const terminalInput = await waitForElement<HTMLTextAreaElement>(
        () => document.querySelector(`[data-dock-pane-id="${paneId}"] .xterm-helper-textarea`),
        "Expected the dock terminal keyboard input",
      );
      const terminalId =
        useTerminalStateStore.getState().terminalStateByThreadId[scopeId]!.dockTerminalIdsByPaneId![
          paneId
        ]!;
      useTerminalStateStore.getState().setTerminalActivity(scopeId, terminalId, {
        hasRunningSubprocess: true,
        agentState: null,
      });
      terminalInput.focus();
      expect(dispatchConfiguredShortcut(terminalInput, { key: "w" }).defaultPrevented).toBe(true);
      await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
      expect(close).not.toHaveBeenCalled();
      expect(useRightDockStore.getState().dockStateByThreadId[THREAD_ID]?.panes).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: paneId })]),
      );
      expect(
        useTerminalStateStore.getState().terminalStateByThreadId[scopeId]?.terminalIds,
      ).toContain(terminalId);
      confirm.mockResolvedValue(true);
      terminalInput.focus();
      dispatchConfiguredShortcut(terminalInput, { key: "w" });
      await vi.waitFor(() =>
        expect(close).toHaveBeenCalledWith({
          threadId: scopeId,
          terminalId,
          deleteHistory: true,
        }),
      );
      await vi.waitFor(() =>
        expect(
          useRightDockStore
            .getState()
            .dockStateByThreadId[THREAD_ID]?.panes.some((pane) => pane.id === paneId),
        ).toBe(false),
      );
      expect(mounted.router.state.location.pathname).toBe(`/${THREAD_ID}`);
    } finally {
      if (previousNativeApi)
        Object.defineProperty(window, "nativeApi", {
          configurable: true,
          value: previousNativeApi,
        });
      else Reflect.deleteProperty(window, "nativeApi");
      await mounted.cleanup();
    }
  });

  it("Cmd/Ctrl+W yields to the editor surface and keeps its commands working", async () => {
    const previousNativeApi = window.nativeApi;
    const api = readNativeApi()!;
    Object.defineProperty(window, "nativeApi", {
      configurable: true,
      value: {
        ...api,
        projects: {
          ...api.projects,
          readFile: async () => ({
            relativePath: "sample.ts",
            contents: "const value = 1;\n",
            truncated: false,
            version: "sha256:keyboard-owner",
            encoding: "utf8",
            lineEnding: "lf",
          }),
        },
      },
    });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("shortcut-editor-owner"),
        targetText: "Keep editor keyboard ownership",
      }),
      initialEntry: `/${THREAD_ID}?view=editor&editorFilePath=sample.ts`,
    });
    try {
      await page.getByRole("button", { name: "Edit file", exact: true }).click();
      const editorInput = await waitForElement<HTMLTextAreaElement>(
        () => document.querySelector(".monaco-editor textarea"),
        "Expected the native editor input",
      );
      editorInput.focus();
      expect(dispatchConfiguredShortcut(editorInput, { key: "w" }).defaultPrevented).toBe(false);
      expect(mounted.router.state.location.search.view).toBe("editor");
      editorInput.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "F1",
          bubbles: true,
          cancelable: true,
        }),
      );
      await expect.element(page.getByRole("dialog", { name: "Editor commands" })).toBeVisible();
    } finally {
      if (previousNativeApi)
        Object.defineProperty(window, "nativeApi", {
          configurable: true,
          value: previousNativeApi,
        });
      else Reflect.deleteProperty(window, "nativeApi");
      await mounted.cleanup();
    }
  });

  it("closing the last visible tab returns to an unsent draft hidden from the strip", async () => {
    useOpenThreadTabsStore.setState({ threadIds: [] });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("last-tab-hidden-draft"),
        targetText: "Completed conversation",
      }),
    });
    try {
      await waitForLayout();
      const draftId = ThreadId.makeUnsafe("hidden-unsent-draft");
      useComposerDraftStore.getState().setProjectDraftThreadId(PROJECT_ID, draftId, {});
      useComposerDraftStore.getState().setPrompt(draftId, "Unsent text behind the only tab");
      // The draft is open but has no tab, so the saved chat is the last one in the strip.
      useOpenThreadTabsStore.setState({ threadIds: [draftId, THREAD_ID] });
      const close = await waitForElement<HTMLButtonElement>(
        () => document.querySelector('nav[aria-label="Open threads"] button[aria-label^="Close "]'),
        "The active thread should have a closeable tab.",
      );
      close.click();
      await waitForURL(
        mounted.router,
        (path) => path === `/${draftId}`,
        "Closing the last visible tab should return to the open draft.",
      );
      expect(useComposerDraftStore.getState().draftsByThreadId[draftId]?.prompt).toBe(
        "Unsent text behind the only tab",
      );
      expect(useOpenThreadTabsStore.getState().threadIds).not.toContain(THREAD_ID);
    } finally {
      await mounted.cleanup();
      useOpenThreadTabsStore.setState({ threadIds: [] });
    }
  });

  it.each(["home", "project"] as const)(
    "closing the last %s tab opens a fresh draft in the same project",
    async (surface) => {
      useOpenThreadTabsStore.setState({ threadIds: [] });
      const snapshot = createSnapshotForTargetUser({
        targetMessageId: MessageId.makeUnsafe("last-tab-close"),
        targetText: "Completed conversation",
      });
      const projectId = surface === "home" ? HOME_PROJECT_ID : PROJECT_ID;
      const staleDraftId = ThreadId.makeUnsafe("closed-unsent-draft");
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot:
          surface === "home" ? withActiveHomeChatThread(snapshot) : withHomeChatProject(snapshot),
        configureFixture: (nextFixture) => {
          nextFixture.welcome = {
            ...nextFixture.welcome,
            homeDir: "/Users/tester",
            chatWorkspaceRoot: "/Users/tester/Documents/Synara",
          };
        },
      });
      try {
        await waitForLayout();
        useComposerDraftStore.getState().setProjectDraftThreadId(projectId, staleDraftId, {});
        useComposerDraftStore.getState().setPrompt(staleDraftId, "Unsent text from a closed tab");
        useOpenThreadTabsStore.setState({ threadIds: [THREAD_ID] });
        useProjectEnvironmentStore.getState().setProjectEnvMode(projectId, "worktree");
        const close = await waitForElement<HTMLButtonElement>(
          () =>
            document.querySelector('nav[aria-label="Open threads"] button[aria-label^="Close "]'),
          "The active thread should have a closeable rail tab.",
        );
        close.click();
        await vi.waitFor(() => {
          const nextId = mounted.router.state.location.pathname.slice(1) as ThreadId;
          expect(nextId).not.toBe(THREAD_ID);
          expect(nextId).not.toBe(staleDraftId);
          const state = useComposerDraftStore.getState();
          expect(state.getDraftThread(nextId)?.projectId).toBe(projectId);
          expect(state.getDraftThread(nextId)?.envMode).toBe(
            surface === "home" ? "local" : "worktree",
          );
          expect(state.draftsByThreadId[nextId]?.prompt ?? "").toBe("");
          expect(useOpenThreadTabsStore.getState().threadIds).not.toContain(THREAD_ID);
        });
      } finally {
        await mounted.cleanup();
        useOpenThreadTabsStore.setState({ threadIds: [] });
      }
    },
  );

  it("waits for a completed click before switching tabs without remounting the strip", async () => {
    useOpenThreadTabsStore.setState({ threadIds: [] });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: addThreadToSnapshot(
        createSnapshotForTargetUser({
          targetMessageId: MessageId.makeUnsafe("tab-switch-target"),
          targetText: "Conversation behind the first tab",
        }),
        OTHER_THREAD_ID,
      ),
    });
    try {
      await waitForLayout();
      // The first visit to a saved chat must keep the header mounted.
      useOpenThreadTabsStore.setState({ threadIds: [THREAD_ID, OTHER_THREAD_ID] });
      const strip = await waitForElement<HTMLElement>(
        () => document.querySelector('nav[aria-label="Open threads"]'),
        "The rail chat header should show the open-thread strip.",
      );
      const targetTab = await waitForElement<HTMLButtonElement>(
        () => strip.querySelector('button[title="New thread"]'),
        "The saved thread should have a tab.",
      );
      let stripLeftDocument = false;
      const observer = new MutationObserver(() => {
        if (!strip.isConnected) stripLeftDocument = true;
      });
      observer.observe(document.body, { childList: true, subtree: true });
      try {
        targetTab.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0 }),
        );
        await waitForLayout();
        expect(targetTab.getAttribute("aria-current")).toBeNull();
        expect(mounted.router.state.location.pathname).toBe(`/${THREAD_ID}`);

        targetTab.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
        targetTab.dispatchEvent(
          new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse", button: 0 }),
        );
        await waitForLayout();
        expect(targetTab.getAttribute("aria-current")).toBeNull();
        expect(mounted.router.state.location.pathname).toBe(`/${THREAD_ID}`);

        await userEvent.click(targetTab);
        await Promise.resolve();
        expect(targetTab.getAttribute("aria-current")).toBe("page");

        await vi.waitFor(() =>
          expect(mounted.router.state.location.pathname).toBe(`/${OTHER_THREAD_ID}`),
        );
        await waitForElement(
          () => document.querySelector('[data-testid="empty-landing-heading"]'),
          "The empty thread's landing should render.",
        );
        await waitForLayout();
        expect(stripLeftDocument).toBe(false);
        expect(targetTab.getAttribute("aria-current")).toBe("page");
      } finally {
        observer.disconnect();
      }
    } finally {
      await mounted.cleanup();
      useOpenThreadTabsStore.setState({ threadIds: [] });
    }
  });

  it("reveals an opened transcript once its end scroll lands, not after the list's fallback delay", async () => {
    onTestFinished(skipReactDevOwnerStacks());
    useOpenThreadTabsStore.setState({ threadIds: [] });
    const base = createSnapshotForTargetUser({
      targetMessageId: MessageId.makeUnsafe("transcript-reveal"),
      targetText: "Transcript reveal conversation",
    });
    const source = base.threads[0]!;
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...base,
        threads: [
          source,
          {
            ...source,
            id: OTHER_THREAD_ID,
            title: "Other tab",
            session: source.session ? { ...source.session, threadId: OTHER_THREAD_ID } : null,
            messages: source.messages.map((message) =>
              Object.assign({}, message, { id: MessageId.makeUnsafe(`other-${message.id}`) }),
            ),
          },
        ],
      },
    });
    try {
      useOpenThreadTabsStore.setState({ threadIds: [THREAD_ID, OTHER_THREAD_ID] });
      await waitForLayout();
      const heldFallbackTimers: number[] = [];
      for (let index = 0; index < 5; index += 1) {
        const toSecond = index % 2 === 0;
        const targetId = toSecond ? OTHER_THREAD_ID : THREAD_ID;
        const targetMarkerId = `${toSecond ? "other-" : ""}msg-assistant-21`;
        const tabButtons = document.querySelectorAll<HTMLButtonElement>(
          'nav[aria-label="Open threads"] [data-surface-tab] > button:not([aria-label])',
        );
        let scrolledAt: number | null = null;
        const onScroll = (event: Event) => {
          if ((event.target as HTMLElement | null)?.dataset?.chatScrollContainer === "true") {
            scrolledAt ??= performance.now();
          }
        };
        document.addEventListener("scroll", onScroll, { capture: true });
        // The list hides its rows until its initial end scroll counts as finished, and its
        // fixed fallback for that is a timer. Withhold every such timer while the tab opens:
        // an open that reveals from the scroll-end callback (the native-end check in the
        // @legendapp/list patch) still reveals, while one that leans on the fallback never
        // does. This judges the causal path rather than a wall-clock budget — the old 50 ms
        // median had no headroom on a loaded runner (clean main measured exactly 50.0
        // against < 50), and the reveal itself takes a few frames to route and mount.
        const fallbackTimers = holdTimersWithDelay(LIST_INITIAL_SCROLL_FALLBACK_MS);
        let visibleAt: number | null = null;
        let distanceFromBottomPx: number | null = null;
        let framesWaited = 0;
        try {
          tabButtons[toSecond ? 1 : 0]!.click();
          // A timeout to observe the open, not a budget the product has to meet: the
          // assertion below fails on the causal path even if this loop would run longer.
          while (framesWaited < 240) {
            await nextFrame();
            framesWaited += 1;
            const scrollContainer = document.querySelector<HTMLElement>(
              '[data-chat-scroll-container="true"]',
            );
            if (
              mounted.router.state.location.pathname === `/${targetId}` &&
              scrollContainer?.querySelector(`[data-assistant-message-id="${targetMarkerId}"]`) &&
              isTranscriptContentVisible(scrollContainer)
            ) {
              visibleAt = performance.now();
              distanceFromBottomPx =
                scrollContainer.scrollHeight -
                scrollContainer.clientHeight -
                scrollContainer.scrollTop;
              break;
            }
          }
          expect(
            visibleAt,
            `The opened transcript must reveal without waiting for the list's ${LIST_INITIAL_SCROLL_FALLBACK_MS} ms fallback timer (after ${framesWaited} frames, with ${fallbackTimers.heldCount()} fallback timers withheld)`,
          ).not.toBeNull();
          // Revealing early must not expose a transcript that is not at its end yet.
          expect(distanceFromBottomPx).toBeLessThanOrEqual(1);
          expect(scrolledAt, "Opening a transcript scrolls it to its end").not.toBeNull();
        } finally {
          document.removeEventListener("scroll", onScroll, { capture: true });
          heldFallbackTimers.push(fallbackTimers.heldCount());
          fallbackTimers.flush();
        }
        await waitForLayout();
      }
      // The list did schedule the fallback this test withholds; otherwise the check above
      // would pass without the scroll-end callback having done anything.
      expect(
        heldFallbackTimers.every((held) => held > 0),
        `fallback timers withheld per open: ${JSON.stringify(heldFallbackTimers)}`,
      ).toBe(true);
    } finally {
      await mounted.cleanup();
      useOpenThreadTabsStore.setState({ threadIds: [] });
    }
  });

  it("reveals a transcript that needs no initial scroll on the first frame after it mounts", async () => {
    onTestFinished(skipReactDevOwnerStacks());
    useOpenThreadTabsStore.setState({ threadIds: [] });
    const base = createSnapshotForTargetUser({
      targetMessageId: MessageId.makeUnsafe("short-transcript-reveal"),
      targetText: "Short transcript reveal conversation",
    });
    // One exchange fits the viewport, so the list's end target is the offset it mounts at.
    const source = { ...base.threads[0]!, messages: base.threads[0]!.messages.slice(0, 2) };
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...base,
        threads: [
          source,
          {
            ...source,
            id: OTHER_THREAD_ID,
            title: "Other tab",
            session: source.session ? { ...source.session, threadId: OTHER_THREAD_ID } : null,
            messages: source.messages.map((message) =>
              Object.assign({}, message, { id: MessageId.makeUnsafe(`other-${message.id}`) }),
            ),
          },
        ],
      },
    });
    let frameCount = 0;
    let frameHandle = window.requestAnimationFrame(function countFrame() {
      frameCount += 1;
      frameHandle = window.requestAnimationFrame(countFrame);
    });
    try {
      useOpenThreadTabsStore.setState({ threadIds: [THREAD_ID, OTHER_THREAD_ID] });
      await waitForLayout();
      const hiddenFrames: number[] = [];
      for (let index = 0; index < 5; index += 1) {
        const toSecond = index % 2 === 0;
        const targetId = toSecond ? OTHER_THREAD_ID : THREAD_ID;
        const rowSelector = `[data-assistant-message-id="${toSecond ? "other-" : ""}msg-assistant-0"]`;
        const tabButtons = document.querySelectorAll<HTMLButtonElement>(
          'nav[aria-label="Open threads"] [data-surface-tab] > button:not([aria-label])',
        );
        let mountedAtFrame: number | null = null;
        let revealedAtFrame: number | null = null;
        let rowTopAtReveal: number | null = null;
        const observer = new MutationObserver(() => {
          if (mounted.router.state.location.pathname !== `/${targetId}`) return;
          const scrollContainer = document.querySelector<HTMLElement>(
            '[data-chat-scroll-container="true"]',
          );
          const row = scrollContainer?.querySelector<HTMLElement>(rowSelector);
          if (!scrollContainer || !row) return;
          mountedAtFrame ??= frameCount;
          if (revealedAtFrame === null && isTranscriptContentVisible(scrollContainer)) {
            revealedAtFrame = frameCount;
            rowTopAtReveal = row.getBoundingClientRect().top;
          }
        });
        observer.observe(document.body, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ["style"],
        });
        tabButtons[toSecond ? 1 : 0]!.click();
        await vi.waitFor(() => expect(revealedAtFrame).not.toBeNull(), {
          timeout: 5_000,
          interval: 16,
        });
        observer.disconnect();
        await waitForLayout();
        // Revealing early must not expose a row that is still about to move.
        expect(
          Math.abs(
            document.querySelector(rowSelector)!.getBoundingClientRect().top - rowTopAtReveal!,
          ),
        ).toBeLessThanOrEqual(1);
        hiddenFrames.push(revealedAtFrame! - mountedAtFrame!);
      }
      // The list keeps its rows hidden until its initial scroll counts as finished, and on
      // the web waits one more frame for the scrolled position to paint. Here nothing
      // scrolls, so the @legendapp/list patch skips that wait: one frame, against two
      // without it. The median keeps one slow frame on a busy worker from deciding.
      const median = hiddenFrames.toSorted((left, right) => left - right)[2]!;
      expect(median, JSON.stringify(hiddenFrames)).toBeLessThanOrEqual(1);
    } finally {
      window.cancelAnimationFrame(frameHandle);
      await mounted.cleanup();
      useOpenThreadTabsStore.setState({ threadIds: [] });
    }
  });

  it("preserves a home-chat draft when the chat.newChat shortcut is reused after a thread switch", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withActiveHomeChatThread(
        addThreadToSnapshot(
          createSnapshotForTargetUser({
            targetMessageId: "msg-user-home-draft-shortcut-switch" as MessageId,
            targetText: "home draft shortcut switch target",
          }),
          OTHER_THREAD_ID,
        ),
      ),
      configureFixture: (nextFixture) => {
        nextFixture.welcome = {
          ...nextFixture.welcome,
          homeDir: "/Users/tester",
          chatWorkspaceRoot: "/Users/tester/Documents/Synara",
          studioWorkspaceRoot: "/Users/tester/Documents/Synara/Studio",
        };
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          keybindings: [
            {
              command: "chat.newChat",
              shortcut: {
                key: "n",
                metaKey: false,
                ctrlKey: false,
                shiftKey: false,
                altKey: true,
                modKey: true,
              },
              whenAst: {
                type: "not",
                node: { type: "identifier", name: "terminalFocus" },
              },
            },
          ],
        };
      },
    });

    try {
      await waitForServerConfigToApply();
      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();
      await waitForLayout();
      const newThreadPath = await triggerThreadShortcutUntilPath(
        mounted.router,
        dispatchNewChatShortcut,
        (path) => UUID_ROUTE_RE.test(path),
        "chat.newChat should route to a new draft thread UUID.",
      );
      const newThreadId = newThreadPath.slice(1) as ThreadId;

      // Type a draft in the new home chat
      const prompt = "draft typed via chat.newChat";
      useComposerDraftStore.getState().setPrompt(newThreadId, prompt);
      await vi.waitFor(
        () => {
          expect(useComposerDraftStore.getState().draftsByThreadId[newThreadId]?.prompt).toBe(
            prompt,
          );
        },
        { timeout: 8_000, interval: 16 },
      );

      // Switch to another thread and come back via the same shortcut
      await mounted.router.navigate({
        to: "/$threadId",
        params: { threadId: OTHER_THREAD_ID },
      });
      await waitForLayout();
      await vi.waitFor(
        () => {
          expect(mounted.router.state.location.pathname).toBe(`/${OTHER_THREAD_ID}`);
        },
        { timeout: 8_000, interval: 16 },
      );

      const returnedPath = await triggerThreadShortcutUntilPath(
        mounted.router,
        dispatchNewChatShortcut,
        (path) => UUID_ROUTE_RE.test(path),
        "chat.newChat should route back to a draft thread UUID.",
      );
      await vi.waitFor(
        () => {
          expect(returnedPath).toBe(newThreadPath);
        },
        { timeout: 8_000, interval: 16 },
      );

      // The draft must survive the round trip on the same thread
      expect(useComposerDraftStore.getState().draftsByThreadId[newThreadId]?.prompt).toBe(prompt);
      const composerEditorAfter = await waitForComposerEditor();
      await vi.waitFor(
        () => {
          expect(composerEditorAfter.textContent ?? "").toContain(prompt);
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("reopens the terminal with its shortcut after returning to chat", async () => {
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: addThreadToSnapshot(
        createSnapshotForTargetUser({
          targetMessageId: MessageId.makeUnsafe("terminal-toggle-navigated-chat"),
          targetText: "Terminal shortcut",
        }),
        OTHER_THREAD_ID,
      ),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          keybindings: [
            {
              command: "terminal.toggle",
              shortcut: {
                key: "j",
                metaKey: false,
                ctrlKey: false,
                shiftKey: false,
                altKey: false,
                modKey: true,
              },
            },
          ],
        };
      },
    });

    await waitForServerConfigToApply();
    await dispatchConfiguredShortcutWhenReady(window, { key: "j" });
    await vi.waitFor(() => expect(renderedTerminalAside()?.closest("[inert]")).toBeNull());

    await page.getByLabelText("Open New thread", { exact: true }).click();
    await waitForURL(
      mounted.router,
      (path) => path === `/${OTHER_THREAD_ID}`,
      "Opening the other chat should navigate away from the terminal.",
    );
    await page.getByLabelText(`Open ${THREAD_TITLE}`, { exact: true }).click();
    await waitForURL(
      mounted.router,
      (path) => path === `/${THREAD_ID}`,
      "Opening the original chat should return to its transcript.",
    );
    await vi.waitFor(() => expect(renderedTerminalAside()?.closest("[inert]")).toBeTruthy());

    await dispatchConfiguredShortcutWhenReady(window, { key: "j" });
    await vi.waitFor(() => expect(renderedTerminalAside()?.closest("[inert]")).toBeNull());
    await dispatchConfiguredShortcutWhenReady(window, { key: "j" });
    await vi.waitFor(() => expect(renderedTerminalAside()).toBeNull());
  });

  it("promotes terminal-first shortcut threads so they render as terminal rows", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi();
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-terminal-shortcut-test" as MessageId,
        targetText: "terminal shortcut test",
      }),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          keybindings: [
            {
              command: "chat.newTerminal",
              shortcut: {
                key: "t",
                metaKey: false,
                ctrlKey: false,
                shiftKey: true,
                altKey: false,
                modKey: true,
              },
              whenAst: {
                type: "not",
                node: { type: "identifier", name: "terminalFocus" },
              },
            },
          ],
        };
      },
    });

    try {
      await waitForServerConfigToApply();
      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();
      await waitForLayout();
      const newThreadPath = await triggerTerminalThreadShortcutUntilPath(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new terminal-first draft thread UUID from the shortcut.",
      );
      const newThreadId = newThreadPath.slice(1) as ThreadId;

      await vi.waitFor(
        () => {
          expect(
            wsRequests.some(
              (request) =>
                request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
                typeof request.command === "object" &&
                request.command !== null &&
                "type" in request.command &&
                "threadId" in request.command &&
                request.command.type === "thread.create" &&
                request.command.threadId === newThreadId,
            ),
          ).toBe(true);
        },
        { timeout: 8_000, interval: 16 },
      );

      useStore.getState().syncServerReadModel(addThreadToSnapshot(fixture.snapshot, newThreadId));
      useComposerDraftStore.getState().clearDraftThread(newThreadId);

      await vi.waitFor(
        () => {
          const terminalThreadRow = document.querySelector<HTMLElement>(
            '[data-thread-entry-point="terminal"]',
          );
          expect(terminalThreadRow).not.toBeNull();
          expect(terminalThreadRow?.textContent).toContain("New thread");
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
      restoreNativeApi();
    }
  });

  it("promotes a stored terminal draft using its saved context and model selection", async () => {
    const restoreNativeApi = installDeterministicSendNativeApi();
    const draftThreadId = ThreadId.makeUnsafe("thread-terminal-draft-reuse");
    useComposerDraftStore.setState({
      draftsByThreadId: {
        [draftThreadId]: {
          prompt: "",
          promptHistorySavedDraft: null,
          images: [],
          files: [],
          nonPersistedImageIds: [],
          persistedAttachments: [],
          assistantSelections: [],
          browserAnnotations: [],
          terminalContexts: [],
          fileComments: [],
          pastedTexts: [],
          pullRequestContexts: [],
          skills: [],
          mentions: [],
          queuedTurns: [],
          modelSelectionByProvider: {
            claudeAgent: {
              provider: "claudeAgent",
              model: "claude-opus-4-6",
              options: {
                effort: "max",
              },
            },
          },
          activeProvider: "claudeAgent",
          runtimeMode: null,
          interactionMode: null,
        },
      },
      draftThreadsByThreadId: {
        [draftThreadId]: {
          projectId: PROJECT_ID,
          createdAt: NOW_ISO,
          runtimeMode: "approval-required",
          interactionMode: "default",
          entryPoint: "terminal",
          branch: "feature/terminal-title",
          worktreePath: "/repo/project/.worktrees/terminal-title",
          envMode: "worktree",
        },
      },
      projectDraftThreadIdByProjectId: {
        [`${PROJECT_ID}::terminal`]: draftThreadId,
      },
      stickyModelSelectionByProvider: {},
      stickyActiveProvider: null,
    });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-terminal-draft-reuse-test" as MessageId,
        targetText: "terminal draft reuse test",
      }),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          keybindings: [
            {
              command: "chat.newTerminal",
              shortcut: {
                key: "t",
                metaKey: false,
                ctrlKey: false,
                shiftKey: true,
                altKey: false,
                modKey: true,
              },
              whenAst: {
                type: "not",
                node: { type: "identifier", name: "terminalFocus" },
              },
            },
          ],
        };
      },
    });

    try {
      await waitForServerConfigToApply();
      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();
      await waitForLayout();
      dispatchTerminalThreadShortcut();

      await waitForURL(
        mounted.router,
        (path) => path === `/${draftThreadId}`,
        "Shortcut should reuse the stored terminal draft thread route.",
      );

      await vi.waitFor(
        () => {
          const createRequest = wsRequests.find(
            (request) =>
              request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
              typeof request.command === "object" &&
              request.command !== null &&
              "type" in request.command &&
              "threadId" in request.command &&
              request.command.type === "thread.create" &&
              request.command.threadId === draftThreadId,
          );

          expect(createRequest).toBeTruthy();
          expect(createRequest?.command).toMatchObject({
            branch: "feature/terminal-title",
            worktreePath: "/repo/project/.worktrees/terminal-title",
            runtimeMode: "approval-required",
            modelSelection: {
              provider: "claudeAgent",
              model: "claude-opus-4-6",
              options: {
                effort: "max",
              },
            },
          });
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
      restoreNativeApi();
    }
  });

  it.each(["extras panel", "edit button"])(
    "sets a literal control-word goal from the %s",
    async (entryPoint) => {
      const snapshot = createSnapshotForTargetUser({
        targetMessageId: "msg-user-literal-goal-test" as MessageId,
        targetText: "literal goal test",
      });
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: {
          ...snapshot,
          threads: [{ ...snapshot.threads[0]!, goal: "clear" }],
        },
      });
      const restoreNativeApi = installDeterministicSendNativeApi();

      try {
        if (entryPoint === "edit button") {
          // The goal capsule opens its panel; Edit lives there.
          await page.getByTestId("composer-goal-header").click();
          await page.getByRole("button", { name: "Edit goal" }).click();
        } else {
          useComposerDraftStore.getState().setPrompt(THREAD_ID, "clear");
          const composerEditor = await waitForComposerEditor();
          await vi.waitFor(() => expect(composerEditor.textContent ?? "").toContain("clear"));
          await page.getByLabelText("Composer extras").click();
          await page.getByText("Set a goal to keep pursuing").click();
        }
        await vi.waitFor(() =>
          expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(
            "/goal -- clear",
          ),
        );
        const sendButton = await waitForSendButton();
        sendButton.click();

        await vi.waitFor(() => {
          const request = wsRequests.find(
            (request) =>
              request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
              typeof request.command === "object" &&
              request.command !== null &&
              "type" in request.command &&
              request.command.type === "thread.meta.update" &&
              "goal" in request.command,
          );
          expect(request?.command).toMatchObject({ type: "thread.meta.update", goal: "clear" });
        });
      } finally {
        restoreNativeApi();
        await mounted.cleanup();
      }
    },
  );

  it.each([
    { sessionStatus: "ready" as const, startBehavior: "start-with-message" },
    { sessionStatus: "running" as const, startBehavior: undefined },
  ])(
    "sends a new /goal as a visible message only when the thread is idle ($sessionStatus)",
    async ({ sessionStatus, startBehavior }) => {
      useComposerDraftStore.getState().setPrompt(THREAD_ID, "/goal ship the release");
      const restoreNativeApi = installDeterministicSendNativeApi();
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: createSnapshotForTargetUser({
          targetMessageId: "msg-user-new-goal-test" as MessageId,
          targetText: "new goal test",
          sessionStatus,
        }),
      });

      try {
        const composerForm = await waitForElement(
          () => document.querySelector<HTMLFormElement>('form[data-chat-composer-form="true"]'),
          "Unable to find composer form.",
        );
        composerForm.requestSubmit();

        const goalUpdateIndex = () =>
          wsRequests.findIndex(
            (request) => readDispatchedCommand(request)?.type === "thread.meta.update",
          );
        await vi.waitFor(() => expect(goalUpdateIndex()).toBeGreaterThanOrEqual(0));
        const goalUpdate = readDispatchedCommand(wsRequests[goalUpdateIndex()]!);
        expect(goalUpdate?.goal).toBe("ship the release");
        // One server command owns persistence, the visible message, and the first turn.
        expect(goalUpdate?.goalStartBehavior).toBe(startBehavior);
        expect(wsRequests.map(turnStartText).filter((text) => text !== null)).toEqual([]);
      } finally {
        restoreNativeApi();
        await mounted.cleanup();
      }
    },
  );

  it("preserves a rejected first /goal command for retry", async () => {
    useComposerDraftStore.getState().setPrompt(THREAD_ID, "/goal ship the release");
    const restoreNativeApi = installDeterministicSendNativeApi();
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-goal-retry" as MessageId,
        targetText: "goal retry",
      }),
    });
    const api = readNativeApi()!;
    let rejectGoal = true;
    const goalCommands: unknown[] = [];
    Object.defineProperty(window, "nativeApi", {
      configurable: true,
      value: {
        ...api,
        orchestration: {
          ...api.orchestration,
          dispatchCommand: async (
            command: Parameters<typeof api.orchestration.dispatchCommand>[0],
          ) => {
            if (command.type === "thread.meta.update" && command.goal !== undefined) {
              goalCommands.push(command);
              if (rejectGoal) throw new Error("Goal was not accepted.");
            }
            return api.orchestration.dispatchCommand(command);
          },
        },
      },
    });
    try {
      const form = await waitForElement(
        () => document.querySelector<HTMLFormElement>('form[data-chat-composer-form="true"]'),
        "Unable to find composer form.",
      );
      form.requestSubmit();
      await expect.element(page.getByText("Could not update thread goal")).toBeInTheDocument();
      expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(
        "/goal ship the release",
      );
      rejectGoal = false;
      form.requestSubmit();
      await vi.waitFor(() => expect(goalCommands).toHaveLength(2));
      expect(goalCommands).toEqual([
        expect.objectContaining({
          goal: "ship the release",
          goalStartBehavior: "start-with-message",
        }),
        expect.objectContaining({
          goal: "ship the release",
          goalStartBehavior: "start-with-message",
        }),
      ]);
      await vi.waitFor(() =>
        expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt ?? "").toBe(""),
      );
      expect(wsRequests.map(turnStartText).filter((text) => text !== null)).toEqual([]);
    } finally {
      restoreNativeApi();
      await mounted.cleanup();
    }
  });

  it("activates Debug with /debug and returns to Default from the badge and /default", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-debug-mode-test" as MessageId,
        targetText: "debug mode test",
      }),
    });

    try {
      const readInteractionMode = () =>
        useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.interactionMode ?? "default";
      const runSlashCommand = async (command: string) => {
        useComposerDraftStore.getState().setPrompt(THREAD_ID, command);
        const composerEditor = await waitForComposerEditor();
        await vi.waitFor(() => expect(composerEditor.textContent ?? "").toContain(command));
        const sendButton = await waitForSendButton();
        expect(sendButton.disabled).toBe(false);
        sendButton.click();
      };

      await runSlashCommand("/debug");
      await vi.waitFor(() => expect(readInteractionMode()).toBe("debug"));
      const debugBadge = page.getByTitle("Debug mode — click to return to normal build mode");
      await expect.element(debugBadge).toBeInTheDocument();
      await debugBadge.click();
      await vi.waitFor(() => expect(readInteractionMode()).toBe("default"));

      await runSlashCommand("/debug");
      await vi.waitFor(() => expect(readInteractionMode()).toBe("debug"));
      await runSlashCommand("/default");
      await vi.waitFor(() => expect(readInteractionMode()).toBe("default"));
    } finally {
      await mounted.cleanup();
    }
  });

  it("creates a fresh draft after the previous draft thread is promoted", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-promoted-draft-shortcut-test" as MessageId,
        targetText: "promoted draft shortcut test",
      }),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          keybindings: [
            {
              command: "chat.new",
              shortcut: {
                key: "o",
                metaKey: false,
                ctrlKey: false,
                shiftKey: true,
                altKey: false,
                modKey: true,
              },
              whenAst: {
                type: "not",
                node: { type: "identifier", name: "terminalFocus" },
              },
            },
          ],
        };
      },
    });

    try {
      const newThreadButton = page.getByTestId("new-thread-button");
      await expect.element(newThreadButton).toBeInTheDocument();
      await waitForNewThreadShortcutLabel();
      await waitForServerConfigToApply();
      await newThreadButton.click();

      const promotedThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a promoted draft thread UUID.",
      );
      const promotedThreadId = promotedThreadPath.slice(1) as ThreadId;

      const { syncServerReadModel } = useStore.getState();
      syncServerReadModel(addThreadToSnapshot(fixture.snapshot, promotedThreadId));
      useComposerDraftStore.getState().clearDraftThread(promotedThreadId);

      const freshThreadPath = await triggerChatNewShortcutUntilPath(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path) && path !== promotedThreadPath,
        "Shortcut should create a fresh draft instead of reusing the promoted thread.",
      );
      expect(freshThreadPath).not.toBe(promotedThreadPath);
    } finally {
      await mounted.cleanup();
    }
  });

  it("retains an accepted implementation thread if its shell refresh fails", async () => {
    let turnStarted = false;
    const restoreNativeApi = installDeterministicSendNativeApi({
      beforeTurnStart: async () => {
        turnStarted = true;
      },
      beforeShellSnapshot: async () => {
        if (turnStarted) throw new Error("Implementation shell refresh failed");
      },
    });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithSettledPlanAwaitingFollowUp(),
    });
    try {
      await page.getByRole("button", { name: "Implementation actions", exact: true }).click();
      await page.getByRole("menuitem", { name: "Implement in a new thread", exact: true }).click();
      await expect.element(page.getByText("Implementation shell refresh failed")).toBeVisible();
      const commands = wsRequests.map(readDispatchedCommand);
      const implementationTurn = commands.find((command) => command?.type === "thread.turn.start");
      expect(implementationTurn?.threadId).toBeDefined();
      expect(
        commands.some(
          (command) =>
            command?.type === "thread.delete" && command.threadId === implementationTurn?.threadId,
        ),
      ).toBe(false);
    } finally {
      restoreNativeApi();
      await mounted.cleanup();
    }
  });

  it("keeps long proposed plans lightweight until the user expands them", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithLongProposedPlan(),
    });

    try {
      await waitForElement(
        () =>
          Array.from(document.querySelectorAll("button")).find(
            (button) => button.textContent?.trim() === "Expand plan",
          ) as HTMLButtonElement | null,
        "Unable to find Expand plan button.",
      );

      expect(document.body.textContent).not.toContain("deep hidden detail only after expand");
      // Proposed plans stay inline: the plan sidebar does not open before execution starts.
      expect(document.querySelector('[aria-label="Close plan sidebar"]')).toBeNull();

      const expandButton = await waitForElement(
        () =>
          Array.from(document.querySelectorAll("button")).find(
            (button) => button.textContent?.trim() === "Expand plan",
          ) as HTMLButtonElement | null,
        "Unable to find Expand plan button.",
      );
      expandButton.click();

      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain("deep hidden detail only after expand");
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("counts nested agents in a child view without counting its siblings", async () => {
    const base = createSnapshotForTargetUser({
      targetMessageId: MessageId.makeUnsafe("nested-agent-root"),
      targetText: "Delegate the review",
    });
    const root = base.threads[0]!;
    const childId = ThreadId.makeUnsafe(`subagent:${THREAD_ID}:outer`);
    const nestedId = ThreadId.makeUnsafe(`subagent:${THREAD_ID}:nested`);
    const siblingId = ThreadId.makeUnsafe(`subagent:${THREAD_ID}:sibling`);
    const turnId = TurnId.makeUnsafe("child-review-turn");
    const child = {
      ...root,
      id: childId,
      title: "Review worker",
      parentThreadId: THREAD_ID,
      sourceThreadId: THREAD_ID,
      session: { ...root.session!, threadId: childId, status: "ready" as const },
      latestTurn: {
        turnId,
        state: "completed" as const,
        requestedAt: isoAt(1),
        startedAt: isoAt(2),
        completedAt: isoAt(3),
        assistantMessageId: null,
      },
      messages: [],
      // No visible card: only the durable task start remains for this provider.
      activities: [
        {
          id: EventId.makeUnsafe("nested-agent-start"),
          kind: "task.started",
          summary: "Nested task running",
          tone: "info" as const,
          createdAt: isoAt(2),
          turnId,
          payload: {
            taskId: "provider-nested",
            taskType: "local_agent",
            toolUseId: "toolu_provider_nested",
          },
        },
      ],
    };
    const runningChild = (id: ThreadId, sourceThreadId: ThreadId) => ({
      ...child,
      id,
      title: id === nestedId ? "Nested worker" : "Sibling worker",
      sourceThreadId,
      session: { ...child.session, threadId: id, status: "running" as const },
      latestTurn: { ...child.latestTurn, state: "running" as const, completedAt: null },
      activities: [],
    });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      initialEntry: `/${childId}`,
      snapshot: {
        ...base,
        threads: [root, child, runningChild(nestedId, childId), runningChild(siblingId, THREAD_ID)],
      },
    });
    try {
      await expect
        .element(page.getByTestId("composer-editor"))
        .toHaveAttribute("contenteditable", "false");
      const capsule = await waitForElement(
        () => document.querySelector<HTMLElement>('[data-testid="running-agents-capsule"]'),
        "Nested agents must remain visible while their root runtime is alive.",
      );
      expect(capsule.textContent).toContain("2 agents running");
      // Once its own tasks finish, the child-shell fallback still sees only the nested worker.
      useStore.getState().syncServerReadModel({
        ...fixture.snapshot,
        threads: fixture.snapshot.threads.map((thread) =>
          thread.id === childId
            ? {
                ...thread,
                activities: [
                  ...thread.activities,
                  {
                    id: EventId.makeUnsafe("nested-agent-end"),
                    kind: "task.completed",
                    summary: "Nested task finished",
                    tone: "info" as const,
                    createdAt: isoAt(4),
                    turnId,
                    payload: { taskId: "provider-nested", status: "completed" },
                  },
                ],
              }
            : thread,
        ),
      });
      await expect
        .element(page.getByTestId("running-agents-capsule"))
        .toHaveTextContent("1 agent running");
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps the final transcript row clear of the composer capsules", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithTallComposerStack(),
    });

    const maxFixedClearancePx = 128;

    try {
      const changesCapsule = await waitForElement(
        () => document.querySelector<HTMLElement>('[data-testid="composer-live-changes"]'),
        "Unable to find the live changes capsule.",
      );
      const taskCapsule = await waitForElement(
        () => document.querySelector<HTMLElement>('[data-testid="active-task-list-capsule"]'),
        "Unable to find the task-list capsule.",
      );
      // Activity collapses into capsules in one capsule row instead of a stack of panels.
      const capsuleRow = taskCapsule.closest("[data-composer-capsule-row]");
      expect(capsuleRow).not.toBeNull();
      expect(changesCapsule.closest("[data-composer-capsule-row]")).toBe(capsuleRow);

      const scrollContainer = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-chat-scroll-container='true']"),
        "Unable to find message scroll container.",
      );
      scrollContainer.scrollTop = scrollContainer.scrollHeight;
      scrollContainer.dispatchEvent(new Event("scroll"));
      await waitForLayout();

      const readCapsuleLayout = () => {
        const renderedRows = Array.from(
          document.querySelectorAll<HTMLElement>("[data-timeline-row-kind]"),
        );
        const finalTranscriptRow = renderedRows.reduce<HTMLElement | null>((latest, row) => {
          if (!latest) return row;
          return row.getBoundingClientRect().bottom > latest.getBoundingClientRect().bottom
            ? row
            : latest;
        }, null);
        const capsuleRow = taskCapsule.closest<HTMLElement>("[data-composer-capsule-row]");
        expect(
          finalTranscriptRow,
          "Unable to find the final rendered transcript row.",
        ).toBeTruthy();
        expect(capsuleRow, "Unable to find the composer capsule row.").toBeTruthy();
        return {
          gapPx:
            capsuleRow!.getBoundingClientRect().top -
            finalTranscriptRow!.getBoundingClientRect().bottom,
          distanceFromBottomPx: getScrollContainerDistanceFromBottom(scrollContainer),
        };
      };

      const waitForBoundedGap = async (phase: string) => {
        let measured = readCapsuleLayout();
        await vi.waitFor(
          () => {
            measured = readCapsuleLayout();
            expect(
              measured.distanceFromBottomPx,
              `${phase}: transcript must stay at the end`,
            ).toBeLessThanOrEqual(AUTO_SCROLL_BOTTOM_THRESHOLD_PX);
            expect(
              measured.gapPx,
              `${phase}: final row must not be obscured`,
            ).toBeGreaterThanOrEqual(-1);
            expect(
              measured.gapPx,
              `${phase}: gap must stay within fixed clearance`,
            ).toBeLessThanOrEqual(maxFixedClearancePx);
          },
          { timeout: 4_000, interval: 16 },
        );
        return measured;
      };

      const closed = await waitForBoundedGap("capsules");
      const scrollTopBeforeOpen = scrollContainer.scrollTop;

      // The full task list opens in a popover over the transcript, so it never moves the reader.
      taskCapsule.click();
      await waitForElement(
        () => document.querySelector<HTMLElement>('[data-testid="active-task-list-card"]'),
        "Unable to find the task-list popover.",
      );
      expect(document.body.textContent).toContain("1 out of 3 tasks completed");
      const opened = await waitForBoundedGap("task list open");
      expect(Math.abs(opened.gapPx - closed.gapPx)).toBeLessThanOrEqual(1);
      expect(Math.abs(scrollContainer.scrollTop - scrollTopBeforeOpen)).toBeLessThanOrEqual(1);
    } finally {
      await mounted.cleanup();
    }
  });

  it("shows active turn plans as a task capsule that opens the full list", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithActiveInlinePlan(),
    });

    try {
      const taskCapsule = await waitForElement(
        () => document.querySelector<HTMLElement>('[data-testid="active-task-list-capsule"]'),
        "Unable to find the task-list capsule.",
      );
      expect(taskCapsule.textContent).toContain("1/3 tasks");
      await expect
        .element(page.getByTestId("running-agents-capsule"))
        .toHaveTextContent("1 agent running");

      taskCapsule.click();
      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain("1 out of 3 tasks completed");
          expect(document.body.textContent).toContain("Inspecting ChatView boundaries");
          expect(document.body.textContent).toContain("Patch the shared checklist receiver");
          expect(document.body.textContent).toContain("1 background agent");
        },
        { timeout: 8_000, interval: 16 },
      );

      const openPlanButton = await waitForElement(
        () => document.querySelector<HTMLButtonElement>('button[title="Open tasks sidebar"]'),
        "Unable to find the task popover sidebar button.",
      );
      openPlanButton.click();

      await expect.element(page.getByLabelText("Close plan sidebar")).toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it("hides an unfinished task list once the latest turn is settled", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithSettledInlinePlan(),
    });

    try {
      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain("Finished the investigation.");
          expect(document.querySelector('[data-testid="active-task-list-capsule"]')).toBeNull();
          expect(document.body.textContent).not.toContain("1 background agent");
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("hides the stop button once a completed turn is no longer live", async () => {
    const settledSnapshot = createSnapshotWithSettledInlinePlan();
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...settledSnapshot,
        threads: settledSnapshot.threads.map((thread) =>
          thread.id === THREAD_ID
            ? {
                ...thread,
                messages: thread.messages.map((message) =>
                  message.role === "assistant"
                    ? {
                        ...message,
                        streaming: true,
                      }
                    : message,
                ),
              }
            : thread,
        ),
      },
    });

    try {
      await vi.waitFor(
        () => {
          expect(
            document.querySelector<HTMLButtonElement>('button[aria-label="Stop generation"]'),
          ).toBeNull();
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps the MCP proposal in the transcript recap after its final answer", async () => {
    const base = createSnapshotWithInlineToolOverflow({ active: false });
    const createdAt = isoAt(1_107);
    const proposal: McpConnectorProposal = {
      proposalId: "paper-proposal",
      threadId: THREAD_ID,
      action: "add",
      state: "pending",
      connector: {
        connectorId: "pending-paper",
        presetId: null,
        name: "Paper",
        transport: "stdio",
        command: "/opt/example/paper",
        args: ["mcp"],
        envKeys: [],
        serverName: "paper_connector",
        authKind: "none",
        status: "unreachable",
        createdAt,
        updatedAt: createdAt,
      },
    };
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...base,
        threads: base.threads.map((thread) =>
          thread.id === THREAD_ID
            ? {
                ...thread,
                activities: [
                  ...thread.activities,
                  {
                    id: EventId.makeUnsafe("paper-proposed"),
                    kind: "mcp.connector.proposed",
                    tone: "info",
                    summary: "Add connector: Paper",
                    createdAt,
                    turnId: null,
                    payload: { proposalId: proposal.proposalId },
                  },
                ],
              }
            : thread,
        ),
      },
      configureFixture: (fixture) => {
        fixture.connectorProposals = [
          proposal,
          {
            ...proposal,
            proposalId: "other-proposal",
            threadId: OTHER_THREAD_ID,
            connector: { ...proposal.connector, name: "Other connector" },
          },
        ];
      },
    });
    try {
      const card = page.getByRole("region", { name: "Paper connector proposal", exact: true });
      const answer = page.getByText("Wrapped up the inline tool review.", { exact: true });
      const assertRecapPlacement = async () => {
        await expect.element(card).toBeVisible();
        await expect.element(answer).toBeVisible();
        const cardElement = card.element();
        const answerElement = answer.element();
        const answerRow = answerElement.closest("[data-timeline-row-kind='message']");
        expect(answerRow?.getAttribute("data-message-id")).toBe("msg-assistant-inline-tools");
        expect(cardElement.closest("[data-timeline-row-kind='message']")).toBe(answerRow);
        expect(
          answerElement.compareDocumentPosition(cardElement) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
        expect(cardElement.closest("[data-chat-composer-form='true']")).toBeNull();
        expect(
          page.getByRole("region", { name: "Other connector connector proposal" }).query(),
        ).toBeNull();
      };

      await vi.waitFor(() =>
        expect(findInlineToolsTurnDisclosure()?.getAttribute("aria-expanded")).toBe("false"),
      );
      await assertRecapPlacement();
      expect(document.body.textContent).not.toContain("Used 6 tools");

      findInlineToolsTurnDisclosure()!.click();
      await vi.waitFor(() => expect(document.body.textContent).toContain("Used 6 tools"));
      await assertRecapPlacement();
      findInlineToolsTurnDisclosure()!.click();
      await vi.waitFor(() =>
        expect(findInlineToolsTurnDisclosure()?.getAttribute("aria-expanded")).toBe("false"),
      );
      await assertRecapPlacement();

      await card.getByRole("button", { name: "Dismiss", exact: true }).click();
      await expect.element(card.getByText("Dismissed", { exact: true })).toBeVisible();
      await assertRecapPlacement();
    } finally {
      await mounted.cleanup();
    }
  });

  it("collapses a settled leading tool run mid-turn, then folds into the turn header after the grace delay", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithInlineToolOverflow({ active: true }),
    });

    try {
      // The tools already gave way to the assistant's narration block, so even
      // while the turn is live the run compacts behind its summary row.
      await vi.waitFor(
        () => {
          const summaryTrigger = Array.from(
            document.querySelectorAll<HTMLButtonElement>("button[aria-expanded]"),
          ).find((element) => element.textContent?.includes("Used 6 tools"));
          expect(summaryTrigger).not.toBeUndefined();
          expect(summaryTrigger!.getAttribute("aria-expanded")).toBe("false");
          expect(document.body.textContent).not.toContain("Tool 1");
        },
        { timeout: 8_000, interval: 16 },
      );

      const settledSnapshot = createSnapshotWithInlineToolOverflow({ active: false });
      useStore.getState().syncServerReadModel({
        ...settledSnapshot,
        snapshotSequence: fixture.snapshot.snapshotSequence + 1,
      });

      // The first settled paint keeps the live layout: no turn disclosure yet.
      expect(document.querySelector("[data-settled-turn-collapse-transition='true']")).toBeNull();
      expect(findInlineToolsTurnDisclosure()).toBeNull();
      expect(document.body.textContent).toContain("Used 6 tools");

      await new Promise<void>((resolve) => {
        window.setTimeout(() => resolve(), 260);
      });

      // Once the grace delay lapses the settled turn folds into its Worked header,
      // but the old details stay mounted briefly inside the shared disclosure
      // close transition so the transcript height eases down instead of snapping.
      await vi.waitFor(
        () => {
          const settledTrigger = findInlineToolsTurnDisclosure();
          expect(settledTrigger?.getAttribute("aria-expanded")).toBe("false");
          expect(settledTrigger?.textContent).toMatch(/^Worked for \d+(?:\.\d+)?s$/);
          const transitionClone = document.querySelector(
            "[data-settled-turn-collapse-transition='true']",
          );
          expect(transitionClone).not.toBeNull();
          expect(transitionClone?.hasAttribute("inert")).toBe(true);
          expect(transitionClone?.querySelector("[aria-hidden='true'][inert]")).not.toBeNull();
          expect(transitionClone?.textContent).toContain("Used 6 tools");
        },
        { timeout: 8_000, interval: 16 },
      );

      await new Promise<void>((resolve) => {
        window.setTimeout(() => resolve(), 320);
      });

      // After the close motion finishes, details are only available by opening
      // the Worked header's disclosure.
      await vi.waitFor(
        () => {
          expect(
            document.querySelector("[data-settled-turn-collapse-transition='true']"),
          ).toBeNull();
          expect(document.body.textContent).not.toContain("Tool 1");
          expect(findInlineToolsTurnDisclosure()?.getAttribute("aria-expanded")).toBe("false");
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  // Opening a thread whose turns finished long ago must present them already
  // folded. Replaying the fold — mounting every tool row and easing it closed —
  // is a pure cost on open: it rebuilds the whole turn's DOM twice and drags the
  // transcript height (and the scroll offset with it) up and down before it
  // settles on exactly the layout the first paint could have had.
  it("opens a finished thread already folded, without replaying the collapse", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithInlineToolOverflow({ active: false }),
    });

    try {
      await vi.waitFor(
        () => {
          const settledTrigger = findInlineToolsTurnDisclosure();
          expect(settledTrigger?.getAttribute("aria-expanded")).toBe("false");
          expect(settledTrigger?.textContent).toMatch(/^Worked for \d+(?:\.\d+)?s$/);
        },
        { timeout: 8_000, interval: 16 },
      );

      // Sample across the window the replayed close animation would occupy.
      const startedAt = performance.now();
      let transitionFrames = 0;
      let toolRowFrames = 0;
      while (performance.now() - startedAt < 800) {
        await nextFrame();
        if (document.querySelector("[data-settled-turn-collapse-transition='true']")) {
          transitionFrames += 1;
        }
        if ((document.body.textContent ?? "").includes("tool-1")) {
          toolRowFrames += 1;
        }
      }

      expect({ transitionFrames, toolRowFrames }).toEqual({
        transitionFrames: 0,
        toolRowFrames: 0,
      });
    } finally {
      await mounted.cleanup();
    }
  });

  // Thread detail does not always land in one write: a thread can paint its
  // transcript before the record that says its last turn already completed. Until
  // that record lands the tail turn is treated as live, so every tool row renders
  // expanded. The fold that follows is hydration catching up, not a turn ending
  // under the reader's eyes, so it must not be animated.
  it("does not replay the collapse when the completed turn record hydrates after the transcript", async () => {
    const settledSnapshot = createSnapshotWithInlineToolOverflow({ active: false });
    const messagesOnlySnapshot: OrchestrationReadModel = {
      ...settledSnapshot,
      threads: settledSnapshot.threads.map((thread) =>
        thread.id === THREAD_ID ? { ...thread, latestTurn: null } : thread,
      ),
    };

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: messagesOnlySnapshot,
    });

    try {
      // Baseline: with no turn record the tail turn reads as live, so its work
      // sits inline instead of folded into the turn header's disclosure.
      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain("Wrapped up the inline tool review.");
          expect(document.body.textContent).toContain("Used 6 tools");
        },
        { timeout: 8_000, interval: 16 },
      );
      expect(findInlineToolsTurnDisclosure()).toBeNull();

      useStore.getState().syncServerReadModel({
        ...settledSnapshot,
        snapshotSequence: fixture.snapshot.snapshotSequence + 1,
      });

      const startedAt = performance.now();
      let transitionFrames = 0;
      // Height churn is what the eye reads as "jumping up and down": each frame
      // whose transcript height differs from the previous one is one visible step.
      let heightChangeFrames = 0;
      let previousScrollHeight: number | null = null;
      while (performance.now() - startedAt < 800) {
        await nextFrame();
        if (document.querySelector("[data-settled-turn-collapse-transition='true']")) {
          transitionFrames += 1;
        }
        const container = document.querySelector<HTMLElement>(
          "[data-chat-scroll-container='true']",
        );
        if (!container) {
          continue;
        }
        if (previousScrollHeight !== null && container.scrollHeight !== previousScrollHeight) {
          heightChangeFrames += 1;
        }
        previousScrollHeight = container.scrollHeight;
      }

      // The turn must land folded, in one step, with no animated close replay.
      expect(findInlineToolsTurnDisclosure()?.getAttribute("aria-expanded")).toBe("false");
      expect(findInlineToolsTurnDisclosure()?.textContent).toMatch(/^Worked for \d+(?:\.\d+)?s$/);
      expect(transitionFrames).toBe(0);
      // One settle step is the floor: the fold itself changes the height once.
      expect(heightChangeFrames).toBeLessThanOrEqual(2);
    } finally {
      await mounted.cleanup();
    }
  });

  it("does not animate historical tool hydration while a newer turn is working", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithHistoricalToolHydrationDuringLiveTurn({
        hydrateHistoricalActivities: false,
      }),
    });

    try {
      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain("Wrapped up the inline tool review.");
          expect(document.body.textContent).toContain("Current turn is still running.");
        },
        { timeout: 8_000, interval: 16 },
      );

      const hydratedSnapshot = createSnapshotWithHistoricalToolHydrationDuringLiveTurn({
        hydrateHistoricalActivities: true,
      });
      useStore.getState().syncServerReadModel({
        ...hydratedSnapshot,
        snapshotSequence: fixture.snapshot.snapshotSequence + 1,
      });

      let transitionFrames = 0;
      const startedAt = performance.now();
      while (performance.now() - startedAt < 800) {
        await nextFrame();
        if (document.querySelector("[data-settled-turn-collapse-transition='true']")) {
          transitionFrames += 1;
        }
      }

      expect(findInlineToolsTurnDisclosure()?.getAttribute("aria-expanded")).toBe("false");
      expect(findInlineToolsTurnDisclosure()?.textContent).toMatch(/^Worked for \d+m \d+s$/);
      expect(document.querySelector("[data-turn-header='live']")?.textContent).toMatch(
        /^Working for \d/,
      );
      expect(transitionFrames).toBe(0);
    } finally {
      await mounted.cleanup();
    }
  });

  describe("inline visual choice draft ownership", () => {
    it.each(["attachment", "empty"] as const)(
      "keeps %s composer ownership when selecting a follow-up",
      async (mode) => {
        const base = createSnapshotForTargetUser({
          targetMessageId: MessageId.makeUnsafe("visual-user"),
          targetText: "Show a visual",
        });
        const visualId = `vis_${(mode === "attachment" ? "a" : "b").repeat(32)}`;
        const turnId = TurnId.makeUnsafe("visual-choice-turn");
        const snapshot = {
          ...base,
          threads: base.threads.map((thread) => ({
            ...thread,
            latestTurn: {
              turnId,
              state: "completed" as const,
              requestedAt: isoAt(150),
              startedAt: isoAt(150),
              completedAt: isoAt(153),
              assistantMessageId: MessageId.makeUnsafe("visual-answer"),
            },
            messages: [
              {
                ...createUserMessage({
                  id: MessageId.makeUnsafe("visual-user"),
                  text: "Show a visual",
                  offsetSeconds: 150,
                }),
                turnId,
              },
              {
                ...createAssistantMessage({
                  id: MessageId.makeUnsafe("visual-answer"),
                  text: `\`\`\`synara-visual\n${visualId}\n\`\`\``,
                  offsetSeconds: 152,
                }),
                turnId,
              },
            ],
            activities: [
              {
                id: EventId.makeUnsafe("visual-choice-activity"),
                kind: "visual.shown" as const,
                tone: "info" as const,
                summary: "Visual",
                createdAt: isoAt(151),
                turnId,
                payload: {
                  visualId,
                  format: "components",
                  title: "Follow up",
                  height: 200,
                  byteLength: 50,
                  sha256: "a".repeat(64),
                },
              },
            ],
          })),
        };
        const restoreNativeApi = installDeterministicSendNativeApi();
        const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
        try {
          if (mode === "attachment") {
            useComposerDraftStore.getState().addImages(THREAD_ID, [
              createComposerImage({
                id: "private-draft-image",
                name: "private.png",
                previewUrl: "blob:private-draft-image",
              }),
            ]);
          }
          await expect
            .element(page.getByRole("button", { name: /Visual follow up/ }))
            .toBeVisible();
          await userEvent.unhover(
            document.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!,
          );
          const before = wsRequests.filter((request) =>
            turnStartText(request)?.includes("Follow up from visual"),
          ).length;
          await page.getByRole("button", { name: /Visual follow up/ }).click();
          if (mode === "attachment") {
            await vi.waitFor(() =>
              expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.prompt).toBe(
                "Follow up from visual",
              ),
            );
            await waitForLayout();
            expect(
              wsRequests.filter((request) =>
                turnStartText(request)?.includes("Follow up from visual"),
              ),
            ).toHaveLength(before);
            expect(
              useComposerDraftStore
                .getState()
                .draftsByThreadId[THREAD_ID]?.images.map((image) => image.id),
            ).toEqual(["private-draft-image"]);
          } else {
            await waitForLayout();

            await vi.waitFor(() =>
              expect(
                wsRequests.filter((request) =>
                  turnStartText(request)?.includes("Follow up from visual"),
                ),
              ).toHaveLength(before + 1),
            );
          }
        } finally {
          await mounted.cleanup();
          restoreNativeApi();
        }
      },
    );
  });

  // Issue #959: a startup probe times out and warns, then the same provider answers
  // ready on a later poll. The warning is raised from the provider status stream, so
  // that stream - not a timer - has to withdraw it, and the user can dismiss it while
  // it shows.
  const TIMEOUT_WARNING =
    "Could not verify Codex authentication status. Timed out while running command.";

  const timeoutWarning = {
    provider: "codex",
    instanceId: "codex",
    driver: "codex",
    status: "warning",
    available: true,
    authStatus: "unknown",
    checkedAt: NOW_ISO,
    message: TIMEOUT_WARNING,
  } satisfies ServerProviderStatus;

  const recovered = {
    provider: "codex",
    instanceId: "codex",
    driver: "codex",
    status: "ready",
    available: true,
    authStatus: "authenticated",
    supportsAutoRuntimeMode: true,
    checkedAt: new Date(BASE_TIME_MS + 5_000).toISOString(),
  } satisfies ServerProviderStatus;

  it("withdraws a provider health warning when the same provider reports ready", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-provider-health" as MessageId,
        targetText: "provider health warning",
      }),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = { ...nextFixture.serverConfig, providers: [timeoutWarning] };
        nextFixture.providerStatusesSnapshot = [timeoutWarning];
      },
    });

    try {
      await expect.element(page.getByText(TIMEOUT_WARNING)).toBeVisible();
      // The initial configuration can render the warning before the stream opens.
      await vi.waitFor(() => expect(providerStatusStream).not.toBeNull());

      // The status stream withdraws the warning when the provider recovers.
      pushProviderStatuses([recovered]);
      await expect.element(page.getByText(TIMEOUT_WARNING)).not.toBeInTheDocument();

      // A later probe times out again: it warns again, and the warning can be dismissed.
      pushProviderStatuses([
        { ...timeoutWarning, checkedAt: new Date(BASE_TIME_MS + 10_000).toISOString() },
      ]);
      await expect.element(page.getByText(TIMEOUT_WARNING)).toBeVisible();
      await page.getByRole("button", { name: "Dismiss provider status" }).click();
      await expect.element(page.getByText(TIMEOUT_WARNING)).not.toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });
});
