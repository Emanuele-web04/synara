import type { OrchestrationThreadShell, ThreadId } from "@synara/contracts";
import { Effect, Option } from "effect";

import type { ProjectionSnapshotQueryShape } from "./Services/ProjectionSnapshotQuery.ts";

/** Lookup failures propagate so reactors never pick different lease keys; shell reads only, as consumers need just four fields. */
export function resolveProviderSessionThread(
  projectionSnapshotQuery: ProjectionSnapshotQueryShape,
  source: ThreadId | OrchestrationThreadShell,
) {
  return Effect.gen(function* () {
    let thread =
      typeof source === "string"
        ? Option.getOrNull(yield* projectionSnapshotQuery.getThreadShellById(source))
        : source;
    const visited = new Set<ThreadId>();
    while (thread && !visited.has(thread.id)) {
      visited.add(thread.id);
      const synthetic = thread.id.startsWith("subagent:");
      if (!synthetic && thread.session) return thread;
      const parent = thread.parentThreadId
        ? Option.getOrNull(yield* projectionSnapshotQuery.getThreadShellById(thread.parentThreadId))
        : synthetic
          ? Option.getOrNull(
              yield* projectionSnapshotQuery.findSyntheticSubagentParentThread(thread.id),
            )
          : null;
      if (!parent || visited.has(parent.id)) return thread;
      thread = parent;
    }
    return thread;
  });
}
