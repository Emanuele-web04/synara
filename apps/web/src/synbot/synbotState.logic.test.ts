import { DEFAULT_BOT_SETTINGS, ProjectId, ThreadId, type BotDelegation } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  EMPTY_SYNBOT_DATA,
  reactionKey,
  altoGrantRetry,
  applyBotStreamEvent,
  botByThreadId,
  delegationBrief,
  offersBotRule,
  orderedBots,
  ruleBotForThread,
  selectedBot,
  sidebarRowLine,
  sidebarRowMark,
  synbotHasStoppableWork,
  synbotNeedsYouCount,
  synbotRunningCount,
  taskEntryForThread,
  tasksForBot,
} from "./synbotState.logic";
import { makeBot, makeBotTask } from "./synbotTestFixtures";

const bot = makeBot;
const task = makeBotTask;

describe("applyBotStreamEvent", () => {
  it("replaces state on snapshot and upserts bots, settings and delegations", () => {
    const main = bot({ id: ProjectId.makeUnsafe("main"), kind: "main", name: "SynBot" });
    let data = applyBotStreamEvent(EMPTY_SYNBOT_DATA, {
      type: "snapshot",
      snapshot: { bots: [main], settings: DEFAULT_BOT_SETTINGS, delegations: [], tasks: [] },
    });
    data = applyBotStreamEvent(data, { type: "bot-upserted", bot: bot({}) });
    data = applyBotStreamEvent(data, { type: "bot-upserted", bot: bot({ status: "waiting" }) });
    expect(data.bots).toHaveLength(2);
    expect(synbotNeedsYouCount(data)).toBe(1);
    data = applyBotStreamEvent(data, {
      type: "settings-updated",
      settings: { ...DEFAULT_BOT_SETTINGS, mergeProofEnabled: true },
    });
    expect(data.settings.mergeProofEnabled).toBe(true);
    const delegation = {
      id: "d1",
      fromThreadId: ThreadId.makeUnsafe("thread-main"),
      toThreadId: ThreadId.makeUnsafe("thread-a"),
    } as BotDelegation;
    data = applyBotStreamEvent(data, { type: "delegation-upserted", delegation });
    expect(data.delegations).toEqual([delegation]);
    data = applyBotStreamEvent(data, { type: "bot-removed", botId: ProjectId.makeUnsafe("bot-a") });
    expect(data.bots.map((entry) => entry.id)).toEqual(["main"]);
  });

  it("keeps the user's reactions per message and knows whether the host has them", () => {
    const threadId = ThreadId.makeUnsafe("thread-a");
    const old = applyBotStreamEvent(EMPTY_SYNBOT_DATA, {
      type: "snapshot",
      snapshot: { bots: [], settings: DEFAULT_BOT_SETTINGS, delegations: [], tasks: [] },
    });
    expect(old.messageState).toBe(false);
    let data = applyBotStreamEvent(EMPTY_SYNBOT_DATA, {
      type: "snapshot",
      snapshot: {
        bots: [],
        settings: DEFAULT_BOT_SETTINGS,
        delegations: [],
        tasks: [],
        reactions: [{ threadId, messageId: "m1", emoji: ["👍"] }],
      },
    });
    expect(data.messageState).toBe(true);
    expect(data.reactions[reactionKey(threadId, "m1")]).toEqual(["👍"]);
    data = applyBotStreamEvent(data, {
      type: "reactions-updated",
      reactions: { threadId, messageId: "m2", emoji: ["🎉", "❤️"] },
    });
    data = applyBotStreamEvent(data, {
      type: "reactions-updated",
      reactions: { threadId, messageId: "m1", emoji: [] },
    });
    expect(data.reactions).toEqual({ [reactionKey(threadId, "m2")]: ["🎉", "❤️"] });
  });

  it("keeps the newest task revision", () => {
    const botId = ProjectId.makeUnsafe("bot-a");
    let data = applyBotStreamEvent(EMPTY_SYNBOT_DATA, {
      type: "task-upserted",
      botId,
      task: task({ revision: 3, state: "completed" }),
    });
    data = applyBotStreamEvent(data, { type: "task-upserted", botId, task: task({ revision: 2 }) });
    expect(tasksForBot(data, botId)[0]?.state).toBe("completed");
  });
});

describe("orderedBots", () => {
  it("puts SynBot first, then pinned and other bots by name", () => {
    const ordered = orderedBots([
      bot({ id: ProjectId.makeUnsafe("q"), name: "QA" }),
      bot({ id: ProjectId.makeUnsafe("m"), kind: "main", name: "SynBot" }),
      bot({ id: ProjectId.makeUnsafe("f"), name: "Frontend", pinned: true }),
      bot({ id: ProjectId.makeUnsafe("b"), name: "Backend" }),
    ]);
    expect(ordered.main?.name).toBe("SynBot");
    expect(ordered.pinned.map((entry) => entry.name)).toEqual(["Frontend"]);
    expect(ordered.others.map((entry) => entry.name)).toEqual(["Backend", "QA"]);
    expect(botByThreadId({ ...EMPTY_SYNBOT_DATA, bots: [bot({})] }, "thread-a")?.name).toBe(
      "Frontend",
    );
  });
});

describe("selectedBot", () => {
  const main = bot({ id: ProjectId.makeUnsafe("main"), kind: "main", name: "SynBot" });
  const frontend = bot({ id: ProjectId.makeUnsafe("front"), name: "Frontend" });
  const data = { ...EMPTY_SYNBOT_DATA, bots: [frontend, main] };

  it("is the bot `?bot=` names, or SynBot without one", () => {
    expect(selectedBot(data, "front")?.name).toBe("Frontend");
    expect(selectedBot(data, undefined)?.name).toBe("SynBot");
  });

  it("falls back to SynBot for a bot that is gone (a stale link)", () => {
    expect(selectedBot(data, "removed-bot")?.name).toBe("SynBot");
  });

  it("is nothing before the bots load", () => {
    expect(selectedBot(EMPTY_SYNBOT_DATA, "front")).toBeNull();
  });
});

describe("synbotHasStoppableWork", () => {
  const idle = { ...EMPTY_SYNBOT_DATA, bots: [bot({})] };

  it("is false when every bot is idle and nothing runs", () => {
    expect(synbotHasStoppableWork(EMPTY_SYNBOT_DATA)).toBe(false);
    expect(
      synbotHasStoppableWork({
        ...idle,
        tasks: [{ botId: ProjectId.makeUnsafe("bot-a"), task: task({ state: "completed" }) }],
        delegations: [{ id: "d1", state: "cancelled" } as BotDelegation],
      }),
    ).toBe(false);
  });

  it("is true while a bot works or waits for the user", () => {
    expect(synbotHasStoppableWork({ ...idle, bots: [bot({ status: "working" })] })).toBe(true);
    expect(synbotHasStoppableWork({ ...idle, bots: [bot({ status: "waiting" })] })).toBe(true);
  });

  it("is true while a task is queued or running, or a hand-off is open", () => {
    expect(
      synbotHasStoppableWork({
        ...idle,
        tasks: [{ botId: ProjectId.makeUnsafe("bot-a"), task: task({ state: "queued" }) }],
      }),
    ).toBe(true);
    expect(
      synbotHasStoppableWork({
        ...idle,
        delegations: [{ id: "d1", state: "awaiting-start" } as BotDelegation],
      }),
    ).toBe(true);
  });
});

describe("synbotRunningCount", () => {
  it("counts each bot once, whatever keeps it running", () => {
    const front = ProjectId.makeUnsafe("front");
    const docs = ProjectId.makeUnsafe("docs");
    expect(synbotRunningCount(EMPTY_SYNBOT_DATA)).toBe(0);
    expect(
      synbotRunningCount({
        ...EMPTY_SYNBOT_DATA,
        bots: [bot({ id: front, status: "working" }), bot({ id: docs, status: "idle" })],
        tasks: [
          { botId: front, task: task({ state: "working" }) },
          { botId: docs, task: task({ state: "completed" }) },
        ],
        delegations: [
          { id: "d1", state: "working", toBotId: front } as BotDelegation,
          { id: "d2", state: "sent", toBotId: docs } as BotDelegation,
          { id: "d3", state: "completed", toBotId: docs } as BotDelegation,
        ],
      }),
    ).toBe(2);
  });
});

describe("sidebarRowLine", () => {
  it("says what waits on the user, with its last word when there is one", () => {
    expect(sidebarRowLine("waiting", "Check the project")).toEqual({
      kind: "waiting",
      preview: "Check the project",
    });
    expect(sidebarRowLine("waiting", "  ")).toEqual({ kind: "waiting", preview: null });
  });

  it("shows the last word while idle or paused, the status while working or silent", () => {
    expect(sidebarRowLine("idle", "README checked")).toEqual({
      kind: "preview",
      text: "README checked",
    });
    expect(sidebarRowLine("paused", "Paused here")).toEqual({
      kind: "preview",
      text: "Paused here",
    });
    expect(sidebarRowLine("working", "README checked")).toEqual({ kind: "status" });
    expect(sidebarRowLine("idle", null)).toEqual({ kind: "status" });
  });
});

describe("sidebarRowMark", () => {
  it("is amber while the bot waits, else the unread dot, never a working dot", () => {
    expect(sidebarRowMark("waiting", true)).toBe("waiting");
    expect(sidebarRowMark("waiting", false)).toBe("waiting");
    expect(sidebarRowMark("idle", true)).toBe("unread");
    expect(sidebarRowMark("working", true)).toBe("unread");
    expect(sidebarRowMark("working", false)).toBeNull();
    expect(sidebarRowMark("idle", false)).toBeNull();
  });
});

describe("altoGrantRetry", () => {
  it("re-opens SynBot once per grant, however often the server keeps refusing", () => {
    let retried = false;
    let retries = 0;
    // The page's status cycles refused -> loading -> refused while the plan shows Alto.
    for (const status of ["refused", "loading", "refused", "loading", "refused"]) {
      const next = altoGrantRetry({
        granted: true,
        subscriptionRequired: status === "refused",
        retried,
      });
      retried = next.retried;
      if (next.retry) retries += 1;
    }
    expect(retries).toBe(1);
    // Losing Alto and getting it back allows one more.
    retried = altoGrantRetry({ granted: false, subscriptionRequired: true, retried }).retried;
    expect(altoGrantRetry({ granted: true, subscriptionRequired: true, retried }).retry).toBe(true);
  });
});

describe("delegationBrief", () => {
  const delegations = [
    { id: "d1", brief: "Build the page" },
    { id: "d2", brief: "Test the page" },
  ] as BotDelegation[];

  it("is the brief of the delegation with that id", () => {
    expect(delegationBrief(delegations, "d2")).toBe("Test the page");
  });

  it("is null for a delegation the window does not hold", () => {
    expect(delegationBrief(delegations, "gone")).toBeNull();
    expect(delegationBrief([], "d1")).toBeNull();
  });
});

describe("taskEntryForThread", () => {
  const entry = {
    botId: ProjectId.makeUnsafe("bot-a"),
    task: task({ workerThreadId: ThreadId.makeUnsafe("worker-a") }),
  };
  const data = { ...EMPTY_SYNBOT_DATA, tasks: [{ ...entry, task: task({ id: "w0" }) }, entry] };

  it("is the task that runs in the thread, with the bot that owns it", () => {
    expect(taskEntryForThread(data, "worker-a")).toBe(entry);
  });

  it("is nothing for a thread no task runs in, a bot's own chat included", () => {
    expect(taskEntryForThread(data, "thread-a")).toBeUndefined();
  });
});

describe("ruleBotForThread", () => {
  const withRules = bot({ rules: [] });
  const data = {
    ...EMPTY_SYNBOT_DATA,
    bots: [withRules],
    tasks: [
      {
        botId: ProjectId.makeUnsafe("bot-a"),
        task: task({ workerThreadId: ThreadId.makeUnsafe("worker-a") }),
      },
    ],
  };

  it("is the bot of its chat or of a task running in the thread", () => {
    expect(ruleBotForThread(data, "thread-a")?.id).toBe("bot-a");
    expect(ruleBotForThread(data, "worker-a")?.id).toBe("bot-a");
  });

  it("is nothing for other threads and for hosts that predate rules", () => {
    expect(ruleBotForThread(data, "thread-other")).toBeNull();
    expect(ruleBotForThread(data, null)).toBeNull();
    expect(ruleBotForThread({ ...data, bots: [bot({})] }, "thread-a")).toBeNull();
  });
});

describe("offersBotRule", () => {
  it("offers only command approvals of providers that carry the exact command", () => {
    expect(offersBotRule({ requestKind: "command" }, "codex")).toBe(true);
    expect(offersBotRule({ requestKind: "command" }, "claudeAgent")).toBe(true);
    expect(offersBotRule({ requestKind: "command" }, "opencode")).toBe(false);
    expect(offersBotRule({ requestKind: "command" }, null)).toBe(false);
    for (const requestKind of ["file-change", "file-read", "permissions", "tool"]) {
      expect(offersBotRule({ requestKind }, "codex")).toBe(false);
    }
    expect(offersBotRule({ requestKind: "command", approvalScope: "computer-task" }, "codex")).toBe(
      false,
    );
  });
});
