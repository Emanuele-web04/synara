// FILE: pinnedProjectsStore.test.ts
// Purpose: Verifies the capped pinned-project store mutates ids predictably.
// Layer: UI state store test

import { beforeEach, describe, expect, it } from "vitest";
import { ProjectId, SpaceId } from "@synara/contracts";
import { spaceKey } from "./lib/spaceGrouping";
import { unionPinnedProjectIds } from "./pinning.logic";
import { usePinnedProjectsStore } from "./pinnedProjectsStore";

describe("usePinnedProjectsStore", () => {
  beforeEach(() => {
    usePinnedProjectsStore.setState({ pinnedProjectIds: [], pinnedBySpace: {} });
  });

  it("pins newest project ids first and rejects a fourth pin", () => {
    expect(usePinnedProjectsStore.getState().pinProject("project-1" as ProjectId)).toBe(true);
    expect(usePinnedProjectsStore.getState().pinProject("project-2" as ProjectId)).toBe(true);
    expect(usePinnedProjectsStore.getState().pinProject("project-3" as ProjectId)).toBe(true);
    expect(usePinnedProjectsStore.getState().pinProject("project-4" as ProjectId)).toBe(false);

    expect(usePinnedProjectsStore.getState().pinnedProjectIds).toEqual([
      "project-3",
      "project-2",
      "project-1",
    ]);
  });

  it("keeps a space pin in the all-projects view and clears it from the space on unpin", () => {
    const spaceId = "space-work" as SpaceId;
    const projectId = "project-1" as ProjectId;
    const allProjectsView = () => {
      const { pinnedProjectIds, pinnedBySpace } = usePinnedProjectsStore.getState();
      return unionPinnedProjectIds(pinnedProjectIds, pinnedBySpace);
    };

    usePinnedProjectsStore.getState().toggleSpaceProjectPin(spaceId, projectId);
    expect(allProjectsView()).toEqual([projectId]);

    usePinnedProjectsStore.getState().unpinProject(projectId);
    expect(allProjectsView()).toEqual([]);
    expect(usePinnedProjectsStore.getState().pinnedBySpace[spaceKey(spaceId)]).toBeUndefined();
  });
});
