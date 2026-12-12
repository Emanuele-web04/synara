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

  it("shows a project pinned both globally and in a space once, and unpins both", () => {
    const spaceId = "space-work" as SpaceId;
    const projectId = "project-1" as ProjectId;
    usePinnedProjectsStore.getState().pinProject(projectId);
    usePinnedProjectsStore.getState().toggleSpaceProjectPin(spaceId, projectId);

    const pinned = usePinnedProjectsStore.getState();
    expect(unionPinnedProjectIds(pinned.pinnedProjectIds, pinned.pinnedBySpace)).toEqual([
      projectId,
    ]);

    usePinnedProjectsStore.getState().unpinProject(projectId);
    const after = usePinnedProjectsStore.getState();
    expect(unionPinnedProjectIds(after.pinnedProjectIds, after.pinnedBySpace)).toEqual([]);
  });

  it("clears a project pinned in two spaces from both when it is unpinned", () => {
    const first = "space-a" as SpaceId;
    const second = "space-b" as SpaceId;
    const projectId = "project-1" as ProjectId;
    usePinnedProjectsStore.getState().toggleSpaceProjectPin(first, projectId);
    usePinnedProjectsStore.getState().toggleSpaceProjectPin(second, projectId);

    usePinnedProjectsStore.getState().unpinProject(projectId);
    const { pinnedBySpace } = usePinnedProjectsStore.getState();
    expect(pinnedBySpace[spaceKey(first)] ?? []).not.toContain(projectId);
    expect(pinnedBySpace[spaceKey(second)] ?? []).not.toContain(projectId);
  });

  it("restores the exact pins a failed change replaced", () => {
    const spaceId = "space-work" as SpaceId;
    const projectId = "project-1" as ProjectId;
    usePinnedProjectsStore.getState().toggleSpaceProjectPin(spaceId, projectId);
    const before = usePinnedProjectsStore.getState();
    const snapshot = {
      pinnedProjectIds: before.pinnedProjectIds,
      pinnedBySpace: before.pinnedBySpace,
    };

    usePinnedProjectsStore.getState().unpinProject(projectId);
    usePinnedProjectsStore.getState().restorePinnedProjects(snapshot);

    const after = usePinnedProjectsStore.getState();
    expect(after.pinnedBySpace[spaceKey(spaceId)]).toEqual([projectId]);
    expect(after.pinnedProjectIds).toEqual([]);
  });
});
