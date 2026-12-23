import { EventId, MessageId, TurnId } from "@synara/contracts";
import {
  failedTailTurnHintFor,
  resolveLatestTailUserMessageEditTarget,
} from "@synara/shared/conversationEdit";
import { describe, expect, it } from "vitest";
import { applyOrchestrationEvents } from "./storeEventReducer";
import { normalizeThreadFromReadModel } from "./storeNormalization";
import { applyShellEvent } from "./storeProjection";
import {
  makeActivity,
  makeDomainEvent,
  makeReadModelThread,
  makeState,
  makeThread,
  threadsOf,
} from "./storeTestFixtures";
import { deriveTimelineEntries, deriveWorkLogEntries } from "./workLog";
import { deriveMessagesTimelineRows } from "./components/chat/MessagesTimeline.logic";

const turnId = TurnId.makeUnsafe("failed-turn");
const cause = "Selected model is at capacity. Please try a different model.";
const failure = makeActivity({
  id: "fatal-error",
  turnId,
  sequence: 2,
  kind: "runtime.error",
  tone: "error",
  summary: "Provider runtime error",
  payload: { message: cause, class: "provider_error" },
});
const completed = makeActivity({
  id: "failed-completion",
  turnId,
  sequence: 3,
  kind: "turn.completed",
  tone: "error",
  summary: "Turn failed",
  payload: { state: "failed", errorMessage: cause },
});

describe("durable turn failure feedback", () => {
  it("asks for a new Claude login instead of reporting an interrupted task", () => {
    const loginExpired = "Claude login expired. Run `claude auth login`, then retry.";
    const [entry] = deriveWorkLogEntries(
      [
        makeActivity({
          id: "login-expired-completion",
          turnId,
          kind: "turn.completed",
          tone: "error",
          summary: "Turn failed",
          payload: {
            state: "failed",
            errorCode: "login_expired",
            errorMessage: loginExpired,
          },
        }),
      ],
      turnId,
    );
    expect(entry).toMatchObject({
      label: "Claude login expired",
      turnFailure: {
        cause: loginExpired,
        message: "Run `claude auth login`, then retry.",
        loginExpired: true,
      },
    });
    const rows = deriveMessagesTimelineRows({
      timelineEntries: deriveTimelineEntries([], [], [entry!]),
      isWorking: false,
      worktreeSetup: null,
      worktreeSetupOpen: false,
      activeTurnStartedAt: null,
      turnTimingByTurnId: new Map([
        [turnId, { startedAt: null, completedAt: null, interrupted: false, failed: true }],
      ]),
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });
    expect(rows).toMatchObject([{ kind: "work", groupedEntries: [{ turnId }] }]);
    expect(rows[0]).not.toHaveProperty("turnEndMarker");
  });

  it("keeps one standalone failure after the session recovers to ready", () => {
    const initial = makeThread({
      activities: [failure, completed],
      error: cause,
      latestTurn: {
        turnId,
        state: "error",
        requestedAt: failure.createdAt,
        startedAt: failure.createdAt,
        completedAt: completed.createdAt,
        assistantMessageId: null,
      },
    });
    const state = applyOrchestrationEvents(makeState(initial), [
      makeDomainEvent("thread.session-set", {
        threadId: initial.id,
        session: {
          threadId: initial.id,
          status: "ready",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: null,
          lastError: null,
          updatedAt: "2026-10-05T08:11:00.000Z",
        },
      }),
    ]);
    const thread = threadsOf(state)[0]!;
    expect(thread.error).toBeNull();
    expect(thread.latestTurn?.state).toBe("error");
    const entries = deriveWorkLogEntries(thread.activities, turnId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ turnId, turnFailure: { cause } });
    const rows = deriveMessagesTimelineRows({
      timelineEntries: deriveTimelineEntries([], [], entries),
      isWorking: false,
      worktreeSetup: null,
      worktreeSetupOpen: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });
    expect(rows).toMatchObject([{ kind: "work", groupedEntries: [{ turnFailure: { cause } }] }]);
  });

  it("restores the cause on reopening even without a final assistant message", () => {
    const incoming = makeReadModelThread({
      activities: [failure, completed],
      session: {
        threadId: makeThread().id,
        status: "ready",
        providerName: "codex",
        runtimeMode: "full-access",
        activeTurnId: null,
        lastError: null,
        updatedAt: "2026-10-05T08:11:00.000Z",
      },
    });
    const reopened = normalizeThreadFromReadModel(JSON.parse(JSON.stringify(incoming)), undefined);
    expect(reopened.messages).toEqual([]);
    expect(reopened.error).toBeNull();
    expect(deriveWorkLogEntries(reopened.activities, turnId)).toMatchObject([
      { turnFailure: { cause }, turnId },
    ]);
  });

  it("deduplicates replayed terminal events and keeps older failures after a new turn", () => {
    const nextTurn = TurnId.makeUnsafe("next-turn");
    const entries = deriveWorkLogEntries(
      [
        failure,
        completed,
        { ...failure, id: EventId.makeUnsafe("fatal-error-replay"), sequence: 4 },
        { ...completed, id: EventId.makeUnsafe("completion-replay"), sequence: 5 },
      ],
      nextTurn,
      {
        visibleTurnIds: new Set([nextTurn]),
      },
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ turnId, turnFailure: { cause } });
  });

  it("shows an announced retry as active work and never as a failed task", () => {
    const warning = makeActivity({
      id: "retrying",
      turnId,
      kind: "runtime.warning",
      tone: "info",
      summary: "Runtime warning",
      payload: { message: cause, data: { willRetry: true } },
    });
    const entries = deriveWorkLogEntries([warning], turnId);
    expect(entries[0]?.label).toBe("Provider retrying");
    expect(entries.some((entry) => entry.turnFailure)).toBe(false);
    const success = {
      ...completed,
      id: EventId.makeUnsafe("success"),
      tone: "info" as const,
      payload: { state: "completed" },
      summary: "Turn completed",
    };
    expect(
      deriveWorkLogEntries([warning, success], turnId).some((entry) => entry.turnFailure),
    ).toBe(false);
  });

  it.each(["interrupted", "cancelled"])(
    "respects voluntary %s instead of reporting failure",
    (state) => {
      const terminal = {
        ...completed,
        tone: "info" as const,
        payload: { state },
        summary: "Turn interrupted",
      };
      expect(
        deriveWorkLogEntries([failure, terminal], turnId).some((entry) => entry.turnFailure),
      ).toBe(false);
    },
  );

  it("uses the overload code when the provider's wording changes", () => {
    const changed = {
      ...failure,
      payload: { message: "Temporarily unavailable", errorCode: "server_overloaded" },
    };
    expect(deriveWorkLogEntries([changed], turnId)[0]?.turnFailure?.message).toContain(
      "model is at capacity",
    );
  });

  it.each([
    ["claudeAgent", "rate_limit"],
    ["codex", "usageLimitExceeded"],
    ["codex", "rateLimitExceeded"],
  ])("marks a %s %s refusal as a usage-limit pause", (provider, errorCode) => {
    const limited = {
      ...completed,
      payload: { state: "failed", provider, errorCode, errorMessage: "Limit reached." },
    };
    expect(deriveWorkLogEntries([limited], turnId)[0]?.turnFailure).toMatchObject({
      provider,
      errorCode,
      usageLimit: true,
    });
  });

  it("keeps other provider failures as interruptions", () => {
    const overloaded = {
      ...completed,
      payload: { state: "failed", errorCode: "server_overloaded" },
    };
    expect(deriveWorkLogEntries([overloaded], turnId)[0]?.turnFailure?.usageLimit).toBeUndefined();
  });

  it("keeps an idle connection error as runtime feedback without claiming task failure", () => {
    const idleError = { ...failure, turnId: null, payload: { message: "Connection lost" } };
    const entries = deriveWorkLogEntries([idleError], undefined);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.turnFailure).toBeUndefined();
  });

  it("does not duplicate a scoped completion with a subsequent unscoped runtime error", () => {
    const unscopedError = { ...failure, turnId: null, sequence: 4 };
    const failures = deriveWorkLogEntries([completed, unscopedError], turnId).filter(
      (entry) => entry.turnFailure,
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]?.turnId).toBe(turnId);
  });

  it("does not turn an ambiguous completion into a per-turn task failure", () => {
    expect(
      deriveWorkLogEntries([{ ...completed, turnId: null }], turnId).some(
        (entry) => entry.turnFailure,
      ),
    ).toBe(false);
  });

  it("keeps a failed-turn notice outside folded progress messages after another turn starts", () => {
    const startedAt = "2026-10-05T08:00:00.000Z";
    const progressAt = "2026-10-05T08:05:00.000Z";
    const failedAt = "2026-10-05T08:10:40.000Z";
    const nextAt = "2026-10-05T08:12:00.000Z";
    const messages = [
      {
        id: MessageId.makeUnsafe("request"),
        role: "user" as const,
        text: "Review the PRs",
        createdAt: startedAt,
        streaming: false,
        turnId,
      },
      {
        id: MessageId.makeUnsafe("progress"),
        role: "assistant" as const,
        text: "Preparing worktrees",
        createdAt: progressAt,
        completedAt: progressAt,
        streaming: false,
        turnId,
      },
      {
        id: MessageId.makeUnsafe("next-request"),
        role: "user" as const,
        text: "Continue",
        createdAt: nextAt,
        streaming: false,
        turnId: TurnId.makeUnsafe("next-turn"),
      },
    ];
    const entries = deriveWorkLogEntries(
      [
        { ...failure, createdAt: failedAt },
        { ...completed, createdAt: failedAt },
      ],
      TurnId.makeUnsafe("next-turn"),
    );
    const rows = deriveMessagesTimelineRows({
      timelineEntries: deriveTimelineEntries(messages, [], entries),
      isWorking: true,
      activeTurnId: TurnId.makeUnsafe("next-turn"),
      collapseFinishedTurns: true,
      worktreeSetup: null,
      worktreeSetupOpen: false,
      activeTurnStartedAt: nextAt,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });
    expect(rows.filter((row) => row.kind === "work")).toMatchObject([
      { groupedEntries: [{ turnId, turnFailure: { cause } }] },
    ]);
  });
});

describe("edit-and-resend after a turn fails before output", () => {
  const promptId = MessageId.makeUnsafe("failed-prompt");
  const prompt = {
    id: promptId,
    role: "user" as const,
    text: "do the thing",
    turnId: null,
    streaming: false,
    source: "native" as const,
    createdAt: failure.createdAt,
    updatedAt: failure.createdAt,
  };
  const session = (status: "running" | "error", updatedAt: string) => ({
    threadId: makeThread().id,
    status,
    providerName: "codex",
    runtimeMode: "full-access" as const,
    activeTurnId: status === "running" ? turnId : null,
    lastError: status === "error" ? cause : null,
    updatedAt,
  });
  const editTarget = (thread: ReturnType<typeof makeThread>) =>
    resolveLatestTailUserMessageEditTarget({
      messages: thread.messages,
      activeTurnId: null,
      failedTailTurn: failedTailTurnHintFor(thread.latestTurn),
    });

  it("keeps the failed turn's request link when the thread is loaded from a snapshot", () => {
    const incoming = makeReadModelThread({
      messages: [prompt],
      latestTurn: {
        turnId,
        state: "error",
        requestedAt: failure.createdAt,
        startedAt: failure.createdAt,
        completedAt: completed.createdAt,
        pendingMessageId: promptId,
        assistantMessageId: null,
      },
    });
    const loaded = normalizeThreadFromReadModel(JSON.parse(JSON.stringify(incoming)), undefined);
    expect(loaded.latestTurn?.pendingMessageId).toBe(promptId);
    expect(editTarget(loaded)).toMatchObject({ editable: true, removedTurnIds: [turnId] });
    const replay = normalizeThreadFromReadModel(JSON.parse(JSON.stringify(incoming)), loaded);
    expect(replay.latestTurn).toBe(loaded.latestTurn);
  });

  it("keeps the request link through a live turn that starts and then fails", () => {
    const initial = makeThread({ pendingTurnStartMessageId: promptId });
    const state = applyOrchestrationEvents(makeState(initial), [
      makeDomainEvent("thread.session-set", {
        threadId: initial.id,
        session: session("running", "2026-10-05T08:10:00.000Z"),
      }),
      makeDomainEvent("thread.session-set", {
        threadId: initial.id,
        session: session("error", "2026-10-05T08:10:05.000Z"),
      }),
    ]);
    const thread = threadsOf(state)[0]!;
    expect(thread.latestTurn).toMatchObject({
      turnId,
      state: "error",
      assistantMessageId: null,
      pendingMessageId: promptId,
    });
  });

  it("takes the request link from a shell update that changes nothing else on the turn", () => {
    const latestTurn = {
      turnId,
      state: "error" as const,
      requestedAt: failure.createdAt,
      startedAt: failure.createdAt,
      completedAt: completed.createdAt,
      assistantMessageId: null,
    };
    const initial = makeThread({ messages: [prompt], latestTurn });
    const state = applyShellEvent(makeState(initial), {
      kind: "thread-upserted",
      thread: makeReadModelThread({
        messages: [prompt],
        latestTurn: { ...latestTurn, pendingMessageId: promptId },
      }),
      sequence: 20,
    });
    const thread = threadsOf(state)[0]!;
    expect(thread.latestTurn?.pendingMessageId).toBe(promptId);
    expect(editTarget(thread)).toMatchObject({ editable: true, removedTurnIds: [turnId] });
  });
});
