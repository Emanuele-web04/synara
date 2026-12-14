// FILE: useRouteSpaceSync.ts
// Purpose: Synchronize the selected Space only when route identity actually changes.

import type { ProjectId, SpaceId, ThreadId } from "@synara/contracts";
import { useEffect } from "react";

import { spaceKey } from "../lib/spaceGrouping";
import { useSpacesUiStore } from "../spacesUiStore";

export function useRouteSpaceSync(input: {
  enabled: boolean;
  environmentId?: string | undefined;
  routeProjectId: ProjectId | null;
  routeSpaceId: SpaceId | null | undefined;
  routeThreadId: ThreadId | null;
  isOnKanban: boolean;
}): void {
  const { enabled, environmentId, isOnKanban, routeProjectId, routeSpaceId, routeThreadId } = input;
  const setActiveSpaceId = useSpacesUiStore((store) => store.setActiveSpaceId);
  const rememberSpaceThread = useSpacesUiStore((store) => store.rememberThread);
  const rememberSpaceProject = useSpacesUiStore((store) => store.rememberProject);

  // Deliberately exclude activeSpaceId: a tab click updates selection before navigation lands,
  // and the still-current route must not immediately overwrite that user intent. Primitive route
  // inputs rerun this effect once navigation really changes identity.
  useEffect(() => {
    if (!enabled || routeProjectId === null || routeSpaceId === undefined) return;
    const selection = useSpacesUiStore.getState();
    // Opening a result in All projects must not silently narrow the list.
    if (
      !selection.allProjects &&
      !selection.pendingActiveSpace &&
      selection.activeSpaceId !== routeSpaceId
    ) {
      setActiveSpaceId(routeSpaceId);
    }
    if (routeThreadId) {
      rememberSpaceThread(routeSpaceId, routeThreadId, environmentId);
    } else if (isOnKanban && !selection.lastThreadIdBySpace[spaceKey(routeSpaceId)]) {
      rememberSpaceProject(routeSpaceId, routeProjectId);
    }
  }, [
    enabled,
    environmentId,
    isOnKanban,
    rememberSpaceProject,
    rememberSpaceThread,
    routeProjectId,
    routeSpaceId,
    routeThreadId,
    setActiveSpaceId,
  ]);
}
