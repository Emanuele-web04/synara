import { ProjectId, SpaceId, ThreadId } from "@synara/contracts";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { useSpacesUiStore } from "../spacesUiStore";
import { useRouteSpaceSync } from "./useRouteSpaceSync";

const routeProjectId = ProjectId.makeUnsafe("project-void");
const selectedSpaceId = SpaceId.makeUnsafe("space-work");

function RouteSpaceSyncFixture({
  enabled = true,
  threadId,
  environmentId,
}: {
  enabled?: boolean;
  threadId?: ThreadId;
  environmentId?: string;
}) {
  const allProjects = useSpacesUiStore((state) => state.allProjects);
  const activeSpaceId = useSpacesUiStore((state) => state.activeSpaceId);
  const setActiveSpaceId = useSpacesUiStore((state) => state.setActiveSpaceId);
  useRouteSpaceSync({
    enabled,
    environmentId,
    routeProjectId,
    routeSpaceId: null,
    routeThreadId: threadId ?? null,
    isOnKanban: !threadId,
  });

  return (
    <button type="button" onClick={() => setActiveSpaceId(selectedSpaceId)}>
      {allProjects ? "All projects" : (activeSpaceId ?? "Unassigned")}
    </button>
  );
}

describe("route Space synchronization", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    useSpacesUiStore.setState({
      allProjects: true,
      activeSpaceId: null,
      pendingActiveSpace: null,
      lastThreadIdBySpace: {},
      lastProjectIdBySpace: {},
    });
  });

  afterEach(() => {
    useSpacesUiStore.setState(useSpacesUiStore.getInitialState(), true);
    window.sessionStorage.clear();
  });

  it("keeps all projects selected across local and remote chat navigation", async () => {
    const threadId = ThreadId.makeUnsafe("shared-id");
    const view = await render(<RouteSpaceSyncFixture threadId={threadId} />);
    const button = page.getByRole("button");
    await expect.element(button).toHaveTextContent("All projects");
    expect(useSpacesUiStore.getState().getLastThreadId(null)).toBe(threadId);
    await view.rerender(<RouteSpaceSyncFixture />);
    expect(useSpacesUiStore.getState().getLastThreadId(null)).toBe(threadId);
    await view.rerender(<RouteSpaceSyncFixture threadId={threadId} environmentId="remote" />);
    await expect.element(button).toHaveTextContent("All projects");
    // The same id on a different host cannot resolve to a local chat.
    expect(useSpacesUiStore.getState().getLastThreadId(null)).toBeNull();
    expect(Object.values(useSpacesUiStore.getState().lastThreadIdBySpace)).toEqual([
      { environmentId: "remote", threadId },
    ]);
    await view.unmount();
  });

  it("ignores route changes while disabled and follows a global search result when enabled", async () => {
    const threadId = ThreadId.makeUnsafe("result");
    useSpacesUiStore.getState().setActiveSpaceId(selectedSpaceId);
    const view = await render(<RouteSpaceSyncFixture enabled={false} threadId={threadId} />);
    await expect.element(page.getByRole("button")).toHaveTextContent(selectedSpaceId);
    expect(useSpacesUiStore.getState().getLastThreadId(null)).toBeNull();
    await view.rerender(<RouteSpaceSyncFixture threadId={threadId} />);
    await expect.element(page.getByRole("button")).toHaveTextContent("Unassigned");
    expect(useSpacesUiStore.getState().getLastThreadId(null)).toBe(threadId);
    await view.unmount();
  });

  it("keeps the first Space selected while the previous project chat is still mounted", async () => {
    const threadId = ThreadId.makeUnsafe("previous-chat");
    const view = await render(<RouteSpaceSyncFixture enabled={false} threadId={threadId} />);
    useSpacesUiStore.getState().setOptimisticActiveSpaceId(selectedSpaceId, 2);
    await view.rerender(<RouteSpaceSyncFixture threadId={threadId} />);
    await expect.element(page.getByRole("button")).toHaveTextContent(selectedSpaceId);
    expect(useSpacesUiStore.getState().getLastThreadId(null)).toBe(threadId);
    await view.unmount();
  });

  it("does not let an unchanged route revert a manual Space selection", async () => {
    const screen = await render(<RouteSpaceSyncFixture />);

    await page.getByRole("button").click();
    // A route sync that reran on the selection would revert it in the next commit's
    // passive effects. Nothing in this path is timer-driven, so two frames cover it.
    for (let frame = 0; frame < 2; frame += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }

    await expect.element(page.getByRole("button")).toHaveTextContent(selectedSpaceId);
    await screen.unmount();
  });
});
