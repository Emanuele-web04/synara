import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  normalizeSidebarProjectThreadListCwd,
  persistSidebarUiState,
  readSidebarUiState,
  readSidebarUiStateSnapshot,
  setThreadStatusDismissalOutsideSidebar,
  subscribeSidebarUiState,
  subscribeSidebarUiStateWrites,
} from "./Sidebar.uiState";
import type { ActivityScopeSelection } from "./SidebarActivityView.logic";

function dispatchStorageEvent(key: string) {
  const event = new Event("storage");
  Object.defineProperty(event, "key", { value: key });
  window.dispatchEvent(event);
}

describe("Sidebar.uiState", () => {
  let storage = new Map<string, string>();

  beforeEach(() => {
    storage = new Map<string, string>();
    const events = new EventTarget();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        localStorage: {
          clear: () => {
            storage.clear();
          },
          getItem: (key: string) => storage.get(key) ?? null,
          removeItem: (key: string) => {
            storage.delete(key);
          },
          setItem: (key: string, value: string) => {
            storage.set(key, value);
          },
        },
        addEventListener: events.addEventListener.bind(events),
        removeEventListener: events.removeEventListener.bind(events),
        dispatchEvent: events.dispatchEvent.bind(events),
      },
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(globalThis, "window");
  });

  it("tells same-tab readers about writes and keeps one snapshot between them", () => {
    let writes = 0;
    const unsubscribe = subscribeSidebarUiStateWrites(() => {
      writes += 1;
    });
    const before = readSidebarUiStateSnapshot();
    expect(readSidebarUiStateSnapshot()).toBe(before);

    persistSidebarUiState({
      ...readSidebarUiState(),
      dismissedThreadStatusKeyByThreadId: { "thread-1": "Pending Approval:turn-1" },
      activityGroupMode: "project",
    });

    expect(writes).toBe(1);
    expect(readSidebarUiStateSnapshot().activityGroupMode).toBe("project");
    expect(readSidebarUiStateSnapshot().dismissedThreadStatusKeyByThreadId).toEqual({
      "thread-1": "Pending Approval:turn-1",
    });
    unsubscribe();
    persistSidebarUiState(readSidebarUiState());
    expect(writes).toBe(1);
  });

  it("persists project thread list paging by normalized cwd", () => {
    persistSidebarUiState({
      chatSectionExpanded: true,
      chatThreadListExtraPages: 2,
      projectThreadListExtraPagesByCwd: {
        "/Users/tester/Code/demo": 1,
        "/Users/tester/Code/demo/": 3,
        "/Users/tester/Code/other": 2,
      },
      dismissedThreadStatusKeyByThreadId: {
        "thread-123": "Plan Ready:turn-1",
      },
      lastThreadRoute: {
        threadId: "thread-123",
        splitViewId: "split-456",
      },
      activityViewEnabled: true,
      activityScope: "project-123" as ActivityScopeSelection,
      activityGroupMode: "project",
    });

    expect(readSidebarUiState()).toEqual({
      chatSectionExpanded: true,
      chatThreadListExtraPages: 2,
      projectThreadListExtraPagesByCwd: {
        // Duplicate cwds that normalize to the same key keep the deepest paging.
        [normalizeSidebarProjectThreadListCwd("/Users/tester/Code/demo")]: 3,
        [normalizeSidebarProjectThreadListCwd("/Users/tester/Code/other")]: 2,
      },
      dismissedThreadStatusKeyByThreadId: {
        "thread-123": "Plan Ready:turn-1",
      },
      lastThreadRoute: {
        threadId: "thread-123",
        splitViewId: "split-456",
      },
      activityViewEnabled: true,
      activityScope: "project-123",
      activityGroupMode: "project",
    });
  });

  it("ignores malformed persisted thread list paging entries", () => {
    window.localStorage.setItem(
      "synara:sidebar-ui:v1",
      JSON.stringify({
        chatSectionExpanded: true,
        chatThreadListExtraPages: -4,
        projectThreadListExtraPagesByCwd: {
          "/Users/tester/Code/demo": 2,
          "/Users/tester/Code/zero": 0,
          "/Users/tester/Code/negative": -1,
          "/Users/tester/Code/bad": "nope",
          "": 3,
        },
        dismissedThreadStatusKeyByThreadId: {
          "thread-123": "Awaiting Input:turn-2",
          "": "bad",
          "thread-456": 42,
        },
        lastThreadRoute: {
          threadId: "thread-123",
          splitViewId: 42,
        },
        activityScope: 42,
        activityGroupMode: "invalid",
      }),
    );

    expect(readSidebarUiState()).toEqual({
      chatSectionExpanded: true,
      chatThreadListExtraPages: 0,
      projectThreadListExtraPagesByCwd: {
        [normalizeSidebarProjectThreadListCwd("/Users/tester/Code/demo")]: 2,
      },
      dismissedThreadStatusKeyByThreadId: {
        "thread-123": "Awaiting Input:turn-2",
      },
      lastThreadRoute: {
        threadId: "thread-123",
      },
      activityViewEnabled: false,
      activityScope: null,
      activityGroupMode: "time",
    });
  });

  it("adopts complete external sidebar state and stops observing after unsubscribe", () => {
    const changes: Array<ReturnType<typeof readSidebarUiState>> = [];
    const unsubscribe = subscribeSidebarUiState((state) => changes.push(state));
    const next = {
      ...readSidebarUiState(),
      activityViewEnabled: true,
      activityScope: "project-123" as ActivityScopeSelection,
      activityGroupMode: "project" as const,
      chatThreadListExtraPages: 3,
    };
    window.localStorage.setItem("synara:sidebar-ui:v1", JSON.stringify(next));
    dispatchStorageEvent("unrelated");
    expect(changes).toEqual([]);
    dispatchStorageEvent("synara:sidebar-ui:v1");
    expect(changes).toEqual([next]);
    unsubscribe();
    dispatchStorageEvent("synara:sidebar-ui:v1");
    expect(changes).toEqual([next]);
  });

  it("hands a dismissal made outside the sidebar to the sidebar, and takes it back", () => {
    persistSidebarUiState({
      ...readSidebarUiState(),
      dismissedThreadStatusKeyByThreadId: { other: "Completed:1" },
    });
    const adopted: Array<Record<string, string>> = [];
    const unsubscribe = subscribeSidebarUiState((state) =>
      adopted.push(state.dismissedThreadStatusKeyByThreadId),
    );

    setThreadStatusDismissalOutsideSidebar("thread-1", "Pending Approval:turn-1");
    setThreadStatusDismissalOutsideSidebar("thread-1", "Pending Approval:turn-1");
    expect(readSidebarUiState().dismissedThreadStatusKeyByThreadId).toEqual({
      other: "Completed:1",
      "thread-1": "Pending Approval:turn-1",
    });
    setThreadStatusDismissalOutsideSidebar("thread-1", null);

    expect(readSidebarUiState().dismissedThreadStatusKeyByThreadId).toEqual({
      other: "Completed:1",
    });
    // One adoption per real change: the repeated dismissal wrote nothing.
    expect(adopted).toEqual([
      { other: "Completed:1", "thread-1": "Pending Approval:turn-1" },
      { other: "Completed:1" },
    ]);
    unsubscribe();
  });

  it("migrates legacy all-or-nothing show-more state to one extra page", () => {
    window.localStorage.setItem(
      "synara:sidebar-ui:v1",
      JSON.stringify({
        chatSectionExpanded: false,
        chatThreadListExpanded: true,
        expandedProjectThreadListCwds: ["/Users/tester/Code/demo", "/Users/tester/Code/other"],
      }),
    );

    expect(readSidebarUiState()).toMatchObject({
      chatThreadListExtraPages: 1,
      projectThreadListExtraPagesByCwd: {
        [normalizeSidebarProjectThreadListCwd("/Users/tester/Code/demo")]: 1,
        [normalizeSidebarProjectThreadListCwd("/Users/tester/Code/other")]: 1,
      },
    });
  });

  it("drops malformed persisted last thread routes", () => {
    window.localStorage.setItem(
      "synara:sidebar-ui:v1",
      JSON.stringify({
        lastThreadRoute: {
          threadId: 42,
          splitViewId: "split-123",
        },
      }),
    );

    expect(readSidebarUiState()).toEqual({
      chatSectionExpanded: false,
      chatThreadListExtraPages: 0,
      projectThreadListExtraPagesByCwd: {},
      dismissedThreadStatusKeyByThreadId: {},
      lastThreadRoute: null,
      activityViewEnabled: false,
      activityScope: null,
      activityGroupMode: "time",
    });
  });
});
