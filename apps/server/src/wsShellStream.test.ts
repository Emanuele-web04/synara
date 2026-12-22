import { EventId, ProjectId, SpaceId, ThreadId, type OrchestrationEvent } from "@synara/contracts";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";
import { PersistenceSqlError } from "./persistence/Errors";
import { makeShellStreamProjector } from "./wsShellStream";

const updatedAt = "2026-12-15T00:00:00.000Z";
const projectId = ProjectId.makeUnsafe("active");
const spaceId = SpaceId.makeUnsafe("space");
const threadId = ThreadId.makeUnsafe("thread");
const base = {
  occurredAt: updatedAt,
  commandId: null,
  causationEventId: null,
  correlationId: null,
  metadata: {},
};
const removed: OrchestrationEvent = {
  ...base,
  eventId: EventId.makeUnsafe("remove"),
  aggregateKind: "project",
  aggregateId: ProjectId.makeUnsafe("old"),
  type: "project.deleted",
  sequence: 20,
  payload: { projectId: ProjectId.makeUnsafe("old"), deletedAt: updatedAt },
};
const updated: OrchestrationEvent = {
  ...base,
  eventId: EventId.makeUnsafe("update"),
  aggregateKind: "project",
  aggregateId: projectId,
  type: "project.meta-updated",
  sequence: 21,
  payload: { projectId, title: "Renamed", updatedAt },
};
const replay = { kind: "replay", events: [removed, updated], highWaterSequence: 21 } as const;

describe("shell stream projection", () => {
  const failRead = () =>
    Effect.fail(new PersistenceSqlError({ operation: "shell", detail: "read failed" }));
  const query = {
    getProjectShellById: failRead,
    getThreadShellById: failRead,
    getSpaceShellById: failRead,
  };

  it.each([false, true])(
    "rejects a partial replay without advancing the cursor (compact=%s)",
    async (compact) => {
      const project = makeShellStreamProjector(query, compact);
      await expect(Effect.runPromise(Effect.flip(project(replay)))).resolves.toMatchObject({
        code: "ORCHESTRATION_RESNAPSHOT_REQUIRED",
        retryable: true,
      });
    },
  );

  it.each([
    {
      type: "space.meta-updated",
      aggregateKind: "space",
      aggregateId: spaceId,
      payload: { spaceId, updatedAt },
    },
    {
      type: "thread.meta-updated",
      aggregateKind: "thread",
      aggregateId: threadId,
      payload: { threadId, updatedAt },
    },
  ] as const)("requests a snapshot when a live $type read fails", async (event) => {
    const project = makeShellStreamProjector(query, true);
    const result = project({
      kind: "event",
      event: { ...base, ...event, eventId: EventId.makeUnsafe("live"), sequence: 22 },
    });
    await expect(Effect.runPromise(Effect.flip(result))).resolves.toMatchObject({
      code: "ORCHESTRATION_RESNAPSHOT_REQUIRED",
      retryable: true,
    });
  });

  it("allows an absent row when a later delete has already been projected", async () => {
    const project = makeShellStreamProjector(
      { ...query, getProjectShellById: () => Effect.succeed(Option.none()) },
      false,
    );
    const result = await Effect.runPromise(project(replay));
    expect(Option.getOrThrow(result)).toEqual({
      kind: "replay",
      events: [{ kind: "project-removed", sequence: 20, projectId: "old" }],
      highWaterSequence: 21,
    });
  });
});
