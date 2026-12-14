// FILE: mateApprovalRulesRuntime.ts (MateService helper)
// Purpose: "Always allow for <mate>" runtime matcher and rule persistence, extracted from
//          MateService.ts: joins provider `request.opened` events with thread `approval.requested`
//          activities and auto-approves exact command matches.
// Layer: Server service helper (built inside MateServiceLive)
// Exports: makeMateApprovalRulesRuntime, MateApprovalRulesRuntimeDeps

import {
  ApprovalRequestId,
  CommandId,
  MATE_RULE_ALLOWED_ACTIVITY_KIND,
  MATE_RULES_MAX,
  type Mate,
  type MateRuleAllowedNotice,
  type ProjectAgentConfig,
  type ProjectId,
  type ThreadId,
  type TurnId,
} from "@synara/contracts";
import { Effect, Option } from "effect";

import type { OrchestrationEngineShape } from "../../orchestration/Services/OrchestrationEngine.ts";
import type { HubWorkRepositoryShape } from "../../persistence/Services/HubWorkRepository.ts";
import type { MateRepositoryShape } from "../../persistence/Services/MateRepository.ts";
import { ruleCommandOf } from "../mateApprovalRules.ts";
import { isServerMatesEnabled } from "../matesGate.ts";
import { MateServiceError, type MateServiceShape } from "../Services/MateService.ts";

/**
 * How many approval requests the rule matcher remembers at once (mate command requests waiting
 * for the user, and command requests whose provider event has not arrived yet); the oldest go.
 */
const PENDING_RULE_REQUESTS_MAX = 512;

/** One approval request's key in the rule matcher: its thread and its request id. */
const ruleRequestKey = (threadId: string, requestId: string) => `${threadId}\u0000${requestId}`;

interface PendingRuleRequest {
  /** The mate whose thread asked, once the provider event said it is a rule's kind. */
  mateId: ProjectId | null;
  /** The exact (trimmed) command, from the provider event. */
  command: string | null;
  /** The request is in the thread (its pending interaction exists), so it can be answered. */
  requested: boolean;
  turnId: TurnId | null;
  lifecycleGeneration: string | undefined;
  /** A rule answered it, or the user made it a rule: never answered here again. */
  claimed: boolean;
}

export interface MateApprovalRulesRuntimeDeps {
  readonly repository: Pick<
    MateRepositoryShape,
    "getProfile" | "hasRule" | "addRule" | "removeRule"
  >;
  readonly hubWorkRepository: Pick<HubWorkRepositoryShape, "findByWorker">;
  readonly orchestrationEngine: Pick<OrchestrationEngineShape, "dispatch">;
  readonly coordinatorConfigOption: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<ProjectAgentConfig>>;
  readonly configOption: (projectId: ProjectId) => Effect.Effect<Option.Option<ProjectAgentConfig>>;
  readonly isMateProject: (projectId: ProjectId) => Effect.Effect<boolean, never>;
  readonly hasMatesAccess: Effect.Effect<boolean, never>;
  readonly requireAvailable: Effect.Effect<void, MateServiceError>;
  readonly requireEnabled: Effect.Effect<void, MateServiceError>;
  readonly requireMate: (projectId: ProjectId) => Effect.Effect<Mate, MateServiceError>;
  readonly writeThenPublishMate: (
    projectId: ProjectId,
    write: Effect.Effect<unknown, MateServiceError>,
  ) => Effect.Effect<Mate, MateServiceError>;
  readonly appendActivity: (input: {
    readonly threadId: ThreadId;
    readonly id: string;
    readonly kind: string;
    readonly summary: string;
    readonly payload: unknown;
    readonly turnId?: TurnId | null;
  }) => Effect.Effect<void, unknown>;
  readonly declinedTurns: Map<ThreadId, TurnId>;
  readonly isoNow: () => string;
  readonly fail: (
    message: string,
    code: MateServiceError["code"],
    cause?: unknown,
  ) => MateServiceError;
  readonly toServiceError: (
    message: string,
    code?: MateServiceError["code"],
  ) => (cause: unknown) => MateServiceError;
}

export function makeMateApprovalRulesRuntime(deps: MateApprovalRulesRuntimeDeps) {
  const {
    repository,
    hubWorkRepository,
    orchestrationEngine,
    coordinatorConfigOption,
    configOption,
    isMateProject,
    hasMatesAccess,
    requireAvailable,
    requireEnabled,
    requireMate,
    writeThenPublishMate,
    appendActivity,
    declinedTurns,
    isoNow,
    fail,
    toServiceError,
  } = deps;

  const ruleRequests = new Map<string, PendingRuleRequest>();
  const ruleRequestEntry = (key: string): PendingRuleRequest => {
    const existing = ruleRequests.get(key);
    if (existing) return existing;
    const entry: PendingRuleRequest = {
      mateId: null,
      command: null,
      requested: false,
      turnId: null,
      lifecycleGeneration: undefined,
      claimed: false,
    };
    ruleRequests.set(key, entry);
    while (ruleRequests.size > PENDING_RULE_REQUESTS_MAX) {
      const oldest = ruleRequests.keys().next().value;
      if (oldest === undefined) break;
      ruleRequests.delete(oldest);
    }
    return entry;
  };

  const forgetRuleRequestsOf = (mateId: ProjectId) => {
    for (const [key, entry] of ruleRequests) {
      if (entry.mateId === mateId) ruleRequests.delete(key);
    }
  };

  /** The mate whose chat, or whose task's worker thread, `threadId` is; null otherwise. */
  const ruleMateForThread = (threadId: ThreadId) =>
    Effect.gen(function* () {
      if (!isServerMatesEnabled()) return null;
      const coordinator = yield* coordinatorConfigOption(threadId);
      const projectId = Option.isSome(coordinator)
        ? coordinator.value.projectId
        : ((yield* hubWorkRepository.findByWorker(threadId).pipe(Effect.orElseSucceed(() => null)))
            ?.projectId ?? null);
      if (projectId === null) return null;
      const profile = yield* repository
        .getProfile(projectId)
        .pipe(Effect.orElseSucceed(() => null));
      return profile ? profile.projectId : null;
    });

  /** Answers the request once when both halves arrived and the mate has a rule for its command. */
  const applyRule = (threadId: ThreadId, requestId: string) =>
    Effect.gen(function* () {
      const key = ruleRequestKey(threadId, requestId);
      const entry = ruleRequests.get(key);
      if (!entry || entry.claimed || !entry.requested) return;
      const { mateId, command } = entry;
      if (mateId === null || command === null) return;
      // Claimed before anything waits, so the other half arriving meanwhile does not answer too.
      entry.claimed = true;
      if (!isServerMatesEnabled() || !(yield* hasMatesAccess)) {
        entry.claimed = false;
        return;
      }
      const allowed = yield* repository
        .hasRule({ projectId: mateId, kind: "command", command })
        .pipe(Effect.orElseSucceed(() => false));
      if (!allowed) {
        // Asks the user. "Always allow" on this card still finds the request.
        entry.claimed = false;
        return;
      }
      const createdAt = isoNow();
      const answered = yield* orchestrationEngine
        .dispatch({
          type: "thread.approval.respond",
          commandId: CommandId.makeUnsafe(`mates:rule:${threadId}:${requestId}`),
          threadId,
          requestId: ApprovalRequestId.makeUnsafe(requestId),
          ...(entry.lifecycleGeneration !== undefined
            ? { lifecycleGeneration: entry.lifecycleGeneration }
            : {}),
          decision: "accept",
          createdAt,
        })
        .pipe(
          Effect.as(true),
          // Already answered (the user was faster) or gone: nothing to say in the thread.
          Effect.catch(() => Effect.succeed(false)),
        );
      if (!answered) return;
      const config = yield* configOption(mateId);
      const mateName = Option.isSome(config) ? config.value.coordinatorName : "The mate";
      const notice: MateRuleAllowedNotice = {
        mateId,
        mateName,
        command,
        requestId: ApprovalRequestId.makeUnsafe(requestId),
        createdAt,
      };
      yield* appendActivity({
        threadId,
        id: `mates:rule:${threadId}:${requestId}`,
        kind: MATE_RULE_ALLOWED_ACTIVITY_KIND,
        summary: `Allowed by a rule: ${command}`,
        payload: notice,
        turnId: entry.turnId,
      }).pipe(Effect.catch(() => Effect.void));
    });

  const noteApprovalOpened: MateServiceShape["noteApprovalOpened"] = (input) =>
    Effect.gen(function* () {
      if (!isServerMatesEnabled()) return;
      const command = ruleCommandOf(input);
      if (command === null) return;
      const mateId = yield* ruleMateForThread(input.threadId);
      if (mateId === null) return;
      const entry = ruleRequestEntry(ruleRequestKey(input.threadId, input.requestId));
      entry.mateId = mateId;
      entry.command = command;
      yield* applyRule(input.threadId, input.requestId);
    }).pipe(Effect.catchCause(() => Effect.void));

  const noteApprovalRequested: MateServiceShape["noteApprovalRequested"] = (input) =>
    Effect.gen(function* () {
      if (!isServerMatesEnabled()) return;
      const entry = ruleRequestEntry(ruleRequestKey(input.threadId, input.requestId));
      entry.requested = true;
      entry.turnId = input.turnId;
      entry.lifecycleGeneration = input.lifecycleGeneration;
      yield* applyRule(input.threadId, input.requestId);
    }).pipe(Effect.catchCause(() => Effect.void));

  const noteApprovalResolved: MateServiceShape["noteApprovalResolved"] = (input) =>
    Effect.gen(function* () {
      ruleRequests.delete(ruleRequestKey(input.threadId, input.requestId));
      if (!input.declinedTurnId) return;
      const config = yield* coordinatorConfigOption(input.threadId);
      if (Option.isSome(config) && (yield* isMateProject(config.value.projectId))) {
        declinedTurns.set(input.threadId, input.declinedTurnId);
      }
    });

  const addRule: MateServiceShape["addRule"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const entry = ruleRequests.get(ruleRequestKey(input.threadId, input.requestId));
      if (!entry || entry.mateId === null || entry.command === null) {
        return yield* Effect.fail(
          fail(
            "Only a command a mate is waiting to run can become a rule. Approve or deny it instead.",
            "invalid",
          ),
        );
      }
      // The thread must still be that mate's (a removed mate leaves nothing to allow).
      const mateId = yield* ruleMateForThread(input.threadId);
      if (mateId !== entry.mateId) {
        return yield* Effect.fail(fail("This thread no longer belongs to the mate.", "conflict"));
      }
      const current = yield* requireMate(mateId);
      const rules = current.rules ?? [];
      if (
        rules.length >= MATE_RULES_MAX &&
        !rules.some((rule) => rule.kind === "command" && rule.command === entry.command)
      ) {
        return yield* Effect.fail(
          fail(`A mate can hold ${MATE_RULES_MAX} rules. Remove one first.`, "limit"),
        );
      }
      // The user answers this request themselves now; a rule never answers it as well.
      entry.claimed = true;
      return yield* writeThenPublishMate(
        mateId,
        repository
          .addRule({
            projectId: mateId,
            kind: "command",
            command: entry.command,
            createdAt: isoNow(),
          })
          .pipe(Effect.mapError(toServiceError("Could not save the rule."))),
      );
    });

  const removeRule: MateServiceShape["removeRule"] = (input) =>
    Effect.gen(function* () {
      // Taking a permission back never needs an entitlement.
      yield* requireAvailable;
      yield* requireMate(input.mateId);
      return yield* writeThenPublishMate(
        input.mateId,
        repository
          .removeRule({ projectId: input.mateId, kind: "command", command: input.command })
          .pipe(Effect.mapError(toServiceError("Could not remove the rule."))),
      );
    });

  return {
    forgetRuleRequestsOf,
    noteApprovalOpened,
    noteApprovalRequested,
    noteApprovalResolved,
    addRule,
    removeRule,
  };
}
