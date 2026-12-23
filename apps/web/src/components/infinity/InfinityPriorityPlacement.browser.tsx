import { ProjectId, ThreadId } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { useInfinityStore } from "~/infinityStore";
import { useStore } from "~/store";
import type { SidebarThreadSummary } from "~/types";
import { useWorkspacePathsStore } from "~/workspacePathsStore";
import { useProjectAgentSummariesStore } from "../chat/project/useProjectAgentSummaries";
import { InfinityPriorityPlacement } from "./InfinityPriorityPlacement";

function reset() {
  useStore.setState(useStore.getInitialState(), true);
  useInfinityStore.setState(useInfinityStore.getInitialState(), true);
  useWorkspacePathsStore.setState(useWorkspacePathsStore.getInitialState(), true);
  useProjectAgentSummariesStore.setState(useProjectAgentSummariesStore.getInitialState(), true);
  localStorage.clear();
}

beforeEach(reset);
afterEach(reset);

function chat(id: string, fields: Partial<SidebarThreadSummary> = {}): SidebarThreadSummary {
  const at = "2026-08-01T10:00:00.000Z";
  return {
    id: ThreadId.makeUnsafe(id),
    projectId: ProjectId.makeUnsafe("project"),
    title: id,
    modelSelection: { provider: "codex", model: "gpt-5" },
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    session: null,
    createdAt: at,
    updatedAt: at,
    lastVisitedAt: "2026-08-01T11:00:00.000Z",
    latestTurn: {
      turnId: `turn-${id}`,
      state: "completed",
      requestedAt: at,
      startedAt: at,
      completedAt: at,
    } as SidebarThreadSummary["latestTurn"],
    latestUserMessageAt: at,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    hasLiveTailWork: false,
    pendingBackgroundWorkCount: 0,
    ...fields,
  };
}

function setChats(...chats: SidebarThreadSummary[]) {
  useStore.setState({
    threadsHydrated: true,
    threadIds: chats.map((thread) => thread.id),
    sidebarThreadSummaryById: Object.fromEntries(chats.map((thread) => [thread.id, thread])),
  });
}

const threadsOnCanvas = () =>
  useInfinityStore.getState().desktops[0]!.panes.map((pane) => pane.threadId);

it("puts Priority chats on the canvas once hubs are known, and new ones as they enter", async () => {
  useInfinityStore.setState({ hasHydrated: true });
  useWorkspacePathsStore.setState({ homeDir: "/home/test" });
  const waiting = chat("waiting", { hasPendingApprovals: true });
  setChats(waiting, chat("quiet"));
  const queryClient = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const placement = (
    <QueryClientProvider client={queryClient}>
      <InfinityPriorityPlacement />
    </QueryClientProvider>
  );
  const view = await render(placement);
  expect(threadsOnCanvas()).toEqual([]);

  useProjectAgentSummariesStore.setState({ loaded: true });
  await expect.poll(threadsOnCanvas).toEqual(["waiting"]);

  setChats(waiting, chat("quiet", { hasPendingUserInput: true }));
  await expect.poll(threadsOnCanvas).toEqual(["waiting", "quiet"]);

  // Leaving Priority does not take a pane away.
  setChats(chat("waiting"), chat("quiet"));
  await view.rerender(placement);
  expect(threadsOnCanvas()).toEqual(["waiting", "quiet"]);
  await view.unmount();
});
