import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  ProjectId,
  ThreadId,
  TurnId,
  type OrchestrationEvent,
  type OrchestrationReadModel,
} from "@synara/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { decideOrchestrationCommand } from "./decider.ts";

const NOW = "2026-07-25T18:00:00.000Z";
const PARENT_THREAD_ID = ThreadId.makeUnsafe("thread-parent");
const CHILD_THREAD_ID = ThreadId.makeUnsafe("subagent:thread-parent:child");
const GRANDCHILD_THREAD_ID = ThreadId.makeUnsafe("subagent:child:grandchild");
const DELETED_CHILD_THREAD_ID = ThreadId.makeUnsafe("subagent:thread-parent:deleted");
const UNRELATED_THREAD_ID = ThreadId.makeUnsafe("thread-unrelated");

function makeThread(input: {
  id: ThreadId;
  parentThreadId?: ThreadId;
  archivedAt?: string;
  deletedAt?: string;
}): OrchestrationReadModel["threads"][number] {
  return {
    id: input.id,
    projectId: ProjectId.makeUnsafe("project-archive"),
    title: `Thread ${input.id}`,
    modelSelection: {
      provider: "claudeAgent",
      model: "claude-opus-4-6",
      supportsAutoMode: true,
    },
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    runtimeMode: "auto",
    branch: null,
    worktreePath: null,
    createdAt: NOW,
    updatedAt: NOW,
    latestTurn: null,
    handoff: null,
    messages: [],
    session: null,
    activities: [],
    proposedPlans: [],
    checkpoints: [],
    deletedAt: input.deletedAt ?? null,
    ...(input.parentThreadId !== undefined ? { parentThreadId: input.parentThreadId } : {}),
    ...(input.archivedAt !== undefined ? { archivedAt: input.archivedAt } : {}),
  };
}

function makeReadModel(
  threads: OrchestrationReadModel["threads"][number][],
): OrchestrationReadModel {
  return {
    snapshotSequence: 1,
    updatedAt: NOW,
    spaces: [],
    projects: [],
    threads,
  };
}

function eventThreadIds(result: unknown): ThreadId[] {
  const events = (Array.isArray(result) ? result : [result]) as Omit<
    OrchestrationEvent,
    "sequence"
  >[];
  return events.map((event) => (event.payload as { threadId: ThreadId }).threadId);
}

describe("decider thread archive cascade", () => {
  it("archives the subagent subtree together with the parent", async () => {
    const result = await Effect.runPromise(
      decideOrchestrationCommand({
        command: {
          type: "thread.archive",
          commandId: CommandId.makeUnsafe("cmd-archive-parent"),
          threadId: PARENT_THREAD_ID,
        },
        readModel: makeReadModel([
          makeThread({ id: PARENT_THREAD_ID }),
          makeThread({ id: CHILD_THREAD_ID, parentThreadId: PARENT_THREAD_ID }),
          makeThread({ id: GRANDCHILD_THREAD_ID, parentThreadId: CHILD_THREAD_ID }),
          makeThread({
            id: DELETED_CHILD_THREAD_ID,
            parentThreadId: PARENT_THREAD_ID,
            deletedAt: NOW,
          }),
          makeThread({ id: UNRELATED_THREAD_ID }),
        ]),
      }),
    );

    const events = result as Omit<OrchestrationEvent, "sequence">[];
    expect(events.every((event) => event.type === "thread.archived")).toBe(true);
    // Descendants first; the commanded thread comes last so the command receipt
    // records it as the aggregate.
    expect(eventThreadIds(result)).toEqual([
      CHILD_THREAD_ID,
      GRANDCHILD_THREAD_ID,
      PARENT_THREAD_ID,
    ]);
  });

  it("skips subagent threads that are already archived", async () => {
    const result = await Effect.runPromise(
      decideOrchestrationCommand({
        command: {
          type: "thread.archive",
          commandId: CommandId.makeUnsafe("cmd-archive-parent-partial"),
          threadId: PARENT_THREAD_ID,
        },
        readModel: makeReadModel([
          makeThread({ id: PARENT_THREAD_ID }),
          makeThread({
            id: CHILD_THREAD_ID,
            parentThreadId: PARENT_THREAD_ID,
            archivedAt: NOW,
          }),
        ]),
      }),
    );

    expect(eventThreadIds(result)).toEqual([PARENT_THREAD_ID]);
  });

  it("restores the archived subagent subtree together with the parent", async () => {
    const result = await Effect.runPromise(
      decideOrchestrationCommand({
        command: {
          type: "thread.unarchive",
          commandId: CommandId.makeUnsafe("cmd-unarchive-parent"),
          threadId: PARENT_THREAD_ID,
        },
        readModel: makeReadModel([
          makeThread({ id: PARENT_THREAD_ID, archivedAt: NOW }),
          makeThread({
            id: CHILD_THREAD_ID,
            parentThreadId: PARENT_THREAD_ID,
            archivedAt: NOW,
          }),
          // Never archived alongside the parent, so restore leaves it untouched.
          makeThread({ id: GRANDCHILD_THREAD_ID, parentThreadId: CHILD_THREAD_ID }),
        ]),
      }),
    );

    const events = result as Omit<OrchestrationEvent, "sequence">[];
    expect(events.every((event) => event.type === "thread.unarchived")).toBe(true);
    expect(eventThreadIds(result)).toEqual([CHILD_THREAD_ID, PARENT_THREAD_ID]);
  });
});

describe("decider parallel selection", () => {
  it("rejects mismatched members and an archive cascade into the source", async () => {
    const runId = "380a5e38-3b5a-4f53-be54-55b6c83b40ee";
    const sourceThreadId = ThreadId.makeUnsafe("parallel-source");
    const group = {
      runId,
      count: 2,
      baseCommit: "a".repeat(40),
      requestHash: "b".repeat(64),
    };
    const attempt = (index: number): OrchestrationReadModel["threads"][number] => ({
      ...makeThread({ id: ThreadId.makeUnsafe(`parallel-${runId}-${index}`) }),
      sourceThreadId,
      parallelRun: { ...group, index },
      latestTurn: {
        turnId: TurnId.makeUnsafe(`test-turn-${index}`),
        state: "completed",
        requestedAt: NOW,
        startedAt: NOW,
        completedAt: NOW,
        assistantMessageId: null,
      },
    });
    const winner = attempt(0);
    const loser = attempt(1);
    const source = makeThread({ id: sourceThreadId });

    for (const threads of [
      [winner, { ...loser, projectId: ProjectId.makeUnsafe("another-project") }, source],
      [winner, { ...loser, sourceThreadId: UNRELATED_THREAD_ID }, source],
      [winner, { ...loser, parallelRun: { ...group, index: 0 } }, source],
      [winner, loser, { ...source, parentThreadId: loser.id }],
    ]) {
      await expect(
        Effect.runPromise(
          decideOrchestrationCommand({
            command: {
              type: "thread.parallel-run.keep",
              commandId: CommandId.makeUnsafe("keep-invalid-group"),
              threadId: winner.id,
              runId,
            },
            readModel: makeReadModel(threads),
          }),
        ),
      ).rejects.toThrow("Wait for all attempts to finish or stop them before selecting one.");
    }
  });

  it("forgives an attempt thread that was deleted before the group is kept", async () => {
    const runId = "6d5f2a90-4a4b-4a1f-8f39-6b3f0d6f4e52";
    const sourceThreadId = ThreadId.makeUnsafe("parallel-source");
    const group = {
      runId,
      count: 3,
      baseCommit: "a".repeat(40),
      requestHash: "b".repeat(64),
    };
    const attempt = (
      index: number,
      options: { deletedAt?: string; turnState?: "completed" | "running" } = {},
    ): OrchestrationReadModel["threads"][number] => ({
      ...makeThread({
        id: ThreadId.makeUnsafe(`parallel-${runId}-${index}`),
        ...(options.deletedAt !== undefined ? { deletedAt: options.deletedAt } : {}),
      }),
      sourceThreadId,
      parallelRun: { ...group, index },
      latestTurn: {
        turnId: TurnId.makeUnsafe(`test-turn-${index}`),
        state: options.turnState ?? "completed",
        requestedAt: NOW,
        startedAt: NOW,
        completedAt: NOW,
        assistantMessageId: null,
      },
    });
    const winner = attempt(0);
    // A deleted attempt can never finish or be stopped, so a group that waits on
    // it would refuse every later selection forever.
    const departed = attempt(2, { deletedAt: NOW, turnState: "running" });

    const result = await Effect.runPromise(
      decideOrchestrationCommand({
        command: {
          type: "thread.parallel-run.keep",
          commandId: CommandId.makeUnsafe("keep-after-attempt-delete"),
          threadId: winner.id,
          runId,
        },
        readModel: makeReadModel([
          winner,
          attempt(1),
          departed,
          makeThread({ id: sourceThreadId }),
        ]),
      }),
    );

    const events = result as Omit<OrchestrationEvent, "sequence">[];
    expect(events.every((event) => event.type === "thread.archived")).toBe(true);
    expect(eventThreadIds(result)).toEqual([attempt(1).id]);
  });

  it("still refuses a group whose attempt never arrived", async () => {
    const runId = "e5f0b3f7-9a4e-4d2c-8a17-0f4a5c6d7e81";
    const sourceThreadId = ThreadId.makeUnsafe("parallel-source");
    const group = {
      runId,
      count: 3,
      baseCommit: "a".repeat(40),
      requestHash: "b".repeat(64),
    };
    const attempt = (index: number): OrchestrationReadModel["threads"][number] => ({
      ...makeThread({ id: ThreadId.makeUnsafe(`parallel-${runId}-${index}`) }),
      sourceThreadId,
      parallelRun: { ...group, index },
      latestTurn: {
        turnId: TurnId.makeUnsafe(`test-turn-${index}`),
        state: "completed",
        requestedAt: NOW,
        startedAt: NOW,
        completedAt: NOW,
        assistantMessageId: null,
      },
    });

    await expect(
      Effect.runPromise(
        decideOrchestrationCommand({
          command: {
            type: "thread.parallel-run.keep",
            commandId: CommandId.makeUnsafe("keep-missing-attempt"),
            threadId: attempt(0).id,
            runId,
          },
          readModel: makeReadModel([attempt(0), attempt(1), makeThread({ id: sourceThreadId })]),
        }),
      ),
    ).rejects.toThrow("Wait for all attempts to finish or stop them before selecting one.");
  });
});
