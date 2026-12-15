import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
  ProjectId,
  ThreadId,
  TurnId,
  type OrchestrationReadModel,
  type OrchestrationThread,
  type ProviderReviewTarget,
} from "@synara/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { decideOrchestrationCommand } from "./decider.ts";
import { STEER_TARGET_TURN_NOT_RUNNING } from "./Errors.ts";

const NOW = "2026-12-15T10:00:00.000Z";
const THREAD_ID = ThreadId.makeUnsafe("thread");
const RUNNING_TURN = TurnId.makeUnsafe("running-turn");
const ENDED_TURN = TurnId.makeUnsafe("ended-turn");

function makeThread(activeTurnId: TurnId | null): OrchestrationThread {
  return {
    id: THREAD_ID,
    projectId: ProjectId.makeUnsafe("project"),
    parentThreadId: null,
    title: "Chat",
    modelSelection: { provider: "claudeAgent", model: "claude-sonnet-4-5" },
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    runtimeMode: "full-access",
    branch: null,
    worktreePath: null,
    createdAt: NOW,
    updatedAt: NOW,
    latestTurn: {
      turnId: activeTurnId ?? ENDED_TURN,
      state: activeTurnId ? "running" : "completed",
      requestedAt: NOW,
      startedAt: NOW,
      completedAt: activeTurnId ? null : NOW,
      assistantMessageId: null,
    },
    handoff: null,
    messages: [],
    session: {
      threadId: THREAD_ID,
      providerName: "claudeAgent",
      runtimeMode: "full-access",
      status: activeTurnId ? "running" : "ready",
      activeTurnId,
      lastError: null,
      updatedAt: NOW,
    },
    activities: [],
    proposedPlans: [],
    checkpoints: [],
    deletedAt: null,
  };
}

function decide(input: {
  activeTurnId: TurnId | null;
  dispatchMode: "queue" | "steer";
  expectedActiveTurnId?: TurnId;
  liveTurnId?: TurnId | null;
  reviewTarget?: ProviderReviewTarget;
}) {
  const readModel: OrchestrationReadModel = {
    snapshotSequence: 1,
    spaces: [],
    projects: [],
    threads: [makeThread(input.activeTurnId)],
    updatedAt: NOW,
  };
  return decideOrchestrationCommand({
    readModel,
    ...(input.liveTurnId !== undefined
      ? { readLiveSteerTurn: () => Effect.succeed(input.liveTurnId ?? undefined) }
      : {}),
    command: {
      type: "thread.turn.start",
      commandId: CommandId.makeUnsafe("send"),
      threadId: THREAD_ID,
      message: {
        messageId: MessageId.makeUnsafe("message"),
        role: "user",
        text: "Change direction",
        attachments: [],
      },
      dispatchMode: input.dispatchMode,
      ...(input.reviewTarget ? { reviewTarget: input.reviewTarget } : {}),
      runtimeMode: "full-access",
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      ...(input.expectedActiveTurnId ? { expectedActiveTurnId: input.expectedActiveTurnId } : {}),
      createdAt: NOW,
    },
  });
}

const eventTypes = async (input: Parameters<typeof decide>[0]) => {
  const decided = await Effect.runPromise(decide(input));
  return (Array.isArray(decided) ? decided : [decided]).map((event) => event.type);
};

describe("steer target turn", () => {
  it("accepts a steer into the turn it names", async () => {
    expect(
      await eventTypes({
        activeTurnId: RUNNING_TURN,
        dispatchMode: "steer",
        expectedActiveTurnId: RUNNING_TURN,
      }),
    ).toContain("thread.message-sent");
  });

  it.each([
    { name: "the run ended", activeTurnId: null },
    { name: "another turn is running", activeTurnId: RUNNING_TURN },
  ])("refuses a steer before recording its message when $name", async ({ activeTurnId }) => {
    const error = await Effect.runPromise(
      Effect.flip(
        decide({ activeTurnId, dispatchMode: "steer", expectedActiveTurnId: ENDED_TURN }),
      ),
    );
    expect(error).toMatchObject({
      _tag: "OrchestrationCommandInvariantError",
      commandType: "thread.turn.start",
      detail: STEER_TARGET_TURN_NOT_RUNNING,
    });
  });

  it.each([null, ENDED_TURN])(
    "refuses a stale projected steer when the runtime reports %s",
    async (liveTurnId) => {
      const error = await Effect.runPromise(
        Effect.flip(
          decide({
            activeTurnId: RUNNING_TURN,
            dispatchMode: "steer",
            expectedActiveTurnId: RUNNING_TURN,
            liveTurnId,
          }),
        ),
      );
      expect(error).toMatchObject({ detail: STEER_TARGET_TURN_NOT_RUNNING });
    },
  );

  it("rejects a native review on a guarded steer before recording the message", async () => {
    const error = await Effect.runPromise(
      Effect.flip(
        decide({
          activeTurnId: RUNNING_TURN,
          dispatchMode: "steer",
          expectedActiveTurnId: RUNNING_TURN,
          reviewTarget: { type: "uncommittedChanges" },
        }),
      ),
    );
    expect(error).toMatchObject({ commandType: "thread.turn.start" });
  });

  it("starts a new turn for a steer that names no turn, as before", async () => {
    expect(await eventTypes({ activeTurnId: null, dispatchMode: "steer" })).toContain(
      "thread.turn-start-requested",
    );
  });

  it("ignores the named turn on a queued follow-up", async () => {
    expect(
      await eventTypes({
        activeTurnId: null,
        dispatchMode: "queue",
        expectedActiveTurnId: ENDED_TURN,
      }),
    ).toContain("thread.turn-start-requested");
  });
});
