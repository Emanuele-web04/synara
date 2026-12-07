import { ProjectId, ThreadId, type Bot } from "@synara/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface StopResult {
  readonly interruptedThreadIds: string[];
  readonly cancelledTaskIds: string[];
  readonly cancelledDelegationIds: string[];
}

const api = vi.hoisted(() => ({
  bots: {
    remove: vi.fn<(input: { id: string }) => Promise<void>>(),
    stopAll: vi.fn<(input: { botId?: string }) => Promise<StopResult>>(),
    markRead: vi.fn<(input: { botId: string; unread: boolean }) => Promise<Bot>>(),
    addRule: vi.fn<(input: { threadId: string; requestId: string }) => Promise<Bot>>(),
    removeRule: vi.fn<(input: { botId: string; command: string }) => Promise<Bot>>(),
    react:
      vi.fn<
        (input: {
          threadId: string;
          messageId: string;
          emoji: string;
          on: boolean;
        }) => Promise<{ threadId: string; messageId: string; emoji: string[] }>
      >(),
  },
}));
const toast = vi.hoisted(() => ({ add: vi.fn() }));

vi.mock("~/nativeApi", () => ({ readNativeApi: () => api }));
vi.mock("~/components/ui/toast", () => ({ toastManager: toast }));

import {
  addBotRule,
  askToRemoveBot,
  askToStopAllBots,
  cancelSynbotConfirm,
  confirmSynbotAction,
  markBotReadSoon,
  reactToMessage,
  removeBotRule,
  setBotUnread,
  stopBots,
  useSynbotConfirm,
} from "./synbotActions";
import { reactionKey } from "./synbotState.logic";
import { useSynbotStore } from "./synbotStore";

const doomed = { id: ProjectId.makeUnsafe("bot-doomed"), name: "Doomed" };

beforeEach(() => {
  useSynbotConfirm.setState(useSynbotConfirm.getInitialState(), true);
  useSynbotStore.setState(useSynbotStore.getInitialState(), true);
  api.bots.remove.mockReset();
  api.bots.stopAll.mockReset();
  api.bots.markRead.mockReset();
  api.bots.react.mockReset();
  api.bots.addRule.mockReset();
  api.bots.removeRule.mockReset();
  toast.add.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  useSynbotConfirm.setState(useSynbotConfirm.getInitialState(), true);
  useSynbotStore.setState(useSynbotStore.getInitialState(), true);
});

describe("SynBot confirmation", () => {
  it("asks, and Cancel closes the question without acting", () => {
    askToStopAllBots();
    expect(useSynbotConfirm.getState().request).toEqual({ kind: "stop-all" });
    cancelSynbotConfirm();
    expect(useSynbotConfirm.getState().request).toBeNull();
    expect(api.bots.stopAll).not.toHaveBeenCalled();
  });

  it("removes the bot it asked about and reports its id", async () => {
    useSynbotStore.setState({
      data: { ...useSynbotStore.getState().data, bots: [{ ...doomed } as unknown as Bot] },
    });
    api.bots.remove.mockResolvedValue(undefined);
    askToRemoveBot(doomed);
    await expect(confirmSynbotAction()).resolves.toBe("bot-doomed");
    expect(api.bots.remove).toHaveBeenCalledWith({ id: "bot-doomed" });
    expect(useSynbotStore.getState().data.bots).toEqual([]);
    expect(useSynbotConfirm.getState()).toMatchObject({ request: null, busy: false });
  });

  it("closes after a failed removal and says so in a toast", async () => {
    api.bots.remove.mockRejectedValue(new Error("busy"));
    askToRemoveBot(doomed);
    await expect(confirmSynbotAction()).resolves.toBeNull();
    expect(toast.add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", description: "busy" }),
    );
    expect(useSynbotConfirm.getState().request).toBeNull();
  });

  it("keeps the question open and unchanged while its answer runs", async () => {
    const stopped: { resolve?: (result: StopResult) => void } = {};
    api.bots.stopAll.mockReturnValue(
      new Promise<StopResult>((resolve) => {
        stopped.resolve = resolve;
      }),
    );
    askToStopAllBots();
    const running = confirmSynbotAction();
    expect(useSynbotConfirm.getState().busy).toBe(true);
    cancelSynbotConfirm();
    askToRemoveBot(doomed);
    expect(useSynbotConfirm.getState().request).toEqual({ kind: "stop-all" });
    stopped.resolve?.({
      interruptedThreadIds: [],
      cancelledTaskIds: [],
      cancelledDelegationIds: [],
    });
    await running;
    expect(api.bots.stopAll).toHaveBeenCalledWith({});
    expect(useSynbotConfirm.getState()).toMatchObject({ request: null, busy: false });
    expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));
  });
});

/** A host that keeps reactions and read marks (its snapshot carried `reactions`). */
function withMessageState(on: boolean) {
  useSynbotStore.setState({ data: { ...useSynbotStore.getState().data, messageState: on } });
}

describe("read marks", () => {
  const botId = ProjectId.makeUnsafe("bot-a");
  const marked = (unread: boolean) =>
    ({ id: botId, readAt: "2026-11-05T10:00:00.000Z", markedUnread: unread }) as unknown as Bot;

  it("sends one quiet mark-read for a burst of calls", async () => {
    vi.useFakeTimers();
    withMessageState(true);
    api.bots.markRead.mockResolvedValue(marked(false));
    markBotReadSoon(botId);
    markBotReadSoon(botId);
    markBotReadSoon(botId);
    await vi.runAllTimersAsync();
    expect(api.bots.markRead).toHaveBeenCalledTimes(1);
    expect(api.bots.markRead).toHaveBeenCalledWith({ botId, unread: false });
    expect(useSynbotStore.getState().data.bots).toEqual([marked(false)]);
  });

  it("never calls a host without read marks, and stays quiet when one refuses", async () => {
    vi.useFakeTimers();
    markBotReadSoon(botId);
    await vi.runAllTimersAsync();
    expect(api.bots.markRead).not.toHaveBeenCalled();
    withMessageState(true);
    api.bots.markRead.mockRejectedValue(new Error("unknown method"));
    markBotReadSoon(botId);
    await vi.runAllTimersAsync();
    expect(toast.add).not.toHaveBeenCalled();
  });

  it("Mark as unread cancels a pending quiet mark-read", async () => {
    vi.useFakeTimers();
    withMessageState(true);
    api.bots.markRead.mockResolvedValue(marked(true));
    markBotReadSoon(botId);
    await setBotUnread({ id: botId }, true);
    await vi.runAllTimersAsync();
    expect(api.bots.markRead).toHaveBeenCalledTimes(1);
    expect(api.bots.markRead).toHaveBeenCalledWith({ botId, unread: true });
  });
});

describe("reactions", () => {
  const threadId = ThreadId.makeUnsafe("thread-a");
  const key = reactionKey(threadId, "m1");

  it("shows a reaction at once and keeps the host's answer", async () => {
    withMessageState(true);
    api.bots.react.mockResolvedValue({ threadId, messageId: "m1", emoji: ["👍"] });
    const sent = reactToMessage({ threadId, messageId: "m1", emoji: "👍", on: true });
    expect(useSynbotStore.getState().data.reactions[key]).toEqual(["👍"]);
    await sent;
    expect(useSynbotStore.getState().data.reactions[key]).toEqual(["👍"]);
  });

  it("takes a refused reaction back off and says so", async () => {
    withMessageState(true);
    api.bots.react.mockRejectedValue(new Error("limit"));
    await reactToMessage({ threadId, messageId: "m1", emoji: "👍", on: true });
    expect(useSynbotStore.getState().data.reactions[key]).toBeUndefined();
    expect(toast.add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", description: "limit" }),
    );
  });

  it("does nothing on a host without reactions", async () => {
    await reactToMessage({ threadId, messageId: "m1", emoji: "👍", on: true });
    expect(api.bots.react).not.toHaveBeenCalled();
  });
});

describe("bot rules", () => {
  const ruled = {
    id: ProjectId.makeUnsafe("bot-ruled"),
    name: "Ruled",
    rules: [{ kind: "command", command: "bun run test", createdAt: "2026-12-06T00:00:00.000Z" }],
  } as unknown as Bot;
  const input = {
    threadId: ThreadId.makeUnsafe("thread-ruled"),
    requestId: "req-1" as never,
  };

  it("keeps the rule the server made and says so", async () => {
    api.bots.addRule.mockResolvedValue(ruled);
    await expect(addBotRule(input)).resolves.toBe(true);
    expect(api.bots.addRule).toHaveBeenCalledWith(input);
    expect(useSynbotStore.getState().data.bots).toEqual([ruled]);
    expect(toast.add).not.toHaveBeenCalled();
  });

  it("reports a refused rule and says it was not kept", async () => {
    api.bots.addRule.mockRejectedValue(new Error("Only a command a bot is waiting to run."));
    await expect(addBotRule(input)).resolves.toBe(false);
    expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });

  it("removes a rule and applies the bot the server returns", async () => {
    useSynbotStore.setState({ data: { ...useSynbotStore.getState().data, bots: [ruled] } });
    const without = { ...ruled, rules: [] } as unknown as Bot;
    api.bots.removeRule.mockResolvedValue(without);
    await removeBotRule(ruled, "bun run test");
    expect(api.bots.removeRule).toHaveBeenCalledWith({
      botId: "bot-ruled",
      command: "bun run test",
    });
    expect(useSynbotStore.getState().data.bots).toEqual([without]);
  });
});

describe("notices for another window", () => {
  it("hands a failure and a success to the given notify instead of a toast here", async () => {
    withMessageState(true);
    api.bots.markRead.mockRejectedValue(new Error("no such bot"));
    const notify = vi.fn();
    await setBotUnread({ id: doomed.id }, true, notify);
    api.bots.stopAll.mockResolvedValue({
      interruptedThreadIds: [],
      cancelledTaskIds: [],
      cancelledDelegationIds: [],
    });
    await stopBots(doomed, notify);
    expect(toast.add).not.toHaveBeenCalled();
    expect(notify.mock.calls.map(([notice]) => notice.type)).toEqual(["error", "success"]);
    expect(notify.mock.calls[0]![0]).toMatchObject({ description: "no such bot" });
  });
});
