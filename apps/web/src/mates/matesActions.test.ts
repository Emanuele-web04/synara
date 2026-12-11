import { ProjectId, ThreadId, type Mate } from "@synara/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface StopResult {
  readonly interruptedThreadIds: string[];
  readonly cancelledTaskIds: string[];
  readonly cancelledDelegationIds: string[];
}

const api = vi.hoisted(() => ({
  mates: {
    remove: vi.fn<(input: { id: string }) => Promise<void>>(),
    stopAll: vi.fn<(input: { mateId?: string }) => Promise<StopResult>>(),
    markRead: vi.fn<(input: { mateId: string; unread: boolean }) => Promise<Mate>>(),
    addRule: vi.fn<(input: { threadId: string; requestId: string }) => Promise<Mate>>(),
    removeRule: vi.fn<(input: { mateId: string; command: string }) => Promise<Mate>>(),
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
  addMateRule,
  askToRemoveMate,
  askToStopAllMates,
  cancelMatesConfirm,
  confirmMatesAction,
  markMateReadSoon,
  reactToMessage,
  removeMateRule,
  setMateUnread,
  stopMates,
  useMatesConfirm,
} from "./matesActions";
import { reactionKey } from "./matesState.logic";
import { useMatesStore } from "./matesStore";

const doomed = { id: ProjectId.makeUnsafe("mate-doomed"), name: "Doomed" };

beforeEach(() => {
  useMatesConfirm.setState(useMatesConfirm.getInitialState(), true);
  useMatesStore.setState(useMatesStore.getInitialState(), true);
  api.mates.remove.mockReset();
  api.mates.stopAll.mockReset();
  api.mates.markRead.mockReset();
  api.mates.react.mockReset();
  api.mates.addRule.mockReset();
  api.mates.removeRule.mockReset();
  toast.add.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  useMatesConfirm.setState(useMatesConfirm.getInitialState(), true);
  useMatesStore.setState(useMatesStore.getInitialState(), true);
});

describe("SynMate confirmation", () => {
  it("asks, and Cancel closes the question without acting", () => {
    askToStopAllMates();
    expect(useMatesConfirm.getState().request).toEqual({ kind: "stop-all" });
    cancelMatesConfirm();
    expect(useMatesConfirm.getState().request).toBeNull();
    expect(api.mates.stopAll).not.toHaveBeenCalled();
  });

  it("removes the mate it asked about and reports its id", async () => {
    useMatesStore.setState({
      data: { ...useMatesStore.getState().data, mates: [{ ...doomed } as unknown as Mate] },
    });
    api.mates.remove.mockResolvedValue(undefined);
    askToRemoveMate(doomed);
    await expect(confirmMatesAction()).resolves.toBe("mate-doomed");
    expect(api.mates.remove).toHaveBeenCalledWith({ id: "mate-doomed" });
    expect(useMatesStore.getState().data.mates).toEqual([]);
    expect(useMatesConfirm.getState()).toMatchObject({ request: null, busy: false });
  });

  it("closes after a failed removal and says so in a toast", async () => {
    api.mates.remove.mockRejectedValue(new Error("busy"));
    askToRemoveMate(doomed);
    await expect(confirmMatesAction()).resolves.toBeNull();
    expect(toast.add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", description: "busy" }),
    );
    expect(useMatesConfirm.getState().request).toBeNull();
  });

  it("keeps the question open and unchanged while its answer runs", async () => {
    const stopped: { resolve?: (result: StopResult) => void } = {};
    api.mates.stopAll.mockReturnValue(
      new Promise<StopResult>((resolve) => {
        stopped.resolve = resolve;
      }),
    );
    askToStopAllMates();
    const running = confirmMatesAction();
    expect(useMatesConfirm.getState().busy).toBe(true);
    cancelMatesConfirm();
    askToRemoveMate(doomed);
    expect(useMatesConfirm.getState().request).toEqual({ kind: "stop-all" });
    stopped.resolve?.({
      interruptedThreadIds: [],
      cancelledTaskIds: [],
      cancelledDelegationIds: [],
    });
    await running;
    expect(api.mates.stopAll).toHaveBeenCalledWith({});
    expect(useMatesConfirm.getState()).toMatchObject({ request: null, busy: false });
    expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));
  });
});

/** A host that keeps reactions and read marks (its snapshot carried `reactions`). */
function withMessageState(on: boolean) {
  useMatesStore.setState({ data: { ...useMatesStore.getState().data, messageState: on } });
}

describe("read marks", () => {
  const mateId = ProjectId.makeUnsafe("mate-a");
  const marked = (unread: boolean) =>
    ({ id: mateId, readAt: "2026-11-05T10:00:00.000Z", markedUnread: unread }) as unknown as Mate;

  it("sends one quiet mark-read for a burst of calls", async () => {
    vi.useFakeTimers();
    withMessageState(true);
    api.mates.markRead.mockResolvedValue(marked(false));
    markMateReadSoon(mateId);
    markMateReadSoon(mateId);
    markMateReadSoon(mateId);
    await vi.runAllTimersAsync();
    expect(api.mates.markRead).toHaveBeenCalledTimes(1);
    expect(api.mates.markRead).toHaveBeenCalledWith({ mateId, unread: false });
    expect(useMatesStore.getState().data.mates).toEqual([marked(false)]);
  });

  it("never calls a host without read marks, and stays quiet when one refuses", async () => {
    vi.useFakeTimers();
    markMateReadSoon(mateId);
    await vi.runAllTimersAsync();
    expect(api.mates.markRead).not.toHaveBeenCalled();
    withMessageState(true);
    api.mates.markRead.mockRejectedValue(new Error("unknown method"));
    markMateReadSoon(mateId);
    await vi.runAllTimersAsync();
    expect(toast.add).not.toHaveBeenCalled();
  });

  it("Mark as unread cancels a pending quiet mark-read", async () => {
    vi.useFakeTimers();
    withMessageState(true);
    api.mates.markRead.mockResolvedValue(marked(true));
    markMateReadSoon(mateId);
    await setMateUnread({ id: mateId }, true);
    await vi.runAllTimersAsync();
    expect(api.mates.markRead).toHaveBeenCalledTimes(1);
    expect(api.mates.markRead).toHaveBeenCalledWith({ mateId, unread: true });
  });
});

describe("reactions", () => {
  const threadId = ThreadId.makeUnsafe("thread-a");
  const key = reactionKey(threadId, "m1");

  it("shows a reaction at once and keeps the host's answer", async () => {
    withMessageState(true);
    api.mates.react.mockResolvedValue({ threadId, messageId: "m1", emoji: ["👍"] });
    const sent = reactToMessage({ threadId, messageId: "m1", emoji: "👍", on: true });
    expect(useMatesStore.getState().data.reactions[key]).toEqual(["👍"]);
    await sent;
    expect(useMatesStore.getState().data.reactions[key]).toEqual(["👍"]);
  });

  it("takes a refused reaction back off and says so", async () => {
    withMessageState(true);
    api.mates.react.mockRejectedValue(new Error("limit"));
    await reactToMessage({ threadId, messageId: "m1", emoji: "👍", on: true });
    expect(useMatesStore.getState().data.reactions[key]).toBeUndefined();
    expect(toast.add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", description: "limit" }),
    );
  });

  it("does nothing on a host without reactions", async () => {
    await reactToMessage({ threadId, messageId: "m1", emoji: "👍", on: true });
    expect(api.mates.react).not.toHaveBeenCalled();
  });
});

describe("mate rules", () => {
  const ruled = {
    id: ProjectId.makeUnsafe("mate-ruled"),
    name: "Ruled",
    rules: [{ kind: "command", command: "bun run test", createdAt: "2026-12-06T00:00:00.000Z" }],
  } as unknown as Mate;
  const input = {
    threadId: ThreadId.makeUnsafe("thread-ruled"),
    requestId: "req-1" as never,
  };

  it("keeps the rule the server made and says so", async () => {
    api.mates.addRule.mockResolvedValue(ruled);
    await expect(addMateRule(input)).resolves.toBe(true);
    expect(api.mates.addRule).toHaveBeenCalledWith(input);
    expect(useMatesStore.getState().data.mates).toEqual([ruled]);
    expect(toast.add).not.toHaveBeenCalled();
  });

  it("reports a refused rule and says it was not kept", async () => {
    api.mates.addRule.mockRejectedValue(new Error("Only a command a mate is waiting to run."));
    await expect(addMateRule(input)).resolves.toBe(false);
    expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });

  it("removes a rule and applies the mate the server returns", async () => {
    useMatesStore.setState({ data: { ...useMatesStore.getState().data, mates: [ruled] } });
    const without = { ...ruled, rules: [] } as unknown as Mate;
    api.mates.removeRule.mockResolvedValue(without);
    await removeMateRule(ruled, "bun run test");
    expect(api.mates.removeRule).toHaveBeenCalledWith({
      mateId: "mate-ruled",
      command: "bun run test",
    });
    expect(useMatesStore.getState().data.mates).toEqual([without]);
  });
});

describe("notices for another window", () => {
  it("hands a failure and a success to the given notify instead of a toast here", async () => {
    withMessageState(true);
    api.mates.markRead.mockRejectedValue(new Error("no such mate"));
    const notify = vi.fn();
    await setMateUnread({ id: doomed.id }, true, notify);
    api.mates.stopAll.mockResolvedValue({
      interruptedThreadIds: [],
      cancelledTaskIds: [],
      cancelledDelegationIds: [],
    });
    await stopMates(doomed, notify);
    expect(toast.add).not.toHaveBeenCalled();
    expect(notify.mock.calls.map(([notice]) => notice.type)).toEqual(["error", "success"]);
    expect(notify.mock.calls[0]![0]).toMatchObject({ description: "no such mate" });
  });
});
