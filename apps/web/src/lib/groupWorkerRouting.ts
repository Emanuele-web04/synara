import { type ProjectId, type ServerProviderStatus, type ThreadId } from "@synara/contracts";

import { useComposerDraftStore } from "../composerDraftStore";
import { readNativeApi } from "../nativeApi";
import { useStore } from "../store";
import type { ThreadPrimarySurface } from "../types";
import { useWorkspacePathsStore } from "../workspacePathsStore";
import { isGroupContainerProject } from "./groupProjects";
import { findProviderStatus, isProviderUsable } from "./providerAvailability";
import type { ContainerThreadDefaults } from "./startContainerChat";

export async function resolveGroupWorkerRoutingDefaults(input: {
  readonly groupProjectId: ProjectId;
}): Promise<ContainerThreadDefaults | null> {
  const api = readNativeApi();
  if (!api) {
    return null;
  }
  const overview = await api.projectAgent
    .getOverview({ projectId: input.groupProjectId })
    .catch(() => null);
  const workerRouting = overview?.config?.workerRouting;
  if (!workerRouting) {
    return null;
  }
  return {
    modelSelection: workerRouting.modelSelection,
    providerOptions: workerRouting.providerOptions,
  };
}

export function applyGroupWorkerRoutingDefaults(input: {
  readonly threadId: ThreadId;
  readonly defaults: ContainerThreadDefaults;
  readonly providerStatuses: readonly ServerProviderStatus[];
}): void {
  const draftStore = useComposerDraftStore.getState();
  const modelSelection = input.defaults.modelSelection;
  if (modelSelection) {
    const status = findProviderStatus(
      input.providerStatuses,
      modelSelection.provider,
      modelSelection.instanceId ?? modelSelection.provider,
    );
    if (input.providerStatuses.length === 0 || isProviderUsable(status)) {
      draftStore.setModelSelection(input.threadId, modelSelection);
    } else {
      draftStore.seedModelSelection(input.threadId, modelSelection);
    }
  }
  if (input.defaults.providerOptions) {
    draftStore.setProviderOptionsForDispatch(input.threadId, input.defaults.providerOptions);
  }
}

export function isGroupContainerThreadCandidate(input: {
  readonly projectId: ProjectId;
  readonly entryPoint: ThreadPrimarySurface;
}): boolean {
  if (input.entryPoint !== "chat") {
    return false;
  }
  const project = useStore
    .getState()
    .projects.find((candidate) => candidate.id === input.projectId);
  if (!project) {
    return false;
  }
  const paths = useWorkspacePathsStore.getState();
  return isGroupContainerProject(project, {
    homeDir: paths.homeDir,
    chatWorkspaceRoot: paths.chatWorkspaceRoot,
    studioWorkspaceRoot: paths.studioWorkspaceRoot,
    groupsWorkspaceRoot: paths.groupsWorkspaceRoot,
  });
}

export async function resolveGroupContainerThreadDefaults(input: {
  readonly projectId: ProjectId;
  readonly entryPoint: ThreadPrimarySurface;
}): Promise<ContainerThreadDefaults | null> {
  if (!isGroupContainerThreadCandidate(input)) {
    return null;
  }
  return resolveGroupWorkerRoutingDefaults({ groupProjectId: input.projectId });
}
