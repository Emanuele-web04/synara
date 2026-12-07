import {
  BOT_RULE_ALLOWED_ACTIVITY_KIND,
  TurnId,
  type OrchestrationThreadActivity,
} from "@synara/contracts";
import { pendingRequestInstanceKey } from "@synara/shared/threadSummary";
import { describe, expect, it } from "vitest";

import { makeActivity } from "../storeTestFixtures";
import { deriveResolvedInteractions } from "./resolvedInteractions.logic";

const at = (second: number) => new Date(Date.UTC(2026, 10, 5, 9, 0, second)).toISOString();

let sequence = 0;
const activity = (
  kind: string,
  second: number,
  payload: OrchestrationThreadActivity["payload"],
  turnId = "turn-1",
) => {
  sequence += 1;
  return makeActivity({
    id: `${kind}:${second}:${sequence}`,
    kind,
    createdAt: at(second),
    payload,
    turnId,
    tone: kind.startsWith("approval") ? "approval" : "info",
  });
};

const commandRequest = (requestId: string, second: number, turnId = "turn-1") =>
  activity(
    "approval.requested",
    second,
    {
      requestId,
      requestKind: "command",
      requestType: "command_execution_approval",
      detail: 'Bash: {"command":"bun run test"}',
    },
    turnId,
  );

const QUESTION = {
  id: "db",
  header: "Database",
  question: "Which database?",
  options: [
    { label: "Postgres", description: "Relational" },
    { label: "SQLite", description: "Embedded" },
  ],
};

const questionRequest = (requestId: string, second: number, turnId = "turn-1") =>
  activity("user-input.requested", second, { requestId, questions: [QUESTION] }, turnId);

const idle = { pendingKeys: new Set<string>(), activeTurnId: null };

describe("deriveResolvedInteractions", () => {
  it("records each approval decision where its request was asked", () => {
    const resolved = deriveResolvedInteractions(
      [
        commandRequest("a1", 1),
        activity("approval.resolved", 5, { requestId: "a1", decision: "accept" }),
        commandRequest("a2", 10),
        activity("approval.resolved", 12, { requestId: "a2", decision: "acceptForSession" }),
        commandRequest("a3", 20),
        activity("approval.resolved", 21, { requestId: "a3", decision: "decline" }),
        commandRequest("a4", 30),
        activity("approval.resolved", 31, { requestId: "a4", decision: "cancel" }),
        commandRequest("a5", 40),
        activity("approval.resolved", 41, { requestId: "a5" }),
      ],
      idle,
    );
    expect(resolved.map((entry) => [entry.kind, entry.outcome, entry.at])).toEqual([
      ["approval", "allowed", at(1)],
      ["approval", "always-allowed", at(10)],
      ["approval", "declined", at(20)],
      ["approval", "cancelled", at(30)],
      ["approval", "answered", at(40)],
    ]);
    const first = resolved[0]!;
    expect(first.kind === "approval" && first.approval.detail).toBe(
      'Bash: {"command":"bun run test"}',
    );
  });

  it("keeps each question's picks, by label, and a question skipped", () => {
    const resolved = deriveResolvedInteractions(
      [
        questionRequest("q1", 1),
        activity("user-input.resolved", 3, { requestId: "q1", answers: { db: "SQLite" } }),
        questionRequest("q2", 10),
        activity("user-input.resolved", 11, {
          requestId: "q2",
          answers: { "Which database?": ["Postgres", "Something else"] },
        }),
        questionRequest("q3", 20),
        activity("user-input.resolved", 21, { requestId: "q3", answers: {} }),
      ],
      idle,
    );
    expect(
      resolved.map((entry) => (entry.kind === "question" ? [entry.outcome, entry.answers] : null)),
    ).toEqual([
      ["answered", [["SQLite"]]],
      ["answered", [["Postgres", "Something else"]]],
      ["skipped", [[]]],
    ]);
  });

  it("leaves out what is still pending or still arriving in the running turn", () => {
    const pendingKey = pendingRequestInstanceKey("a1", undefined);
    const activities = [commandRequest("a1", 1), questionRequest("q1", 2)];
    expect(
      deriveResolvedInteractions(activities, {
        pendingKeys: new Set([pendingKey]),
        activeTurnId: TurnId.makeUnsafe("turn-1"),
      }),
    ).toEqual([]);
  });

  it("expires a request that can no longer be answered", () => {
    const resolved = deriveResolvedInteractions(
      [
        commandRequest("a1", 1, "turn-old"),
        questionRequest("q1", 2),
        activity("provider.user-input.respond.failed", 3, {
          requestId: "q1",
          detail: "Stale pending user-input request: q1",
        }),
      ],
      { pendingKeys: new Set(), activeTurnId: TurnId.makeUnsafe("turn-1") },
    );
    expect(resolved.map((entry) => [entry.kind, entry.outcome])).toEqual([
      ["approval", "expired"],
      ["question", "expired"],
    ]);
  });

  it("pairs a re-asked request with its newest lifecycle only", () => {
    const resolved = deriveResolvedInteractions(
      [
        activity("approval.requested", 1, {
          requestId: "a1",
          requestKind: "command",
          lifecycleGeneration: "g1",
        }),
        activity("approval.requested", 5, {
          requestId: "a1",
          requestKind: "command",
          lifecycleGeneration: "g2",
        }),
        activity("approval.resolved", 6, {
          requestId: "a1",
          lifecycleGeneration: "g2",
          decision: "decline",
        }),
      ],
      idle,
    );
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({
      key: pendingRequestInstanceKey("a1", "g2"),
      outcome: "declined",
      at: at(5),
    });
  });

  it("leaves a request the bot's rule answered to its rule line", () => {
    expect(
      deriveResolvedInteractions(
        [
          commandRequest("a1", 1),
          activity("approval.resolved", 2, { requestId: "a1", decision: "accept" }),
          activity(BOT_RULE_ALLOWED_ACTIVITY_KIND, 2, { requestId: "a1", command: "bun run test" }),
        ],
        idle,
      ),
    ).toEqual([]);
  });
});
