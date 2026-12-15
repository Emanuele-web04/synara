import { useMemo } from "react";
import { isProjectInSpace } from "~/lib/spaceNavigation";
import { useWorkspacePathsStore } from "~/workspacePathsStore";
import { useSpaceFilter, useSpacesUiStore } from "~/spacesUiStore";
import { useLocalAppSettings } from "~/appSettings";
import { useStore } from "~/store";

export function resolveSpacesEnabled(
  preference: boolean | undefined,
  spaces: readonly unknown[],
  pending = false,
): boolean {
  return preference ?? (pending || spaces.length > 0);
}

export function useSpacesEnabled(): boolean {
  const [settings] = useLocalAppSettings();
  // The first create receipt can arrive before the shell includes the new Space.
  const pending = useSpacesUiStore((state) => state.pendingActiveSpace !== null);
  return useStore((state) => resolveSpacesEnabled(settings.spacesEnabled, state.spaces, pending));
}

/** Undefined means unrestricted. An empty Space must never fall back to all projects. */
export function useSpaceProjectIds() {
  const spaceId = useSpaceFilter(useSpacesEnabled());
  const paths = useWorkspacePathsStore();
  const projects = useStore((state) => state.projects);
  return useMemo(
    () =>
      spaceId === undefined
        ? undefined
        : new Set(
            projects
              .filter((project) => isProjectInSpace(project, spaceId, paths))
              .map((project) => project.id),
          ),
    [projects, spaceId, paths],
  );
}
