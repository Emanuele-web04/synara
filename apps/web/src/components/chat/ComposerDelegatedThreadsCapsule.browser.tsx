// FILE: ComposerDelegatedThreadsCapsule.browser.tsx
// Purpose: Browser tests for the composer capsule of threads this chat created: shown
//          only while one is at work, its popover lists the live ones first, and a row
//          opens its thread.
// Layer: Vitest browser tests

import "../../index.css";

import { ThreadId, TurnId } from "@synara/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import { useStore } from "../../store";
import type { SidebarThreadSummary } from "../../types";
import { ComposerDelegatedThreadsCapsule } from "./ComposerDelegatedThreadsCapsule";

const CREATOR = ThreadId.makeUnsafe("creator");

function createdThread(
  id: string,
  overrides: Partial<SidebarThreadSummary> = {},
): SidebarThreadSummary {
  return {
    id: ThreadId.makeUnsafe(id),
    title: id,
    createdAt: "2026-12-01T10:00:00.000Z",
    creationSource: "synara_mcp",
    sourceThreadId: CREATOR,
    modelSelection: { provider: "codex", model: "gpt-5.6-terra" },
    session: { status: "running" },
    latestTurn: {
      turnId: TurnId.makeUnsafe(`turn-${id}`),
      state: "running",
      requestedAt: "2026-12-01T10:00:00.000Z",
      startedAt: "2026-12-01T10:00:00.000Z",
      completedAt: null,
      assistantMessageId: null,
    },
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasLiveTailWork: false,
    ...overrides,
  } as SidebarThreadSummary;
}

const done: Partial<SidebarThreadSummary> = {
  session: { status: "ready" } as SidebarThreadSummary["session"],
  latestTurn: {
    turnId: TurnId.makeUnsafe("turn-done"),
    state: "completed",
    requestedAt: "2026-12-01T10:00:00.000Z",
    startedAt: "2026-12-01T10:00:00.000Z",
    completedAt: "2026-12-01T10:00:04.000Z",
    assistantMessageId: null,
  },
};

function seed(...summaries: SidebarThreadSummary[]) {
  useStore.setState({
    sidebarThreadSummaryById: Object.fromEntries(summaries.map((summary) => [summary.id, summary])),
  });
}

afterEach(async () => {
  await cleanup();
  useStore.setState(useStore.getInitialState(), true);
  vi.restoreAllMocks();
});

it("stays hidden once every created thread has settled", async () => {
  seed(createdThread("thread-a", { title: "Calculate 17 times 23", ...done }));
  const screen = await render(
    <ComposerDelegatedThreadsCapsule creatorThreadId={CREATOR} onOpenThread={vi.fn()} />,
  );
  expect(screen.container.querySelector('[data-testid="delegated-threads-capsule"]')).toBeNull();
});

it("counts only this chat's live threads and opens one from its popover", async () => {
  seed(
    createdThread("thread-done", { title: "Capital of Canada", ...done }),
    createdThread("thread-running", {
      title: "Calculate 17 times 23",
      createdAt: "2026-12-01T10:00:01.000Z",
    }),
    createdThread("thread-blocked", {
      title: "Touch the probe file",
      createdAt: "2026-12-01T10:00:02.000Z",
      hasPendingApprovals: true,
    }),
    // Not this chat's: another creator's thread and an archived one.
    createdThread("thread-other", { sourceThreadId: ThreadId.makeUnsafe("someone-else") }),
    createdThread("thread-archived", { archivedAt: "2026-12-01T10:01:00.000Z" }),
  );
  const onOpenThread = vi.fn();
  const screen = await render(
    <ComposerDelegatedThreadsCapsule creatorThreadId={CREATOR} onOpenThread={onOpenThread} />,
  );

  const capsule = screen.getByTestId("delegated-threads-capsule");
  // Just the logos with their status dots and the count; the counts are spoken only.
  await expect.element(capsule).toHaveAccessibleName(/^2 threads ?, 1 needs you, 1 running$/);
  const dots = [...capsule.element().querySelectorAll("[data-delegated-thread-status]")].map(
    (dot) => dot.getAttribute("data-delegated-thread-status"),
  );
  expect(dots).toEqual(["running", "needsYou"]);

  await capsule.click();
  const popup = screen.getByTestId("delegated-threads-popup");
  await expect.element(popup).toBeVisible();
  // The live ones first, in creation order, then the settled one.
  const titles = [...popup.element().querySelectorAll("[data-delegated-thread-row]")].map(
    (row) => row.querySelector(".font-medium")?.textContent,
  );
  expect(titles).toEqual(["Calculate 17 times 23", "Touch the probe file", "Capital of Canada"]);

  await screen.getByRole("button", { name: "Review Touch the probe file" }).click();
  expect(onOpenThread).toHaveBeenCalledWith("thread-blocked");
  await vi.waitFor(() =>
    expect(document.querySelector('[data-testid="delegated-threads-popup"]')).toBeNull(),
  );
});
