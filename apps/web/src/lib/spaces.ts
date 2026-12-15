import {
  SPACE_PROJECTS_ASSIGN_MAX_COUNT,
  type NativeApi,
  type ProjectId,
  type SpaceIconName,
  type SpaceId,
} from "@synara/contracts";

import type { Project } from "~/types";
import { isHomeChatContainerProject } from "~/lib/chatProjects";
import { isGroupContainerProject } from "~/lib/groupProjects";
import type { ServerWorkspacePaths } from "~/lib/serverWorkspacePaths";
import { newCommandId, newSpaceId } from "~/lib/utils";
import { useStore } from "~/store";
import { requestShellSnapshotRefresh } from "~/routeRestoreRefreshCoordinator";

type PendingProjectSpaceMove = {
  readonly spaceId: SpaceId | null;
  readonly receipt: Promise<{ readonly sequence: number }>;
};
const pendingProjectSpaceMoves = new Map<ProjectId, PendingProjectSpaceMove>();

async function trackProjectSpaceMove(
  projectIds: readonly ProjectId[],
  spaceId: SpaceId | null,
  receipt: Promise<{ readonly sequence: number }>,
): Promise<void> {
  const move = { spaceId, receipt };
  const previousMoves = projectIds.map((projectId) => pendingProjectSpaceMoves.get(projectId));
  for (const projectId of projectIds) pendingProjectSpaceMoves.set(projectId, move);
  try {
    await receipt;
  } catch (error) {
    for (const [index, projectId] of projectIds.entries()) {
      if (pendingProjectSpaceMoves.get(projectId) === move) {
        const previous = previousMoves[index];
        if (previous) pendingProjectSpaceMoves.set(projectId, previous);
        else pendingProjectSpaceMoves.delete(projectId);
      }
    }
    throw error;
  }
}

export async function reconcilePendingProjectSpaceMoves(): Promise<boolean> {
  const moves = [...pendingProjectSpaceMoves];
  if (moves.length === 0) return true;
  const receipts = await Promise.allSettled(moves.map(([, move]) => move.receipt));
  const projectById = new Map(useStore.getState().projects.map((project) => [project.id, project]));
  const needsRefresh = moves.some(
    ([projectId, move], index) =>
      receipts[index]?.status === "fulfilled" &&
      pendingProjectSpaceMoves.get(projectId) === move &&
      (!projectById.has(projectId) ||
        (projectById.get(projectId)?.spaceId ?? null) !== move.spaceId),
  );
  if (needsRefresh) {
    try {
      const minSequence = Math.max(
        ...receipts.flatMap((receipt) =>
          receipt.status === "fulfilled" ? [receipt.value.sequence] : [],
        ),
      );
      if (!(await requestShellSnapshotRefresh(minSequence))) return false;
    } catch {
      return false;
    }
  }
  for (const [projectId, move] of moves) {
    if (pendingProjectSpaceMoves.get(projectId) === move) {
      pendingProjectSpaceMoves.delete(projectId);
    }
  }
  return pendingProjectSpaceMoves.size === 0;
}

export function isOrdinarySpaceProject(
  project: Project | null | undefined,
  paths: ServerWorkspacePaths,
): project is Project {
  return (
    project?.kind === "project" &&
    !isHomeChatContainerProject(project, paths) &&
    !isGroupContainerProject(project, paths)
  );
}

export async function createSpace(input: {
  api: NativeApi;
  name: string;
  icon: SpaceIconName;
}): Promise<{ spaceId: SpaceId; sequence: number }> {
  const spaceId = newSpaceId();
  const receipt = await input.api.orchestration.dispatchCommand({
    type: "space.create",
    commandId: newCommandId(),
    spaceId,
    name: input.name,
    icon: input.icon,
    createdAt: new Date().toISOString(),
  });
  return { spaceId, sequence: receipt.sequence };
}

/** Undefined fields are not sent, so an icon-only edit cannot collide with a concurrent rename from another window. */
export async function updateSpace(input: {
  api: NativeApi;
  spaceId: SpaceId;
  name?: string | undefined;
  icon?: SpaceIconName | undefined;
}): Promise<void> {
  await input.api.orchestration.dispatchCommand({
    type: "space.meta.update",
    commandId: newCommandId(),
    spaceId: input.spaceId,
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.icon !== undefined ? { icon: input.icon } : {}),
  });
}

export async function deleteSpace(input: { api: NativeApi; spaceId: SpaceId }): Promise<void> {
  await input.api.orchestration.dispatchCommand({
    type: "space.delete",
    commandId: newCommandId(),
    spaceId: input.spaceId,
  });
}

export async function reorderSpaces(input: {
  api: NativeApi;
  movedSpaceId: SpaceId;
  orderedSpaceIds: ReadonlyArray<SpaceId>;
}): Promise<void> {
  await input.api.orchestration.dispatchCommand({
    type: "space.reorder",
    commandId: newCommandId(),
    spaceId: input.movedSpaceId,
    orderedSpaceIds: [...input.orderedSpaceIds],
  });
}

export async function moveProjectToSpace(input: {
  api: NativeApi;
  projectId: ProjectId;
  spaceId: SpaceId | null;
}): Promise<void> {
  await trackProjectSpaceMove(
    [input.projectId],
    input.spaceId,
    input.api.orchestration.dispatchCommand({
      type: "project.meta.update",
      commandId: newCommandId(),
      projectId: input.projectId,
      spaceId: input.spaceId,
    }),
  );
}

export async function moveProjectsToSpace(input: {
  api: NativeApi;
  projectIds: ReadonlyArray<ProjectId>;
  spaceId: SpaceId;
}): Promise<{ failedProjectIds: ProjectId[] }> {
  for (
    let offset = 0;
    offset < input.projectIds.length;
    offset += SPACE_PROJECTS_ASSIGN_MAX_COUNT
  ) {
    const chunk = input.projectIds.slice(offset, offset + SPACE_PROJECTS_ASSIGN_MAX_COUNT);
    try {
      await trackProjectSpaceMove(
        chunk,
        input.spaceId,
        input.api.orchestration.dispatchCommand({
          type: "space.projects.assign",
          commandId: newCommandId(),
          spaceId: input.spaceId,
          projectIds: chunk,
        }),
      );
    } catch {
      const remainingProjectIds = input.projectIds.slice(offset);
      // A transport error can race a committed command; re-read the shell before offering a retry.
      try {
        const snapshot = await input.api.orchestration.getShellSnapshot();
        const projectById = new Map(snapshot.projects.map((project) => [project.id, project]));
        return {
          failedProjectIds: remainingProjectIds.filter((projectId) => {
            const project = projectById.get(projectId);
            return project !== undefined && project.spaceId !== input.spaceId;
          }),
        };
      } catch {
        return { failedProjectIds: remainingProjectIds };
      }
    }
  }
  return { failedProjectIds: [] };
}
