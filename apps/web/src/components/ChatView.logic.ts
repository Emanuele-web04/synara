import {
  resolveComputerControlMode,
  type ComposerComputerControlMode,
} from "../computerControlMode";
import {
  CHECKPOINT_REVERT_FAILED_ACTIVITY_KIND,
  PROVIDER_HANDOFF_ACTIVITY_KIND,
  ProjectId,
  ThreadId,
  type AssistantDeliveryMode,
  type GitWorktreeSetupPhase,
  type GitWorktreeSetupProgressEvent,
  type ModelSelection,
  type ModelSlug,
  type OrchestrationThreadActivity,
  type ProviderInstanceId,
  type ProviderApprovalDecision,
  type ProviderInteractionMode,
  type ProviderKind,
  type ProviderRequestKind,
  type ProviderStartOptions,
  type RuntimeMode,
  type ServerProviderAuthStatus,
  type ThreadId as ThreadIdType,
  type OrchestrationLatestTurn,
} from "@synara/contracts";
import { resolveTurnResumeTarget, type TurnResumeMessage } from "@synara/shared/turnResume";
import { normalizeModelSlug } from "@synara/shared/model";
import { approvalSessionGrantWidensSessionPolicy } from "@synara/shared/approvalSessionGrant";
import { buildSynaraBranchName } from "@synara/shared/git";
import { isGenericChatThreadTitle } from "@synara/shared/chatThreads";
import { isGenericTerminalThreadTitle } from "@synara/shared/terminalThreads";
import {
  type ChatMessage,
  type SessionPhase,
  type Thread,
  type ThreadPrimarySurface,
  type TurnDiffSummary,
  type WorktreeSetupResolutionAction,
  type WorktreeSetupSnapshot,
  type WorktreeSetupStepId,
} from "../types";
import {
  type DraftThreadEnvMode,
  type DraftThreadState,
  type QueuedComposerChatTurn,
  type QueuedComposerTurn,
} from "../composerDraftStore";
import { Schema } from "effect";
import { resolveFollowUpDispatchMode, type FollowUpBehavior } from "../appSettings";
import {
  filterTerminalContextsWithText,
  deriveDisplayedUserMessageState,
  stripInlineTerminalContextPlaceholders,
  type TerminalContextDraft,
} from "../lib/terminalContext";
import { filterPastedTextsWithText, type PastedTextDraft } from "../lib/composerPastedText";
import {
  normalizePullRequestContexts,
  type PullRequestContextDraft,
} from "../lib/pullRequestContext";
import {
  humanizeSubagentStatus,
  normalizeSubagentStatusKind,
  resolveSubagentPresentationForThread,
} from "../lib/subagentPresentation";
import {
  hasLiveTurnTailWork,
  deriveSubagentTaskEnds,
  isProviderFileEditWorkLogEntry,
  type WorkLogEntry,
} from "../session-logic";
import { localSubagentThreadId } from "./ChatView.selectors";
import type { TimelineEntry } from "../workLog";
import type { ComposerCommandKey } from "../composer-logic";
import { type ProviderModelOption } from "../providerModelOptions";
import { resolvePromptEffortFromModelSelection } from "../lib/composerSend";
import { autoRuntimeModeSelectionIssue } from "@synara/shared/runtimeMode";

export const LAST_INVOKED_SCRIPT_BY_PROJECT_KEY = "synara:last-invoked-script-by-project";
export const DISMISSED_PROVIDER_HEALTH_BANNERS_KEY = "synara:dismissed-provider-health-banners";
export const PROMPT_HISTORY_MAX_ENTRIES = 100;

export const LastInvokedScriptByProjectSchema = Schema.Record(ProjectId, Schema.String);
export const DismissedProviderHealthBannersSchema = Schema.Array(Schema.String);

export function canApplyComposerFocus(input: {
  readonly windowHasFocus: boolean;
  readonly editorAvailable: boolean;
  readonly editorDisabled: boolean;
}): boolean {
  return input.windowHasFocus && input.editorAvailable && !input.editorDisabled;
}

export interface PendingFileUndo {
  readonly threadId: ThreadIdType;
  // One Undo reverts every turn a changes card merged, so the request settles only once every targeted turn has settled (or one failed).
  readonly turnCounts: readonly number[];
  readonly existingFailureActivityIds: readonly string[];
}

export function hasFileUndoSettled(input: {
  readonly pending: PendingFileUndo;
  readonly thread: Pick<Thread, "id" | "turnDiffSummaries" | "activities"> | null;
}): boolean {
  if (!input.thread || input.thread.id !== input.pending.threadId) {
    return false;
  }

  const targetTurnCounts = new Set(input.pending.turnCounts);
  const targetSummaries = input.thread.turnDiffSummaries.filter(
    (summary) =>
      summary.checkpointTurnCount !== undefined &&
      targetTurnCounts.has(summary.checkpointTurnCount),
  );
  if (
    targetSummaries.length > 0 &&
    targetSummaries.every((summary) => summary.files.length === 0)
  ) {
    return true;
  }

  const existingFailureActivityIdSet = new Set(input.pending.existingFailureActivityIds);
  return input.thread.activities.some((activity) => {
    if (
      activity.kind !== CHECKPOINT_REVERT_FAILED_ACTIVITY_KIND ||
      existingFailureActivityIdSet.has(activity.id) ||
      typeof activity.payload !== "object" ||
      activity.payload === null ||
      !("turnCount" in activity.payload) ||
      typeof activity.payload.turnCount !== "number"
    ) {
      return false;
    }
    return targetTurnCounts.has(activity.payload.turnCount);
  });
}

/** acceptForSession only covers the live turn, so a supervised thread flips to full-access to persist; Auto keeps its AI reviewer. */
export function resolveRuntimeModeAfterApprovalDecision(
  currentRuntimeMode: RuntimeMode,
  decision: ProviderApprovalDecision,
  requestKind?: ProviderRequestKind,
): RuntimeMode | null {
  // Permission-profile and tool grants are narrower than a runtime-mode override; widening would un-supervise commands the user never saw.
  if (!approvalSessionGrantWidensSessionPolicy(requestKind)) {
    return null;
  }
  if (decision === "acceptForSession" && currentRuntimeMode === "approval-required") {
    return "full-access";
  }
  return null;
}

export async function commitAfterRuntimeModePersistence(input: {
  currentRuntimeMode: RuntimeMode;
  nextRuntimeMode: RuntimeMode;
  persistRuntimeMode: (mode: RuntimeMode) => Promise<boolean>;
  commit: () => void;
}): Promise<boolean> {
  if (
    input.nextRuntimeMode !== input.currentRuntimeMode &&
    !(await input.persistRuntimeMode(input.nextRuntimeMode))
  ) {
    return false;
  }
  input.commit();
  return true;
}

export interface RuntimeModePersistenceQueue {
  syncAcknowledgedMode: (mode: RuntimeMode) => void;
  persist: (
    mode: RuntimeMode,
    operation: (currentMode: RuntimeMode, nextMode: RuntimeMode) => Promise<boolean>,
  ) => Promise<boolean>;
}

/** Equality is checked only when a queued choice starts, so Auto, Full access, Auto cannot drop the final Auto against a stale render. */
export function createRuntimeModePersistenceQueue(
  initialMode: RuntimeMode,
): RuntimeModePersistenceQueue {
  let acknowledgedMode = initialMode;
  let pendingCount = 0;
  let tail: Promise<void> = Promise.resolve();

  return {
    syncAcknowledgedMode(mode) {
      if (pendingCount === 0) {
        acknowledgedMode = mode;
      }
    },
    persist(mode, operation) {
      pendingCount += 1;
      const result = tail.then(async () => {
        if (mode === acknowledgedMode) {
          return true;
        }
        const persisted = await operation(acknowledgedMode, mode);
        if (persisted) {
          acknowledgedMode = mode;
        }
        return persisted;
      });
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result.finally(() => {
        pendingCount -= 1;
      });
    },
  };
}

export function modelSelectionsEqual(left: ModelSelection, right: ModelSelection): boolean {
  return (
    left.provider === right.provider &&
    left.model === right.model &&
    JSON.stringify(left.options ?? null) === JSON.stringify(right.options ?? null) &&
    (left.provider !== "claudeAgent" ||
      right.provider !== "claudeAgent" ||
      left.supportsAutoMode === right.supportsAutoMode)
  );
}

/** Persist a changed model first when enabling Auto, but downgrade from Auto first so an incompatible model is not rejected by the old policy. */
export async function persistModelSelectionBeforeRuntimeMode(input: {
  currentModelSelection: ModelSelection;
  nextModelSelection?: ModelSelection;
  currentRuntimeMode: RuntimeMode;
  nextRuntimeMode: RuntimeMode;
  persistModelSelection: (selection: ModelSelection) => Promise<unknown>;
  persistRuntimeMode: (mode: RuntimeMode) => Promise<unknown>;
}): Promise<void> {
  const nextModelSelection = input.nextModelSelection;
  const modelChanged =
    nextModelSelection !== undefined &&
    !modelSelectionsEqual(input.currentModelSelection, nextModelSelection);
  const runtimeChanged = input.currentRuntimeMode !== input.nextRuntimeMode;
  const downgradesFromAuto =
    input.currentRuntimeMode === "auto" && input.nextRuntimeMode !== "auto";

  if (runtimeChanged && downgradesFromAuto) {
    await input.persistRuntimeMode(input.nextRuntimeMode);
  }
  if (modelChanged && nextModelSelection !== undefined) {
    await input.persistModelSelection(nextModelSelection);
  }
  if (runtimeChanged && !downgradesFromAuto) {
    await input.persistRuntimeMode(input.nextRuntimeMode);
  }
}

export function shouldOfferComposerResume(input: {
  isServerThread: boolean;
  messages: ReadonlyArray<TurnResumeMessage>;
  latestTurn: Pick<OrchestrationLatestTurn, "turnId" | "state"> | null;
  hasLiveWork: boolean;
  hasPendingRequests: boolean;
  hasUsageLimitRecovery: boolean;
  hasQueuedTurns: boolean;
  hasCacheReview: boolean;
  deliveryBlocked: boolean;
}): boolean {
  if (
    !input.isServerThread ||
    input.messages.length === 0 ||
    input.hasLiveWork ||
    input.hasPendingRequests ||
    input.hasUsageLimitRecovery ||
    input.hasQueuedTurns ||
    input.hasCacheReview ||
    input.deliveryBlocked
  ) {
    return false;
  }
  const target = resolveTurnResumeTarget(input);
  return target !== null && (target.kind === "resend" || target.state === "interrupted");
}

export function shouldRenderProviderHealthBanner(input: {
  threadEntryPoint: ThreadPrimarySurface;
  terminalWorkspaceTerminalTabActive: boolean;
}): boolean {
  return input.threadEntryPoint === "chat" && !input.terminalWorkspaceTerminalTabActive;
}

export function shouldEnableComposerPastedTextCollapse(input: {
  isComposerApprovalState: boolean;
  hasPendingUserInput: boolean;
  showPlanFollowUpPrompt: boolean;
}): boolean {
  return (
    !input.isComposerApprovalState && !input.hasPendingUserInput && !input.showPlanFollowUpPrompt
  );
}

export function shouldShowResolveApprovalPlaceholder(input: {
  isComposerApprovalState: boolean;
  isMateChat: boolean;
}): boolean {
  return input.isComposerApprovalState && !input.isMateChat;
}

export function buildTranscriptAutoFollowSignal(input: {
  readonly messageCount: number;
  readonly tailKey: string;
}): string {
  return `${input.messageCount}\u001f${input.tailKey}`;
}

// Excludes the tail text length: maintainScrollAtEnd covers stream growth; re-snapping per flush adds redundant scrollToEnd.
export function buildTranscriptTailKey(
  tailMessage: {
    readonly id: string;
    readonly role: string;
    readonly streaming?: boolean;
    readonly text: string;
    readonly completedAt?: string | null | undefined;
  } | null,
): string {
  if (tailMessage === null) {
    return "empty";
  }
  return [
    tailMessage.id,
    tailMessage.role,
    tailMessage.streaming ? "streaming" : "settled",
    tailMessage.streaming
      ? tailMessage.text.length > 0
        ? "content"
        : "empty"
      : String(tailMessage.text.length),
    tailMessage.completedAt ?? "",
  ].join(":");
}

export function resolveThreadArtifactWorkspaceRoot(input: {
  readonly isGroupContainer: boolean;
  readonly projectCwd: string | null;
  readonly threadWorkspaceCwd: string | null;
}): string | null {
  if (input.threadWorkspaceCwd) {
    return input.threadWorkspaceCwd;
  }
  return input.isGroupContainer ? null : input.projectCwd;
}

export function shouldShowComposerProviderInstancePicker(input: {
  selectedProviderInstanceId: ProviderInstanceId;
  providerInstances: ReadonlyArray<{ readonly instanceId: ProviderInstanceId }>;
}): boolean {
  return !input.providerInstances.some(
    (instance) => instance.instanceId === input.selectedProviderInstanceId,
  );
}

export function buildCollapsedCursorModelOptionsReset(input: {
  provider: ProviderKind;
  instanceId: ProviderInstanceId;
  model: ModelSlug;
  showExpandedCursorModelVariants: boolean;
}):
  | {
      readonly persistSticky: true;
      readonly instanceId: ProviderInstanceId;
      readonly model: ModelSlug;
    }
  | undefined {
  if (input.provider !== "cursor" || input.showExpandedCursorModelVariants) {
    return undefined;
  }
  return {
    persistSticky: true,
    instanceId: input.instanceId,
    model: input.model,
  };
}

export interface PromptHistoryNavigationState {
  index: number;
  draft: string;
}

export type PromptHistoryDirection = "older" | "newer";

// Cursors here are expanded raw string indices; collapsed chip cursors must be expanded first or line math misfires.
export interface PromptHistoryNavigationResult {
  handled: boolean;
  prompt: string;
  expandedCursor: number;
  state: PromptHistoryNavigationState | null;
}

type PromptHistoryMessage = Pick<ChatMessage, "id" | "role" | "source" | "text">;

// A history entry never changes while its message object lives; caching avoids re-running trailing-block extractors on every streaming flush.
const promptHistoryEntryByMessage = new WeakMap<object, string | null>();

function derivePromptHistoryEntry(message: PromptHistoryMessage): string | null {
  const cached = promptHistoryEntryByMessage.get(message);
  if (cached !== undefined) {
    return cached;
  }
  const prompt = deriveDisplayedUserMessageState(message.text, {
    hideImageOnlyBootstrapPrompt: true,
    messageId: message.id,
  }).copyText.trim();
  const entry = prompt.length === 0 ? null : prompt;
  promptHistoryEntryByMessage.set(message, entry);
  return entry;
}

export function derivePromptHistoryFromMessages(
  messages: ReadonlyArray<PromptHistoryMessage>,
  limit: number = PROMPT_HISTORY_MAX_ENTRIES,
): string[] {
  if (limit <= 0) {
    return [];
  }
  const history: string[] = [];
  for (let index = messages.length - 1; index >= 0 && history.length < limit; index -= 1) {
    const message = messages[index];
    if (!message || message.role !== "user" || (message.source ?? "native") !== "native") {
      continue;
    }
    const prompt = derivePromptHistoryEntry(message);
    if (prompt === null) {
      continue;
    }
    history.push(prompt);
  }
  return history;
}

export function promptStillMatchesActiveHistoryBrowse(input: {
  state: PromptHistoryNavigationState | null;
  history: readonly string[];
  nextPrompt: string;
  appliedPrompt: string | null;
}): boolean {
  if (input.state === null) {
    return false;
  }
  const activeEntry = input.history[input.state.index] ?? null;
  return input.nextPrompt === activeEntry || input.nextPrompt === input.appliedPrompt;
}

export function shouldHandlePromptHistoryNavigationKey(input: {
  key: ComposerCommandKey;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  menuIsActive: boolean;
  hasActivePendingProgress: boolean;
  isComposerApprovalState: boolean;
  pendingUserInputCount: number;
}): boolean {
  return (
    (input.key === "ArrowUp" || input.key === "ArrowDown") &&
    !input.metaKey &&
    !input.ctrlKey &&
    !input.altKey &&
    !input.shiftKey &&
    !input.menuIsActive &&
    !input.hasActivePendingProgress &&
    !input.isComposerApprovalState &&
    input.pendingUserInputCount === 0
  );
}

function isComposerCursorOnFirstLine(prompt: string, expandedCursor: number): boolean {
  const boundedCursor = Math.max(0, Math.min(prompt.length, expandedCursor));
  const firstLineEnd = prompt.indexOf("\n");
  return firstLineEnd < 0 || boundedCursor <= firstLineEnd;
}

function isComposerCursorOnLastLine(prompt: string, expandedCursor: number): boolean {
  const boundedCursor = Math.max(0, Math.min(prompt.length, expandedCursor));
  const lastLineStart = prompt.lastIndexOf("\n") + 1;
  return boundedCursor >= lastLineStart;
}

function expandedCursorForPromptHistoryItem(
  prompt: string,
  direction: PromptHistoryDirection,
): number {
  if (direction === "older") {
    const firstLineEnd = prompt.indexOf("\n");
    return firstLineEnd < 0 ? prompt.length : firstLineEnd;
  }
  return prompt.length;
}

export function resolvePromptHistoryNavigation(input: {
  direction: PromptHistoryDirection;
  history: readonly string[];
  currentPrompt: string;
  currentExpandedCursor: number;
  selectionCollapsed: boolean;
  state: PromptHistoryNavigationState | null;
}): PromptHistoryNavigationResult {
  const notHandled = (
    state: PromptHistoryNavigationState | null,
  ): PromptHistoryNavigationResult => ({
    handled: false,
    prompt: input.currentPrompt,
    expandedCursor: input.currentExpandedCursor,
    state,
  });
  if (!input.selectionCollapsed || input.history.length === 0) {
    return notHandled(input.state);
  }
  const activeEntry = input.state ? input.history[input.state.index] : undefined;
  const stateIsStale =
    input.state !== null && (activeEntry === undefined || input.currentPrompt !== activeEntry);

  if (input.direction === "older") {
    if (input.state === null && input.currentPrompt.length > 0) {
      return notHandled(null);
    }
    if (!isComposerCursorOnFirstLine(input.currentPrompt, input.currentExpandedCursor)) {
      return notHandled(input.state);
    }
    const nextState: PromptHistoryNavigationState =
      input.state === null
        ? { index: 0, draft: input.currentPrompt }
        : stateIsStale
          ? { index: 0, draft: input.state.draft }
          : {
              ...input.state,
              index: Math.min(input.state.index + 1, input.history.length - 1),
            };
    const nextPrompt = input.history[nextState.index] ?? input.currentPrompt;
    return {
      handled: true,
      prompt: nextPrompt,
      expandedCursor: expandedCursorForPromptHistoryItem(nextPrompt, "older"),
      state: nextState,
    };
  }

  if (!input.state) {
    return notHandled(null);
  }
  const cursorCanNavigateNewer =
    isComposerCursorOnLastLine(input.currentPrompt, input.currentExpandedCursor) ||
    isComposerCursorOnFirstLine(input.currentPrompt, input.currentExpandedCursor);
  if (!cursorCanNavigateNewer) {
    return notHandled(input.state);
  }
  if (stateIsStale) {
    return {
      handled: true,
      prompt: input.state.draft,
      expandedCursor: input.state.draft.length,
      state: null,
    };
  }
  if (input.state.index > 0) {
    const nextState = {
      ...input.state,
      index: input.state.index - 1,
    };
    const nextPrompt = input.history[nextState.index] ?? input.currentPrompt;
    return {
      handled: true,
      prompt: nextPrompt,
      expandedCursor: expandedCursorForPromptHistoryItem(nextPrompt, "newer"),
      state: nextState,
    };
  }

  return {
    handled: true,
    prompt: input.state.draft,
    expandedCursor: input.state.draft.length,
    state: null,
  };
}

export function resolveDefaultEnvironmentPanelOpen(input: {
  environmentEnabled: boolean;
  isCenteredEmptyLanding: boolean;
  isTerminalPrimarySurface: boolean;
  isConstrainedChatLayout: boolean;
  settingsDefaultOpen?: boolean;
}): boolean {
  const settingsDefaultOpen = input.settingsDefaultOpen ?? false;
  return (
    input.environmentEnabled &&
    settingsDefaultOpen &&
    !input.isCenteredEmptyLanding &&
    !input.isTerminalPrimarySurface &&
    !input.isConstrainedChatLayout
  );
}

export function resolveCycledModelSlug(input: {
  currentModel: string;
  options: ReadonlyArray<{ slug: string }>;
  favoriteSlugs?: ReadonlyArray<string>;
  direction: "next" | "previous";
}): string | null {
  const optionSlugs = new Set(
    input.options.map((option) => option.slug.trim()).filter((slug) => slug.length > 0),
  );
  const seen = new Set<string>();
  const ordered: string[] = [];
  const push = (slug: string) => {
    const trimmed = slug.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) return;
    seen.add(trimmed);
    ordered.push(trimmed);
  };
  for (const favorite of input.favoriteSlugs ?? []) {
    if (optionSlugs.has(favorite.trim())) {
      push(favorite);
    }
  }
  for (const option of input.options) {
    push(option.slug);
  }
  if (ordered.length < 2) {
    return null;
  }
  const currentIndex = ordered.indexOf(input.currentModel.trim());
  if (currentIndex < 0) {
    return input.direction === "next" ? (ordered[0] ?? null) : (ordered.at(-1) ?? null);
  }
  const delta = input.direction === "next" ? 1 : -1;
  const nextIndex = (currentIndex + delta + ordered.length) % ordered.length;
  return ordered[nextIndex] ?? null;
}

export function resolveEnvironmentPanelOpen(input: {
  defaultOpen: boolean;
  userPreferenceOpen: boolean | null;
}): boolean {
  return input.userPreferenceOpen ?? input.defaultOpen;
}

export function resolveEnvironmentPanelPreferenceUpdate(input: {
  open: boolean;
  persist: boolean;
}): {
  userPreferenceOpen: boolean;
  settingsDefaultOpen: boolean | null;
} {
  return {
    userPreferenceOpen: input.open,
    settingsDefaultOpen: input.persist ? input.open : null,
  };
}

export function resolveEnvironmentPanelPreferenceAfterFirstSend(input: {
  isCenteredEmptyLanding: boolean;
  settingsDefaultOpen: boolean;
  currentPreferenceOpen: boolean | null;
}): boolean | null {
  if (!input.isCenteredEmptyLanding) {
    return input.currentPreferenceOpen;
  }
  return input.settingsDefaultOpen ? null : false;
}

export function resolveEnvironmentPanelVisible(input: {
  environmentEnabled: boolean;
  environmentPanelOpen: boolean;
}): boolean {
  return input.environmentEnabled && input.environmentPanelOpen;
}

export function resolveGitRepoUiState(input: {
  isGroupContainer: boolean;
  queriedIsRepo: boolean | undefined;
}): boolean {
  return input.queriedIsRepo ?? !input.isGroupContainer;
}

export interface SettledThreadBranchMismatch {
  readonly threadBranch: string;
  readonly currentBranch: string;
}

export function resolveSettledThreadBranchMismatch(input: {
  isSettled: boolean;
  isLocalWorkspace: boolean;
  threadBranch: string | null | undefined;
  currentBranch: string | null | undefined;
}): SettledThreadBranchMismatch | null {
  if (!input.isSettled || !input.isLocalWorkspace) {
    return null;
  }

  const threadBranch = input.threadBranch?.trim() ?? "";
  const currentBranch = input.currentBranch?.trim() ?? "";
  if (!threadBranch || !currentBranch || threadBranch === currentBranch) {
    return null;
  }

  return { threadBranch, currentBranch };
}

export function resolveActiveTurnLiveDiffState(input: {
  latestTurnId: TurnDiffSummary["turnId"] | null | undefined;
  turnDiffSummaries: ReadonlyArray<TurnDiffSummary>;
  workLogEntries?: ReadonlyArray<
    Pick<WorkLogEntry, "changedFiles" | "itemType" | "requestKind" | "turnId">
  >;
}): {
  turnId: TurnDiffSummary["turnId"] | null;
  fileCount: number | null;
  additions: number;
  deletions: number;
  hasChanges: boolean;
} {
  const summary = input.latestTurnId
    ? (input.turnDiffSummaries.find((entry) => entry.turnId === input.latestTurnId) ?? null)
    : null;
  const files = summary?.files ?? [];
  if (summary && files.length > 0) {
    return {
      turnId: summary.turnId,
      fileCount: files.length,
      additions: files.reduce((total, file) => total + (file.additions ?? 0), 0),
      deletions: files.reduce((total, file) => total + (file.deletions ?? 0), 0),
      hasChanges: true,
    };
  }
  if (summary) {
    return {
      turnId: null,
      fileCount: 0,
      additions: 0,
      deletions: 0,
      hasChanges: false,
    };
  }

  const workLogFilePaths = new Set<string>();
  let hasFileEditWork = false;
  if (input.latestTurnId) {
    for (const entry of input.workLogEntries ?? []) {
      if (entry.turnId !== input.latestTurnId || !isProviderFileEditWorkLogEntry(entry)) {
        continue;
      }
      hasFileEditWork = true;
      for (const filePath of entry.changedFiles ?? []) {
        workLogFilePaths.add(filePath);
      }
    }
  }

  if (hasFileEditWork && input.latestTurnId) {
    return {
      turnId: null,
      fileCount: workLogFilePaths.size > 0 ? workLogFilePaths.size : null,
      additions: 0,
      deletions: 0,
      hasChanges: true,
    };
  }

  return {
    turnId: null,
    fileCount: 0,
    additions: 0,
    deletions: 0,
    hasChanges: false,
  };
}

export type ThreadDetailHydration = "ready" | "loading" | "failed";

/**
 * The turn count a user message can revert to, keyed by that message, for every user
 * row whose turn produced a diff. Derived from the entries only through which user
 * messages exist and which assistant rows carry a diff, so an unchanged diff lookup
 * plus an unchanged user-message list means the previous result still holds — the
 * streaming flush that appends assistant text changes neither.
 */
export interface RevertTurnCountIndex {
  readonly byUserMessageId: Map<ChatMessage["id"], number>;
  readonly turnDiffSummaryByAssistantMessageId: ReadonlyMap<ChatMessage["id"], TurnDiffSummary>;
  readonly inferredCheckpointTurnCountByTurnId: Readonly<Record<string, number | undefined>>;
  readonly userMessageIds: ReadonlyArray<ChatMessage["id"]>;
}

const revertTurnCountIndexByThreadId = new Map<ThreadIdType, RevertTurnCountIndex>();
const MAX_CACHED_REVERT_TURN_COUNT_INDEXES = 8;

function rememberRevertTurnCountIndex(
  threadId: ThreadIdType,
  index: RevertTurnCountIndex,
): RevertTurnCountIndex {
  revertTurnCountIndexByThreadId.delete(threadId);
  revertTurnCountIndexByThreadId.set(threadId, index);
  if (revertTurnCountIndexByThreadId.size > MAX_CACHED_REVERT_TURN_COUNT_INDEXES) {
    const oldestThreadId = revertTurnCountIndexByThreadId.keys().next().value;
    if (oldestThreadId !== undefined) {
      revertTurnCountIndexByThreadId.delete(oldestThreadId);
    }
  }
  return index;
}

function sameCheckpointTurnCounts(
  left: Readonly<Record<string, number | undefined>>,
  right: Readonly<Record<string, number | undefined>>,
): boolean {
  if (left === right) return true;
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every((key) => Object.hasOwn(right, key) && left[key] === right[key]);
}

export function deriveRevertTurnCountIndex(input: {
  threadId: ThreadIdType;
  entries: ReadonlyArray<TimelineEntry>;
  turnDiffSummaryByAssistantMessageId: ReadonlyMap<ChatMessage["id"], TurnDiffSummary>;
  inferredCheckpointTurnCountByTurnId: Readonly<Record<string, number | undefined>>;
}): RevertTurnCountIndex {
  const previous = revertTurnCountIndexByThreadId.get(input.threadId) ?? null;
  if (
    previous &&
    previous.turnDiffSummaryByAssistantMessageId === input.turnDiffSummaryByAssistantMessageId &&
    sameCheckpointTurnCounts(
      previous.inferredCheckpointTurnCountByTurnId,
      input.inferredCheckpointTurnCountByTurnId,
    )
  ) {
    let matched = 0;
    for (const entry of input.entries) {
      if (entry.kind !== "message" || entry.message.role !== "user") {
        continue;
      }
      if (previous.userMessageIds[matched] !== entry.message.id) {
        matched = -1;
        break;
      }
      matched += 1;
    }
    if (matched === previous.userMessageIds.length) {
      return rememberRevertTurnCountIndex(input.threadId, previous);
    }
  }

  const userMessageIds: ChatMessage["id"][] = [];
  for (const entry of input.entries) {
    if (entry.kind === "message" && entry.message.role === "user") {
      userMessageIds.push(entry.message.id);
    }
  }

  const byUserMessageId = new Map<ChatMessage["id"], number>();
  for (let index = 0; index < input.entries.length; index += 1) {
    const entry = input.entries[index];
    if (!entry || entry.kind !== "message" || entry.message.role !== "user") {
      continue;
    }

    for (let nextIndex = index + 1; nextIndex < input.entries.length; nextIndex += 1) {
      const nextEntry = input.entries[nextIndex];
      if (!nextEntry || nextEntry.kind !== "message") {
        continue;
      }
      if (nextEntry.message.role === "user") {
        break;
      }
      const summary = input.turnDiffSummaryByAssistantMessageId.get(nextEntry.message.id);
      if (!summary) {
        continue;
      }
      const turnCount =
        summary.checkpointTurnCount ?? input.inferredCheckpointTurnCountByTurnId[summary.turnId];
      if (typeof turnCount !== "number") {
        break;
      }
      byUserMessageId.set(entry.message.id, Math.max(0, turnCount - 1));
      break;
    }
  }

  return rememberRevertTurnCountIndex(input.threadId, {
    byUserMessageId,
    turnDiffSummaryByAssistantMessageId: input.turnDiffSummaryByAssistantMessageId,
    inferredCheckpointTurnCountByTurnId: input.inferredCheckpointTurnCountByTurnId,
    userMessageIds,
  });
}

/** A shell row cannot tell "no messages" from "history not loaded", so an empty timeline counts as empty only after detail is applied. */
export function resolveThreadDetailHydration(input: {
  readonly isServerThread: boolean;
  readonly hasTimelineEntries: boolean;
  readonly detailSyncState: "synced" | "failed" | null;
}): ThreadDetailHydration {
  if (!input.isServerThread || input.hasTimelineEntries || input.detailSyncState === "synced") {
    return "ready";
  }
  return input.detailSyncState === "failed" ? "failed" : "loading";
}

export function resolveDraftThreadTitle(entryPoint: DraftThreadState["entryPoint"]): string {
  return entryPoint === "terminal" ? "New terminal" : "New thread";
}

export function buildLocalDraftThread(
  threadId: ThreadId,
  draftThread: DraftThreadState,
  fallbackModelSelection: ModelSelection,
  error: string | null,
): Thread {
  return {
    id: threadId,
    codexThreadId: null,
    projectId: draftThread.projectId,
    title: resolveDraftThreadTitle(draftThread.entryPoint),
    modelSelection: fallbackModelSelection,
    runtimeMode: draftThread.runtimeMode,
    interactionMode: draftThread.interactionMode,
    session: null,
    messages: [],
    error,
    createdAt: draftThread.createdAt,
    latestTurn: null,
    lastVisitedAt: draftThread.createdAt,
    envMode: draftThread.envMode,
    branch: draftThread.branch,
    worktreePath: draftThread.worktreePath,
    workingDirectory: draftThread.workingDirectory ?? null,
    lastKnownPr: draftThread.lastKnownPr ?? null,
    handoff: null,
    turnDiffSummaries: [],
    activities: [],
    proposedPlans: [],
    ...(draftThread.goal ? { goal: draftThread.goal } : {}),
  };
}

export function resolveActiveThreadTitle(input: {
  title: string;
  subagentTitle: string | null;
  isHomeChat: boolean;
  isEmpty: boolean;
}): string {
  if (input.subagentTitle) {
    return input.subagentTitle;
  }
  if (input.isHomeChat && input.isEmpty && isGenericChatThreadTitle(input.title)) {
    return "New Chat";
  }
  return input.title;
}

export function filterSidechatTranscriptMessages(
  messages: readonly ChatMessage[],
  isSidechat: boolean,
): ChatMessage[] {
  return isSidechat
    ? messages.filter((message) => message.source !== "fork-import")
    : [...messages];
}

export function threadHasProviderLockingMessages(
  thread: Pick<Thread, "messages" | "sidechatSourceThreadId">,
): boolean {
  if (!thread.sidechatSourceThreadId) {
    return thread.messages.length > 0;
  }
  return thread.messages.some((message) => (message.source ?? "native") !== "fork-import");
}

export function threadHasProviderLockingActivity(
  thread: Pick<Thread, "messages" | "sidechatSourceThreadId" | "latestTurn" | "session">,
): boolean {
  return (
    thread.latestTurn !== null ||
    thread.session !== null ||
    threadHasProviderLockingMessages(thread)
  );
}

type ProviderLockingThread = Pick<
  Thread,
  "messages" | "sidechatSourceThreadId" | "latestTurn" | "session" | "modelSelection"
>;

export function turnNeedsProviderHandoff(input: {
  readonly thread: ProviderLockingThread;
  readonly modelSelection: ModelSelection;
}): boolean {
  const current = input.thread.modelSelection;
  const next = input.modelSelection;
  return (
    threadHasProviderLockingActivity(input.thread) &&
    (next.provider !== current.provider ||
      (next.instanceId ?? next.provider) !== (current.instanceId ?? current.provider))
  );
}

/** A message sent right after a handoff is stamped before the target started; move it after the handoff row. */
export function createdAtAfterProviderHandoff(input: {
  readonly activities:
    | ReadonlyArray<{ readonly kind: string; readonly createdAt: string }>
    | undefined;
  readonly createdAt: string;
}): string {
  const handoffCreatedAt = input.activities?.findLast(
    (activity) => activity.kind === PROVIDER_HANDOFF_ACTIVITY_KIND,
  )?.createdAt;
  return new Date(
    Math.max(Date.now(), Date.parse(handoffCreatedAt ?? input.createdAt) + 1),
  ).toISOString();
}

/** A provider or account picked over a running thread is a pending Hand off that only Send performs, not an access-mode save. */
export function accessModeModelSelectionToPersist(input: {
  readonly thread: ProviderLockingThread;
  readonly selectedModelSelection: ModelSelection;
}): ModelSelection | undefined {
  return turnNeedsProviderHandoff({
    thread: input.thread,
    modelSelection: input.selectedModelSelection,
  })
    ? undefined
    : input.selectedModelSelection;
}

export function autoWaitsForProviderHandoff(input: {
  readonly thread: ProviderLockingThread;
  readonly selectedModelSelection: ModelSelection;
}): boolean {
  return (
    accessModeModelSelectionToPersist(input) === undefined &&
    autoRuntimeModeSelectionIssue({
      runtimeMode: "auto",
      modelSelection: input.thread.modelSelection,
    }) !== null
  );
}

/** A queued turn follows the thread's provider if it changed after queuing; sending the queued provider would quietly switch the thread back. */
export function retargetQueuedTurnToThreadProvider<T extends QueuedComposerTurn>(
  queuedTurn: T,
  thread: ProviderLockingThread,
): T {
  if (!turnNeedsProviderHandoff({ thread, modelSelection: queuedTurn.modelSelection })) {
    return queuedTurn;
  }
  const { providerOptionsForDispatch: _queuedProviderOptions, ...rest } = queuedTurn;
  // Auto is provider-specific: a model that cannot run it makes the server reject the turn on every retry, so fall back to approval.
  const runtimeMode =
    autoRuntimeModeSelectionIssue({
      runtimeMode: queuedTurn.runtimeMode,
      modelSelection: thread.modelSelection,
    }) === null
      ? queuedTurn.runtimeMode
      : "approval-required";
  return {
    ...rest,
    modelSelection: thread.modelSelection,
    selectedProvider: thread.modelSelection.provider,
    selectedModel: thread.modelSelection.model,
    selectedPromptEffort: resolvePromptEffortFromModelSelection(thread.modelSelection),
    runtimeMode,
  } as T;
}

export function revokeBlobPreviewUrl(previewUrl: string | undefined): void {
  if (!previewUrl || typeof URL === "undefined" || !previewUrl.startsWith("blob:")) {
    return;
  }
  URL.revokeObjectURL(previewUrl);
}

export function revokeUserMessagePreviewUrls(message: ChatMessage): void {
  if (message.role !== "user" || !message.attachments) {
    return;
  }
  for (const attachment of message.attachments) {
    if (attachment.type !== "image") {
      continue;
    }
    revokeBlobPreviewUrl(attachment.previewUrl);
  }
}

export function collectUserMessageBlobPreviewUrls(message: ChatMessage): string[] {
  if (message.role !== "user" || !message.attachments) {
    return [];
  }
  const previewUrls: string[] = [];
  for (const attachment of message.attachments) {
    if (attachment.type !== "image") continue;
    if (!attachment.previewUrl || !attachment.previewUrl.startsWith("blob:")) continue;
    previewUrls.push(attachment.previewUrl);
  }
  return previewUrls;
}

export function appendVoiceTranscriptToPrompt(
  currentPrompt: string,
  transcript: string,
): string | null {
  const trimmedTranscript = transcript.trim();
  if (trimmedTranscript.length === 0) {
    return null;
  }
  return currentPrompt.trim().length === 0
    ? trimmedTranscript
    : `${currentPrompt.replace(/\s+$/, "")}\n${trimmedTranscript}`;
}

export function sanitizeVoiceErrorMessage(message: string): string {
  const normalized = message.trim();
  if (normalized.length === 0) {
    return "The voice note could not be transcribed.";
  }

  const firstLine = normalized.split("\n")[0]?.trim() ?? normalized;
  const withoutInlineStack = firstLine.replace(/\s+at file:\/\/.*$/s, "").trim();
  const withoutRemoteMethodPrefix = withoutInlineStack.replace(
    /^Error invoking remote method ['"][^'"]+['"]:\s*/i,
    "",
  );
  const withoutRepeatedErrorPrefix = withoutRemoteMethodPrefix.replace(/^(Error:\s*)+/i, "").trim();

  return withoutRepeatedErrorPrefix.length > 0
    ? withoutRepeatedErrorPrefix
    : "The voice note could not be transcribed.";
}

export function isVoiceAuthExpiredMessage(message: string): boolean {
  const normalized = message.toLowerCase();
  return normalized.includes("chatgpt login has expired") || normalized.includes("sign in again");
}

export function describeVoiceRecordingStartError(error: unknown): string {
  if (!(error instanceof Error)) {
    return "The microphone could not be opened.";
  }

  const normalizedMessage = error.message.trim();
  const errorName = typeof error.name === "string" ? error.name : "";

  if (errorName === "NotAllowedError" || errorName === "PermissionDeniedError") {
    return "Microphone access was denied. Enable it in macOS Privacy & Security > Microphone for Synara, then try again.";
  }
  if (errorName === "NotFoundError" || errorName === "DevicesNotFoundError") {
    return "No microphone was found. Connect one and try again.";
  }
  if (errorName === "NotReadableError" || errorName === "TrackStartError") {
    return "The microphone is busy or unavailable right now. Close other audio apps and try again.";
  }
  if (errorName === "SecurityError") {
    return "Microphone access is blocked in this environment.";
  }
  if (normalizedMessage.length > 0) {
    return sanitizeVoiceErrorMessage(normalizedMessage);
  }

  return "The microphone could not be opened.";
}

export function deriveComposerVoiceState(input: {
  enabled: boolean | undefined;
  available: boolean;
  authStatus: ServerProviderAuthStatus | null | undefined;
  voiceTranscriptionAvailable: boolean | undefined;
  isRecording: boolean;
  isTranscribing: boolean;
}): {
  canRenderVoiceNotes: boolean;
  canStartVoiceNotes: boolean;
  showVoiceNotesControl: boolean;
} {
  const canRenderVoiceNotes =
    input.enabled !== false && input.available && input.authStatus !== "unauthenticated";
  const canStartVoiceNotes = canRenderVoiceNotes && input.voiceTranscriptionAvailable === true;

  return {
    canRenderVoiceNotes,
    canStartVoiceNotes,
    showVoiceNotesControl: canRenderVoiceNotes || input.isRecording || input.isTranscribing,
  };
}

export function shouldShowComposerModelBootstrapSkeleton(input: {
  selectedProvider: ProviderKind;
  selectedModel: string | null | undefined;
  persistedModelSelection: ModelSelection | null | undefined;
  draftModelSelection: ModelSelection | null | undefined;
  providerModelsLoading: boolean;
  requiresDiscoveredModels?: boolean;
}): boolean {
  if (input.requiresDiscoveredModels === true && input.providerModelsLoading) {
    return true;
  }

  const draftSelection = input.draftModelSelection;
  if (draftSelection && draftSelection.provider === input.selectedProvider) {
    return false;
  }

  const persistedSelection = input.persistedModelSelection;
  if (!persistedSelection) {
    return false;
  }

  if (persistedSelection.provider !== input.selectedProvider) {
    return true;
  }

  if (!input.providerModelsLoading) {
    return false;
  }

  const normalizedSelectedModel =
    normalizeModelSlug(input.selectedModel, input.selectedProvider) ?? input.selectedModel;
  const normalizedPersistedModel =
    normalizeModelSlug(persistedSelection.model, persistedSelection.provider) ??
    persistedSelection.model;

  return normalizedSelectedModel !== normalizedPersistedModel;
}

export function resolveCommittedProviderModel(input: {
  selectedModel: ModelSlug;
  availableOptions: ReadonlyArray<ProviderModelOption>;
  fallback: () => string;
}): string {
  const directRuntimeOption = input.availableOptions.find(
    (option) => option.slug === input.selectedModel,
  );
  return directRuntimeOption?.slug ?? input.fallback();
}

export function shouldConsumePendingCustomBinaryConfirmation(input: {
  sessionAlreadyChecked: boolean;
  pendingCustomBinaryPath: string | null | undefined;
}): boolean {
  return !input.sessionAlreadyChecked || Boolean(input.pendingCustomBinaryPath);
}

export interface PullRequestDialogState {
  initialReference: string | null;
  key: number;
}

const WORKTREE_SETUP_STEP_LABELS: Record<WorktreeSetupStepId, string> = {
  "create-branch": "Creating branch",
  "create-worktree": "Creating worktree",
  "copy-changes": "Copying local changes",
  "copy-dependencies": "Copying dependencies",
  "prepare-thread": "Linking thread workspace",
  "run-setup-action": "Running setup action",
  "start-session": "Starting session",
};

export const WORKTREE_SETUP_STEP_ID_BY_PHASE: Record<GitWorktreeSetupPhase, WorktreeSetupStepId> = {
  branch: "create-branch",
  worktree: "create-worktree",
  "copy-changes": "copy-changes",
  dependencies: "copy-dependencies",
};

export interface WorktreeSetupSnapshotOptions {
  setupScriptName?: string | null;
  copyLocalChanges?: boolean;
  copyDependencies?: boolean;
}

export interface WorktreeSetupDispatchOptions extends WorktreeSetupSnapshotOptions {
  worktreeSetupStepId?: WorktreeSetupStepId;
  expectedUserMessageId?: ChatMessage["id"];
}

function worktreeSetupStepDefinitions(
  activeStepId: WorktreeSetupStepId,
  options?: WorktreeSetupSnapshotOptions,
): ReadonlyArray<{ id: WorktreeSetupStepId; label: string }> {
  const setupScriptName = options?.setupScriptName?.trim();
  const includeSetupStep = activeStepId === "run-setup-action" || Boolean(setupScriptName);
  const includeCopyStep = activeStepId === "copy-changes" || Boolean(options?.copyLocalChanges);
  // The server reports this phase only when a clone actually starts (macOS, matching lockfiles).
  const includeDependenciesStep =
    activeStepId === "copy-dependencies" || Boolean(options?.copyDependencies);
  const stepIds: WorktreeSetupStepId[] = ["create-branch", "create-worktree"];
  if (includeCopyStep) {
    stepIds.push("copy-changes");
  }
  if (includeDependenciesStep) {
    stepIds.push("copy-dependencies");
  }
  stepIds.push("prepare-thread");
  if (includeSetupStep) {
    stepIds.push("run-setup-action");
  }
  stepIds.push("start-session");
  return stepIds.map((id) => ({
    id,
    label:
      id === "run-setup-action" && setupScriptName
        ? `${WORKTREE_SETUP_STEP_LABELS[id]}: ${setupScriptName}`
        : WORKTREE_SETUP_STEP_LABELS[id],
  }));
}

// Hold a failed step so the error state can paint instead of being batched away with the reset.
export const WORKTREE_SETUP_ERROR_HOLD_MS = 1200;

export function createWorktreeSetupSnapshot(
  activeStepId: WorktreeSetupStepId,
  options?: WorktreeSetupSnapshotOptions,
): WorktreeSetupSnapshot {
  const stepDefinitions = worktreeSetupStepDefinitions(activeStepId, options);
  const activeIndex = stepDefinitions.findIndex((step) => step.id === activeStepId);
  return {
    steps: stepDefinitions.map((step, index) => ({
      id: step.id,
      label: step.label,
      status: index < activeIndex ? "done" : index === activeIndex ? "active" : "pending",
    })),
  };
}

export function failWorktreeSetupSnapshot(snapshot: WorktreeSetupSnapshot): WorktreeSetupSnapshot {
  if (!snapshot.steps.some((step) => step.status === "active")) {
    return snapshot;
  }
  return {
    steps: snapshot.steps.map((step) =>
      step.status === "active" ? { ...step, status: "error" } : step,
    ),
  };
}

export function worktreeSetupHasError(snapshot: WorktreeSetupSnapshot | null): boolean {
  return snapshot?.steps.some((step) => step.status === "error") ?? false;
}

export class WorktreeSetupCancelledError extends Error {
  constructor() {
    super("Worktree preparation cancelled.");
    this.name = "WorktreeSetupCancelledError";
  }
}

export interface WorktreeSetupResolution {
  readonly promise: Promise<WorktreeSetupResolutionAction>;
  readonly action: WorktreeSetupResolutionAction | null;
  resolve(action: WorktreeSetupResolutionAction): void;
}

// Placeholder until the Promise executor (which runs synchronously) installs the real resolver.
function ignoreWorktreeSetupResolution(): void {}

export function createWorktreeSetupResolution(): WorktreeSetupResolution {
  let action: WorktreeSetupResolutionAction | null = null;
  let settle: (resolved: WorktreeSetupResolutionAction) => void = ignoreWorktreeSetupResolution;
  const promise = new Promise<WorktreeSetupResolutionAction>((resolve) => {
    settle = resolve;
  });
  return {
    promise,
    get action() {
      return action;
    },
    resolve(next) {
      if (action !== null) {
        return;
      }
      action = next;
      settle(next);
    },
  };
}

export interface WorktreeCreationFlowDeps<Result extends { worktree: { path: string } }> {
  progressId: string;
  subscribeToProgress: (listener: (event: GitWorktreeSetupProgressEvent) => void) => () => void;
  startCreation: () => Promise<Result>;
  resolution: WorktreeSetupResolution;
  onCreationStep: (stepId: WorktreeSetupStepId) => void;
  removeWorktree: (worktreePath: string) => Promise<unknown>;
}

export type WorktreeCreationFlowOutcome<Result> =
  | { outcome: "resolved" }
  | { outcome: "created"; result: Result };

export async function runWorktreeCreationFlow<Result extends { worktree: { path: string } }>(
  deps: WorktreeCreationFlowDeps<Result>,
): Promise<WorktreeCreationFlowOutcome<Result>> {
  if (deps.resolution.action !== null) return { outcome: "resolved" };
  const unsubscribe = deps.subscribeToProgress((event) => {
    if (
      event.progressId !== deps.progressId ||
      event.kind !== "phase_started" ||
      deps.resolution.action !== null
    ) {
      return;
    }
    deps.onCreationStep(WORKTREE_SETUP_STEP_ID_BY_PHASE[event.phase]);
  });
  try {
    const creation = deps.startCreation();
    await Promise.race([creation, deps.resolution.promise]);
    if (deps.resolution.action !== null) {
      void creation
        .then((result) => deps.removeWorktree(result.worktree.path))
        .catch(() => undefined);
      return { outcome: "resolved" };
    }
    return { outcome: "created", result: await creation };
  } finally {
    unsubscribe();
  }
}

// A dead or stalled stream would leave the spinner stuck after the turn RPC resolves, so the marker is force-cleared after this bound.
export const LOCAL_DISPATCH_ACK_TIMEOUT_MS = 10_000;

export interface LocalDispatchSnapshot {
  startedAt: string;
  worktreeSetup: WorktreeSetupSnapshot | null;
  expectedUserMessageId: ChatMessage["id"] | null;
  latestTurnTurnId: Thread["latestTurn"] extends infer T
    ? T extends { turnId: infer U }
      ? U | null
      : null
    : null;
  latestTurnRequestedAt: string | null;
  latestTurnStartedAt: string | null;
  latestTurnCompletedAt: string | null;
  sessionOrchestrationStatus: Thread["session"] extends infer T
    ? T extends { orchestrationStatus: infer U }
      ? U | null
      : null
    : null;
  sessionUpdatedAt: string | null;
}

export function createLocalDispatchSnapshot(
  activeThread: Thread | undefined,
  options?: WorktreeSetupDispatchOptions,
): LocalDispatchSnapshot {
  const latestTurn = activeThread?.latestTurn ?? null;
  const session = activeThread?.session ?? null;
  return {
    startedAt: new Date().toISOString(),
    worktreeSetup: options?.worktreeSetupStepId
      ? createWorktreeSetupSnapshot(options.worktreeSetupStepId, options)
      : null,
    expectedUserMessageId: options?.expectedUserMessageId ?? null,
    latestTurnTurnId: latestTurn?.turnId ?? null,
    latestTurnRequestedAt: latestTurn?.requestedAt ?? null,
    latestTurnStartedAt: latestTurn?.startedAt ?? null,
    latestTurnCompletedAt: latestTurn?.completedAt ?? null,
    sessionOrchestrationStatus: session?.orchestrationStatus ?? null,
    sessionUpdatedAt: session?.updatedAt ?? null,
  };
}

export function resolveNextLocalDispatchSnapshot(input: {
  current: LocalDispatchSnapshot | null;
  activeThread: Thread | undefined;
  options?: WorktreeSetupDispatchOptions;
}): LocalDispatchSnapshot {
  const worktreeSetupStepId = input.options?.worktreeSetupStepId;
  if (!input.current || worktreeSetupHasError(input.current.worktreeSetup)) {
    return createLocalDispatchSnapshot(input.activeThread, input.options);
  }

  if (!worktreeSetupStepId) {
    if (
      input.options?.expectedUserMessageId != null &&
      input.options.expectedUserMessageId !== input.current.expectedUserMessageId
    ) {
      return createLocalDispatchSnapshot(input.activeThread, input.options);
    }
    return input.current;
  }

  const alreadyActive = input.current.worktreeSetup?.steps.some(
    (step) => step.id === worktreeSetupStepId && step.status === "active",
  );
  return alreadyActive
    ? input.current
    : {
        ...input.current,
        worktreeSetup: createWorktreeSetupSnapshot(worktreeSetupStepId, input.options),
      };
}

export function hasServerAcknowledgedLocalDispatch(input: {
  localDispatch: LocalDispatchSnapshot | null;
  phase: SessionPhase;
  latestTurn: Thread["latestTurn"] | null;
  session: Thread["session"] | null;
  messages: readonly ChatMessage[];
  hasPendingApproval: boolean;
  hasPendingUserInput: boolean;
  claudeCacheReview?: Thread["claudeCacheReview"];
  threadError: string | null | undefined;
}): boolean {
  if (!input.localDispatch) {
    return false;
  }
  if (
    input.phase === "running" ||
    input.hasPendingApproval ||
    input.hasPendingUserInput ||
    (input.localDispatch.expectedUserMessageId !== null &&
      input.claudeCacheReview?.messageId === input.localDispatch.expectedUserMessageId) ||
    Boolean(input.threadError)
  ) {
    return true;
  }
  if (
    input.localDispatch.expectedUserMessageId !== null &&
    input.messages.some(
      (message) =>
        message.role === "user" && message.id === input.localDispatch?.expectedUserMessageId,
    )
  ) {
    return true;
  }

  const latestTurn = input.latestTurn ?? null;
  const session = input.session ?? null;
  const nextSessionOrchestrationStatus = session?.orchestrationStatus ?? null;
  const latestTurnChanged =
    input.localDispatch.latestTurnTurnId !== (latestTurn?.turnId ?? null) ||
    input.localDispatch.latestTurnRequestedAt !== (latestTurn?.requestedAt ?? null) ||
    input.localDispatch.latestTurnStartedAt !== (latestTurn?.startedAt ?? null) ||
    input.localDispatch.latestTurnCompletedAt !== (latestTurn?.completedAt ?? null);

  if (latestTurnChanged) {
    return true;
  }

  if (input.localDispatch.sessionOrchestrationStatus !== nextSessionOrchestrationStatus) {
    if (
      input.localDispatch.sessionOrchestrationStatus === null &&
      nextSessionOrchestrationStatus === "ready"
    ) {
      return false;
    }
    return true;
  }

  return false;
}

export const LOCAL_DISPATCH_TURN_TAKEOVER_TIMEOUT_MS = 60_000;

export type WorkingLabel =
  | "Loading"
  | "Thinking"
  | "Checking message delivery…"
  | `Starting ${string}…`
  | WaitingOnUserWorkingLabel;

export type WaitingOnUserWorkingLabel = "Waiting for approval" | "Waiting for your answer";

export function isWaitingOnUserWorkingLabel(
  label: WorkingLabel | undefined,
): label is WaitingOnUserWorkingLabel {
  return label === "Waiting for approval" || label === "Waiting for your answer";
}

// Delivery checks, local send and provider startup come first: the turn is not running, so nothing can be waiting on the user.
export function resolveWorkingLabel(input: {
  isSendBusy: boolean;
  turnTakenOver: boolean;
  isConnecting?: boolean;
  isSettlingTurnDispatch?: boolean;
  providerName?: string;
  awaitingApproval?: boolean;
  awaitingUserInput?: boolean;
}): WorkingLabel {
  if (input.isSettlingTurnDispatch) return "Checking message delivery…";
  if (input.isSendBusy && !input.turnTakenOver) {
    return "Loading";
  }
  if (input.isConnecting && input.providerName) {
    return `Starting ${input.providerName}…`;
  }
  if (input.awaitingApproval) return "Waiting for approval";
  if (input.awaitingUserInput) return "Waiting for your answer";
  return "Thinking";
}

/** A user-message echo or a latestTurn requestedAt/turnId bump is not takeover; those arrive before the provider session runs. */
export function hasLiveTurnTakenOver(input: {
  localDispatch: LocalDispatchSnapshot | null;
  phase: SessionPhase;
  latestTurn: Thread["latestTurn"] | null;
  session: Thread["session"] | null;
  hasPendingApproval: boolean;
  hasPendingUserInput: boolean;
  claudeCacheReview?: Thread["claudeCacheReview"];
  threadError: string | null | undefined;
  now?: number;
}): boolean {
  if (!input.localDispatch) {
    return false;
  }
  if (input.phase === "running" || input.phase === "connecting") {
    return true;
  }
  if (input.session?.activeTurnId != null) {
    return true;
  }
  if (input.hasPendingApproval || input.hasPendingUserInput || Boolean(input.threadError)) {
    return true;
  }
  if (
    input.localDispatch.expectedUserMessageId !== null &&
    input.claudeCacheReview?.messageId === input.localDispatch.expectedUserMessageId
  ) {
    return true;
  }

  const latestTurn = input.latestTurn ?? null;
  const startedAtChanged =
    input.localDispatch.latestTurnStartedAt !== (latestTurn?.startedAt ?? null);
  const completedAtChanged =
    input.localDispatch.latestTurnCompletedAt !== (latestTurn?.completedAt ?? null);
  if (startedAtChanged || completedAtChanged) {
    return true;
  }

  // Fail open so Thinking cannot stick when a turn never becomes live or errors; worktree setup has its own lifecycle.
  if (!input.localDispatch.worktreeSetup && input.now !== undefined) {
    const startedAtMs = Date.parse(input.localDispatch.startedAt);
    if (
      Number.isFinite(startedAtMs) &&
      input.now - startedAtMs >= LOCAL_DISPATCH_TURN_TAKEOVER_TIMEOUT_MS
    ) {
      return true;
    }
  }

  return false;
}

/** Steering without native mid-turn steering leaves the thread looking idle until the steer starts; hold auto-dispatch. */
export interface QueuedSteerGate {
  sawInterruptGap: boolean;
  gapStartedAt: number | null;
  armedActiveTurnId: string | null;
}

export const QUEUED_STEER_GATE_TIMEOUT_MS = 15_000;

export type QueuedSteerGateTransition =
  | { kind: "clear" }
  | { kind: "hold"; gate: QueuedSteerGate; expiresInMs: number | null };

export function resolveQueuedSteerGateTransition(input: {
  gate: QueuedSteerGate;
  phase: SessionPhase;
  sessionErrored: boolean;
  activeTurnId: string | null;
  now: number;
}): QueuedSteerGateTransition {
  if (input.phase === "disconnected" || input.sessionErrored) {
    return { kind: "clear" };
  }
  if (input.phase === "running") {
    if (input.gate.sawInterruptGap) {
      return { kind: "clear" };
    }
    // A fast interrupt-to-steered-turn handoff may never show an idle gap; the active turn id changing while running is the same signal.
    if (
      input.gate.armedActiveTurnId !== null &&
      input.activeTurnId !== null &&
      input.activeTurnId !== input.gate.armedActiveTurnId
    ) {
      return { kind: "clear" };
    }
    return {
      kind: "hold",
      gate: {
        sawInterruptGap: false,
        gapStartedAt: null,
        armedActiveTurnId: input.gate.armedActiveTurnId ?? input.activeTurnId,
      },
      expiresInMs: null,
    };
  }
  const gapStartedAt = input.gate.gapStartedAt ?? input.now;
  const expiresInMs = QUEUED_STEER_GATE_TIMEOUT_MS - (input.now - gapStartedAt);
  if (expiresInMs <= 0) {
    return { kind: "clear" };
  }
  return {
    kind: "hold",
    gate: {
      // A steer sent before its turn started has no turn to interrupt: this idle phase waits for that turn, not the interrupt gap.
      sawInterruptGap: input.gate.sawInterruptGap || input.gate.armedActiveTurnId !== null,
      gapStartedAt,
      armedActiveTurnId: input.gate.armedActiveTurnId,
    },
    expiresInMs,
  };
}

export type MateFollowUpMode = "steer" | "queue";

export function resolveMateFollowUpMode(provider: string): MateFollowUpMode {
  return provider === "cursor" ? "queue" : "steer";
}

export function resolveComposerSendDispatchMode(input: {
  mateFollowUpMode: MateFollowUpMode | null;
  requestedDispatchMode: "queue" | "steer" | undefined;
  isQueuedTurn: boolean;
  hasLiveTurn: boolean;
  turnStarting: boolean;
  behavior: FollowUpBehavior;
}): "queue" | "steer" {
  if (!input.isQueuedTurn && input.mateFollowUpMode === "queue") return "queue";
  if (!input.isQueuedTurn && input.mateFollowUpMode === "steer" && input.hasLiveTurn) {
    return "steer";
  }
  return (
    input.requestedDispatchMode ??
    resolveFollowUpDispatchMode({
      behavior: input.behavior,
      hasLiveTurn: input.hasLiveTurn,
      turnStarting: input.turnStarting,
    })
  );
}

export function shouldHoldQueuedComposerAutoDispatch(input: {
  hasQueueableLiveTurn: boolean;
  phase: SessionPhase;
  isSendBusy: boolean;
  isConnecting: boolean;
  isAwaitingTurnStart: boolean;
  queuedSteerGate: QueuedSteerGate | null;
  hasPendingApproval: boolean;
  hasPendingProgress: boolean;
  hasPendingUserInput: boolean;
  queuedTurnCount: number;
}): boolean {
  return (
    input.hasQueueableLiveTurn ||
    input.phase === "disconnected" ||
    input.isSendBusy ||
    input.isConnecting ||
    input.isAwaitingTurnStart ||
    input.queuedSteerGate !== null ||
    input.hasPendingApproval ||
    input.hasPendingProgress ||
    input.hasPendingUserInput ||
    input.queuedTurnCount === 0
  );
}

export function resolveQueuedComposerAutoDispatchHold(input: {
  localDispatch: LocalDispatchSnapshot | null;
  phase: SessionPhase;
  latestTurn: Thread["latestTurn"] | null;
  session: Thread["session"] | null;
  messages: readonly ChatMessage[];
  isConnecting: boolean;
  queuedSteerGate: QueuedSteerGate | null;
  hasPendingApproval: boolean;
  hasPendingProgress: boolean;
  hasPendingUserInput: boolean;
  queuedTurnCount: number;
  threadError: string | null | undefined;
  now?: number;
}): boolean {
  const isSendBusy =
    input.localDispatch !== null &&
    !hasServerAcknowledgedLocalDispatch({
      localDispatch: input.localDispatch,
      phase: input.phase,
      latestTurn: input.latestTurn,
      session: input.session,
      messages: input.messages,
      hasPendingApproval: input.hasPendingApproval,
      hasPendingUserInput: input.hasPendingUserInput,
      threadError: input.threadError,
    });
  const turnTakenOver = hasLiveTurnTakenOver({
    localDispatch: input.localDispatch,
    phase: input.phase,
    latestTurn: input.latestTurn,
    session: input.session,
    hasPendingApproval: input.hasPendingApproval,
    hasPendingUserInput: input.hasPendingUserInput,
    threadError: input.threadError,
    ...(input.now === undefined ? {} : { now: input.now }),
  });
  return shouldHoldQueuedComposerAutoDispatch({
    hasQueueableLiveTurn: input.phase === "running" && input.session?.activeTurnId != null,
    phase: input.phase,
    isSendBusy,
    isConnecting: input.isConnecting,
    isAwaitingTurnStart: input.localDispatch !== null && !turnTakenOver,
    queuedSteerGate: input.queuedSteerGate,
    hasPendingApproval: input.hasPendingApproval,
    hasPendingProgress: input.hasPendingProgress,
    hasPendingUserInput: input.hasPendingUserInput,
    queuedTurnCount: input.queuedTurnCount,
  });
}

export const ACTIVE_TURN_LAYOUT_SETTLE_DELAY_MS = 180;

export function shouldStartActiveTurnLayoutGrace(options: {
  previousTurnLayoutLive: boolean;
  currentTurnLayoutLive: boolean;
  latestTurnStartedAt: string | null;
}): boolean {
  return (
    options.previousTurnLayoutLive &&
    !options.currentTurnLayoutLive &&
    options.latestTurnStartedAt !== null
  );
}

export function buildSuggestedWorktreeName(input: {
  associatedWorktreeBranch?: string | null;
  title?: string | null;
}): string {
  return buildSynaraBranchName(input.associatedWorktreeBranch ?? input.title);
}

export function deriveComposerSendState(options: {
  prompt: string;
  imageCount: number;
  fileCount: number;
  assistantSelectionCount: number;
  browserAnnotationCount: number;
  fileCommentCount: number;
  terminalContexts: ReadonlyArray<TerminalContextDraft>;
  pastedTexts: ReadonlyArray<PastedTextDraft>;
  pullRequestContexts: ReadonlyArray<PullRequestContextDraft>;
}): {
  trimmedPrompt: string;
  sendableTerminalContexts: TerminalContextDraft[];
  expiredTerminalContextCount: number;
  sendablePastedTexts: PastedTextDraft[];
  sendablePullRequestContexts: PullRequestContextDraft[];
  hasSendableContent: boolean;
} {
  const trimmedPrompt = stripInlineTerminalContextPlaceholders(options.prompt).trim();
  const sendableTerminalContexts = filterTerminalContextsWithText(options.terminalContexts);
  const expiredTerminalContextCount =
    options.terminalContexts.length - sendableTerminalContexts.length;
  const sendablePastedTexts = filterPastedTextsWithText(options.pastedTexts);
  const sendablePullRequestContexts = normalizePullRequestContexts(options.pullRequestContexts);
  return {
    trimmedPrompt,
    sendableTerminalContexts,
    expiredTerminalContextCount,
    sendablePastedTexts,
    sendablePullRequestContexts,
    hasSendableContent:
      trimmedPrompt.length > 0 ||
      options.imageCount > 0 ||
      options.fileCount > 0 ||
      options.assistantSelectionCount > 0 ||
      options.browserAnnotationCount > 0 ||
      options.fileCommentCount > 0 ||
      sendableTerminalContexts.length > 0 ||
      sendablePastedTexts.length > 0 ||
      sendablePullRequestContexts.length > 0,
  };
}

/** One object means one dep: per-site derivations once missed a dep (commit ca0e72f3e) and cost React Compiler the whole component. */
export interface TurnDispatchSettings {
  readonly modelSelection: ModelSelection;
  readonly providerOptions: ProviderStartOptions | undefined;
  readonly enableComputerControl: boolean;
  readonly computerControlMode?: ComposerComputerControlMode | undefined;
  readonly computerControlGeneration?: number | undefined;
  readonly assistantDeliveryMode: AssistantDeliveryMode;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly envMode: DraftThreadEnvMode;
}

/** A queued turn replays settings frozen at queue time except Computer access; interactionMode is overridden by the plan-follow-up path. */
export function resolveQueuedTurnDispatchSettings(
  settings: TurnDispatchSettings,
  queuedTurn: QueuedComposerTurn | null | undefined,
): TurnDispatchSettings {
  if (!queuedTurn) {
    return settings;
  }
  const queuedMode = resolveComputerControlMode(
    queuedTurn.computerControlMode,
    queuedTurn.enableComputerControl,
  );
  const liveMode = resolveComputerControlMode(
    settings.computerControlMode,
    settings.enableComputerControl,
  );
  const sameGeneration =
    settings.computerControlGeneration === undefined ||
    settings.computerControlGeneration === (queuedTurn.computerControlGeneration ?? 0);
  const computerControlMode =
    sameGeneration && (queuedMode === "request" || liveMode === "chat") ? queuedMode : "off";
  const enableComputerControl = computerControlMode !== "off";
  return {
    ...settings,
    modelSelection: queuedTurn.modelSelection ?? settings.modelSelection,
    providerOptions: queuedTurn.providerOptionsForDispatch ?? settings.providerOptions,
    enableComputerControl,
    computerControlGeneration: queuedTurn.computerControlGeneration ?? 0,
    computerControlMode,
    runtimeMode: queuedTurn.runtimeMode ?? settings.runtimeMode,
    interactionMode: queuedTurn.interactionMode ?? settings.interactionMode,
    envMode: (queuedTurn.kind === "chat" ? queuedTurn.envMode : undefined) ?? settings.envMode,
  };
}

function turnDispatchIdentityFields(settings: TurnDispatchSettings) {
  return {
    modelSelection: settings.modelSelection,
    ...(settings.providerOptions ? { providerOptions: settings.providerOptions } : {}),
    enableComputerControl: settings.enableComputerControl,
    computerControlGeneration: settings.computerControlGeneration ?? 0,
    computerControlMode: resolveComputerControlMode(
      settings.computerControlMode,
      settings.enableComputerControl,
    ),
    assistantDeliveryMode: settings.assistantDeliveryMode,
  };
}

function turnDispatchModeFields(settings: TurnDispatchSettings) {
  return {
    runtimeMode: settings.runtimeMode,
    interactionMode: settings.interactionMode,
  };
}

export function turnStartDispatchFields(
  settings: TurnDispatchSettings,
  dispatchMode: "queue" | "steer",
) {
  return {
    ...turnDispatchIdentityFields(settings),
    dispatchMode,
    ...turnDispatchModeFields(settings),
  };
}

export function editAndResendDispatchFields(settings: TurnDispatchSettings) {
  return {
    ...turnDispatchIdentityFields(settings),
    ...turnDispatchModeFields(settings),
  };
}

export function queuedChatTurnDispatchFields(
  settings: TurnDispatchSettings,
  sourceProposedPlan: QueuedComposerChatTurn["sourceProposedPlan"],
) {
  return {
    modelSelection: settings.modelSelection,
    ...(settings.providerOptions ? { providerOptionsForDispatch: settings.providerOptions } : {}),
    enableComputerControl: settings.enableComputerControl,
    computerControlGeneration: settings.computerControlGeneration ?? 0,
    computerControlMode: resolveComputerControlMode(
      settings.computerControlMode,
      settings.enableComputerControl,
    ),
    ...(sourceProposedPlan ? { sourceProposedPlan } : {}),
    ...turnDispatchModeFields(settings),
    envMode: settings.envMode,
  };
}

export function queuedPlanFollowUpDispatchFields(settings: TurnDispatchSettings) {
  return {
    modelSelection: settings.modelSelection,
    ...(settings.providerOptions ? { providerOptionsForDispatch: settings.providerOptions } : {}),
    enableComputerControl: settings.enableComputerControl,
    computerControlGeneration: settings.computerControlGeneration ?? 0,
    computerControlMode: resolveComputerControlMode(
      settings.computerControlMode,
      settings.enableComputerControl,
    ),
    runtimeMode: settings.runtimeMode,
  };
}

export function planImplementationDispatchSettings(
  settings: TurnDispatchSettings,
): TurnDispatchSettings {
  return { ...settings, interactionMode: "default", computerControlGeneration: 0 };
}

export function threadSettingsDispatchFields(settings: TurnDispatchSettings) {
  return {
    modelSelection: settings.modelSelection,
    ...turnDispatchModeFields(settings),
  };
}

export function buildExpiredTerminalContextToastCopy(
  expiredTerminalContextCount: number,
  variant: "omitted" | "empty",
): { title: string; description: string } {
  const count = Math.max(1, Math.floor(expiredTerminalContextCount));
  const noun = count === 1 ? "Expired terminal context" : "Expired terminal contexts";
  if (variant === "empty") {
    return {
      title: `${noun} won't be sent`,
      description: "Remove it or re-add it to include terminal output.",
    };
  }
  return {
    title: `${noun} omitted from message`,
    description: "Re-add it if you want that terminal output included.",
  };
}

export type BlockedComposerSendReason = "send-in-flight" | "session-starting" | "no-project";

// A user send refused by a guard must say why; a silent no-op makes people send again.
export function resolveBlockedComposerSendReason(input: {
  readonly sendInFlight: boolean;
  readonly sessionStarting: boolean;
  readonly hasComposerContent: boolean;
}): BlockedComposerSendReason | null {
  if (!input.hasComposerContent) return null;
  if (input.sendInFlight) return "send-in-flight";
  if (input.sessionStarting) return "session-starting";
  return null;
}

export function buildBlockedComposerSendToastCopy(reason: BlockedComposerSendReason): {
  type: "info" | "warning";
  title: string;
  description: string;
} {
  switch (reason) {
    case "send-in-flight":
      return {
        type: "info",
        title: "Still sending your last message",
        description: "Wait for it to show in the chat before sending again.",
      };
    case "session-starting":
      return {
        type: "info",
        title: "The session is still starting",
        description: "Send again once it is ready. Your message stays in the composer.",
      };
    case "no-project":
      return {
        type: "warning",
        title: "This chat has no project",
        description: "Choose a project for this chat, then send again.",
      };
  }
}

// The server already holds the message, so a later failure must not hand the prompt back or roll back the promoted thread.
export function hasServerReceivedSentMessage(
  thread: Pick<Thread, "messages"> | null | undefined,
  messageId: ChatMessage["id"],
): boolean {
  return thread?.messages.some((message) => message.id === messageId) ?? false;
}

export function shouldRenderTerminalWorkspace(options: {
  presentationMode: "drawer" | "workspace";
  terminalOpen: boolean;
}): boolean {
  // The terminal viewport gates the backend attach until a valid cwd is available.
  return options.terminalOpen && options.presentationMode === "workspace";
}

export function shouldAutoDeleteTerminalThreadOnLastClose(options: {
  isLastTerminal: boolean;
  isServerThread: boolean;
  terminalEntryPoint: ThreadPrimarySurface;
  thread:
    | Pick<Thread, "activities" | "latestTurn" | "messages" | "proposedPlans" | "session" | "title">
    | null
    | undefined;
}): boolean {
  const { thread } = options;
  if (
    !options.isLastTerminal ||
    !options.isServerThread ||
    options.terminalEntryPoint !== "terminal" ||
    !thread
  ) {
    return false;
  }
  return (
    isGenericTerminalThreadTitle(thread.title) &&
    thread.messages.length === 0 &&
    thread.latestTurn === null &&
    thread.session === null &&
    thread.activities.length === 0 &&
    thread.proposedPlans.length === 0
  );
}

export interface ThreadBreadcrumb {
  threadId: ThreadIdType;
  title: string;
}

type ThreadBreadcrumbSource = Pick<
  Thread,
  "id" | "title" | "parentThreadId" | "subagentAgentId" | "subagentNickname" | "subagentRole"
> & {
  activities?: Thread["activities"];
};

export function buildThreadBreadcrumbs(
  threads: ReadonlyArray<ThreadBreadcrumbSource>,
  thread: Pick<Thread, "id" | "parentThreadId"> | null | undefined,
): ThreadBreadcrumb[] {
  if (!thread?.parentThreadId) {
    return [];
  }

  const threadById = new Map(threads.map((entry) => [entry.id, entry] as const));
  const breadcrumbs: ThreadBreadcrumb[] = [];
  const visited = new Set<ThreadIdType>();
  let currentParentId: ThreadIdType | null = thread.parentThreadId ?? null;

  while (currentParentId && !visited.has(currentParentId)) {
    visited.add(currentParentId);
    const parentThread = threadById.get(currentParentId);
    if (!parentThread) {
      break;
    }
    breadcrumbs.unshift({
      threadId: parentThread.id,
      title: parentThread.parentThreadId
        ? resolveSubagentPresentationForThread({ thread: parentThread, threads }).fullLabel
        : parentThread.title,
    });
    currentParentId = parentThread.parentThreadId ?? null;
  }

  return breadcrumbs;
}

function deriveSubagentStatus(thread: Thread | undefined): {
  isActive: boolean;
  label: string | undefined;
} {
  if (!thread) {
    return {
      isActive: false,
      label: undefined,
    };
  }

  if (thread.error || thread.session?.status === "error") {
    return {
      isActive: false,
      label: "Error",
    };
  }
  if (thread.session?.status === "connecting") {
    return {
      isActive: true,
      label: "Connecting",
    };
  }
  if (
    thread.session?.status === "running" ||
    hasLiveTurnTailWork({
      latestTurn: thread.latestTurn,
      messages: thread.messages,
      activities: thread.activities,
      session: thread.session,
    })
  ) {
    return {
      isActive: true,
      label: "Running",
    };
  }
  if (thread.session?.status === "closed") {
    return {
      isActive: false,
      label: "Closed",
    };
  }

  return {
    isActive: false,
    label: thread.session ? "Idle" : undefined,
  };
}

function humanizeSubagentRawStatus(rawStatus: string | undefined): string | undefined {
  return humanizeSubagentStatus(rawStatus);
}

// Terminal statuses beat child-thread session state: a finished subagent parks as Idle/Closed, which must not mask them.
function terminalSubagentStatusLabel(
  rawStatus: string | undefined,
  entryStatus: string | undefined,
): string | undefined {
  for (const candidate of rawStatus !== undefined ? [rawStatus] : [entryStatus]) {
    const statusKind = normalizeSubagentStatusKind(candidate);
    if (statusKind === "completed" || statusKind === "failed" || statusKind === "stopped") {
      return humanizeSubagentStatus(candidate);
    }
  }
  return undefined;
}

function resolveTimelineSubagentThread(input: {
  subagent: NonNullable<WorkLogEntry["subagents"]>[number];
  parentThreadId: ThreadIdType | null;
  threadById: ReadonlyMap<ThreadIdType, Thread>;
  threads: ReadonlyArray<Thread>;
}): Thread | undefined {
  const directThreadId = input.subagent.resolvedThreadId ?? input.subagent.threadId;
  if (directThreadId) {
    const directMatch = input.threadById.get(ThreadId.makeUnsafe(directThreadId));
    if (directMatch) {
      return directMatch;
    }
  }

  if (input.parentThreadId) {
    const providerThreadId = input.subagent.providerThreadId ?? input.subagent.threadId;
    const derivedLocalThreadId = localSubagentThreadId(input.parentThreadId, providerThreadId);
    const derivedLocalMatch = input.threadById.get(derivedLocalThreadId);
    if (derivedLocalMatch) {
      return derivedLocalMatch;
    }

    if (input.subagent.agentId) {
      const matchedByAgent = input.threads.find(
        (thread) =>
          thread.parentThreadId === input.parentThreadId &&
          thread.subagentAgentId === input.subagent.agentId,
      );
      if (matchedByAgent) {
        return matchedByAgent;
      }
    }
  }

  if (input.subagent.agentId) {
    return input.threads.find((thread) => thread.subagentAgentId === input.subagent.agentId);
  }

  return undefined;
}

export function resolveComposerStripWorkLogEntries(input: {
  hasDistinctParentSource: boolean;
  activeWorkLogEntries: WorkLogEntry[];
  deriveParentWorkLogEntries: () => WorkLogEntry[];
}): WorkLogEntry[] {
  return input.hasDistinctParentSource
    ? input.deriveParentWorkLogEntries()
    : input.activeWorkLogEntries;
}

export function enrichSubagentWorkEntries(
  workEntries: ReadonlyArray<WorkLogEntry>,
  threads: ReadonlyArray<Thread>,
  parentThreadId: ThreadIdType | null,
  activities: ReadonlyArray<OrchestrationThreadActivity> = [],
): WorkLogEntry[] {
  if (workEntries.length === 0) {
    return [];
  }

  const threadById = new Map(threads.map((thread) => [thread.id, thread] as const));
  const confirmedTasks = new Map<
    string,
    { toolUseId: string; turnId: OrchestrationThreadActivity["turnId"]; confirmed: boolean }
  >();
  for (const activity of activities) {
    if (!activity.payload || typeof activity.payload !== "object") continue;
    const payload = activity.payload as Record<string, unknown>;
    if (typeof payload.taskId !== "string") continue;
    if (activity.kind === "task.started") {
      if (typeof payload.toolUseId === "string" && activity.turnId !== null) {
        confirmedTasks.set(payload.taskId, {
          toolUseId: payload.toolUseId,
          turnId: activity.turnId,
          confirmed: false,
        });
      } else {
        confirmedTasks.delete(payload.taskId);
      }
      continue;
    }
    const previous = confirmedTasks.get(payload.taskId);
    if (
      activity.kind === "task.completed" ||
      (activity.kind === "task.updated" && payload.status !== "running")
    ) {
      if (previous) previous.confirmed = false;
    } else if (
      activity.kind === "task.updated" &&
      payload.reconcilesStop === true &&
      typeof payload.toolUseId === "string" &&
      activity.turnId !== null
    ) {
      if (
        previous &&
        (previous.toolUseId !== payload.toolUseId || previous.turnId !== activity.turnId)
      )
        continue;
      confirmedTasks.set(payload.taskId, {
        toolUseId: payload.toolUseId,
        turnId: activity.turnId,
        confirmed: true,
      });
    }
  }
  const taskEnds = confirmedTasks.size > 0 ? deriveSubagentTaskEnds(activities) : undefined;

  return workEntries.map((entry) => {
    if ((entry.subagents?.length ?? 0) === 0) {
      return entry;
    }

    const subagents = entry.subagents!.map((subagent) => {
      const matchedThread = resolveTimelineSubagentThread({
        subagent,
        parentThreadId,
        threadById,
        threads,
      });
      const confirmation = confirmedTasks.get(subagent.providerThreadId ?? subagent.threadId);
      const taskEnd = entry.toolCallId ? taskEnds?.get(entry.toolCallId) : undefined;
      // Only native replay of this exact launch can outlive a synthetic child's local shutdown marker.
      const confirmedRunning =
        confirmation?.confirmed === true &&
        confirmation.toolUseId === entry.toolCallId &&
        confirmation.turnId === entry.turnId &&
        normalizeSubagentStatusKind(subagent.rawStatus) === "running" &&
        !(taskEnd && Date.parse(taskEnd.endedAt) >= Date.parse(entry.createdAt)) &&
        (!matchedThread || matchedThread.id.startsWith("subagent:") || !matchedThread.session);
      const status = confirmedRunning
        ? { isActive: true, label: humanizeSubagentStatus("running") ?? undefined }
        : deriveSubagentStatus(matchedThread);
      const fallbackStatusLabel = humanizeSubagentRawStatus(subagent.rawStatus);
      const terminalStatusLabel = status.isActive
        ? undefined
        : terminalSubagentStatusLabel(subagent.rawStatus, entry.subagentAction?.status);
      const matchedPresentation =
        matchedThread !== undefined
          ? resolveSubagentPresentationForThread({ thread: matchedThread, threads })
          : null;
      const nextSubagent = Object.assign({}, subagent);
      if (matchedThread) {
        nextSubagent.resolvedThreadId = matchedThread.id;
      }
      if (matchedPresentation) {
        nextSubagent.title = matchedPresentation.fullLabel;
      }
      if (terminalStatusLabel ?? status.label ?? fallbackStatusLabel) {
        nextSubagent.statusLabel = terminalStatusLabel ?? status.label ?? fallbackStatusLabel;
      }
      if (
        status.isActive ||
        (fallbackStatusLabel === "Running" &&
          status.label !== "Closed" &&
          status.label !== "Error" &&
          !matchedThread?.latestTurn?.completedAt)
      ) {
        nextSubagent.isActive = true;
      }
      return nextSubagent;
    });

    return {
      ...entry,
      subagents,
    };
  });
}

export function resolveComposerHighlightedItemId<Item extends { readonly id: string }>(input: {
  readonly menuOpen: boolean;
  readonly highlightedItemId: string | null;
  readonly items: readonly Item[];
}): string | null {
  if (!input.menuOpen) {
    return null;
  }
  if (
    input.highlightedItemId !== null &&
    input.items.some((item) => item.id === input.highlightedItemId)
  ) {
    return input.highlightedItemId;
  }
  return input.items[0]?.id ?? null;
}
