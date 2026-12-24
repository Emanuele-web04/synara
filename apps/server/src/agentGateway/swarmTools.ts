import {
  isSwarmTaskTerminal,
  type ModelSelection,
  type OrchestrationThreadShell,
  type ProjectId,
  SWARM_DEFAULT_CONCURRENT_WORKERS,
  SWARM_DEFAULT_USAGE_STOP_PERCENT,
  SWARM_MAX_CONCURRENT_WORKERS,
  SWARM_MAX_PROBE_TASKS,
  SWARM_MAX_TASKS,
  SwarmRecord,
  SwarmReport,
  SwarmTaskRecord,
  ThreadId,
  swarmView,
} from "@synara/contracts";
import {
  autoRuntimeModeSelectionIssue,
  providerSupportsDelegatedRuntimeMode,
} from "@synara/shared/runtimeMode";
import { Effect, Option, Schema } from "effect";

import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { SwarmRepositoryShape } from "../persistence/Services/SwarmRepository.ts";
import type { ProjectAgentServiceShape } from "../projectAgent/Services/ProjectAgentService.ts";
import type { SwarmRuntime } from "../swarm/swarmRuntime.ts";
import { isHumanStartedTurn, stableGatewayDigest } from "./creationUtils.ts";
import { mcpToolResultError, mcpToolResultJson } from "./protocol.ts";
import {
  errorText,
  MODEL_SELECTION_INPUT_SCHEMA,
  readModelSelectionArg,
  readStringArg,
  ToolInputError,
} from "./toolInput.ts";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  WRITE_TOOL_ANNOTATIONS,
  type ToolContext,
  type ToolEntry,
} from "./toolRuntime.ts";

const DEFAULT_PROBE_TASKS = 3;
const PROBE_BY_DEFAULT_ABOVE_TASKS = 5;

const ProposeInput = Schema.Struct({
  requestId: Schema.String.check(Schema.isNonEmpty()).check(Schema.isMaxLength(256)),
  title: SwarmRecord.fields.title,
  objective: SwarmRecord.fields.objective,
  tasks: Schema.Array(
    Schema.Struct({
      key: SwarmTaskRecord.fields.key,
      title: SwarmTaskRecord.fields.title,
      team: SwarmTaskRecord.fields.team,
      prompt: SwarmTaskRecord.fields.prompt,
      target: Schema.optional(Schema.Unknown),
    }),
  )
    .check(Schema.isMinLength(1))
    .check(Schema.isMaxLength(SWARM_MAX_TASKS)),
  maxConcurrentWorkers: Schema.optional(SwarmRecord.fields.limits.fields.maxConcurrentWorkers),
  usageStopPercent: Schema.optional(SwarmRecord.fields.limits.fields.usageStopPercent),
  probeTasks: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: SWARM_MAX_PROBE_TASKS })),
  ),
  verifierTargets: Schema.optional(Schema.Array(Schema.Unknown).check(Schema.isMaxLength(4))),
});

export function makeSwarmTools(deps: {
  readonly repository: SwarmRepositoryShape;
  readonly runtime: Pick<SwarmRuntime, "stop" | "unmeteredProviders">;
  readonly snapshotQuery: Pick<ProjectionSnapshotQueryShape, "getProjectShellById">;
  readonly projectAgentService: Pick<ProjectAgentServiceShape, "resolvePrincipalForThread">;
  readonly requireThreadShell: (
    threadId: string,
  ) => Effect.Effect<OrchestrationThreadShell, unknown>;
  readonly resolveTarget: (input: {
    readonly target: ModelSelection;
    readonly projectId: ProjectId;
  }) => Effect.Effect<ModelSelection, unknown>;
  readonly surface: (swarm: SwarmRecord) => Effect.Effect<void, unknown>;
}): readonly ToolEntry[] {
  const { repository, runtime } = deps;

  const handler =
    (
      run: (args: Record<string, unknown>, context: ToolContext) => Effect.Effect<unknown, unknown>,
    ): ToolEntry["handler"] =>
    (args, context) =>
      Effect.suspend(() =>
        context.remoteCaller
          ? Effect.fail(
              new ToolInputError("Manage swarms from a chat on the computer that runs them."),
            )
          : run(args, context),
      ).pipe(
        Effect.map(mcpToolResultJson),
        Effect.catch((error) => Effect.succeed(mcpToolResultError(errorText(error)))),
        Effect.catchDefect((error) => Effect.succeed(mcpToolResultError(errorText(error)))),
      );

  const ownSwarm = (args: Record<string, unknown>, context: ToolContext) =>
    Effect.gen(function* () {
      const swarmId = readStringArg(args, "swarmId");
      const swarm = swarmId
        ? yield* repository.get(swarmId)
        : yield* repository.latestForThread(ThreadId.makeUnsafe(context.callerThreadId));
      if (!swarm || swarm.threadId !== context.callerThreadId) {
        return yield* Effect.fail(new ToolInputError("This chat has no such swarm."));
      }
      return swarm;
    });

  const propose = (args: Record<string, unknown>, context: ToolContext) =>
    Effect.gen(function* () {
      const input = yield* Schema.decodeUnknownEffect(ProposeInput)(args);
      const threadId = ThreadId.makeUnsafe(context.callerThreadId);
      const caller = yield* deps.requireThreadShell(threadId);
      const principal = yield* deps.projectAgentService.resolvePrincipalForThread(threadId);
      if (principal.kind !== "unmanaged" && principal.kind !== "user") {
        return yield* Effect.fail(
          new ToolInputError(
            "Hubs and Mates have their own work queue. Use synara_create_threads here instead.",
          ),
        );
      }
      if (yield* repository.findTaskByThread(threadId)) {
        return yield* Effect.fail(new ToolInputError("A swarm worker cannot start another swarm."));
      }
      const project = Option.getOrNull(
        yield* deps.snapshotQuery.getProjectShellById(caller.projectId),
      );
      if (project?.kind !== "project") {
        return yield* Effect.fail(new ToolInputError("Swarms run in project chats only."));
      }
      if (new Set(input.tasks.map((task) => task.key)).size !== input.tasks.length) {
        return yield* Effect.fail(new ToolInputError("Give every task a distinct key."));
      }

      const resolved = new Map<string, ModelSelection>();
      const resolveTarget = (target: ModelSelection) =>
        Effect.gen(function* () {
          const key = JSON.stringify(target);
          const known = resolved.get(key);
          if (known) return known;
          const selection = yield* deps.resolveTarget({
            target,
            projectId: caller.projectId,
          });
          const runtimeMode =
            autoRuntimeModeSelectionIssue({
              runtimeMode: caller.runtimeMode,
              modelSelection: selection,
            }) === null
              ? caller.runtimeMode
              : "approval-required";
          if (!providerSupportsDelegatedRuntimeMode(selection.provider, runtimeMode)) {
            return yield* Effect.fail(
              new ToolInputError(
                `Provider "${selection.provider}" cannot run in this chat's "${runtimeMode}" mode. Choose another target.`,
              ),
            );
          }
          resolved.set(key, selection);
          return selection;
        });
      const targets = yield* Effect.forEach(input.tasks, (task) =>
        resolveTarget(readModelSelectionArg(task, "target") ?? caller.modelSelection),
      );
      const verifierTargets = yield* Effect.forEach(input.verifierTargets ?? [], (entry) => {
        const target = readModelSelectionArg({ verifierTargets: entry }, "verifierTargets");
        return target
          ? resolveTarget(target)
          : Effect.fail(new ToolInputError('Each entry in "verifierTargets" must be an object.'));
      });
      const unverifiable = targets.find(
        (target) =>
          verifierTargets.length > 0 &&
          !verifierTargets.some((verifier) => verifier.provider !== target.provider),
      );
      if (unverifiable) {
        return yield* Effect.fail(
          new ToolInputError(
            `Verification needs a different provider than the worker. Add a verifier target that is not "${unverifiable.provider}", or omit verifierTargets.`,
          ),
        );
      }

      const now = new Date().toISOString();
      const probeTasks = Math.min(
        input.tasks.length,
        input.probeTasks ??
          (input.tasks.length > PROBE_BY_DEFAULT_ABOVE_TASKS ? DEFAULT_PROBE_TASKS : 0),
      );
      const id = `swarm-${stableGatewayDigest({ threadId, requestId: input.requestId })}`;
      const plan: SwarmRecord = {
        id,
        threadId,
        projectId: caller.projectId,
        title: input.title,
        objective: input.objective,
        fingerprint: stableGatewayDigest({ ...input, targets, verifierTargets }, 64),
        status: "proposed",
        limits: {
          maxConcurrentWorkers: input.maxConcurrentWorkers ?? SWARM_DEFAULT_CONCURRENT_WORKERS,
          usageStopPercent: input.usageStopPercent ?? SWARM_DEFAULT_USAGE_STOP_PERCENT,
        },
        verifierTargets,
        unmeteredProviders: yield* runtime.unmeteredProviders([...targets, ...verifierTargets]),
        usageHolds: [],
        probeCleared: false,
        pendingWake: null,
        revision: 0,
        createdAt: now,
        updatedAt: now,
      };
      const swarm = yield* repository.propose({
        swarm: plan,
        tasks: input.tasks.map((task, taskIndex) => ({
          id: `${id}:${taskIndex}`,
          swarmId: id,
          taskIndex,
          key: task.key,
          title: task.title,
          ...(task.team ? { team: task.team } : {}),
          prompt: task.prompt,
          state: "queued",
          probe: taskIndex < probeTasks,
          target: targets[taskIndex]!,
          workerThreadId: null,
          verifierThreadId: null,
          verdict: null,
          resultSummary: null,
          slotHeld: false,
          baseRef: null,
          attempt: 0,
          verifierAttempt: 0,
          workerReport: null,
          verifierReport: null,
          revision: 0,
          createdAt: now,
          updatedAt: now,
        })),
      });
      yield* deps.surface(swarm);
      return {
        swarmId: swarm.id,
        status: swarm.status,
        taskCount: input.tasks.length,
        probeTasks,
        limits: swarm.limits,
        usageStopDoesNotCover: swarm.unmeteredProviders,
        next: "Nothing has started. The user approves or dismisses the plan on its card, which shows each team, its provider and how many agents it uses; the side panel lists every task. Do not repeat them. End your turn; Synara starts the workers after approval and resumes this chat with the results.",
      };
    });

  return [
    {
      requiredCapability: "thread:write",
      requiresActiveTurn: true,
      definition: {
        name: "synara_swarm_propose",
        description:
          "Propose a swarm: many independent tasks run by parallel workers on the user's own subscriptions. Use it when the user asks for a swarm, including /swarm. It starts nothing: the user approves a card first. Inspect the project before proposing. Split by independent outcome so no two tasks edit the same files, and give each task a self-contained prompt with its acceptance check. Workers in a Git project each get their own worktree. Tasks default to this chat's model; read synara_capabilities to choose others, and follow the user when they say which provider does what. When another provider is available, pass verifierTargets so a different provider checks each result. A new proposal replaces one still awaiting approval.",
        inputSchema: {
          type: "object",
          properties: {
            requestId: {
              type: "string",
              maxLength: 256,
              description: "Stable id for this exact plan. Use a new one for a changed plan.",
            },
            title: { type: "string", maxLength: 240 },
            objective: {
              type: "string",
              maxLength: 8_000,
              description: "The user's objective and constraints. Every worker reads it.",
            },
            tasks: {
              type: "array",
              minItems: 1,
              maxItems: SWARM_MAX_TASKS,
              description: "Order matters: the first ones are the probe.",
              items: {
                type: "object",
                properties: {
                  key: { type: "string", maxLength: 64 },
                  title: {
                    type: "string",
                    maxLength: 240,
                    description:
                      'The agent\'s name in the side panel: two to four words, such as "Billing page".',
                  },
                  team: {
                    type: "string",
                    maxLength: 80,
                    description:
                      'The job this task shares with others, such as "Translate the pages". Use the same text on every task of that job; the card shows one row per team and model.',
                  },
                  prompt: { type: "string", maxLength: 16_000 },
                  target: { ...MODEL_SELECTION_INPUT_SCHEMA },
                },
                required: ["key", "title", "prompt"],
                additionalProperties: false,
              },
            },
            maxConcurrentWorkers: {
              type: "integer",
              minimum: 1,
              maximum: SWARM_MAX_CONCURRENT_WORKERS,
              description: `Workers at once. Default ${SWARM_DEFAULT_CONCURRENT_WORKERS}. Worktrees share this computer's CPU and memory.`,
            },
            usageStopPercent: {
              type: "integer",
              minimum: 1,
              maximum: 100,
              description: `Start no new worker on an account once any of its usage windows reaches this percentage. Default ${SWARM_DEFAULT_USAGE_STOP_PERCENT}.`,
            },
            probeTasks: {
              type: "integer",
              minimum: 0,
              maximum: SWARM_MAX_PROBE_TASKS,
              description:
                "Run this many tasks first and pause if one does not succeed. Defaults to 3 above 5 tasks.",
            },
            verifierTargets: {
              type: "array",
              maxItems: 4,
              items: { ...MODEL_SELECTION_INPUT_SCHEMA },
              description:
                "Models that check finished tasks. Each task uses the first one with usage left from a different provider than its worker.",
            },
          },
          required: ["requestId", "title", "objective", "tasks"],
          additionalProperties: false,
        },
        annotations: { title: "Propose a swarm", ...WRITE_TOOL_ANNOTATIONS },
      },
      handler: handler(propose),
    },
    {
      requiredCapability: "thread:read",
      definition: {
        name: "synara_swarm_status",
        description:
          "Read this chat's swarm: task states, worker chats, results, verdicts and usage holds. Defaults to the latest swarm. Do not poll; Synara resumes this chat when the swarm finishes or pauses.",
        inputSchema: {
          type: "object",
          properties: { swarmId: { type: "string" } },
          additionalProperties: false,
        },
        annotations: { title: "Read swarm status", ...READ_ONLY_TOOL_ANNOTATIONS },
      },
      handler: handler((args, context) =>
        Effect.gen(function* () {
          const swarm = yield* ownSwarm(args, context);
          return swarmView(swarm, yield* repository.tasks(swarm.id));
        }),
      ),
    },
    {
      requiredCapability: "thread:write",
      requiresActiveTurn: true,
      definition: {
        name: "synara_swarm_control",
        description:
          "Stop this chat's swarm, or resume one that paused after a failed probe. Stopping cancels queued tasks and interrupts running workers; finished work and worktrees stay. Resume works only in a turn the user started. This tool cannot approve a proposed plan.",
        inputSchema: {
          type: "object",
          properties: {
            swarmId: { type: "string" },
            action: { type: "string", enum: ["stop", "resume"] },
          },
          required: ["action"],
          additionalProperties: false,
        },
        annotations: { title: "Control a swarm", ...WRITE_TOOL_ANNOTATIONS },
      },
      handler: handler((args, context) =>
        Effect.gen(function* () {
          const action = readStringArg(args, "action", { required: true });
          const swarm = yield* ownSwarm(args, context);
          if (action === "stop") {
            const stopped = yield* runtime.stop(swarm.id);
            return { swarmId: stopped.id, status: stopped.status };
          }
          if (action !== "resume") {
            return yield* Effect.fail(new ToolInputError('action must be "stop" or "resume".'));
          }
          if (!isHumanStartedTurn(yield* deps.requireThreadShell(context.callerThreadId))) {
            return yield* Effect.fail(
              new ToolInputError(
                "Only the user can continue past a failed probe. Explain the failure, ask, and end your turn.",
              ),
            );
          }
          const resumed = yield* repository.resumePaused(swarm.id);
          return { swarmId: resumed.id, status: resumed.status };
        }),
      ),
    },
    {
      requiredCapability: "thread:write",
      requiresActiveTurn: true,
      definition: {
        name: "synara_swarm_report",
        description:
          "Swarm workers and verifiers only: report the outcome of your own swarm task, once, at the end.",
        inputSchema: {
          type: "object",
          properties: {
            outcome: { type: "string", enum: ["passed", "failed"] },
            summary: { type: "string", maxLength: 4_000 },
          },
          required: ["outcome", "summary"],
          additionalProperties: false,
        },
        annotations: { title: "Report swarm task", ...WRITE_TOOL_ANNOTATIONS },
      },
      handler: handler((args, context) =>
        Effect.gen(function* () {
          const report = yield* Schema.decodeUnknownEffect(SwarmReport)(args);
          const task = yield* repository.findTaskByThread(
            ThreadId.makeUnsafe(context.callerThreadId),
          );
          if (!task || isSwarmTaskTerminal(task)) {
            return yield* Effect.fail(new ToolInputError("This chat has no open swarm task."));
          }
          const isVerifier = task.verifierThreadId === context.callerThreadId;
          yield* repository.updateTask(task.id, (current) =>
            isSwarmTaskTerminal(current)
              ? null
              : isVerifier
                ? { ...current, verifierReport: report }
                : { ...current, workerReport: report },
          );
          return { recorded: true, taskKey: task.key, outcome: report.outcome };
        }),
      ),
    },
  ];
}
