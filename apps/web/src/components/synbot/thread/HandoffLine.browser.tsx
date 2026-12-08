import "../../../index.css";
import "../kit/holobot.css";
import "./thread.css";

import {
  MessageId,
  ProjectId,
  ThreadId,
  type Bot,
  type BotCard,
  type BotDelegation,
} from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { EMPTY_SYNBOT_DATA } from "~/synbot/synbotState.logic";
import { useSynbotStore } from "~/synbot/synbotStore";
import { makeBot } from "~/synbot/synbotTestFixtures";

const nav = vi.hoisted(() => ({ openBot: vi.fn(), openTask: vi.fn() }));
const api = vi.hoisted(() => ({
  cancelDelegation: vi.fn(async () => undefined),
  cardAction: vi.fn(async () => undefined),
}));
const thread = vi.hoisted(() => ({ rows: [] as unknown[], answering: false }));

/** The exchange's bubbles read the app settings (Synara's chat bubble), which need a query client. */
function renderInApp(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

vi.mock("../synbotNav", () => ({
  useOpenBot: () => nav.openBot,
  useOpenTask: () => nav.openTask,
}));
vi.mock("~/nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/nativeApi")>()),
  readNativeApi: () => ({ bots: api }),
}));
vi.mock("./useBotThread", () => ({
  useBotThread: (bot: Bot) => ({
    rows: thread.rows,
    answering: thread.answering,
    step: null,
    threadId: bot.threadId,
  }),
}));

import { HandoffLine } from "./HandoffLine";

const bot = (overrides: Partial<Bot>): Bot =>
  makeBot({
    name: "X Post Ideas",
    role: "Posts",
    mascot: { shape: "clover", color: "#2f7bf5" },
    ...overrides,
  });

const jarvis = bot({
  id: ProjectId.makeUnsafe("main"),
  kind: "main",
  name: "Jarvis",
  threadId: ThreadId.makeUnsafe("thread-main"),
});
const posts = bot({});

const delegation = (overrides: Partial<BotDelegation>): BotDelegation => ({
  id: "d1",
  requestId: "r1",
  rootId: "d1",
  depth: 1,
  fromBotId: jarvis.id,
  fromThreadId: jarvis.threadId,
  toBotId: posts.id,
  toThreadId: posts.threadId,
  brief: "Take over the account's goal and today's insights.",
  state: "working",
  humanRooted: true,
  resultSummary: null,
  taskIds: [],
  createdAt: "2026-11-05T09:00:00.000Z",
  startedAt: "2026-11-05T09:00:01.000Z",
  settledAt: null,
  ...overrides,
});

const fromRow = {
  kind: "from",
  key: "from:synbot:delegation:d1",
  delegationId: "d1",
  brief: "Take over the account's goal and today's insights.",
  at: "2026-11-05T09:00:00.000Z",
};
const reply = (id: string, text: string) => ({
  kind: "message",
  key: `msg:${id}`,
  groupStart: true,
  message: {
    id: MessageId.makeUnsafe(id),
    role: "assistant",
    text,
    createdAt: "2026-11-05T09:01:00.000Z",
    streaming: false,
  },
});

function seed(delegations: readonly BotDelegation[]) {
  useSynbotStore.setState({
    status: "ready",
    error: null,
    data: { ...EMPTY_SYNBOT_DATA, bots: [jarvis, posts], delegations },
  });
}

beforeEach(() => {
  thread.rows = [];
  thread.answering = false;
  api.cancelDelegation.mockClear();
  api.cardAction.mockClear();
  nav.openBot.mockClear();
});
afterEach(() => {
  useSynbotStore.setState(useSynbotStore.getInitialState(), true);
});

describe("HandoffLine", () => {
  it("reads as one quiet line in the asking bot's thread and opens the exchange", async () => {
    seed([delegation({})]);
    thread.rows = [
      fromRow,
      reply("a1", "Got it: the goal and the insights are mine now."),
      { ...reply("u2", "Something else"), message: { ...reply("u2", "x").message, role: "user" } },
      reply("a2", "Not part of the exchange"),
    ];
    await renderInApp(
      <div className="hb">
        <HandoffLine
          delegationId="d1"
          fromBotId={jarvis.id}
          toBotId={posts.id}
          brief="Take over the account's goal and today's insights."
          side="from"
        />
      </div>,
    );
    const line = page.getByRole("button", { name: /^Messaged/ });
    await expect.element(line).toHaveTextContent("MessagedX Post IdeasWorking");
    await expect.element(page.getByText("Take over the account's goal")).not.toBeInTheDocument();

    await line.click();
    const exchange = page.getByRole("dialog", { name: "X Post Ideas and Jarvis" });
    await expect.element(exchange).toBeVisible();
    await expect
      .element(exchange.getByText("Take over the account's goal and today's insights."))
      .toBeVisible();
    await expect
      .element(exchange.getByText("Got it: the goal and the insights are mine now."))
      .toBeVisible();
    await expect.element(exchange.getByText("Not part of the exchange")).not.toBeInTheDocument();

    await exchange.getByRole("button", { name: "Stop", exact: true }).click();
    expect(api.cancelDelegation).toHaveBeenCalledWith({ delegationId: "d1" });

    await userEvent.keyboard("{Escape}");
    await expect.element(exchange).not.toBeInTheDocument();
  });

  it("keeps Start / Not now under the line while the receiving bot waits for them", async () => {
    seed([delegation({ state: "awaiting-start" })]);
    const card: BotCard = {
      id: "synbot:card:start:d1",
      kind: "delegation-start",
      botId: posts.id,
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
          toBotId={posts.id}
          brief="Take over"
          side="to"
          start={{ card, threadId: posts.threadId, resolution: undefined }}
        />
      </div>,
    );
    await expect
      .element(page.getByRole("button", { name: /^Message from/ }))
      .toHaveTextContent("Message fromJarvisWaiting for your Start");
    await page.getByRole("button", { name: "Start", exact: true }).click();
    expect(api.cardAction).toHaveBeenCalledWith({
      threadId: posts.threadId,
      cardId: card.id,
      optionId: "start",
    });
    await expect
      .element(page.getByRole("button", { name: /^Message from/ }))
      .toHaveTextContent("Message fromJarvisStart");

    // Waiting for its Start, the exchange offers no Stop: Not now answers it.
    await page.getByRole("button", { name: /^Message from/ }).click();
    const exchange = page.getByRole("dialog");
    await expect.element(exchange.getByRole("button", { name: "Close chat" })).toBeVisible();
    await expect
      .element(exchange.getByRole("button", { name: "Stop", exact: true }))
      .not.toBeInTheDocument();
    await exchange.getByRole("button", { name: "Close chat" }).click();
    await expect.element(exchange).not.toBeInTheDocument();
  });

  it("shows the delegation's result when the receiving bot's thread no longer holds its replies", async () => {
    seed([delegation({ state: "completed", resultSummary: "Three drafts are ready." })]);
    await renderInApp(
      <div className="hb">
        <HandoffLine delegationId="d1" brief="Draft three posts" side="from" />
      </div>,
    );
    const line = page.getByRole("button", { name: /^Messaged/ });
    await expect.element(line).toHaveTextContent("MessagedX Post IdeasFinished");
    await line.click();
    const exchange = page.getByRole("dialog");
    await expect.element(exchange.getByText("Three drafts are ready.")).toBeVisible();
    await expect
      .element(exchange.getByRole("button", { name: "Stop", exact: true }))
      .not.toBeInTheDocument();
    await exchange.getByRole("button", { name: "X Post Ideas", exact: false }).first().click();
    expect(nav.openBot).toHaveBeenCalledWith(posts);
  });
});
