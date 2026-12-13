import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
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

type ReadModelThread = OrchestrationReadModel["threads"][number];

function makeThread(input: {
  id: ThreadId;
  parentThreadId?: ThreadId;
  archivedAt?: string;
  deletedAt?: string;
  overrides?: Partial<ReadModelThread>;
}): ReadModelThread {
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
    ...input.overrides,
  };
}

function makeLatestTurn(state: "running" | "completed"): ReadModelThread["latestTurn"] {
  return {
    turnId: TurnId.makeUnsafe(`turn-${state}`),
    state,
    requestedAt: NOW,
    startedAt: NOW,
    completedAt: state === "completed" ? NOW : null,
    assistantMessageId: null,
  };
}

// A thread the parent created with synara_create_thread(s) that has finished a turn.
function makeCreatedThread(
  id: string,
  overrides: Partial<ReadModelThread> = {},
  creatorId: ThreadId = PARENT_THREAD_ID,
): ReadModelThread {
  return makeThread({
    id: ThreadId.makeUnsafe(id),
    overrides: {
      creationSource: "synara_mcp",
      sourceThreadId: creatorId,
      latestTurn: makeLatestTurn("completed"),
      ...overrides,
    },
  });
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
  it("rejects deleting a child archived while a sidebar family delete was in flight", async () => {
    const command = {
      type: "thread.delete" as const,
      commandId: CommandId.makeUnsafe("delete-child"),
      threadId: CHILD_THREAD_ID,
    };
    const readModel = makeReadModel([makeThread({ id: CHILD_THREAD_ID, archivedAt: NOW })]);

    await expect(
      Effect.runPromise(
        decideOrchestrationCommand({
          command: { ...command, requireActive: true },
          readModel,
        }),
      ),
    ).rejects.toThrow("already archived");
    await expect(
      Effect.runPromise(decideOrchestrationCommand({ command, readModel })),
    ).resolves.toMatchObject({ type: "thread.deleted" });
  });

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

  describe("agent-created children", () => {
    const EARLIER = "2026-07-25T17:00:00.000Z";

    function archive(threads: ReadModelThread[], includeAgentCreatedChildren?: boolean) {
      return Effect.runPromise(
        decideOrchestrationCommand({
          command: {
            type: "thread.archive",
            commandId: CommandId.makeUnsafe("cmd-archive-creator"),
            threadId: PARENT_THREAD_ID,
            ...(includeAgentCreatedChildren !== undefined ? { includeAgentCreatedChildren } : {}),
          },
          readModel: makeReadModel(threads),
        }),
      );
    }

    it("archives idle children and their subtrees when the user archive asks for it", async () => {
      const result = await archive(
        [
          makeThread({ id: PARENT_THREAD_ID }),
          makeCreatedThread("created-a"),
          makeCreatedThread("created-b"),
          makeCreatedThread("created-a-nested", {}, ThreadId.makeUnsafe("created-a")),
          makeThread({
            id: ThreadId.makeUnsafe("subagent:created-a:helper"),
            parentThreadId: ThreadId.makeUnsafe("created-a"),
          }),
          makeThread({ id: UNRELATED_THREAD_ID }),
        ],
        true,
      );

      const events = result as Omit<OrchestrationEvent, "sequence">[];
      expect(events.every((event) => event.type === "thread.archived")).toBe(true);
      // One instant for the whole family: restore matches on it.
      expect(
        new Set(events.map((event) => (event.payload as { archivedAt: string }).archivedAt)).size,
      ).toBe(1);
      expect(eventThreadIds(result)).toEqual([
        "created-a",
        "created-b",
        "subagent:created-a:helper",
        "created-a-nested",
        PARENT_THREAD_ID,
      ]);
    });

    it("leaves children alone without the flag, as retention and agent archives send it", async () => {
      const threads = [makeThread({ id: PARENT_THREAD_ID }), makeCreatedThread("created-a")];

      expect(eventThreadIds(await archive(threads))).toEqual([PARENT_THREAD_ID]);
      expect(eventThreadIds(await archive(threads, false))).toEqual([PARENT_THREAD_ID]);
    });

    it("skips children that would lose work or that the user kept, with their subtrees", async () => {
      const result = await archive(
        [
          makeThread({ id: PARENT_THREAD_ID }),
          makeCreatedThread("created-idle"),
          makeCreatedThread("created-pinned", { isPinned: true }),
          makeCreatedThread("created-snoozed", { snoozedUntil: "2026-07-26T09:00:00.000Z" }),
          makeCreatedThread("created-running", { latestTurn: makeLatestTurn("running") }),
          // Never ran a turn: a Kanban draft waiting on the board.
          makeCreatedThread("created-kanban-draft", { latestTurn: null }),
          makeCreatedThread("created-approval", { hasPendingApprovals: true }),
          makeCreatedThread("created-cache-review", {
            claudeCacheReview: {
              reviewId: "cache-review-1",
              messageId: MessageId.makeUnsafe("held-message"),
              sourceEventSequence: 8,
              assessment: { observedAt: NOW, state: "likely-expired", source: "session-start" },
              status: "pending",
              createdAt: NOW,
            },
          }),
          makeCreatedThread("created-input", { hasPendingUserInput: true }),
          makeCreatedThread("created-other-project", {
            projectId: ProjectId.makeUnsafe("project-elsewhere"),
          }),
          makeCreatedThread("created-archived", { archivedAt: EARLIER }),
          makeCreatedThread("created-deleted", { deletedAt: EARLIER }),
          // Reached only through the pinned child, so it stays with it.
          makeCreatedThread("created-under-pinned", {}, ThreadId.makeUnsafe("created-pinned")),
        ],
        true,
      );

      expect(eventThreadIds(result)).toEqual(["created-idle", PARENT_THREAD_ID]);
    });

    it("restores only the children archived together with the creator", async () => {
      const result = await Effect.runPromise(
        decideOrchestrationCommand({
          command: {
            type: "thread.unarchive",
            commandId: CommandId.makeUnsafe("cmd-unarchive-creator"),
            threadId: PARENT_THREAD_ID,
          },
          readModel: makeReadModel([
            makeThread({ id: PARENT_THREAD_ID, archivedAt: NOW }),
            makeCreatedThread("created-with-parent", { archivedAt: NOW }),
            makeCreatedThread(
              "created-nested",
              { archivedAt: NOW },
              ThreadId.makeUnsafe("created-with-parent"),
            ),
            // Archived on its own before the parent: the user put it away.
            makeCreatedThread("created-earlier", { archivedAt: EARLIER }),
            makeCreatedThread(
              "created-under-earlier",
              { archivedAt: NOW },
              ThreadId.makeUnsafe("created-earlier"),
            ),
            // Left out of the archive (busy at the time) and still active.
            makeCreatedThread("created-active"),
          ]),
        }),
      );

      const events = result as Omit<OrchestrationEvent, "sequence">[];
      expect(events.every((event) => event.type === "thread.unarchived")).toBe(true);
      expect(eventThreadIds(result)).toEqual([
        "created-with-parent",
        "created-nested",
        PARENT_THREAD_ID,
      ]);
    });
  });
});
