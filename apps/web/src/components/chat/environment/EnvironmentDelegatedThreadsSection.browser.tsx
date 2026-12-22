import "../../../index.css";

import { ThreadId, TurnId } from "@synara/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import { useStore } from "../../../store";
import type { SidebarThreadSummary } from "../../../types";
import { EnvironmentDelegatedThreadsSection } from "./EnvironmentDelegatedThreadsSection";

const CREATOR = ThreadId.makeUnsafe("creator");

function createdThread(
  id: string,
  title: string,
  overrides: Partial<SidebarThreadSummary> = {},
): SidebarThreadSummary {
  return {
    id: ThreadId.makeUnsafe(id),
    title,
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

afterEach(async () => {
  await cleanup();
  useStore.setState(useStore.getInitialState(), true);
  vi.restoreAllMocks();
});

it("renders nothing when this chat created no thread", async () => {
  useStore.setState({
    sidebarThreadSummaryById: {
      other: createdThread("other", "Someone else's", {
        sourceThreadId: ThreadId.makeUnsafe("someone-else"),
      }),
    },
  });
  const screen = await render(
    <EnvironmentDelegatedThreadsSection creatorThreadId={CREATOR} onOpenThread={vi.fn()} />,
  );
  expect(
    screen.container.querySelector('[data-testid="environment-delegated-threads-section"]'),
  ).toBeNull();
});

it("lists the threads that need the reader first and opens one", async () => {
  useStore.setState({
    sidebarThreadSummaryById: {
      done: createdThread("done", "Capital of Canada", {
        session: { status: "ready" } as SidebarThreadSummary["session"],
        latestTurn: {
          turnId: TurnId.makeUnsafe("turn-done"),
          state: "completed",
          requestedAt: "2026-12-01T10:00:00.000Z",
          startedAt: "2026-12-01T10:00:00.000Z",
          completedAt: "2026-12-01T10:00:04.000Z",
          assistantMessageId: null,
        },
      }),
      running: createdThread("running", "Calculate 17 times 23", {
        createdAt: "2026-12-01T10:00:01.000Z",
      }),
      blocked: createdThread("blocked", "Touch the probe file", {
        createdAt: "2026-12-01T10:00:02.000Z",
        hasPendingApprovals: true,
      }),
    },
  });
  const onOpenThread = vi.fn();
  const screen = await render(
    <EnvironmentDelegatedThreadsSection creatorThreadId={CREATOR} onOpenThread={onOpenThread} />,
  );

  const section = screen.getByTestId("environment-delegated-threads-section");
  await expect.element(section).toBeVisible();
  const statuses = [...section.element().querySelectorAll("[data-delegated-thread-status]")].map(
    (mark) => mark.getAttribute("data-delegated-thread-status"),
  );
  expect(statuses).toEqual(["needsYou", "running", "done"]);
  await expect
    .element(screen.getByRole("button", { name: /Capital of Canada/ }))
    .toHaveTextContent("4s");

  await screen.getByRole("button", { name: /Touch the probe file/ }).click();
  expect(onOpenThread).toHaveBeenCalledWith("blocked");
});

it("keeps one dot per status in the header while the list is collapsed", async () => {
  useStore.setState({
    sidebarThreadSummaryById: {
      running: createdThread("running", "Calculate 17 times 23"),
      alsoRunning: createdThread("alsoRunning", "Calculate 19 times 29"),
      blocked: createdThread("blocked", "Touch the probe file", { hasPendingApprovals: true }),
    },
  });
  const screen = await render(
    <EnvironmentDelegatedThreadsSection creatorThreadId={CREATOR} onOpenThread={vi.fn()} />,
  );
  const header = screen.getByRole("button", { name: /^Threads/ });
  const row = screen.getByRole("button", { name: /Touch the probe file/ });
  const headerStatuses = () =>
    [...header.element().querySelectorAll("[data-delegated-thread-status]")].map((mark) =>
      mark.getAttribute("data-delegated-thread-status"),
    );
  await expect.element(row).toBeVisible();
  expect(headerStatuses()).toEqual([]);

  await header.click();
  await expect.element(header).toHaveAttribute("aria-expanded", "false");
  await expect.element(row).not.toBeInTheDocument();
  expect(headerStatuses()).toEqual(["needsYou", "running"]);

  await header.click();
  await expect.element(row).toBeVisible();
  expect(headerStatuses()).toEqual([]);
});
