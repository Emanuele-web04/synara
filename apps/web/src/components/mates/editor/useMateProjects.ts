// FILE: useMateProjects.ts
// Purpose: Where a mate can work: this computer's ordinary projects (no chats, studio or hub
//          folders), by name. Shared by the mate sheet and the New mate steps.
// Layer: SynMate editor hooks
// Exports: useMateProjects

import { useMemo } from "react";

import { isOrdinarySpaceProject } from "~/lib/spaces";
import { useStore } from "~/store";
import { useWorkspacePathsStore } from "~/workspacePathsStore";

export function useMateProjects() {
  const projects = useStore((store) => store.projects);
  const homeDir = useWorkspacePathsStore((state) => state.homeDir);
  const chatWorkspaceRoot = useWorkspacePathsStore((state) => state.chatWorkspaceRoot);
  const studioWorkspaceRoot = useWorkspacePathsStore((state) => state.studioWorkspaceRoot);
  const groupsWorkspaceRoot = useWorkspacePathsStore((state) => state.groupsWorkspaceRoot);
  return useMemo(
    () =>
      projects
        .filter((project) =>
          isOrdinarySpaceProject(project, {
            homeDir,
            chatWorkspaceRoot,
            studioWorkspaceRoot,
            groupsWorkspaceRoot,
          }),
        )
        .toSorted((left, right) => left.name.localeCompare(right.name)),
    [chatWorkspaceRoot, groupsWorkspaceRoot, homeDir, projects, studioWorkspaceRoot],
  );
}
