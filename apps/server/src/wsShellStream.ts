import {
  ThreadId,
  WsRpcError,
  type OrchestrationEvent,
  type OrchestrationShellSnapshot,
  type OrchestrationShellStreamEvent,
  type OrchestrationShellStreamItem,
  type OrchestrationShellWireStreamItem,
} from "@synara/contracts";
import { createCompactShellStreamEncoder } from "@synara/shared/wsCompactWire";
import { Effect, Option } from "effect";
import type { ProjectionSnapshotQueryShape } from "./orchestration/Services/ProjectionSnapshotQuery";
import type { SnapshotLiveStreamItem } from "./wsSnapshotLiveStream";

export function makeShellStreamProjector(
  projectionReadModelQuery: Pick<
    ProjectionSnapshotQueryShape,
    "getSpaceShellById" | "getProjectShellById" | "getThreadShellById"
  >,
  compact: boolean,
) {
  const encoder = compact ? createCompactShellStreamEncoder() : null;
  const encode = (item: OrchestrationShellStreamItem): OrchestrationShellWireStreamItem =>
    encoder ? encoder.encode(item) : item;

  // A missing row can be legitimate after deletion. A failed read must abort
  // the whole batch before the encoder or the client advances its cursor.
  const requireSnapshot = () =>
    new WsRpcError({
      code: "ORCHESTRATION_RESNAPSHOT_REQUIRED",
      retryable: true,
      message:
        "Failed to read the workspace projection. Restart the shell stream for a fresh snapshot.",
    });

  const toShellStreamEvent = (
    event: OrchestrationEvent,
  ): Effect.Effect<Option.Option<OrchestrationShellStreamEvent>, WsRpcError> => {
    switch (event.type) {
      case "space.created":
      case "space.meta-updated":
        return projectionReadModelQuery.getSpaceShellById(event.payload.spaceId).pipe(
          Effect.map((space) =>
            Option.map(space, (nextSpace) => ({
              kind: "space-upserted" as const,
              sequence: event.sequence,
              space: nextSpace,
            })),
          ),
          Effect.mapError(requireSnapshot),
        );
      case "space.order-updated":
        return Effect.succeed(
          Option.some({
            kind: "space-order-updated" as const,
            sequence: event.sequence,
            orderedSpaceIds: event.payload.orderedSpaceIds,
          }),
        );
      case "space.deleted":
        return Effect.succeed(
          Option.some({
            kind: "space-removed" as const,
            sequence: event.sequence,
            spaceId: event.payload.spaceId,
            updatedAt: event.payload.deletedAt,
          }),
        );
      case "project.created":
      case "project.meta-updated":
        return projectionReadModelQuery.getProjectShellById(event.payload.projectId).pipe(
          Effect.map((project) =>
            Option.map(project, (nextProject) => ({
              kind: "project-upserted" as const,
              sequence: event.sequence,
              project: nextProject,
            })),
          ),
          Effect.mapError(requireSnapshot),
        );
      case "project.deleted":
        return Effect.succeed(
          Option.some({
            kind: "project-removed" as const,
            sequence: event.sequence,
            projectId: event.payload.projectId,
          }),
        );
      case "thread.deleted":
        return Effect.succeed(
          Option.some({
            kind: "thread-removed" as const,
            sequence: event.sequence,
            threadId: event.payload.threadId,
          }),
        );
      default:
        if (event.aggregateKind !== "thread") return Effect.succeed(Option.none());
        return projectionReadModelQuery
          .getThreadShellById(ThreadId.makeUnsafe(String(event.aggregateId)), {
            includeLatestReplyPreview: true,
          })
          .pipe(
            Effect.map((thread) =>
              Option.map(thread, (nextThread) => ({
                kind: "thread-upserted" as const,
                sequence: event.sequence,
                thread: nextThread,
              })),
            ),
            Effect.mapError(requireSnapshot),
          );
    }
  };

  return (
    item: SnapshotLiveStreamItem<OrchestrationShellSnapshot>,
  ): Effect.Effect<Option.Option<OrchestrationShellWireStreamItem>, WsRpcError> => {
    switch (item.kind) {
      case "preview":
        return Effect.succeed(Option.none());
      case "snapshot":
        return Effect.succeed(Option.some(encode(item)));
      case "event":
        return Effect.map(toShellStreamEvent(item.event), Option.map(encode));
      case "replay":
        return Effect.forEach(item.events, toShellStreamEvent).pipe(
          Effect.map((resolved) =>
            Option.some(
              encode({
                kind: "replay",
                events: resolved.filter(Option.isSome).map((entry) => entry.value),
                highWaterSequence: item.highWaterSequence,
              }),
            ),
          ),
        );
    }
  };
}
