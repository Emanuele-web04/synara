import { ProjectId, ThreadId } from "@synara/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  isDefaultGroupCoordinatorName,
  resolveGroupCoordinatorDisplayName,
} from "../lib/groupCoordinatorName";
import {
  activateThreadWhenHydrated,
  isGroupThreadRoute,
  isMateTaskThread,
  resolveGroupChatTargetProjectId,
  resolveGroupCoordinatorRowLabel,
  resolveGroupsListEmptyState,
} from "./SidebarGroupsSurface.logic";

const GROUP_A = ProjectId.makeUnsafe("group-a");
const GROUP_B = ProjectId.makeUnsafe("group-b");
const ORDINARY = ProjectId.makeUnsafe("project-ordinary");

describe("isGroupThreadRoute", () => {
  const memberId = ThreadId.makeUnsafe("repo-worker");
  const input = {
    threadId: memberId,
    projectId: ORDINARY,
    groupProjectIds: new Set([GROUP_A]),
    summariesByProjectId: new Map([[GROUP_A, { memberThreadIds: [memberId] }]]),
  };

  it("keeps a hub member in Hubs when it runs in a linked repository", () => {
    expect(isGroupThreadRoute(input)).toBe(true);
  });

  it("keeps container threads and unsent hub drafts in Hubs", () => {
    expect(
      isGroupThreadRoute({ ...input, projectId: GROUP_A, summariesByProjectId: new Map() }),
    ).toBe(true);
  });

  it("leaves unrelated repository threads on the ordinary surface", () => {
    expect(isGroupThreadRoute({ ...input, threadId: ThreadId.makeUnsafe("unrelated") })).toBe(
      false,
    );
    expect(isGroupThreadRoute({ ...input, threadId: null, projectId: null })).toBe(false);
  });

  it("lists a mate's task in its linked repository instead of under the mate's Hub", () => {
    const mateInput = { ...input, mateProjectIds: new Set([GROUP_A]) };
    expect(isGroupThreadRoute(mateInput)).toBe(false);
    expect(isMateTaskThread(mateInput)).toBe(true);
  });

  it("keeps mate threads in Hubs when an ordinary Hub also has them or the mate's Hub is their project", () => {
    const bothHubs = {
      ...input,
      groupProjectIds: new Set([GROUP_A, GROUP_B]),
      summariesByProjectId: new Map([
        [GROUP_A, { memberThreadIds: [memberId] }],
        [GROUP_B, { memberThreadIds: [memberId] }],
      ]),
      mateProjectIds: new Set([GROUP_A]),
    };
    expect(isGroupThreadRoute(bothHubs)).toBe(true);
    expect(isMateTaskThread(bothHubs)).toBe(false);
    const inMateHub = { ...input, projectId: GROUP_A, mateProjectIds: new Set([GROUP_A]) };
    expect(isGroupThreadRoute(inMateHub)).toBe(true);
    expect(isMateTaskThread(inMateHub)).toBe(false);
  });

  it("waits for the mate snapshot before switching a linked worker to Hubs", () => {
    const loading = { ...input, mateProjectIds: null };
    expect(isGroupThreadRoute(loading)).toBe(false);
    expect(isMateTaskThread(loading)).toBe(false);
    expect(isGroupThreadRoute({ ...loading, projectId: GROUP_A })).toBe(true);
    expect(isGroupThreadRoute({ ...input, mateProjectIds: new Set([GROUP_A]) })).toBe(false);
    expect(isGroupThreadRoute({ ...input, mateProjectIds: new Set() })).toBe(true);
  });

  it("ignores member indexes for deleted, non-container, or disabled hubs", () => {
    expect(isGroupThreadRoute({ ...input, groupProjectIds: new Set() })).toBe(false);
    expect(
      isGroupThreadRoute({
        ...input,
        summariesByProjectId: new Map([[ORDINARY, { memberThreadIds: [memberId] }]]),
      }),
    ).toBe(false);
  });
});

describe("resolveGroupCoordinatorRowLabel", () => {
  it("shows the configured coordinator name", () => {
    expect(
      resolveGroupCoordinatorRowLabel({
        configured: true,
        coordinatorName: "Hub lead",
        groupName: "Alpha",
      }),
    ).toBe("Hub lead");
  });

  it("defaults to the hub name when the stored name is the generated default", () => {
    expect(
      resolveGroupCoordinatorRowLabel({
        configured: true,
        coordinatorName: "Alpha Coordinator",
        groupName: "Alpha",
      }),
    ).toBe("Alpha");
    expect(
      resolveGroupCoordinatorRowLabel({
        configured: true,
        coordinatorName: "  ",
        groupName: "Alpha",
      }),
    ).toBe("Alpha");
    expect(
      resolveGroupCoordinatorRowLabel({
        configured: true,
        coordinatorName: null,
        groupName: "Alpha",
      }),
    ).toBe("Alpha");
  });

  it("falls back to the setup label when unconfigured", () => {
    expect(
      resolveGroupCoordinatorRowLabel({
        configured: false,
        coordinatorName: null,
        groupName: "Alpha",
      }),
    ).toBe("Set up coordinator");
  });
});

describe("resolveGroupCoordinatorDisplayName", () => {
  it("maps the legacy '<title> Coordinator' default onto the hub name", () => {
    expect(
      resolveGroupCoordinatorDisplayName({
        coordinatorName: "Building Mars Coordinator",
        groupName: "Building Mars",
        remoteName: "Building Mars",
      }),
    ).toBe("Building Mars");
  });

  it("keeps a user-chosen name and a user-renamed thread title", () => {
    expect(
      resolveGroupCoordinatorDisplayName({
        coordinatorName: "Team lead",
        groupName: "Alpha",
        remoteName: "alpha",
      }),
    ).toBe("Team lead");
    expect(
      resolveGroupCoordinatorDisplayName({
        coordinatorName: "Alpha Coordinator",
        groupName: "Alpha",
        remoteName: "Alpha",
        threadTitle: "Bobby",
      }),
    ).toBe("Bobby");
  });
});

describe("isDefaultGroupCoordinatorName", () => {
  it("treats both default shapes as generated", () => {
    expect(isDefaultGroupCoordinatorName("Alpha", ["Alpha"])).toBe(true);
    expect(isDefaultGroupCoordinatorName("Alpha Coordinator", ["Alpha"])).toBe(true);
    expect(isDefaultGroupCoordinatorName(null, ["Alpha"])).toBe(true);
    expect(isDefaultGroupCoordinatorName("Team lead", ["Alpha"])).toBe(false);
  });
});

describe("resolveGroupsListEmptyState", () => {
  it("is loading before threads hydrate", () => {
    expect(resolveGroupsListEmptyState({ threadsHydrated: false, groupCount: 0 })).toBe("loading");
    expect(resolveGroupsListEmptyState({ threadsHydrated: false, groupCount: 2 })).toBe("loading");
  });

  it("reports no hubs once hydrated and none exist", () => {
    expect(resolveGroupsListEmptyState({ threadsHydrated: true, groupCount: 0 })).toBe("no-groups");
    expect(resolveGroupsListEmptyState({ threadsHydrated: true, groupCount: 1 })).toBeNull();
  });
});

describe("resolveGroupChatTargetProjectId", () => {
  it("targets the active project when it is a hub", () => {
    expect(
      resolveGroupChatTargetProjectId({
        activeProject: { id: GROUP_B },
        groupProjects: [{ id: GROUP_A }, { id: GROUP_B }],
      }),
    ).toBe(GROUP_B);
  });

  it("falls back to the first hub when the active project is ordinary or absent", () => {
    expect(
      resolveGroupChatTargetProjectId({
        activeProject: { id: ORDINARY },
        groupProjects: [{ id: GROUP_A }, { id: GROUP_B }],
      }),
    ).toBe(GROUP_A);
    expect(
      resolveGroupChatTargetProjectId({
        activeProject: null,
        groupProjects: [{ id: GROUP_B }],
      }),
    ).toBe(GROUP_B);
  });

  it("returns null when no hub exists", () => {
    expect(resolveGroupChatTargetProjectId({ activeProject: null, groupProjects: [] })).toBeNull();
  });
});

describe("activateThreadWhenHydrated", () => {
  it("activates immediately when the thread is already hydrated", () => {
    let activated = 0;
    activateThreadWhenHydrated({
      hasThread: () => true,
      activate: () => {
        activated += 1;
      },
    });
    expect(activated).toBe(1);
  });

  it("activates via the poll fallback once the thread appears", async () => {
    let present = false;
    let activated = 0;
    setTimeout(() => {
      present = true;
    }, 30);
    activateThreadWhenHydrated({
      hasThread: () => present,
      activate: () => {
        activated += 1;
      },
      pollMs: 10,
    });
    await vi.waitFor(() => {
      expect(activated).toBe(1);
    });
  });

  it("activates on the store notification before the next poll", () => {
    let present = false;
    let activated = 0;
    const listeners: (() => void)[] = [];
    activateThreadWhenHydrated({
      hasThread: () => present,
      activate: () => {
        activated += 1;
      },
      subscribe: (notify) => {
        listeners.push(notify);
        return () => {
          listeners.length = 0;
        };
      },
      pollMs: 60_000,
      maxWaitMs: 60_000,
    });
    expect(activated).toBe(0);
    present = true;
    listeners[0]?.();
    expect(activated).toBe(1);
  });

  it("gives up without activating when the thread never appears", async () => {
    let activated = 0;
    activateThreadWhenHydrated({
      hasThread: () => false,
      activate: () => {
        activated += 1;
      },
      pollMs: 5,
      maxWaitMs: 25,
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(activated).toBe(0);
  });
});
