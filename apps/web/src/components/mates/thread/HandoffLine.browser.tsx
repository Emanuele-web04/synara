import "../../../index.css";
import "../kit/holobot.css";
import "./thread.css";

import {
  ProjectId,
  ThreadId,
  type Mate,
  type MateCard,
  type MateDelegation,
} from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { EMPTY_MATES_DATA } from "~/mates/matesState.logic";
import { useMatesStore } from "~/mates/matesStore";
import { makeMate } from "~/mates/matesTestFixtures";

const nav = vi.hoisted(() => ({ openMate: vi.fn(), openTask: vi.fn() }));
const api = vi.hoisted(() => ({
  cancelDelegation: vi.fn(async () => undefined),
  cardAction: vi.fn(async () => undefined),
}));

/** The brief's bubble reads the app settings (Synara's chat bubble), which need a query client. */
function renderInApp(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

vi.mock("../matesNav", () => ({
  useOpenMate: () => nav.openMate,
  useOpenTask: () => nav.openTask,
}));
vi.mock("~/nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/nativeApi")>()),
  readNativeApi: () => ({ mates: api }),
}));

import { HandoffLine } from "./HandoffLine";

const mate = (overrides: Partial<Mate>): Mate =>
  makeMate({
    name: "X Post Ideas",
    role: "Posts",
    mascot: { shape: "clover", color: "#2f7bf5" },
    ...overrides,
  });

const jarvis = mate({
  id: ProjectId.makeUnsafe("main"),
  kind: "main",
  name: "Jarvis",
  threadId: ThreadId.makeUnsafe("thread-main"),
});
const posts = mate({});

const BRIEF = "Take over the account's goal and today's insights.";

const delegation = (overrides: Partial<MateDelegation>): MateDelegation => ({
  id: "d1",
  requestId: "r1",
  rootId: "d1",
  depth: 1,
  fromMateId: jarvis.id,
  fromThreadId: jarvis.threadId,
  toMateId: posts.id,
  toThreadId: posts.threadId,
  brief: BRIEF,
  state: "working",
  humanRooted: true,
  resultSummary: null,
  taskIds: [],
  createdAt: "2026-11-05T09:00:00.000Z",
  startedAt: "2026-11-05T09:00:01.000Z",
  settledAt: null,
  ...overrides,
});

function seed(delegations: readonly MateDelegation[]) {
  useMatesStore.setState({
    status: "ready",
    error: null,
    data: { ...EMPTY_MATES_DATA, mates: [jarvis, posts], delegations },
  });
}

beforeEach(() => {
  api.cancelDelegation.mockClear();
  api.cardAction.mockClear();
  nav.openMate.mockClear();
});
afterEach(() => {
  useMatesStore.setState(useMatesStore.getInitialState(), true);
});

describe("HandoffLine", () => {
  it("reads as one quiet line in the asking mate's thread and opens the message sent", async () => {
    seed([delegation({})]);
    await renderInApp(
      <div className="hb">
        <HandoffLine
          delegationId="d1"
          fromMateId={jarvis.id}
          toMateId={posts.id}
          brief={BRIEF}
          side="from"
        />
      </div>,
    );
    const line = page.getByRole("button", { name: "Asked X Post Ideas" });
    // No state word on the line, and no brief until it is opened.
    await expect.element(line).toHaveTextContent("→AskedX Post Ideas");
    await expect.element(page.getByText(BRIEF)).not.toBeInTheDocument();

    await line.click();
    const card = page.getByRole("dialog");
    await expect.element(card.getByText(BRIEF)).toBeVisible();
    await expect.element(card.getByText("Working")).toBeVisible();

    await card.getByRole("button", { name: "Stop", exact: true }).click();
    expect(api.cancelDelegation).toHaveBeenCalledWith({ delegationId: "d1" });

    await card.getByRole("button", { name: "Open X Post Ideas" }).click();
    expect(nav.openMate).toHaveBeenCalledWith(posts);

    await userEvent.keyboard("{Escape}");
    await expect.element(card).not.toBeInTheDocument();
  });

  it("shows the brief as the sender's bubble and Start / Not now under it", async () => {
    seed([delegation({ state: "awaiting-start" })]);
    const card: MateCard = {
      id: "mates:card:start:d1",
      kind: "delegation-start",
      mateId: posts.id,
      title: "Jarvis asks X Post Ideas: Take over",
      options: [
        { id: "start", label: "Start", tone: "primary" },
        { id: "not-now", label: "Not now", tone: "dismiss" },
      ],
      delegationId: "d1",
      createdAt: "2026-11-05T09:00:00.000Z",
    };
    await renderInApp(
      <div className="hb">
        <HandoffLine
          delegationId="d1"
          toMateId={posts.id}
          brief="Take over"
          side="to"
          start={{ card, threadId: posts.threadId, resolution: undefined }}
        />
      </div>,
    );
    await expect
      .element(page.getByRole("button", { name: "Message from Jarvis" }))
      .toHaveTextContent("Message fromJarvis");
    await expect.element(page.getByText("Take over", { exact: true })).toBeVisible();

    // Waiting for its Start, the card offers no Stop: Not now answers it.
    await page.getByRole("button", { name: "Message from Jarvis" }).click();
    const message = page.getByRole("dialog");
    await expect.element(message.getByText("Waiting for your Start")).toBeVisible();
    await expect
      .element(message.getByRole("button", { name: "Stop", exact: true }))
      .not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await page.getByRole("button", { name: "Start", exact: true }).click();
    expect(api.cardAction).toHaveBeenCalledWith({
      threadId: posts.threadId,
      cardId: card.id,
      optionId: "start",
    });
  });

  it.each([
    { state: "failed", word: "Failed" },
    { state: "cancelled", word: "Stopped" },
  ] as const)("says on the line when a hand-off ended $state", async ({ state, word }) => {
    seed([delegation({ state, settledAt: "2026-11-05T09:05:00.000Z" })]);
    await renderInApp(
      <div className="hb">
        <HandoffLine delegationId="d1" brief="Draft three posts" side="from" />
      </div>,
    );
    const line = page.getByRole("button", { name: `Asked X Post Ideas, ${word}` });
    await expect.element(line).toHaveTextContent(new RegExp(`^→AskedX Post Ideas·${word}$`));
  });

  it("keeps a finished hand-off's line free of state words", async () => {
    seed([delegation({ state: "completed", settledAt: "2026-11-05T09:05:00.000Z" })]);
    await renderInApp(
      <div className="hb">
        <HandoffLine delegationId="d1" brief="Draft three posts" side="from" />
      </div>,
    );
    await expect
      .element(page.getByRole("button", { name: "Asked X Post Ideas" }))
      .toHaveTextContent(/^→AskedX Post Ideas$/);
  });

  it("keeps the brief on the card once the hand-off has ended", async () => {
    seed([delegation({ state: "completed", resultSummary: "Three drafts are ready." })]);
    await renderInApp(
      <div className="hb">
        <HandoffLine delegationId="d1" brief="Draft three posts" side="from" />
      </div>,
    );
    await page.getByRole("button", { name: "Asked X Post Ideas" }).click();
    const card = page.getByRole("dialog");
    await expect.element(card.getByText("Draft three posts")).toBeVisible();
    await expect
      .element(card.getByRole("button", { name: "Stop", exact: true }))
      .not.toBeInTheDocument();
  });
});
