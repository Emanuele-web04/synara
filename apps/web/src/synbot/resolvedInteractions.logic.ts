// FILE: resolvedInteractions.logic.ts
// Purpose: The approvals and questions a bot's thread asked the user and that are over, so its
//          transcript keeps a collapsed record where each card was: an approval allowed, always
//          allowed, declined, cancelled or expired; a question answered (each question with
//          its picks) or skipped, or expired. Built from the thread's own activities, the same
//          `approval.requested` / `approval.resolved` and `user-input.requested` /
//          `user-input.resolved` lifecycle ChatView's pending cards replay
//          (pendingInteractionDerivation.ts), parsed by that derivation. A request the
//          bot's approval rule answered stays out (its "Allowed by a rule" line stands for it).
//          A request still open is not here: it is still a card, unless it can no longer be
//          answered (its callback went stale, or it is not pending and its turn is over).
// Layer: Web domain logic (pure)
// Exports: ResolvedInteraction, ResolvedApprovalOutcome, ResolvedQuestionOutcome,
//          deriveResolvedInteractions

import {
  BOT_RULE_ALLOWED_ACTIVITY_KIND,
  type OrchestrationThreadActivity,
  type TurnId,
  type UserInputQuestion,
} from "@synara/contracts";
import { createStalePendingInteractionMatcher } from "@synara/shared/pendingInteractions";
import { pendingRequestInstanceKey } from "@synara/shared/threadSummary";

import {
  derivePendingApprovals,
  derivePendingUserInputs,
  type PendingApproval,
  type PendingUserInput,
} from "../pendingInteractionDerivation";
import { orderedActivities, userInputAnswerLabels } from "../workLog";

export type ResolvedApprovalOutcome =
  | "allowed"
  | "always-allowed"
  | "declined"
  | "cancelled"
  /** Answered, by a provider that does not say how. */
  | "answered"
  | "expired";

export type ResolvedQuestionOutcome = "answered" | "skipped" | "expired";

export type ResolvedInteraction =
  | {
      readonly kind: "approval";
      /** The request's instance key (request id and lifecycle generation). */
      readonly key: string;
      /** When it was asked: where its card was. */
      readonly at: string;
      readonly approval: PendingApproval;
      readonly outcome: ResolvedApprovalOutcome;
    }
  | {
      readonly kind: "question";
      readonly key: string;
      readonly at: string;
      readonly input: PendingUserInput;
      /** Each question's picks (option labels, or the words typed), in the questions' order. */
      readonly answers: readonly (readonly string[])[];
      readonly outcome: ResolvedQuestionOutcome;
    };

type Open =
  | {
      readonly kind: "approval";
      readonly requestId: string;
      readonly turnId: TurnId | null;
      readonly approval: PendingApproval;
    }
  | {
      readonly kind: "question";
      readonly requestId: string;
      readonly turnId: TurnId | null;
      readonly input: PendingUserInput;
    };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const payloadOf = (activity: OrchestrationThreadActivity) => asRecord(activity.payload);

function generationOf(payload: Record<string, unknown> | null): string | undefined {
  const generation = payload?.lifecycleGeneration;
  return typeof generation === "string" && generation.length > 0 ? generation : undefined;
}

function approvalOutcome(decision: unknown): ResolvedApprovalOutcome {
  switch (decision) {
    case "accept":
      return "allowed";
    case "acceptForSession":
      return "always-allowed";
    case "decline":
      return "declined";
    case "cancel":
      return "cancelled";
    default:
      return "answered";
  }
}

const EMPTY: readonly ResolvedInteraction[] = [];

/**
 * The thread's answered (or expired) approvals and questions, oldest first.
 * `pendingKeys`: the instance keys of the requests ChatView still offers as cards.
 * `activeTurnId`: the turn running now (null when none): an unanswered request of that turn
 * that is not pending yet is still arriving, not expired.
 */
export function deriveResolvedInteractions(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  options: {
    readonly pendingKeys: ReadonlySet<string>;
    readonly activeTurnId: TurnId | null;
  },
): readonly ResolvedInteraction[] {
  const ruleAnswered = new Set<string>();
  for (const activity of activities) {
    if (activity.kind !== BOT_RULE_ALLOWED_ACTIVITY_KIND) continue;
    const requestId = payloadOf(activity)?.requestId;
    if (typeof requestId === "string") ruleAnswered.add(requestId);
  }

  const open = new Map<string, Open>();
  const resolved: ResolvedInteraction[] = [];
  const take = (kind: Open["kind"], requestId: string, generation: string | undefined) => {
    for (const [key, entry] of open) {
      if (entry.kind !== kind || entry.requestId !== requestId) continue;
      if (generation !== undefined && key !== pendingRequestInstanceKey(requestId, generation)) {
        continue;
      }
      open.delete(key);
      return { key, entry };
    }
    return null;
  };
  // A request asked again (a new lifecycle) replaces the earlier one.
  const drop = (kind: Open["kind"], requestId: string) => {
    for (const [key, entry] of open) {
      if (entry.kind === kind && entry.requestId === requestId) open.delete(key);
    }
  };

  for (const activity of orderedActivities(activities)) {
    const payload = payloadOf(activity);
    const requestId = typeof payload?.requestId === "string" ? payload.requestId : null;
    if (!requestId) continue;
    const generation = generationOf(payload);
    const key = pendingRequestInstanceKey(requestId, generation);
    switch (activity.kind) {
      case "approval.requested": {
        drop("approval", requestId);
        // Parsed exactly as ChatView's pending card parses it.
        const approval = derivePendingApprovals([activity])[0];
        if (approval) {
          open.set(key, { kind: "approval", requestId, turnId: activity.turnId, approval });
        }
        break;
      }
      case "user-input.requested": {
        drop("question", requestId);
        const input = derivePendingUserInputs([activity])[0];
        if (input) open.set(key, { kind: "question", requestId, turnId: activity.turnId, input });
        break;
      }
      case "approval.resolved": {
        const found = take("approval", requestId, generation);
        if (found?.entry.kind !== "approval") break;
        resolved.push({
          kind: "approval",
          key: found.key,
          at: found.entry.approval.createdAt,
          approval: found.entry.approval,
          outcome: approvalOutcome(payload?.decision),
        });
        break;
      }
      case "user-input.resolved": {
        const found = take("question", requestId, generation);
        if (found?.entry.kind !== "question") break;
        const answers = asRecord(payload?.answers);
        const picks = found.entry.input.questions.map((question: UserInputQuestion) =>
          userInputAnswerLabels(answers, question),
        );
        resolved.push({
          kind: "question",
          key: found.key,
          at: found.entry.input.createdAt,
          input: found.entry.input,
          answers: picks,
          outcome: picks.some((labels) => labels.length > 0) ? "answered" : "skipped",
        });
        break;
      }
      default:
        break;
    }
  }

  // What was never answered: expired once it cannot be answered any more.
  if (open.size > 0) {
    const isStale = createStalePendingInteractionMatcher(activities);
    for (const [key, entry] of open) {
      if (options.pendingKeys.has(key)) continue;
      const created = entry.kind === "approval" ? entry.approval : entry.input;
      const stale = isStale({
        interactionKind: entry.kind === "approval" ? "approval" : "userInput",
        requestId: created.requestId,
        createdAt: created.createdAt,
        lifecycleGeneration: created.lifecycleGeneration ?? null,
      });
      const turnOver = entry.turnId === null || entry.turnId !== options.activeTurnId;
      if (!stale && !turnOver) continue;
      resolved.push(
        entry.kind === "approval"
          ? {
              kind: "approval",
              key,
              at: entry.approval.createdAt,
              approval: entry.approval,
              outcome: "expired",
            }
          : {
              kind: "question",
              key,
              at: entry.input.createdAt,
              input: entry.input,
              answers: entry.input.questions.map(() => []),
              outcome: "expired",
            },
      );
    }
  }

  const kept = resolved.filter(
    (entry) => entry.kind !== "approval" || !ruleAnswered.has(entry.approval.requestId),
  );
  if (kept.length === 0) return EMPTY;
  return kept.toSorted((left, right) =>
    left.at === right.at ? left.key.localeCompare(right.key) : left.at.localeCompare(right.at),
  );
}
