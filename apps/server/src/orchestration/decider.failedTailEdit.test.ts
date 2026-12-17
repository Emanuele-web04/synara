import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
  ProjectId,
  ThreadId,
  TurnId,
  type OrchestrationEvent,
  type OrchestrationLatestTurn,
  type OrchestrationReadModel,
  type OrchestrationSession,
} from "@synara/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { decideOrchestrationCommand } from "./decider.ts";

const NOW = "2026-07-19T00:00:00.000Z";
const THREAD_ID = ThreadId.makeUnsafe("thread-failed-tail-edit");
const MESSAGE_ID = MessageId.makeUnsafe("message-failed-tail");
const FAILED_TURN_ID = TurnId.makeUnsafe("turn-failed-tail");

function makeSession(): OrchestrationSession {
  return {
    threadId: THREAD_ID,
    status: "error",
    providerName: "codex",
    runtimeMode: "full-access",
    activeTurnId: null,
    lastError: "Model unavailable: opencode-go/hy4-flash-free",
    updatedAt: NOW,
  };
}

function makeLatestTurn(overrides: Partial<OrchestrationLatestTurn> = {}): OrchestrationLatestTurn {
  return {
    turnId: FAILED_TURN_ID,
    state: "error",
    requestedAt: NOW,
    startedAt: NOW,
    completedAt: NOW,
    pendingMessageId: MESSAGE_ID,
    assistantMessageId: null,
    ...overrides,
  };
}

function makeReadModel(
  input: {
    readonly latestTurn?: OrchestrationLatestTurn | null;
    readonly session?: OrchestrationSession | null;
  } = {},
): OrchestrationReadModel {
  return {
    snapshotSequence: 1,
    updatedAt: NOW,
    spaces: [],
    projects: [],
    threads: [
      {
        id: THREAD_ID,
        projectId: ProjectId.makeUnsafe("project-failed-tail-edit"),
        title: "Failed tail edit",
        modelSelection: {
          provider: "codex",
          model: "gpt-5-codex",
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "full-access",
        branch: null,
        worktreePath: null,
        createdAt: NOW,
        updatedAt: NOW,
        latestTurn: input.latestTurn === undefined ? makeLatestTurn() : input.latestTurn,
        handoff: null,
        messages: [
          {
            id: MESSAGE_ID,
            role: "user",
            text: "跟进一下",
            turnId: null,
            streaming: false,
            source: "native",
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
        session: input.session === undefined ? makeSession() : input.session,
        activities: [],
        proposedPlans: [],
        checkpoints: [],
        deletedAt: null,
      },
    ],
  };
}

function editAndResendCommand() {
  return {
    type: "thread.message.edit-and-resend" as const,
    commandId: CommandId.makeUnsafe("cmd-edit-failed-tail"),
    threadId: THREAD_ID,
    messageId: MESSAGE_ID,
    text: "跟进一下",
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    runtimeMode: "full-access" as const,
    createdAt: NOW,
  };
}

function decidedEvents(
  decided: OrchestrationEvent | ReadonlyArray<OrchestrationEvent>,
): ReadonlyArray<OrchestrationEvent> {
  return Array.isArray(decided) ? decided : [decided as OrchestrationEvent];
}

describe("failed tail turn edit decider", () => {
  it("rolls back the turn that failed before it produced assistant output", async () => {
    const decided = await Effect.runPromise(
      decideOrchestrationCommand({
        command: editAndResendCommand(),
        readModel: makeReadModel(),
      }),
    );
    const requested = decidedEvents(decided).find(
      (event) => event.type === "thread.message-edit-resend-requested",
    );
    expect(requested?.payload).toMatchObject({
      messageId: MESSAGE_ID,
      rollbackTurnCount: 1,
      removedTurnIds: [FAILED_TURN_ID],
    });
  });

  it("rejects the edit when the failed turn was started from another message", async () => {
    const error = await Effect.runPromise(
      Effect.flip(
        decideOrchestrationCommand({
          command: editAndResendCommand(),
          readModel: makeReadModel({
            latestTurn: makeLatestTurn({
              pendingMessageId: MessageId.makeUnsafe("message-other"),
            }),
          }),
        }),
      ),
    );
    expect(error).toMatchObject({
      _tag: "OrchestrationCommandInvariantError",
      commandType: "thread.message.edit-and-resend",
      detail:
        "Only the latest rollbackable user message can be edited and resent (missing-turn-metadata).",
    });
  });

  it("keeps rejecting edits when the failed turn already produced an assistant message", async () => {
    const error = await Effect.runPromise(
      Effect.flip(
        decideOrchestrationCommand({
          command: editAndResendCommand(),
          readModel: makeReadModel({
            latestTurn: makeLatestTurn({
              assistantMessageId: MessageId.makeUnsafe("assistant-failed-tail"),
            }),
          }),
        }),
      ),
    );
    expect(error).toMatchObject({
      _tag: "OrchestrationCommandInvariantError",
      detail:
        "Only the latest rollbackable user message can be edited and resent (missing-turn-metadata).",
    });
  });

  it("does not treat a running turn as a settled failure", async () => {
    const error = await Effect.runPromise(
      Effect.flip(
        decideOrchestrationCommand({
          command: editAndResendCommand(),
          readModel: makeReadModel({ latestTurn: makeLatestTurn({ state: "running" }) }),
        }),
      ),
    );
    expect(error).toMatchObject({ _tag: "OrchestrationCommandInvariantError" });
  });
});
