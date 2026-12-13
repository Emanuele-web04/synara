import {
  CommandId,
  EventId,
  ThreadId,
  TurnId,
  INLINE_VISUAL_ACTIVITY_KIND,
  type OrchestrationThreadActivity,
} from "@synara/contracts";
import { Effect } from "effect";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery";
import type { InlineVisualToolsInput } from "./inlineVisualTools";
import { gatewayIsoNow as isoNow } from "./creationUtils";

export type VisualInputs = InlineVisualToolsInput & {
  activities: (threadId: string) => Effect.Effect<readonly OrchestrationThreadActivity[], unknown>;
};

export function inlineVisualActivityId(visualId: string): EventId {
  return EventId.makeUnsafe(`gateway:${visualId.slice(4)}:inline-visual`);
}

// Agent writes and explicit creator conversions use the same durable event path.
export function makeVisualInputs(
  attachmentsDir: string,
  orchestrationEngine: Pick<OrchestrationEngineShape, "dispatch">,
  snapshotQuery: Pick<ProjectionSnapshotQueryShape, "listThreadWebsiteActivities">,
): VisualInputs {
  return {
    attachmentsDir,
    activities: (threadId) =>
      snapshotQuery.listThreadWebsiteActivities(ThreadId.makeUnsafe(threadId)),
    appendVisualActivity: ({ threadId, turnId, digest, payload }) => {
      const { artifactId, artifactOwnerScope, converted, shareRequested, ...visual } = payload;
      const createdAt = isoNow();
      return orchestrationEngine
        .dispatch({
          type: "thread.activity.append",
          commandId: CommandId.makeUnsafe(`agent:${digest}:inline-visual`),
          threadId: ThreadId.makeUnsafe(threadId),
          activity: {
            id: inlineVisualActivityId(payload.visualId),
            tone: "info",
            kind: INLINE_VISUAL_ACTIVITY_KIND,
            summary:
              payload.format === "website"
                ? `Website: ${payload.title}`
                : artifactId
                  ? "Artifact"
                  : `Visual: ${payload.title}`,
            // Spelled out: the activity payload is JSON, which has no optional fields.
            payload: {
              ...visual,
              format: visual.format ?? "html",
              ...(artifactId ? { artifactId } : {}),
              ...(artifactOwnerScope ? { artifactOwnerScope } : {}),
              ...(converted ? { converted } : {}),
              ...(shareRequested ? { shareRequested } : {}),
            },
            turnId: TurnId.makeUnsafe(turnId),
            createdAt,
          },
          createdAt,
        })
        .pipe(
          Effect.asVoid,
          // An identical retry reuses the command id with a later timestamp. The
          // first attempt already recorded this visual, so the retry succeeds.
          Effect.catchTag("OrchestrationCommandIdentityCollisionError", () => Effect.void),
        );
    },
  };
}
