import { isSilentCoordinatorCheckinReply } from "@synara/shared/coordinatorCheckin";
import {
  defaultTerminalTitleForCliKind,
  type TerminalCliKind,
  type TerminalVisualState,
} from "@synara/shared/terminalThreads";
import {
  markdownFirstLine,
  markdownToPlainText,
  truncatePlainText,
  truncatePlainTextAtWord,
} from "@synara/shared/markdownPlainText";
import { pendingRequestInstanceKey } from "@synara/shared/threadSummary";
import { t } from "~/i18n";
import type { Thread, ThreadSession } from "../types";
import {
  derivePendingApprovals,
  countOutstandingBackgroundWork,
  derivePendingBackgroundWork,
  derivePendingUserInputs,
  hasLiveLatestTurn,
} from "../session-logic";

export interface CompletedThreadCandidate {
  threadId: Thread["id"];
  projectId: Thread["projectId"];
  title: string;
  turnId: NonNullable<Thread["latestTurn"]>["turnId"];
  completedAt: string;
  assistantSummary: string | null;
  assistantFirstLine: string | null;
}

export interface ThreadAttentionCandidate {
  kind: "approval" | "user-input";
  threadId: Thread["id"];
  projectId: Thread["projectId"];
  title: string;
  requestId: string;
  createdAt: string;
  requestKind?: "command" | "file-read" | "file-change" | "permissions" | "tool";
  summary?: string;
}

export interface SnoozeReminderCandidate {
  threadId: Thread["id"];
  title: string;
  reminderAt: string;
}

/** Reminders include the initial snapshot so an overdue wakeup survives a closed app; receipts decide if it was shown. */
export function collectSnoozeReminderCandidates(
  threads: readonly Pick<
    Thread,
    "id" | "title" | "archivedAt" | "snoozedUntil" | "snoozeReminderAt"
  >[],
): SnoozeReminderCandidate[] {
  return threads.flatMap((thread) =>
    thread.archivedAt == null &&
    thread.snoozedUntil == null &&
    thread.snoozeReminderAt &&
    Number.isFinite(Date.parse(thread.snoozeReminderAt))
      ? [{ threadId: thread.id, title: thread.title, reminderAt: thread.snoozeReminderAt }]
      : [],
  );
}

interface TerminalNotificationThreadState {
  runningTerminalIds: string[];
  terminalAttentionStatesById: Record<string, "attention" | "review">;
  terminalCliKindsById: Record<string, TerminalCliKind>;
  terminalIds: string[];
  terminalLabelsById: Record<string, string>;
  terminalTitleOverridesById: Record<string, string>;
}

export interface CompletedTerminalCandidate {
  cliKind: TerminalCliKind | null;
  terminalId: string;
  threadId: Thread["id"];
  title: string;
}

export interface TerminalAttentionCandidate {
  cliKind: TerminalCliKind | null;
  terminalId: string;
  threadId: Thread["id"];
  title: string;
}

type ThreadSessionStatus = ThreadSession["status"];

export function shouldShowThreadNotificationToast(input: {
  threadId: Thread["id"];
  visibleThreadIds: ReadonlySet<Thread["id"]>;
}): boolean {
  return !input.visibleThreadIds.has(input.threadId);
}

export function shouldAttemptSystemTaskNotification(input: {
  enabled: boolean;
  isWindowForeground: boolean;
}): boolean {
  return input.enabled && !input.isWindowForeground;
}

function isRunningStatus(status: ThreadSessionStatus | null | undefined): boolean {
  return status === "running" || status === "connecting";
}

const NOTIFICATION_SUMMARY_MAX_LENGTH = 120;

export function summarizeAssistantText(text: string): string | null {
  const plainText = markdownToPlainText(text);
  return plainText.length === 0
    ? null
    : truncatePlainText(plainText, NOTIFICATION_SUMMARY_MAX_LENGTH);
}

function latestAssistantMessageText(thread: Thread): string | null {
  const latestTurnId = thread.latestTurn?.turnId ?? null;
  const finalAssistantMessageId = thread.latestTurn?.assistantMessageId ?? null;

  if (finalAssistantMessageId) {
    const finalMessage = thread.messages.find((message) => message.id === finalAssistantMessageId);
    if (finalMessage && markdownToPlainText(finalMessage.text).length > 0) {
      return finalMessage.text;
    }
  }

  for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
    const message = thread.messages[index];
    if (!message || message.role !== "assistant") {
      continue;
    }
    if (latestTurnId && message.turnId !== latestTurnId) {
      continue;
    }
    if (markdownToPlainText(message.text).length > 0) {
      return message.text;
    }
  }
  return null;
}

export function summarizeAssistantFirstLine(text: string): string | null {
  const line = markdownFirstLine(text);
  return line.length === 0 ? null : truncatePlainTextAtWord(line, NOTIFICATION_SUMMARY_MAX_LENGTH);
}

export type TurnReply =
  | {
      readonly kind: "arrived";
      readonly assistantFirstLine: string | null;
      readonly assistantSummary: string | null;
    }
  | { readonly kind: "pending" }
  | { readonly kind: "superseded" };

export function readTurnReply(
  thread: Thread | undefined,
  turnId: CompletedThreadCandidate["turnId"],
): TurnReply {
  if (thread?.latestTurn?.turnId !== turnId) return { kind: "superseded" };
  const text = latestAssistantMessageText(thread);
  if (text === null) return { kind: "pending" };
  return {
    kind: "arrived",
    assistantFirstLine: summarizeAssistantFirstLine(text),
    assistantSummary: summarizeAssistantText(text),
  };
}

function hadUnsettledTurn(thread: Thread | undefined): boolean {
  if (!thread) {
    return false;
  }
  if (hasLiveLatestTurn(thread.latestTurn, thread.session)) {
    return true;
  }
  return !thread.latestTurn?.completedAt && isRunningStatus(thread.session?.status);
}

// The server's count wins: local activity can be frozen for a thread whose detail is not live here.
function outstandingBackgroundWork(thread: Thread): number {
  return (
    thread.pendingBackgroundTaskCount ??
    countOutstandingBackgroundWork({ activities: thread.activities, session: thread.session })
  );
}

function isCompletionNotificationSettled(thread: Thread | undefined): boolean {
  if (!thread?.latestTurn?.startedAt || !thread.latestTurn.completedAt) {
    return false;
  }
  if (!thread.session) {
    return true;
  }
  return thread.session.orchestrationStatus !== "running";
}

export function collectCompletedThreadCandidates(
  previousThreads: readonly Thread[],
  nextThreads: readonly Thread[],
  options: {
    readonly waitForSubagents?: boolean;
  } = {},
): CompletedThreadCandidate[] {
  const previousById = new Map(previousThreads.map((thread) => [thread.id, thread] as const));
  const candidates: CompletedThreadCandidate[] = [];

  for (const thread of nextThreads) {
    if (thread.snoozedUntil != null) continue;
    if (options.waitForSubagents && thread.parentThreadId) {
      continue;
    }
    const previousThread = previousById.get(thread.id);
    if (!previousThread) {
      continue;
    }
    // A shell count update can settle background work while the thread detail stays frozen.
    if (
      previousThread.latestTurn === thread.latestTurn &&
      previousThread.session === thread.session &&
      previousThread.activities === thread.activities &&
      previousThread.pendingBackgroundTaskCount === thread.pendingBackgroundTaskCount
    ) {
      continue;
    }

    const latestTurn = thread.latestTurn;
    const completedAt = latestTurn?.completedAt;
    if (!latestTurn || !completedAt) {
      continue;
    }
    if (latestTurn.state !== "completed") {
      continue;
    }
    if (!isCompletionNotificationSettled(thread)) {
      continue;
    }
    // The server's thread-wide count wins: local activity can be frozen, and a server 0 means nothing is outstanding.
    if (
      thread.pendingBackgroundTaskCount !== 0 &&
      (derivePendingBackgroundWork({
        activities: thread.activities,
        latestTurn: thread.latestTurn,
        session: thread.session,
      })?.count ?? 0) > 0
    ) {
      continue;
    }
    if (options.waitForSubagents && outstandingBackgroundWork(thread) > 0) {
      continue;
    }
    if (!previousThread.session && !previousThread.latestTurn?.completedAt) {
      continue;
    }
    if (!hadUnsettledTurn(previousThread) && !previousThread.latestTurn?.completedAt) {
      continue;
    }
    if (
      previousThread.latestTurn?.turnId === thread.latestTurn?.turnId &&
      isCompletionNotificationSettled(previousThread) &&
      // A held completion can be released by the final task or session settling without another parent turn.
      !(options.waitForSubagents && outstandingBackgroundWork(previousThread) > 0)
    ) {
      continue;
    }

    const assistantText = latestAssistantMessageText(thread);
    const assistantSummary = assistantText === null ? null : summarizeAssistantText(assistantText);
    // A coordinator's SILENT background check-in never renders in its chat, so it must not notify.
    if (assistantSummary !== null && isSilentCoordinatorCheckinReply(assistantSummary)) {
      continue;
    }
    candidates.push({
      threadId: thread.id,
      projectId: thread.projectId,
      title: thread.title,
      turnId: latestTurn.turnId,
      completedAt,
      assistantSummary,
      assistantFirstLine:
        assistantText === null ? null : summarizeAssistantFirstLine(assistantText),
    });
  }

  return candidates;
}

// completedAt is excluded: later events rewrite it with slightly different timestamps, and a turn completes once.
export function completedThreadNotificationKey(candidate: CompletedThreadCandidate): string {
  return `${candidate.threadId}:${candidate.turnId}`;
}
function resolveTerminalNotificationState(
  threadState: TerminalNotificationThreadState | undefined,
  terminalId: string,
): TerminalVisualState {
  if (!threadState) {
    return "idle";
  }
  if (threadState.terminalAttentionStatesById?.[terminalId] === "attention") {
    return "attention";
  }
  if ((threadState.runningTerminalIds ?? []).includes(terminalId)) {
    return "running";
  }
  if (threadState.terminalAttentionStatesById?.[terminalId] === "review") {
    return "review";
  }
  return "idle";
}

function resolveTerminalNotificationTitle(
  threadState: TerminalNotificationThreadState | undefined,
  terminalId: string,
): { cliKind: TerminalCliKind | null; title: string } {
  const cliKind = threadState?.terminalCliKindsById?.[terminalId] ?? null;
  const title =
    threadState?.terminalTitleOverridesById?.[terminalId]?.trim() ||
    threadState?.terminalLabelsById?.[terminalId]?.trim() ||
    (cliKind ? defaultTerminalTitleForCliKind(cliKind) : "Terminal");
  return { cliKind, title };
}

export function collectCompletedTerminalCandidates(
  previousByThreadId: Record<string, TerminalNotificationThreadState>,
  nextByThreadId: Record<string, TerminalNotificationThreadState>,
): CompletedTerminalCandidate[] {
  const threadIds = new Set([...Object.keys(previousByThreadId), ...Object.keys(nextByThreadId)]);
  const candidates: CompletedTerminalCandidate[] = [];

  for (const threadId of threadIds) {
    const previousThreadState = previousByThreadId[threadId];
    const nextThreadState = nextByThreadId[threadId];
    const terminalIds = new Set([
      ...(previousThreadState?.terminalIds ?? []),
      ...(nextThreadState?.terminalIds ?? []),
    ]);

    for (const terminalId of terminalIds) {
      const previousState = resolveTerminalNotificationState(previousThreadState, terminalId);
      const nextState = resolveTerminalNotificationState(nextThreadState, terminalId);
      if (nextState !== "review" || previousState === "review") {
        continue;
      }
      const { cliKind, title } = resolveTerminalNotificationTitle(nextThreadState, terminalId);
      candidates.push({
        threadId: threadId as Thread["id"],
        terminalId,
        cliKind,
        title,
      });
    }
  }

  return candidates;
}

function approvalSummary(
  requestKind: "command" | "file-read" | "file-change" | "permissions" | "tool",
): string {
  switch (requestKind) {
    case "command":
      return t("common:commandApprovalRequested");
    case "file-read":
      return t("common:fileReadApprovalRequested");
    case "file-change":
      return t("common:fileChangeApprovalRequested");
    case "permissions":
      return t("common:permissionApprovalRequested");
    case "tool":
      return t("common:toolApprovalRequested");
  }
}

function requestedActivityInstanceKeys(
  activities: Thread["activities"],
  kind: "approval.requested" | "user-input.requested",
): Set<string> {
  return new Set(
    activities.flatMap((activity) => {
      if (activity.kind !== kind || !activity.payload) return [];
      const payload = activity.payload as Record<string, unknown>;
      return typeof payload.requestId === "string"
        ? [
            pendingRequestInstanceKey(
              payload.requestId,
              typeof payload.lifecycleGeneration === "string"
                ? payload.lifecycleGeneration
                : undefined,
            ),
          ]
        : [];
    }),
  );
}

export function collectThreadAttentionCandidates(
  previousThreads: readonly Thread[],
  nextThreads: readonly Thread[],
): ThreadAttentionCandidate[] {
  const previousById = new Map(previousThreads.map((thread) => [thread.id, thread] as const));
  const candidates: ThreadAttentionCandidate[] = [];

  for (const thread of nextThreads) {
    if (thread.snoozedUntil != null) continue;
    const previousThread = previousById.get(thread.id);
    if (!previousThread) {
      continue;
    }
    // When these inputs are unchanged (ordinary text streaming) nothing can be emitted, so skip replaying activities per token.
    if (
      previousThread.activities === thread.activities &&
      previousThread.pendingInteractions === thread.pendingInteractions &&
      previousThread.hasPendingApprovals === thread.hasPendingApprovals &&
      previousThread.hasPendingUserInput === thread.hasPendingUserInput &&
      previousThread.latestTurn?.turnId === thread.latestTurn?.turnId
    ) {
      continue;
    }

    const previousApprovalIds = new Set(
      derivePendingApprovals(previousThread.activities, previousThread.pendingInteractions, {
        authoritativeHasPending: previousThread.hasPendingApprovals,
        latestTurnId: previousThread.latestTurn?.turnId,
      }).map((approval) => approval.requestId),
    );
    const previousUserInputIds = new Set(
      derivePendingUserInputs(previousThread.activities, previousThread.pendingInteractions, {
        authoritativeHasPending: previousThread.hasPendingUserInput,
        latestTurnId: previousThread.latestTurn?.turnId,
      }).map((request) => request.requestId),
    );
    const previousApprovalActivityKeys = requestedActivityInstanceKeys(
      previousThread.activities,
      "approval.requested",
    );
    const previousUserInputActivityKeys = requestedActivityInstanceKeys(
      previousThread.activities,
      "user-input.requested",
    );

    for (const approval of derivePendingApprovals(thread.activities, thread.pendingInteractions, {
      authoritativeHasPending: thread.hasPendingApprovals,
      latestTurnId: thread.latestTurn?.turnId,
    })) {
      if (
        previousApprovalIds.has(approval.requestId) ||
        (thread.pendingInteractions === undefined &&
          previousApprovalActivityKeys.has(
            pendingRequestInstanceKey(approval.requestId, approval.lifecycleGeneration),
          ))
      ) {
        continue;
      }
      candidates.push({
        kind: "approval",
        threadId: thread.id,
        projectId: thread.projectId,
        title: thread.title,
        requestId: approval.requestId,
        createdAt: approval.createdAt,
        requestKind: approval.requestKind,
      });
    }

    for (const request of derivePendingUserInputs(thread.activities, thread.pendingInteractions, {
      authoritativeHasPending: thread.hasPendingUserInput,
      latestTurnId: thread.latestTurn?.turnId,
    })) {
      if (
        previousUserInputIds.has(request.requestId) ||
        (thread.pendingInteractions === undefined &&
          previousUserInputActivityKeys.has(
            pendingRequestInstanceKey(request.requestId, request.lifecycleGeneration),
          ))
      ) {
        continue;
      }
      candidates.push({
        kind: "user-input",
        threadId: thread.id,
        projectId: thread.projectId,
        title: thread.title,
        requestId: request.requestId,
        createdAt: request.createdAt,
      });
    }
  }

  return candidates.toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
}

export function collectTerminalAttentionCandidates(
  previousByThreadId: Record<string, TerminalNotificationThreadState>,
  nextByThreadId: Record<string, TerminalNotificationThreadState>,
): TerminalAttentionCandidate[] {
  const threadIds = new Set([...Object.keys(previousByThreadId), ...Object.keys(nextByThreadId)]);
  const candidates: TerminalAttentionCandidate[] = [];

  for (const threadId of threadIds) {
    const previousThreadState = previousByThreadId[threadId];
    const nextThreadState = nextByThreadId[threadId];
    const terminalIds = new Set([
      ...(previousThreadState?.terminalIds ?? []),
      ...(nextThreadState?.terminalIds ?? []),
    ]);

    for (const terminalId of terminalIds) {
      const previousState = resolveTerminalNotificationState(previousThreadState, terminalId);
      const nextState = resolveTerminalNotificationState(nextThreadState, terminalId);
      if (nextState !== "attention" || previousState === "attention") {
        continue;
      }
      const { cliKind, title } = resolveTerminalNotificationTitle(nextThreadState, terminalId);
      candidates.push({
        threadId: threadId as Thread["id"],
        terminalId,
        cliKind,
        title,
      });
    }
  }

  return candidates;
}

export function buildTaskCompletionCopy(candidate: CompletedThreadCandidate): {
  title: string;
  body: string;
} {
  const normalizedTitle = candidate.title.trim();
  const threadLabel =
    normalizedTitle.length > 0 ? normalizedTitle : t("workspace:searchPalette_untitledThread");

  return {
    title: threadLabel,
    body: candidate.assistantSummary || t("common:finishedWorking"),
  };
}

export function buildMateCompletionCopy(
  mate: { readonly name: string },
  candidate: Pick<CompletedThreadCandidate, "assistantFirstLine" | "assistantSummary">,
): { title: string; body: string } {
  return {
    title: mate.name,
    body: candidate.assistantFirstLine ?? candidate.assistantSummary ?? t("common:finishedWorking"),
  };
}

export function buildThreadAttentionCopy(candidate: ThreadAttentionCandidate): {
  title: string;
  body: string;
} {
  const normalizedTitle = candidate.title.trim();
  const threadLabel =
    normalizedTitle.length > 0 ? normalizedTitle : t("workspace:searchPalette_untitledThread");
  const summary =
    candidate.summary ??
    (candidate.kind === "approval"
      ? approvalSummary(candidate.requestKind ?? "command")
      : t("common:userInputRequested"));

  return {
    title: t("common:inputNeeded"),
    body: `${threadLabel}: ${summary}`,
  };
}

export function buildTerminalCompletionCopy(candidate: CompletedTerminalCandidate): {
  title: string;
  body: string;
} {
  const terminalLabel = candidate.title.trim() || t("workspace:viewportPane_terminal");
  return {
    title: t("workspace:terminal_taskCompleted"),
    body: t("common:finishedWorking2", { terminal: terminalLabel }),
  };
}

export function buildTerminalAttentionCopy(candidate: TerminalAttentionCandidate): {
  title: string;
  body: string;
} {
  const terminalLabel = candidate.title.trim() || t("workspace:viewportPane_terminal");
  return {
    title: t("workspace:terminalInputNeeded"),
    body: t("common:needsYourAttention", { terminal: terminalLabel }),
  };
}

export const collectInputNeededThreadCandidates = collectThreadAttentionCandidates;

export const buildInputNeededCopy = buildThreadAttentionCopy;

// Hydration can replay old thread details after refresh; only timestamps after the runtime mounted are live events.
export function isNotificationRuntimeFreshTimestamp(
  candidateTimestamp: string,
  runtimeStartedAtMs: number,
): boolean {
  const candidateMs = Date.parse(candidateTimestamp);
  if (!Number.isFinite(candidateMs) || !Number.isFinite(runtimeStartedAtMs)) {
    return true;
  }
  return candidateMs > runtimeStartedAtMs;
}
