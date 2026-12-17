import { type ProjectId, type ThreadId } from "@synara/contracts";
import { isWorkspaceRootWithin, workspaceRootsEqual } from "@synara/shared/threadWorkspace";
import { isGroupContainerKind } from "@synara/shared/projectContainers";

import { GROUPS_ON } from "../betaFeatures";
import type { DraftThreadState } from "../composerDraftStore";
import { readNativeApi } from "../nativeApi";
import { useStore } from "../store";
import { useWorkspacePathsStore } from "../workspacePathsStore";
import type { Project } from "../types";
import { slugifyGroupTitle } from "@synara/shared/groupSlug";
import {
  extractDuplicateProjectCreateProjectId,
  findContainerCandidateById,
  isDuplicateProjectCreateError,
  waitForSnapshotMatch,
} from "./projectCreateRecovery";
import {
  resolveServerGroupsWorkspaceRoot,
  resolveServerStudioWorkspaceRoot,
  type ServerWorkspacePaths,
} from "./serverWorkspacePaths";
import { newCommandId, newMessageId, newProjectId } from "./utils";

const CREATED_CONTAINER_SYNC_MAX_ATTEMPTS = 10;

function preferredPathSeparator(root: string): "\\" | "/" {
  return root.includes("\\") && !root.includes("/") ? "\\" : "/";
}

function joinGroupWorkspacePath(root: string, slug: string): string {
  const separator = preferredPathSeparator(root);
  return [root.replace(/[\\/]+$/g, ""), slug].filter(Boolean).join(separator);
}

export function isGroupContainerProject(
  project: Pick<Project, "cwd" | "kind"> | null | undefined,
  paths: ServerWorkspacePaths,
): boolean {
  if (!project || !GROUPS_ON) {
    return false;
  }
  if (project.kind === "group") {
    const groupsWorkspaceRoot = resolveServerGroupsWorkspaceRoot(paths);
    if (!groupsWorkspaceRoot) {
      return true;
    }
    return (
      workspaceRootsEqual(project.cwd, groupsWorkspaceRoot) ||
      isWorkspaceRootWithin(project.cwd, groupsWorkspaceRoot)
    );
  }
  if (project.kind === "studio") {
    const studioWorkspaceRoot = resolveServerStudioWorkspaceRoot(paths);
    if (!studioWorkspaceRoot) {
      return true;
    }
    return (
      workspaceRootsEqual(project.cwd, studioWorkspaceRoot) ||
      isWorkspaceRootWithin(project.cwd, studioWorkspaceRoot)
    );
  }
  return false;
}

export function collectGroupProjectIds<T extends Pick<Project, "id" | "cwd" | "kind">>(
  projects: readonly T[],
  paths: ServerWorkspacePaths,
): Set<ProjectId> {
  return new Set(
    projects
      .filter((project) => isGroupContainerProject(project, paths))
      .map((project) => project.id),
  );
}

// Idempotent by title once renamed; a user-set localName is the user's title, not the default "Studio", so it is left alone.
export function findLegacyStudioContainerForAdoption<
  T extends Pick<Project, "id" | "cwd" | "kind" | "name" | "localName">,
>(projects: readonly T[], paths: ServerWorkspacePaths): T | null {
  return (
    projects.find(
      (project) =>
        project.kind === "studio" &&
        project.name === "Studio" &&
        project.localName === null &&
        isGroupContainerProject(project, paths),
    ) ?? null
  );
}

export function findGroupDraftThreadId(input: {
  readonly groupProjectIds: ReadonlySet<ProjectId>;
  readonly projectDraftThreadIdByProjectId: Readonly<Record<string, ThreadId>>;
  readonly draftThreadsByThreadId: Readonly<Record<string, DraftThreadState>>;
}): ThreadId | null {
  for (const projectId of input.groupProjectIds) {
    const draftThreadId = input.projectDraftThreadIdByProjectId[projectId];
    if (!draftThreadId) {
      continue;
    }
    const draftThread = input.draftThreadsByThreadId[draftThreadId];
    if (
      draftThread &&
      draftThread.projectId === projectId &&
      draftThread.entryPoint === "chat" &&
      draftThread.promotedTo === undefined
    ) {
      return draftThreadId;
    }
  }
  return null;
}

function findGroupContainerCandidateById<
  T extends { readonly id?: ProjectId | undefined; readonly kind?: Project["kind"] | undefined },
>(projects: readonly T[], projectId: ProjectId): T | null {
  return findContainerCandidateById(projects, projectId, (project) =>
    isGroupContainerKind(project.kind),
  );
}

export async function createGroupProject(input: {
  readonly title: string;
  readonly projectId?: ProjectId;
}): Promise<ProjectId | null> {
  const api = readNativeApi();
  if (!api) {
    return null;
  }

  const groupsWorkspaceRoot = useWorkspacePathsStore.getState().groupsWorkspaceRoot;
  if (!groupsWorkspaceRoot) {
    return null;
  }

  const workspaceRoot = joinGroupWorkspacePath(groupsWorkspaceRoot, slugifyGroupTitle(input.title));
  const projectId = input.projectId ?? newProjectId();
  try {
    await api.orchestration.dispatchCommand({
      type: "project.create",
      commandId: newCommandId(),
      projectId,
      kind: "group",
      title: input.title,
      workspaceRoot,
      createWorkspaceRootIfMissing: true,
      createdAt: new Date().toISOString(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isDuplicateProjectCreateError(message)) {
      const duplicateProjectId = extractDuplicateProjectCreateProjectId(message);
      if (duplicateProjectId) {
        const { match } = await waitForSnapshotMatch({
          maxAttempts: CREATED_CONTAINER_SYNC_MAX_ATTEMPTS,
          loadSnapshot: async () => {
            const snapshot = await api.orchestration.getShellSnapshot().catch(() => null);
            if (snapshot) {
              useStore.getState().syncServerShellSnapshot(snapshot);
            }
            return snapshot;
          },
          findMatch: (snapshot) =>
            findGroupContainerCandidateById(snapshot.projects, duplicateProjectId as ProjectId),
        });
        return match?.id ?? null;
      }
    }
    throw error;
  }

  const { match } = await waitForSnapshotMatch({
    maxAttempts: CREATED_CONTAINER_SYNC_MAX_ATTEMPTS,
    loadSnapshot: async () => {
      const snapshot = await api.orchestration.getShellSnapshot().catch(() => null);
      if (snapshot) {
        useStore.getState().syncServerShellSnapshot(snapshot);
      }
      return snapshot;
    },
    findMatch: (snapshot) => findGroupContainerCandidateById(snapshot.projects, projectId),
  });
  return match?.id ?? null;
}

export async function postGroupPickup(
  coordinatorThreadId: ThreadId,
  text: string,
  verificationError: string,
  onError: (error: unknown, retry: () => Promise<boolean>) => void,
): Promise<boolean> {
  const api = readNativeApi();
  if (!api) return false;
  const runtimeMode =
    useStore.getState().threadShellById?.[coordinatorThreadId]?.runtimeMode ?? "approval-required";
  const command = {
    type: "thread.turn.start" as const,
    commandId: newCommandId(),
    threadId: coordinatorThreadId,
    message: { messageId: newMessageId(), role: "user" as const, text, attachments: [] },
    runtimeMode,
    interactionMode: "default" as const,
    createdAt: new Date().toISOString(),
  };
  let inFlight = false;
  const send = async (check: boolean): Promise<boolean> => {
    if (inFlight || api !== readNativeApi()) return false;
    inFlight = true;
    try {
      if (check) {
        const latest = await api.orchestration.getThreadDetailSnapshot({
          threadId: coordinatorThreadId,
        });
        if (!latest || api !== readNativeApi()) throw new Error(verificationError);
        if (latest.thread.messages.some((message) => message.id === command.message.messageId))
          return true;
      }
      await api.orchestration.dispatchCommand(command);
      return true;
    } catch (error) {
      onError(error, () => send(true));
      return false;
    } finally {
      inFlight = false;
    }
  };
  return send(false);
}
