import {
  type OrchestrationLatestTurn,
  type OrchestrationProposedPlanId,
  type OrchestrationSessionStatus,
  type OrchestrationThreadActivity,
  type ProviderKind,
  type ThreadId,
  type TurnId,
} from "@synara/contracts";
import { VISIBLE_PROVIDER_DESCRIPTORS } from "./betaFeatures";

import {
  canSessionFinishBackgroundTasks,
  foldOutstandingBackgroundTaskIds,
  isBackgroundTaskActivity,
} from "@synara/shared/backgroundTasks";
import { orderedActivities, parseTaskListTasks } from "./workLog";

import type {
  ChatMessage,
  ProposedPlan,
  SessionPhase,
  Thread,
  ThreadSession,
  TurnDiffSummary,
} from "./types";

export {
  derivePendingApprovals,
  derivePendingUserInputs,
  type PendingApproval,
  type PendingUserInput,
} from "./pendingInteractionDerivation";
export {
  deriveSubagentTaskEnds,
  deriveTimelineEntries,
  deriveWorkLogEntries,
  isFileChangeWorkLogEntry,
  isProviderFileEditWorkLogEntry,
  isRoutedSubagentWorkEntry,
  isSubagentStateOnlyWorkEntry,
  omitRoutedSubagentWorkEntries,
  orderedActivities,
  type SubagentTaskEnd,
  type TimelineEntry,
  type WorkLogAutomation,
  type WorkLogEntry,
  type WorkLogLiveActivity,
  type WorkLogLiveActivityState,
  type WorkLogNestedToolCall,
  type WorkLogSubagent,
  type WorkLogSubagentAction,
  type WorkLogSubagentRun,
  type WorkLogSubagentRunMember,
  type WorkLogSynaraCreatedThread,
  type WorkLogSynaraThreadCreation,
} from "./workLog";

export type ProviderPickerKind = ProviderKind;

export const PROVIDER_OPTIONS: Array<{
  value: ProviderPickerKind;
  label: string;
  available: boolean;
}> = VISIBLE_PROVIDER_DESCRIPTORS.map((descriptor) => ({
  value: descriptor.kind,
  label: descriptor.displayName,
  available: descriptor.available,
}));

export interface ActiveTaskListState {
  createdAt: string;
  turnId: TurnId | null;
  explanation?: string | null;
  tasks: Array<{
    task: string;
    status: "pending" | "inProgress" | "completed";
  }>;
}

export interface ActiveBackgroundTasksState {
  activeCount: number;
  taskIds: string[];
}

export interface LatestProposedPlanState {
  id: OrchestrationProposedPlanId;
  createdAt: string;
  updatedAt: string;
  turnId: TurnId | null;
  planMarkdown: string;
  implementedAt: string | null;
  implementationThreadId: ThreadId | null;
}

function formatDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) return "0ms";
  if (durationMs < 1_000) return `${Math.max(1, Math.round(durationMs))}ms`;
  if (durationMs < 9_950) return `${(durationMs / 1_000).toFixed(1)}s`;
  if (durationMs < 59_500) return `${Math.round(durationMs / 1_000)}s`;
  return formatClockDuration(Math.round(durationMs / 1_000) * 1_000);
}

export function formatClockDuration(durationMs: number): string {
  const elapsedSeconds = Math.max(0, Math.floor(durationMs / 1_000));
  if (elapsedSeconds < 60) return `${elapsedSeconds}s`;

  const days = Math.floor(elapsedSeconds / 86_400);
  const hours = Math.floor((elapsedSeconds % 86_400) / 3_600);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;

  const minutes = Math.floor((elapsedSeconds % 3_600) / 60);
  const seconds = elapsedSeconds % 60;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

export function formatClockElapsed(startIso: string, endIso: string | undefined): string | null {
  if (!endIso) return null;
  const startedAt = Date.parse(startIso);
  const endedAt = Date.parse(endIso);
  if (Number.isNaN(startedAt) || Number.isNaN(endedAt) || endedAt < startedAt) {
    return null;
  }
  return formatClockDuration(endedAt - startedAt);
}

export function formatElapsed(startIso: string, endIso: string | undefined): string | null {
  if (!endIso) return null;
  const startedAt = Date.parse(startIso);
  const endedAt = Date.parse(endIso);
  if (Number.isNaN(startedAt) || Number.isNaN(endedAt) || endedAt < startedAt) {
    return null;
  }
  return formatDuration(endedAt - startedAt);
}

type LatestTurnTiming = Pick<
  OrchestrationLatestTurn,
  "turnId" | "state" | "startedAt" | "completedAt"
>;
type SessionActivityState = Pick<ThreadSession, "orchestrationStatus" | "activeTurnId">;
type LatestTurnState = OrchestrationLatestTurn["state"] | null | undefined;

export function isSessionOrLatestTurnRunning(
  orchestrationStatus: OrchestrationSessionStatus | null | undefined,
  latestTurnState: LatestTurnState,
): boolean {
  return orchestrationStatus === "running" || latestTurnState === "running";
}

export function isSessionOrLatestTurnStartingOrRunning(
  orchestrationStatus: OrchestrationSessionStatus | null | undefined,
  latestTurnState: LatestTurnState,
): boolean {
  return (
    orchestrationStatus === "starting" ||
    isSessionOrLatestTurnRunning(orchestrationStatus, latestTurnState)
  );
}

export function isSessionOpenOrLatestTurnRunning(
  orchestrationStatus: OrchestrationSessionStatus | null | undefined,
  latestTurnState: LatestTurnState,
): boolean {
  return (
    (orchestrationStatus != null &&
      orchestrationStatus !== "idle" &&
      orchestrationStatus !== "stopped") ||
    latestTurnState === "running"
  );
}

export function runningSessionActiveTurnId(
  session: SessionActivityState | null | undefined,
): TurnId | null {
  return session?.orchestrationStatus === "running" ? (session.activeTurnId ?? null) : null;
}

export function isLatestTurnSettled(
  latestTurn: LatestTurnTiming | null,
  session: SessionActivityState | null,
): boolean {
  if (!latestTurn?.startedAt) return false;
  if (!latestTurn.completedAt) return false;
  if (latestTurn.state === "interrupted" || latestTurn.state === "error") {
    return true;
  }
  if (!session) return true;
  if (session.orchestrationStatus === "running") return false;
  return true;
}

export function hasLiveLatestTurn(
  latestTurn: LatestTurnTiming | null,
  session: SessionActivityState | null,
): boolean {
  if (!latestTurn?.startedAt) {
    return false;
  }
  return !isLatestTurnSettled(latestTurn, session);
}

/** A closed or errored session cannot receive answers; a thread with no session keeps requests actionable since the flag can arrive first. */
export function canSessionAnswerPendingRequests(
  session: Pick<ThreadSession, "status"> | null | undefined,
): boolean {
  if (!session) {
    return true;
  }
  return session.status !== "closed" && session.status !== "error";
}

/** Only a stop or exit ends the runtime: a failed turn reports error while the runtime and background subagents keep going. */
export function isSessionRuntimeRetired(
  status: OrchestrationSessionStatus | null | undefined,
): boolean {
  return status === "stopped";
}

export function isSessionAliveForSubagents(
  status: OrchestrationSessionStatus | null | undefined,
): boolean {
  return status != null && !isSessionRuntimeRetired(status);
}

/** Structural, not Pick<ThreadSession>, so the orchestration read-model session (wider status union, activeTurnId TurnId | null) also fits. */
type RunningTurnSessionView = {
  status: string;
  activeTurnId?: TurnId | null | undefined;
};

export function isSessionRunningTurn<T extends RunningTurnSessionView>(
  session: T | null | undefined,
): session is T & { activeTurnId: TurnId } {
  return session != null && session.status === "running" && session.activeTurnId != null;
}

export function deriveActiveWorkStartedAt(
  latestTurn: LatestTurnTiming | null,
  session: SessionActivityState | null,
  sendStartedAt: string | null,
): string | null {
  const runningTurnId = runningSessionActiveTurnId(session);
  if (runningTurnId !== null && runningTurnId === latestTurn?.turnId) {
    return latestTurn?.startedAt ?? sendStartedAt;
  }
  if (runningTurnId !== null) {
    return sendStartedAt;
  }
  if (!isLatestTurnSettled(latestTurn, session)) {
    return latestTurn?.startedAt ?? sendStartedAt;
  }
  return sendStartedAt;
}

function toActiveTaskListState(activity: OrchestrationThreadActivity): ActiveTaskListState | null {
  const payload =
    activity.payload && typeof activity.payload === "object"
      ? (activity.payload as Record<string, unknown>)
      : null;
  const tasks = parseTaskListTasks(payload);
  if (!tasks) {
    return null;
  }
  return {
    createdAt: activity.createdAt,
    turnId: activity.turnId,
    ...(payload && "explanation" in payload
      ? { explanation: payload.explanation as string | null }
      : {}),
    tasks,
  };
}

export function deriveActiveTaskListState(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  latestTurnId: TurnId | undefined,
): ActiveTaskListState | null {
  const ordered = orderedActivities(activities);
  const allTaskListActivities = ordered.filter(
    (activity) => activity.kind === "turn.tasks.updated",
  );

  const currentTurnTaskList = latestTurnId
    ? (allTaskListActivities
        .filter((activity) => activity.turnId === latestTurnId)
        .map(toActiveTaskListState)
        .findLast((taskList) => taskList !== null) ?? null)
    : null;
  if (currentTurnTaskList) {
    return currentTurnTaskList.tasks.length > 0 ? currentTurnTaskList : null;
  }

  const latestPriorTaskList =
    allTaskListActivities.map(toActiveTaskListState).findLast((taskList) => taskList !== null) ??
    null;
  if (!latestPriorTaskList) {
    return null;
  }

  if (latestPriorTaskList.tasks.length === 0) {
    return null;
  }

  return latestPriorTaskList.tasks.some((task) => task.status !== "completed")
    ? latestPriorTaskList
    : null;
}

interface FoldedActiveTask {
  taskType?: string | undefined;
  isBackgrounded: boolean;
  toolUseId?: string | undefined;
  subagentType?: string | undefined;
  workflowTaskId?: string | undefined;
  turnId?: TurnId | null | undefined;
}

function taskPayloadString(
  payload: Record<string, unknown> | null,
  key: "taskType" | "toolUseId" | "subagentType" | "workflowTaskId",
): string | undefined {
  const value = payload?.[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function foldActiveTasks(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  latestTurnId: TurnId | undefined,
): Map<string, FoldedActiveTask> {
  const ordered = orderedActivities(activities);
  const activeTasks = new Map<string, FoldedActiveTask>();

  for (const activity of ordered) {
    if (
      latestTurnId &&
      activity.turnId &&
      activity.turnId !== latestTurnId &&
      activity.kind !== "task.completed" &&
      activity.kind !== "task.updated"
    ) {
      continue;
    }

    if (
      activity.kind !== "task.started" &&
      activity.kind !== "task.progress" &&
      activity.kind !== "task.updated" &&
      activity.kind !== "task.completed"
    ) {
      continue;
    }

    const payload =
      activity.payload && typeof activity.payload === "object"
        ? (activity.payload as Record<string, unknown>)
        : null;
    const taskId = payload && typeof payload.taskId === "string" ? payload.taskId : null;
    if (!taskId) {
      continue;
    }

    if (activity.kind === "task.completed") {
      activeTasks.delete(taskId);
      continue;
    }

    // Status patches can end a task (killed/completed/failed) without a
    // task.completed notification following on the same turn.
    if (activity.kind === "task.updated") {
      const status = payload && typeof payload.status === "string" ? payload.status : undefined;
      if (
        status === "completed" ||
        status === "failed" ||
        status === "killed" ||
        status === "paused"
      ) {
        activeTasks.delete(taskId);
        continue;
      }
      const previous = activeTasks.get(taskId);
      const isBackgrounded =
        payload && typeof payload.isBackgrounded === "boolean"
          ? payload.isBackgrounded
          : (previous?.isBackgrounded ?? false);
      const inTurn = !latestTurnId || !activity.turnId || activity.turnId === latestTurnId;
      if (previous !== undefined || (isBackgrounded && inTurn)) {
        activeTasks.set(taskId, {
          ...previous,
          isBackgrounded,
          toolUseId: previous?.toolUseId ?? taskPayloadString(payload, "toolUseId"),
          workflowTaskId: previous?.workflowTaskId ?? taskPayloadString(payload, "workflowTaskId"),
          turnId: previous?.turnId ?? activity.turnId ?? null,
        });
      }
      continue;
    }

    const previous = activeTasks.get(taskId);
    activeTasks.set(taskId, {
      ...previous,
      taskType: taskPayloadString(payload, "taskType") ?? previous?.taskType,
      isBackgrounded: previous?.isBackgrounded ?? false,
      toolUseId: previous?.toolUseId ?? taskPayloadString(payload, "toolUseId"),
      subagentType: previous?.subagentType ?? taskPayloadString(payload, "subagentType"),
      workflowTaskId: previous?.workflowTaskId ?? taskPayloadString(payload, "workflowTaskId"),
      turnId: previous?.turnId ?? activity.turnId ?? null,
    });
  }

  return activeTasks;
}

export function deriveActiveBackgroundTasksState(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  latestTurnId: TurnId | undefined,
): ActiveBackgroundTasksState | null {
  const activeTaskIds = [...foldActiveTasks(activities, latestTurnId).entries()]
    .filter(([, task]) => task.taskType !== "plan")
    .map(([taskId]) => taskId);
  return activeTaskIds.length > 0
    ? { activeCount: activeTaskIds.length, taskIds: activeTaskIds }
    : null;
}

/** Stale isBackgrounded rows from older turns or a dead session must not pin the thread, so return null without a latest turn or live session. */
export function derivePendingBackgroundWork(input: {
  activities: ReadonlyArray<OrchestrationThreadActivity>;
  latestTurn: Pick<OrchestrationLatestTurn, "turnId"> | null | undefined;
  session: Pick<ThreadSession, "orchestrationStatus"> | null | undefined;
}): { count: number; taskIds: string[] } | null {
  const latestTurnId = input.latestTurn?.turnId;
  if (!latestTurnId) {
    return null;
  }
  const sessionStatus = input.session?.orchestrationStatus;
  if (sessionStatus === undefined || sessionStatus === "stopped" || sessionStatus === "error") {
    return null;
  }
  const taskIds = [...foldActiveTasks(input.activities, latestTurnId).entries()]
    .filter(([, task]) => task.isBackgrounded)
    .map(([taskId]) => taskId);
  return taskIds.length > 0 ? { count: taskIds.length, taskIds } : null;
}

export const isBackgroundWorkActivity = isBackgroundTaskActivity;

export function deriveOutstandingBackgroundTaskIds(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): string[] {
  return foldOutstandingBackgroundTaskIds(orderedActivities(activities));
}

export function countOutstandingBackgroundWork(input: {
  activities: ReadonlyArray<OrchestrationThreadActivity>;
  session: Pick<ThreadSession, "orchestrationStatus"> | null | undefined;
}): number {
  if (!canSessionFinishBackgroundTasks(input.session?.orchestrationStatus)) {
    return 0;
  }
  return deriveOutstandingBackgroundTaskIds(input.activities).length;
}

export interface RunningSubagentTask {
  taskId: string;
  toolUseId: string | null;
  resumed: boolean;
}

export interface RunningSubagentTasks {
  running: ReadonlyArray<RunningSubagentTask>;
  trackedKeys: ReadonlySet<string>;
}

export const NO_RUNNING_SUBAGENT_TASKS: RunningSubagentTasks = Object.freeze({
  running: Object.freeze([]),
  trackedKeys: new Set<string>(),
});

function isAgentTask(task: {
  taskType?: string | undefined;
  toolUseId?: string | undefined;
  subagentType?: string | undefined;
  workflowTaskId?: string | undefined;
}): boolean {
  if (task.workflowTaskId) return false;
  if (task.taskType === "subagent") return true;
  return (
    task.toolUseId !== undefined &&
    (task.taskType === "local_agent" || task.subagentType !== undefined)
  );
}

/** A task with no spawning call counts only in the live turn: those adapters drop it next turn without reporting an end. */
export function deriveRunningSubagentTasks(input: {
  activities: ReadonlyArray<OrchestrationThreadActivity>;
  liveTurnId: TurnId | null;
  sessionStatus: OrchestrationSessionStatus | null | undefined;
}): RunningSubagentTasks {
  if (!isSessionAliveForSubagents(input.sessionStatus)) {
    return NO_RUNNING_SUBAGENT_TASKS;
  }
  const trackedKeys = new Set<string>();
  const keyByTaskId = new Map<string, string>();
  const endedKeys = new Set<string>();
  const resumedKeys = new Set<string>();
  for (const activity of orderedActivities(input.activities)) {
    const payload =
      activity.payload && typeof activity.payload === "object"
        ? (activity.payload as Record<string, unknown>)
        : null;
    const taskId = typeof payload?.taskId === "string" ? payload.taskId : null;
    if (!taskId) continue;
    if (activity.kind === "task.started") {
      const task = {
        taskType: taskPayloadString(payload, "taskType"),
        toolUseId: taskPayloadString(payload, "toolUseId"),
        subagentType: taskPayloadString(payload, "subagentType"),
        workflowTaskId: taskPayloadString(payload, "workflowTaskId"),
      };
      if (!isAgentTask(task)) continue;
      const key = task.toolUseId ?? taskId;
      trackedKeys.add(key);
      keyByTaskId.set(taskId, key);
      if (endedKeys.has(key)) resumedKeys.add(key);
      continue;
    }
    const status = typeof payload?.status === "string" ? payload.status : undefined;
    const ended =
      activity.kind === "task.completed" ||
      (activity.kind === "task.updated" &&
        (status === "completed" || status === "failed" || status === "killed"));
    const key = keyByTaskId.get(taskId);
    if (ended && key !== undefined) {
      endedKeys.add(key);
      resumedKeys.delete(key);
    }
  }
  if (trackedKeys.size === 0) {
    return NO_RUNNING_SUBAGENT_TASKS;
  }
  const running = new Map<string, RunningSubagentTask>();
  for (const [taskId, task] of foldActiveTasks(input.activities, undefined)) {
    if (!isAgentTask(task)) continue;
    const counts =
      task.toolUseId !== undefined ||
      task.isBackgrounded ||
      (input.liveTurnId !== null && task.turnId === input.liveTurnId);
    if (!counts) continue;
    const key = task.toolUseId ?? taskId;
    if (!running.has(key)) {
      running.set(key, {
        taskId,
        toolUseId: task.toolUseId ?? null,
        resumed: resumedKeys.has(key),
      });
    }
  }
  return { running: [...running.values()], trackedKeys };
}

export function hasLiveTurnTailWork(input: {
  latestTurn: Pick<OrchestrationLatestTurn, "turnId" | "completedAt"> | null;
  messages: ReadonlyArray<Pick<ChatMessage, "role" | "streaming" | "turnId">>;
  activities: ReadonlyArray<OrchestrationThreadActivity>;
  session?: Pick<ThreadSession, "orchestrationStatus"> | null;
}): boolean {
  const latestTurnId = input.latestTurn?.turnId;
  if (!latestTurnId) {
    return false;
  }

  const hasStreamingAssistantText = input.messages.some(
    (message) =>
      message.role === "assistant" && message.turnId === latestTurnId && message.streaming,
  );
  if (hasStreamingAssistantText) {
    return input.latestTurn?.completedAt == null;
  }

  // Some providers can leave task lifecycle bookkeeping behind after the turn
  // has already closed. Once the session is no longer running, those stale
  // task rows should not keep the whole chat in a live state.
  if (input.session?.orchestrationStatus !== "running") {
    return false;
  }

  if (deriveActiveBackgroundTasksState(input.activities, latestTurnId) !== null) {
    return true;
  }

  return false;
}

export interface LatestTurnLiveness {
  /** A completed turn whose background work still runs is not settled. */
  settled: boolean;
  live: boolean;
  activeTurnId: TurnId | null;
  workStartedAt: string | null;
}

export function deriveLatestTurnLiveness(
  input: Pick<Thread, "latestTurn" | "session" | "activities"> & {
    messages: ReadonlyArray<Pick<ChatMessage, "role" | "streaming" | "turnId">>;
  },
): LatestTurnLiveness {
  const { latestTurn, session } = input;
  const hasLiveTail = hasLiveTurnTailWork(input);
  const settled = isLatestTurnSettled(latestTurn, session) && !hasLiveTail;
  const running = derivePhase(session) === "running";
  return {
    settled,
    // isLatestTurnSettled treats a missing turn as unsettled, so only a started turn is live.
    live: Boolean(latestTurn?.startedAt) && !settled,
    // Claude clears the session's turn on every terminal event, so the latest turn stands in for it.
    activeTurnId: settled ? null : (session?.activeTurnId ?? latestTurn?.turnId ?? null),
    workStartedAt: hasLiveTail
      ? (latestTurn?.startedAt ?? null)
      : running
        ? deriveActiveWorkStartedAt(latestTurn, session, null)
        : null,
  };
}

export function findLatestProposedPlan(
  proposedPlans: ReadonlyArray<ProposedPlan>,
  latestTurnId: TurnId | string | null | undefined,
): LatestProposedPlanState | null {
  if (latestTurnId) {
    const matchingTurnPlan = [...proposedPlans]
      .filter((proposedPlan) => proposedPlan.turnId === latestTurnId)
      .toSorted(
        (left, right) =>
          left.updatedAt.localeCompare(right.updatedAt) || left.id.localeCompare(right.id),
      )
      .at(-1);
    if (matchingTurnPlan) {
      return toLatestProposedPlanState(matchingTurnPlan);
    }
  }

  const latestPlan = [...proposedPlans]
    .toSorted(
      (left, right) =>
        left.updatedAt.localeCompare(right.updatedAt) || left.id.localeCompare(right.id),
    )
    .at(-1);
  if (!latestPlan) {
    return null;
  }

  return toLatestProposedPlanState(latestPlan);
}

export function findSidebarProposedPlan(input: {
  threads: ReadonlyArray<Pick<Thread, "id" | "proposedPlans">>;
  latestTurn: Pick<OrchestrationLatestTurn, "turnId" | "sourceProposedPlan"> | null;
  latestTurnSettled: boolean;
  threadId: ThreadId | string | null | undefined;
}): LatestProposedPlanState | null {
  const activeThreadPlans =
    input.threads.find((thread) => thread.id === input.threadId)?.proposedPlans ?? [];

  if (!input.latestTurnSettled) {
    const sourceProposedPlan = input.latestTurn?.sourceProposedPlan;
    if (sourceProposedPlan) {
      const sourcePlan = input.threads
        .find((thread) => thread.id === sourceProposedPlan.threadId)
        ?.proposedPlans.find((plan) => plan.id === sourceProposedPlan.planId);
      if (sourcePlan) {
        return toLatestProposedPlanState(sourcePlan);
      }
    }
  }

  return findLatestProposedPlan(
    activeThreadPlans.filter((plan) => plan.implementedAt === null),
    input.latestTurn?.turnId ?? null,
  );
}

export function hasActionableProposedPlan(
  proposedPlan: LatestProposedPlanState | Pick<ProposedPlan, "implementedAt"> | null,
): boolean {
  return proposedPlan !== null && proposedPlan.implementedAt === null;
}

export function buildSourceProposedPlanReference(input: {
  threadId: ThreadId;
  proposedPlan: Pick<ProposedPlan, "id"> | null | undefined;
}): OrchestrationLatestTurn["sourceProposedPlan"] | undefined {
  if (!input.proposedPlan) {
    return undefined;
  }
  return {
    threadId: input.threadId,
    planId: input.proposedPlan.id,
  };
}

function toLatestProposedPlanState(proposedPlan: ProposedPlan): LatestProposedPlanState {
  return {
    id: proposedPlan.id,
    createdAt: proposedPlan.createdAt,
    updatedAt: proposedPlan.updatedAt,
    turnId: proposedPlan.turnId,
    planMarkdown: proposedPlan.planMarkdown,
    implementedAt: proposedPlan.implementedAt,
    implementationThreadId: proposedPlan.implementationThreadId,
  };
}

export function inferCheckpointTurnCountByTurnId(
  summaries: TurnDiffSummary[],
): Record<TurnId, number> {
  const sorted = [...summaries].toSorted((a, b) => a.completedAt.localeCompare(b.completedAt));
  const result: Record<TurnId, number> = {};
  for (let index = 0; index < sorted.length; index += 1) {
    const summary = sorted[index];
    if (!summary) continue;
    result[summary.turnId] = index + 1;
  }
  return result;
}

export function derivePhase(session: ThreadSession | null): SessionPhase {
  if (!session || session.status === "closed") return "disconnected";
  if (session.status === "connecting") return "connecting";
  if (session.status === "running") return "running";
  return "ready";
}
