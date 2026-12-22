import { ThreadId, TurnId } from "@synara/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeReadModelThread, makeState, makeThread } from "../storeTestFixtures";
import { canBatchBackgroundShell, createBackgroundShellBatch } from "./-backgroundShellBatch";

const thread = makeReadModelThread({});
const update = (sequence: number) => ({ kind: "thread-upserted" as const, sequence, thread });

describe("background shell updates", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {
      setTimeout,
      clearTimeout,
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("publishes events from separate tasks in order without restarting the deadline", () => {
    const publish = vi.fn();
    const batch = createBackgroundShellBatch(publish, 100);
    batch.push(update(1));
    setTimeout(() => batch.push(update(2)), 5);
    vi.advanceTimersByTime(15);
    expect(publish).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(publish).toHaveBeenCalledExactlyOnceWith([update(1), update(2)]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("makes progress without frames and cancels stale flushes at barriers", () => {
    const publish = vi.fn();
    const batch = createBackgroundShellBatch(publish, 2);
    batch.push(update(1));
    vi.advanceTimersByTime(16);
    expect(publish).toHaveBeenCalledExactlyOnceWith([update(1)]);
    batch.push(update(2));
    batch.push(update(3));
    expect(publish).toHaveBeenNthCalledWith(2, [update(2), update(3)]);
    batch.push(update(4));
    batch.flush();
    batch.flush();
    vi.runAllTimers();
    expect(publish).toHaveBeenCalledTimes(3);
    expect(publish).toHaveBeenLastCalledWith([update(4)]);
  });

  it("keeps new threads, attention changes and session or turn transitions synchronous", () => {
    const state = makeState(makeThread());
    expect(canBatchBackgroundShell(state, thread)).toBe(true);
    expect(canBatchBackgroundShell(state, { ...thread, id: ThreadId.makeUnsafe("fresh") })).toBe(
      false,
    );
    expect(canBatchBackgroundShell(state, { ...thread, hasPendingApprovals: true })).toBe(false);
    expect(
      canBatchBackgroundShell(makeState(makeThread({ hasPendingUserInput: true })), thread),
    ).toBe(false);
    expect(canBatchBackgroundShell(state, { ...thread, pendingBackgroundTaskCount: 1 })).toBe(
      false,
    );
    expect(
      canBatchBackgroundShell(state, {
        ...thread,
        latestTurn: {
          turnId: TurnId.makeUnsafe("next"),
          state: "running",
          requestedAt: thread.createdAt,
          startedAt: thread.createdAt,
          completedAt: null,
          assistantMessageId: null,
        },
      }),
    ).toBe(false);
    expect(
      canBatchBackgroundShell(state, {
        ...thread,
        session: {
          threadId: thread.id,
          status: "ready",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: null,
          lastError: null,
          updatedAt: thread.createdAt,
        },
      }),
    ).toBe(false);
  });
});
