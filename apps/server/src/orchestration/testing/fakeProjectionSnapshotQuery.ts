import { Effect } from "effect";

import type { ProjectionSnapshotQueryShape } from "../Services/ProjectionSnapshotQuery.ts";

export function fakeProjectionSnapshotQuery(
  overrides: Partial<ProjectionSnapshotQueryShape> = {},
): ProjectionSnapshotQueryShape {
  const unused = (): never => Effect.die("unused") as never;
  return {
    getCommandReadModel: unused,
    getSnapshot: unused,
    getCounts: unused,
    getSnapshotSequence: unused,
    listStaleInFlightThreadIds: unused,
    listStaleInFlightThreadPage: unused,
    listManagedWorktreeThreads: unused,
    getShellSnapshot: unused,
    getActiveProjectByWorkspaceRoot: unused,
    getProjectShellById: unused,
    getProjectShellsByIds: unused,
    getSpaceShellById: unused,
    getFirstActiveThreadIdByProjectId: unused,
    getThreadCheckpointContext: unused,
    getThreadTurnDiffContext: unused,
    getLatestTurnByThreadId: unused,
    listGeneratedImageActivitiesByTurn: unused,
    listTaskLifecycleActivitiesByThreads: unused,
    getFullThreadDiffContext: unused,
    getThreadShellById: unused,
    getThreadShellsByIds: unused,
    threadIdExistsIncludingDeleted: unused,
    findSyntheticSubagentParentThread: unused,
    getThreadDetailById: unused,
    getThreadRestartContextById: unused,
    listThreadWebsiteActivities: unused,
    getThreadDetailWithoutActivitiesById: unused,
    getThreadMentionContextById: unused,
    getThreadDetailForExportById: unused,
    readThreadForRemoteHandoff: unused,
    getThreadDetailSnapshotById: unused,
    ...overrides,
  };
}
