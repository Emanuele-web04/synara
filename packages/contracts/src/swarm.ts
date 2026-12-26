import { Schema } from "effect";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas";
import { ModelSelection, ProviderKind } from "./orchestration";
import { ProviderInstanceId } from "./providerInstance";

export const SWARM_MAX_TASKS = 100;
export const SWARM_MAX_CONCURRENT_WORKERS = 8;
export const SWARM_DEFAULT_CONCURRENT_WORKERS = 4;
export const SWARM_DEFAULT_USAGE_STOP_PERCENT = 80;
export const SWARM_MAX_PROBE_TASKS = 10;
export const SWARM_PROPOSED_ACTIVITY_KIND = "synara.swarm.proposed";

export const SwarmId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export type SwarmId = typeof SwarmId.Type;

export const SwarmStatus = Schema.Literals([
  "proposed",
  "running",
  "paused",
  "completed",
  "stopped",
  "dismissed",
]);
export type SwarmStatus = typeof SwarmStatus.Type;

export const SwarmTaskState = Schema.Literals([
  "queued",
  "starting",
  "working",
  "waiting",
  "verifying",
  "completed",
  "failed",
  "cancelled",
]);
export type SwarmTaskState = typeof SwarmTaskState.Type;

export const SwarmVerdict = Schema.Literals(["passed", "failed", "inconclusive"]);
export type SwarmVerdict = typeof SwarmVerdict.Type;

export const SwarmTask = Schema.Struct({
  id: TrimmedNonEmptyString,
  key: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(240)),
  /** The job this task shares with others, such as "Translate the pages". */
  team: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(80))),
  state: SwarmTaskState,
  probe: Schema.Boolean,
  target: ModelSelection,
  workerThreadId: Schema.NullOr(ThreadId),
  verifierThreadId: Schema.NullOr(ThreadId),
  verdict: Schema.NullOr(SwarmVerdict),
  resultSummary: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4_000))),
  revision: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SwarmTask = typeof SwarmTask.Type;

export const SwarmLimits = Schema.Struct({
  maxConcurrentWorkers: PositiveInt.check(Schema.isLessThanOrEqualTo(SWARM_MAX_CONCURRENT_WORKERS)),
  usageStopPercent: PositiveInt.check(Schema.isLessThanOrEqualTo(100)),
});
export type SwarmLimits = typeof SwarmLimits.Type;

export const SwarmUsageHold = Schema.Struct({
  provider: ProviderKind,
  instanceId: ProviderInstanceId,
  /** Null when the account's usage could not be read. */
  usedPercent: Schema.NullOr(Schema.Finite),
  resetsAt: Schema.NullOr(IsoDateTime),
});
export type SwarmUsageHold = typeof SwarmUsageHold.Type;

export const Swarm = Schema.Struct({
  id: SwarmId,
  threadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(240)),
  status: SwarmStatus,
  limits: SwarmLimits,
  verifierTargets: Schema.Array(ModelSelection),
  unmeteredProviders: Schema.Array(ProviderKind),
  usageHolds: Schema.Array(SwarmUsageHold),
  tasks: Schema.Array(SwarmTask),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Swarm = typeof Swarm.Type;

export const SwarmGetInput = Schema.Struct({ swarmId: SwarmId });
export type SwarmGetInput = typeof SwarmGetInput.Type;

export const SwarmGetResult = Schema.NullOr(Swarm);
export type SwarmGetResult = typeof SwarmGetResult.Type;

export const SwarmResolveInput = Schema.Struct({
  swarmId: SwarmId,
  resolution: Schema.Literals(["approved", "dismissed"]),
});
export type SwarmResolveInput = typeof SwarmResolveInput.Type;

export const SwarmStopInput = Schema.Struct({ swarmId: SwarmId });
export type SwarmStopInput = typeof SwarmStopInput.Type;

export const SwarmReport = Schema.Struct({
  outcome: Schema.Literals(["passed", "failed"]),
  summary: Schema.String.check(Schema.isMaxLength(4_000)),
});
export type SwarmReport = typeof SwarmReport.Type;

export const SwarmTaskRecord = Schema.Struct({
  ...SwarmTask.fields,
  swarmId: SwarmId,
  taskIndex: NonNegativeInt,
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(16_000)),
  slotHeld: Schema.Boolean,
  /** Commit the worker's worktree started from; null outside Git. */
  baseRef: Schema.NullOr(TrimmedNonEmptyString),
  attempt: NonNegativeInt,
  verifierAttempt: NonNegativeInt,
  workerReport: Schema.NullOr(SwarmReport),
  verifierReport: Schema.NullOr(SwarmReport),
});
export type SwarmTaskRecord = typeof SwarmTaskRecord.Type;

export const SwarmRecord = Schema.Struct({
  id: SwarmId,
  threadId: ThreadId,
  projectId: ProjectId,
  title: Swarm.fields.title,
  objective: TrimmedNonEmptyString.check(Schema.isMaxLength(8_000)),
  fingerprint: TrimmedNonEmptyString,
  status: SwarmStatus,
  limits: SwarmLimits,
  verifierTargets: Swarm.fields.verifierTargets,
  unmeteredProviders: Swarm.fields.unmeteredProviders,
  usageHolds: Swarm.fields.usageHolds,
  probeCleared: Schema.Boolean,
  /** A report owed to the coordinating chat; cleared once its turn is admitted. */
  pendingWake: Schema.NullOr(
    Schema.Struct({
      kind: Schema.Literals(["probe-failed", "finished"]),
      attempt: NonNegativeInt,
      createdAt: IsoDateTime,
    }),
  ),
  revision: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SwarmRecord = typeof SwarmRecord.Type;

export function isSwarmTaskTerminal(task: Pick<SwarmTask, "state">): boolean {
  return task.state === "completed" || task.state === "failed" || task.state === "cancelled";
}

export function swarmTaskView(record: SwarmTaskRecord): SwarmTask {
  return {
    id: record.id,
    key: record.key,
    title: record.title,
    ...(record.team ? { team: record.team } : {}),
    state: record.state,
    probe: record.probe,
    target: record.target,
    workerThreadId: record.workerThreadId,
    verifierThreadId: record.verifierThreadId,
    verdict: record.verdict,
    resultSummary: record.resultSummary,
    revision: record.revision,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function swarmView(record: SwarmRecord, tasks: readonly SwarmTaskRecord[]): Swarm {
  return {
    id: record.id,
    threadId: record.threadId,
    projectId: record.projectId,
    title: record.title,
    status: record.status,
    limits: record.limits,
    verifierTargets: record.verifierTargets,
    unmeteredProviders: record.unmeteredProviders,
    usageHolds: record.usageHolds,
    tasks: tasks.map(swarmTaskView),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
