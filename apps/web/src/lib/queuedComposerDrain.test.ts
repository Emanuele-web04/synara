import {
  ApprovalRequestId,
  MessageId,
  ThreadId,
  TurnId,
  type PendingClaudeCacheReview,
} from "@synara/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { QueuedComposerTurn } from "../composerDraftStore";
import {
  createLocalDispatchSnapshot,
  LOCAL_DISPATCH_TURN_TAKEOVER_TIMEOUT_MS,
} from "../components/ChatView.logic";
import { useComposerDraftStore } from "../composerDraftStore";
import { resetComposerDraftStore } from "../composerDraftStoreTestFixtures";
import { useStore } from "../store";
import { initialState } from "../storeState";
import { makeActivity, makeState, makeThread } from "../storeTestFixtures";
import type { Thread, ThreadSession } from "../types";
import { updateThreadDispatch, useThreadDispatchStore } from "./chatDispatchStore";
import { runComposerSendOnce } from "./composerSendOwnership";
import * as queuedDispatch from "./queuedComposerDispatch";
import {
  armQueuedComposerSteerGate,
  cancelQueuedComposerWorktreeHandoff,
  claimQueuedComposerAutoDispatch,
  clearQueuedComposerAutoDispatchRetry,
  endQueuedComposerAutoDispatch,
  getQueuedComposerAutoDispatchRetryDelay,
  getQueuedComposerSteerGate,
  holdQueuedComposerTurnsForStop,
  isQueuedComposerAwaitingTurnStart,
  releaseQueuedComposerAutoDispatch,
  recordQueuedComposerAutoDispatchFailure,
  resetQueuedComposerDrainForTests,
  shouldAutoDispatchQueuedComposerTurn,
  startQueuedComposerDrainWatcher,
  tryBeginQueuedComposerAutoDispatch,
  type QueuedComposerAutoDispatchGates,
} from "./queuedComposerDrain";
import { deriveQueuedComposerPause } from "./queuedComposerPause";
import { makeUsageLimitRecovery } from "../storeTestFixtures";

const THREAD_ID = ThreadId.makeUnsafe("thread-1");
const LIVE_TURN_ID = TurnId.makeUnsafe("turn-live");

function makeCacheReview(
  status: PendingClaudeCacheReview["status"] = "pending",
): PendingClaudeCacheReview {
  return {
    reviewId: "cache-review-1",
    messageId: MessageId.makeUnsafe("held-message"),
    sourceEventSequence: 8,
    assessment: {
      observedAt: "2026-09-16T10:00:00.000Z",
      state: "likely-expired",
      source: "session-start",
    },
    status,
    createdAt: "2026-09-16T10:00:00.000Z",
  };
}

const OPEN_GATES: QueuedComposerAutoDispatchGates = {
  hasQueueableLiveTurn: false,
  phase: "ready",
  isSendBusy: false,
  isConnecting: false,
  isAwaitingTurnStart: false,
  steerGate: null,
  hasPendingApproval: false,
  hasPendingProgress: false,
  pendingUserInputCount: 0,
  queuedTurnCount: 1,
};

function makeQueuedChatTurn(id: string): QueuedComposerTurn {
  return {
    id,
    kind: "chat",
    createdAt: "2026-03-13T12:00:00.000Z",
    previewText: `queued ${id}`,
    prompt: `queued ${id}`,
    images: [],
    files: [],
    assistantSelections: [],
    browserAnnotations: [],
    terminalContexts: [],
    fileComments: [],
    pastedTexts: [],
    pullRequestContexts: [],
    skills: [],
    mentions: [],
    selectedProvider: "codex",
    selectedModel: "gpt-5",
    selectedPromptEffort: null,
    modelSelection: {
      provider: "codex",
      model: "gpt-5",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    envMode: "local",
  };
}

function makeSession(status: ThreadSession["status"], activeTurnId?: TurnId): ThreadSession {
  return {
    provider: "codex",
    status,
    orchestrationStatus: status === "running" ? "running" : "ready",
    createdAt: "2026-02-13T00:00:00.000Z",
    updatedAt: "2026-02-13T00:00:00.000Z",
    ...(activeTurnId ? { activeTurnId } : {}),
  };
}

function makeLatestTurn(
  state: NonNullable<Thread["latestTurn"]>["state"],
  turnId: TurnId = LIVE_TURN_ID,
): NonNullable<Thread["latestTurn"]> {
  return {
    turnId,
    state,
    requestedAt: "2026-03-13T11:59:00.000Z",
    startedAt: "2026-03-13T11:59:01.000Z",
    completedAt: state === "running" ? null : "2026-03-13T12:00:30.000Z",
    assistantMessageId: null,
  };
}

function seedThread(thread: Thread): void {
  useStore.setState(makeState(thread));
}

function startHeldSend(): { send: Promise<boolean>; settle: (accepted: boolean) => void } {
  let settle!: (accepted: boolean) => void;
  const send = runComposerSendOnce(
    THREAD_ID,
    () => new Promise<boolean>((resolve) => (settle = resolve)),
  );
  return { send, settle: (accepted) => settle(accepted) };
}

async function flushDrain(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("shouldAutoDispatchQueuedComposerTurn", () => {
  it("blocks drain while disconnected, connecting, or send-busy", () => {
    expect(shouldAutoDispatchQueuedComposerTurn({ ...OPEN_GATES, phase: "disconnected" })).toBe(
      false,
    );
    expect(
      shouldAutoDispatchQueuedComposerTurn({
        ...OPEN_GATES,
        phase: "connecting",
        isConnecting: true,
      }),
    ).toBe(false);
    expect(shouldAutoDispatchQueuedComposerTurn({ ...OPEN_GATES, isSendBusy: true })).toBe(false);
  });

  it("drains a resumed closed provider session only while the transport is available", () => {
    expect(
      shouldAutoDispatchQueuedComposerTurn({
        ...OPEN_GATES,
        phase: "disconnected",
        canResumeClosedSession: true,
        isTransportAvailable: true,
      }),
    ).toBe(true);
    expect(
      shouldAutoDispatchQueuedComposerTurn({
        ...OPEN_GATES,
        phase: "disconnected",
        canResumeClosedSession: true,
        isTransportAvailable: false,
      }),
    ).toBe(false);
  });

  it("blocks drain while a steer gate, approval, or user input is outstanding", () => {
    expect(
      shouldAutoDispatchQueuedComposerTurn({
        ...OPEN_GATES,
        steerGate: {
          sawInterruptGap: false,
          gapStartedAt: null,
          armedActiveTurnId: "turn-original",
        },
      }),
    ).toBe(false);
    expect(shouldAutoDispatchQueuedComposerTurn({ ...OPEN_GATES, hasPendingApproval: true })).toBe(
      false,
    );
    expect(shouldAutoDispatchQueuedComposerTurn({ ...OPEN_GATES, hasPendingProgress: true })).toBe(
      false,
    );
    expect(shouldAutoDispatchQueuedComposerTurn({ ...OPEN_GATES, pendingUserInputCount: 1 })).toBe(
      false,
    );
  });

  it("blocks drain while the queue is paused after a stop or failure", () => {
    expect(shouldAutoDispatchQueuedComposerTurn({ ...OPEN_GATES, isQueuePaused: true })).toBe(
      false,
    );
    expect(shouldAutoDispatchQueuedComposerTurn({ ...OPEN_GATES, isQueuePaused: false })).toBe(
      true,
    );
  });
});

describe("deriveQueuedComposerPause", () => {
  it.each(["waiting", "resuming"] as const)(
    "keeps local drafts held during host %s even after Resume",
    (state) => {
      const recovery = makeUsageLimitRecovery({ state, resetAt: "2026-01-01T00:00:00.000Z" });
      expect(
        deriveQueuedComposerPause({
          latestTurn: null,
          activities: [],
          threadError: null,
          queuedTurnCount: 1,
          stoppedTurnId: null,
          resumedTurnId: recovery.turnId,
          usageLimitRecovery: recovery,
        }),
      ).toEqual({ reason: "usage-limit", turnId: recovery.turnId });
    },
  );

  const base = {
    activities: [],
    threadError: null,
    queuedTurnCount: 2,
    stoppedTurnId: null,
    resumedTurnId: null,
  } as const;

  it("keeps sending after a turn that ended normally or is still running", () => {
    expect(deriveQueuedComposerPause({ ...base, latestTurn: null })).toBeNull();
    expect(
      deriveQueuedComposerPause({ ...base, latestTurn: makeLatestTurn("completed") }),
    ).toBeNull();
    expect(
      deriveQueuedComposerPause({
        ...base,
        stoppedTurnId: LIVE_TURN_ID,
        latestTurn: makeLatestTurn("running"),
      }),
    ).toBeNull();
  });

  it("pauses after a user stop even when the provider settles the turn as completed", () => {
    for (const state of ["interrupted", "completed"] as const) {
      expect(
        deriveQueuedComposerPause({
          ...base,
          stoppedTurnId: LIVE_TURN_ID,
          latestTurn: makeLatestTurn(state),
        }),
      ).toEqual({ reason: "stopped", turnId: LIVE_TURN_ID });
    }
  });

  it("does not pause for an interrupt the user did not request, such as a steer", () => {
    expect(
      deriveQueuedComposerPause({ ...base, latestTurn: makeLatestTurn("interrupted") }),
    ).toBeNull();
  });

  it("pauses after a failed turn", () => {
    expect(deriveQueuedComposerPause({ ...base, latestTurn: makeLatestTurn("error") })).toEqual({
      reason: "error",
      turnId: LIVE_TURN_ID,
    });
  });

  it("names a usage limit that ended the turn", () => {
    const rateLimited = makeActivity({
      kind: "account.rate-limited",
      payload: { status: "rejected" },
      turnId: LIVE_TURN_ID,
      createdAt: "2026-03-13T12:00:20.000Z",
    });
    expect(
      deriveQueuedComposerPause({
        ...base,
        activities: [rateLimited],
        latestTurn: makeLatestTurn("completed"),
      }),
    ).toEqual({ reason: "usage-limit", turnId: LIVE_TURN_ID });
    expect(
      deriveQueuedComposerPause({
        ...base,
        threadError: "Claude usage limit reached. Try again later.",
        latestTurn: makeLatestTurn("error"),
      }),
    ).toEqual({ reason: "usage-limit", turnId: LIVE_TURN_ID });
  });

  it("does not pause a newer completed turn for a late rejection owned by an older turn", () => {
    expect(
      deriveQueuedComposerPause({
        ...base,
        latestTurn: makeLatestTurn("completed"),
        activities: [
          makeActivity({
            kind: "account.rate-limited",
            payload: { status: "rejected" },
            turnId: TurnId.makeUnsafe("turn-older"),
            createdAt: "2026-03-13T12:00:20.000Z",
          }),
        ],
      }),
    ).toBeNull();
  });

  it("keeps a stop pause through a turn the server promoted from its own queue", () => {
    expect(
      deriveQueuedComposerPause({
        ...base,
        stoppedTurnId: LIVE_TURN_ID,
        latestTurn: makeLatestTurn("completed", TurnId.makeUnsafe("turn-server-promoted")),
      }),
    ).toEqual({ reason: "stopped", turnId: "turn-server-promoted" });
  });

  it("releases a failure pause on Resume, on an empty queue, or after a newer normal turn", () => {
    expect(
      deriveQueuedComposerPause({
        ...base,
        queuedTurnCount: 0,
        latestTurn: makeLatestTurn("error"),
      }),
    ).toBeNull();
    expect(
      deriveQueuedComposerPause({
        ...base,
        resumedTurnId: LIVE_TURN_ID,
        latestTurn: makeLatestTurn("error"),
      }),
    ).toBeNull();
    expect(
      deriveQueuedComposerPause({
        ...base,
        resumedTurnId: LIVE_TURN_ID,
        latestTurn: makeLatestTurn("completed", TurnId.makeUnsafe("turn-sent-by-hand")),
      }),
    ).toBeNull();
  });
});

describe("queued composer drain watcher", () => {
  type DrainDispatch = NonNullable<
    NonNullable<Parameters<typeof startQueuedComposerDrainWatcher>[0]>["dispatch"]
  >;
  const dispatch = vi.fn<DrainDispatch>(async () => true);

  beforeEach(() => {
    resetQueuedComposerDrainForTests();
    resetComposerDraftStore();
    useStore.setState(initialState);
    dispatch.mockReset();
    dispatch.mockResolvedValue(true);
    startQueuedComposerDrainWatcher({ dispatch });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetQueuedComposerDrainForTests();
    resetComposerDraftStore();
    useThreadDispatchStore.setState(useThreadDispatchStore.getInitialState(), true);
    useStore.setState(useStore.getInitialState(), true);
  });

  it.each([1, 2])(
    "keeps draining when one of two watchers unsubscribes %i times",
    async (times) => {
      const leave = startQueuedComposerDrainWatcher();
      for (let i = 0; i < times; i++) leave();
      seedThread(makeThread({ id: THREAD_ID, session: makeSession("ready") }));
      useComposerDraftStore
        .getState()
        .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("remaining"));
      await flushDrain();
      expect(dispatch).toHaveBeenCalledOnce();
    },
  );

  it.each(["pending tick", "late view release"])(
    "leaves the queue intact after the last watcher stops (%s)",
    async (trigger) => {
      resetQueuedComposerDrainForTests();
      const headless = vi
        .spyOn(queuedDispatch, "dispatchQueuedComposerTurnHeadless")
        .mockResolvedValue(true);
      const stop = startQueuedComposerDrainWatcher({ dispatch });
      seedThread(makeThread({ id: THREAD_ID, session: makeSession("ready") }));
      if (trigger === "late view release") {
        claimQueuedComposerAutoDispatch(THREAD_ID);
        stop();
      }
      useComposerDraftStore.getState().enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("deferred"));
      if (trigger === "pending tick") stop();
      else releaseQueuedComposerAutoDispatch(THREAD_ID);
      await flushDrain();
      expect(headless).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
      expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns[0]?.id).toBe(
        "deferred",
      );

      const stopNext = startQueuedComposerDrainWatcher({ dispatch });
      await flushDrain();
      expect(dispatch).toHaveBeenCalledOnce();
      stopNext();
    },
  );

  it.each([null, "waiting", "resuming"] as const)(
    "sends a closed provider's failed queue head after Resume once host recovery %s clears",
    async (hostRecoveryState) => {
      resetQueuedComposerDrainForTests();
      const closedThread = makeThread({
        id: THREAD_ID,
        session: makeSession("closed"),
        latestTurn: makeLatestTurn("error"),
        usageLimitRecovery: hostRecoveryState
          ? makeUsageLimitRecovery({ state: hostRecoveryState, turnId: LIVE_TURN_ID })
          : null,
      });
      seedThread(closedThread);
      useComposerDraftStore
        .getState()
        .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-failed"));
      startQueuedComposerDrainWatcher({ dispatch });
      await flushDrain();
      expect(dispatch).not.toHaveBeenCalled();

      useComposerDraftStore.getState().resumeQueuedTurns(THREAD_ID, LIVE_TURN_ID);
      await flushDrain();
      if (hostRecoveryState) {
        expect(dispatch).not.toHaveBeenCalled();
        expect(
          useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns,
        ).toHaveLength(1);
        expect(getQueuedComposerAutoDispatchRetryDelay(THREAD_ID, "queued-failed")).toBeUndefined();
        seedThread({ ...closedThread, usageLimitRecovery: null });
        await flushDrain();
      }
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch.mock.calls[0]?.[0].queuedTurn.id).toBe("queued-failed");
      expect(
        useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns ?? [],
      ).toHaveLength(0);
    },
  );

  it("holds every cache review status without consuming retries and resumes after clearance", async () => {
    vi.useFakeTimers();
    const idleThread = makeThread({ id: THREAD_ID, session: makeSession("ready") });
    seedThread({ ...idleThread, claudeCacheReview: makeCacheReview() });
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-held"));

    for (const status of ["pending", "responding", "compacting", "failed", "uncertain"] as const) {
      seedThread({ ...idleThread, claudeCacheReview: makeCacheReview(status) });
      await flushDrain();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(dispatch).not.toHaveBeenCalled();
      expect(getQueuedComposerAutoDispatchRetryDelay(THREAD_ID, "queued-held")).toBeUndefined();
      expect(
        useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns,
      ).toHaveLength(1);
    }

    seedThread({ ...idleThread, claudeCacheReview: null });
    await flushDrain();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0].queuedTurn.id).toBe("queued-held");
    expect(
      useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns ?? [],
    ).toHaveLength(0);
  });

  it("does not charge a failed drain attempt to retries when a cache review appeared during dispatch", async () => {
    const idleThread = makeThread({ id: THREAD_ID, session: makeSession("ready") });
    seedThread(idleThread);
    dispatch.mockImplementationOnce(async () => {
      seedThread({ ...idleThread, claudeCacheReview: makeCacheReview() });
      return false;
    });
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-race"));

    await flushDrain();
    await flushDrain();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(getQueuedComposerAutoDispatchRetryDelay(THREAD_ID, "queued-race")).toBeUndefined();
    expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns).toHaveLength(
      1,
    );

    seedThread({ ...idleThread, claudeCacheReview: null });
    await flushDrain();
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it("acknowledges the held message by id without draining or resending it", async () => {
    const idleThread = makeThread({ id: THREAD_ID, session: makeSession("ready") });
    seedThread(idleThread);
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-first"));
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-second"));
    await flushDrain();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(isQueuedComposerAwaitingTurnStart(THREAD_ID)).toBe(true);

    seedThread({
      ...idleThread,
      claudeCacheReview: { ...makeCacheReview(), reviewId: "unrelated-review" },
    });
    await flushDrain();
    expect(isQueuedComposerAwaitingTurnStart(THREAD_ID)).toBe(true);

    const messageId = dispatch.mock.calls[0]?.[0].messageId;
    expect(messageId).toBeDefined();
    seedThread({
      ...idleThread,
      claudeCacheReview: { ...makeCacheReview(), messageId: messageId! },
    });
    await flushDrain();
    expect(isQueuedComposerAwaitingTurnStart(THREAD_ID)).toBe(false);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(
      useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns.map(({ id }) => id),
    ).toEqual(["queued-second"]);

    seedThread({ ...idleThread, claudeCacheReview: null });
    await flushDrain();
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(dispatch.mock.calls[1]?.[0].queuedTurn.id).toBe("queued-second");
  });

  it("consumes a queued message whose durable review arrived despite a lost dispatch acknowledgement", async () => {
    const idleThread = makeThread({ id: THREAD_ID, session: makeSession("ready") });
    seedThread(idleThread);
    dispatch.mockImplementationOnce(async ({ messageId }) => {
      seedThread({
        ...idleThread,
        claudeCacheReview: { ...makeCacheReview(), messageId: messageId! },
      });
      return false;
    });
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("accepted-held"));
    await flushDrain();
    await flushDrain();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(
      useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns ?? [],
    ).toHaveLength(0);
    seedThread({ ...idleThread, claudeCacheReview: null });
    await flushDrain();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("resets an exhausted retry budget when a claimed chat resolves its cache review", async () => {
    const idleThread = makeThread({ id: THREAD_ID, session: makeSession("ready") });
    claimQueuedComposerAutoDispatch(THREAD_ID);
    seedThread({ ...idleThread, claudeCacheReview: makeCacheReview() });
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-claimed"));
    for (let attempt = 0; attempt < 4; attempt += 1) {
      recordQueuedComposerAutoDispatchFailure(THREAD_ID, "queued-claimed");
    }
    expect(getQueuedComposerAutoDispatchRetryDelay(THREAD_ID, "queued-claimed")).toBeNull();

    seedThread({ ...idleThread, claudeCacheReview: null });
    expect(getQueuedComposerAutoDispatchRetryDelay(THREAD_ID, "queued-claimed")).toBeUndefined();
    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();
    releaseQueuedComposerAutoDispatch(THREAD_ID);
    await flushDrain();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("drains a backgrounded thread when its live turn settles and ChatView is unmounted", async () => {
    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("running", LIVE_TURN_ID),
      }),
    );
    useComposerDraftStore.getState().enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-1"));

    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();

    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("ready"),
      }),
    );

    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledTimes(1);
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: THREAD_ID,
        dispatchMode: "queue",
        queuedTurn: expect.objectContaining({ id: "queued-1" }),
      }),
    );
    expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns ?? []).toEqual(
      [],
    );
  });

  it("waits for a restored queue head's images before sending it", async () => {
    seedThread(makeThread({ id: THREAD_ID, session: makeSession("ready") }));
    const pendingImage = {
      id: "img-1",
      name: "image.png",
      mimeType: "image/png",
      sizeBytes: 4,
      blobKey: `${THREAD_ID}:queued-queued-1-img-1`,
    };
    useComposerDraftStore.getState().enqueueQueuedTurn(THREAD_ID, {
      ...makeQueuedChatTurn("queued-1"),
      pendingBlobImages: [pendingImage],
    } as QueuedComposerTurn);

    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();

    const file = new File([new Uint8Array(4)], "image.png", { type: "image/png" });
    useComposerDraftStore.getState().resolveQueuedTurnPendingImages(THREAD_ID, "queued-1", {
      images: [{ type: "image", ...pendingImage, previewUrl: "blob:restored-image", file }],
    });

    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledTimes(1);
    });
    const sent = dispatch.mock.calls[0]?.[0].queuedTurn;
    expect(sent?.kind === "chat" ? sent.images.map((image) => image.id) : []).toEqual(["img-1"]);
  });

  it("holds a background queue after a stopped turn until the user resumes it", async () => {
    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("running", LIVE_TURN_ID),
        latestTurn: makeLatestTurn("running"),
      }),
    );
    useComposerDraftStore.getState().enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-1"));
    useComposerDraftStore.getState().enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-2"));
    holdQueuedComposerTurnsForStop(THREAD_ID);

    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("ready"),
        latestTurn: makeLatestTurn("completed"),
      }),
    );
    await flushDrain();
    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();
    expect(
      useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns.map((t) => t.id),
    ).toEqual(["queued-1", "queued-2"]);

    useComposerDraftStore.getState().resumeQueuedTurns(THREAD_ID, LIVE_TURN_ID);
    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledTimes(1);
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ queuedTurn: expect.objectContaining({ id: "queued-1" }) }),
    );
  });

  it("withdraws the stop hold when the stop request fails", async () => {
    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("running", LIVE_TURN_ID),
        latestTurn: makeLatestTurn("running"),
      }),
    );
    useComposerDraftStore.getState().enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-1"));
    const releaseHold = holdQueuedComposerTurnsForStop(THREAD_ID);
    expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queueStoppedTurnId).toBe(
      LIVE_TURN_ID,
    );

    releaseHold();
    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("ready"),
        latestTurn: makeLatestTurn("completed"),
      }),
    );
    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledTimes(1);
    });
  });

  it("waits for the dispatched background turn to start before sending the next item", async () => {
    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("ready"),
      }),
    );
    useComposerDraftStore.getState().enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-1"));
    useComposerDraftStore.getState().enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-2"));

    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledTimes(1);
    });
    await flushDrain();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(isQueuedComposerAwaitingTurnStart(THREAD_ID)).toBe(true);
    expect(
      useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns.map(({ id }) => id),
    ).toEqual(["queued-2"]);

    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("running", LIVE_TURN_ID),
      }),
    );
    await flushDrain();
    expect(dispatch).toHaveBeenCalledTimes(1);

    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("ready"),
      }),
    );
    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledTimes(2);
    });
    expect(dispatch.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({
        queuedTurn: expect.objectContaining({ id: "queued-2" }),
      }),
    );
  });

  it("bounds retries when background dispatch keeps failing", async () => {
    vi.useFakeTimers();
    dispatch.mockResolvedValue(false);
    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("ready"),
      }),
    );
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-failing"));

    await flushDrain();
    expect(dispatch).toHaveBeenCalledTimes(1);
    await flushDrain();
    expect(dispatch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(dispatch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(dispatch).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(dispatch).toHaveBeenCalledTimes(4);

    await vi.advanceTimersByTimeAsync(60_000);
    await flushDrain();
    expect(dispatch).toHaveBeenCalledTimes(4);
  });

  it("shares the bounded retry budget with a claimed ChatView drain", () => {
    resetQueuedComposerDrainForTests();
    let now = 10_000;
    startQueuedComposerDrainWatcher({ dispatch, now: () => now });
    claimQueuedComposerAutoDispatch(THREAD_ID);
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-claimed-failing"));

    recordQueuedComposerAutoDispatchFailure(THREAD_ID, "queued-claimed-failing");
    expect(getQueuedComposerAutoDispatchRetryDelay(THREAD_ID, "queued-claimed-failing")).toBe(
      1_000,
    );
    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("ready"),
        error: "Turn start failed for test.",
      }),
    );
    expect(getQueuedComposerAutoDispatchRetryDelay(THREAD_ID, "queued-claimed-failing")).toBe(
      1_000,
    );

    now += 1_000;
    recordQueuedComposerAutoDispatchFailure(THREAD_ID, "queued-claimed-failing");
    expect(getQueuedComposerAutoDispatchRetryDelay(THREAD_ID, "queued-claimed-failing")).toBe(
      5_000,
    );

    now += 5_000;
    recordQueuedComposerAutoDispatchFailure(THREAD_ID, "queued-claimed-failing");
    expect(getQueuedComposerAutoDispatchRetryDelay(THREAD_ID, "queued-claimed-failing")).toBe(
      15_000,
    );

    now += 15_000;
    recordQueuedComposerAutoDispatchFailure(THREAD_ID, "queued-claimed-failing");
    expect(getQueuedComposerAutoDispatchRetryDelay(THREAD_ID, "queued-claimed-failing")).toBeNull();

    clearQueuedComposerAutoDispatchRetry(THREAD_ID);
    expect(
      getQueuedComposerAutoDispatchRetryDelay(THREAD_ID, "queued-claimed-failing"),
    ).toBeUndefined();
  });

  it("does not schedule drain work for unrelated streaming message updates", async () => {
    resetQueuedComposerDrainForTests();
    const now = vi.fn(() => Date.now());
    startQueuedComposerDrainWatcher({ dispatch, now });
    const streamingMessage = {
      id: MessageId.makeUnsafe("assistant-streaming"),
      role: "assistant" as const,
      text: "first chunk",
      createdAt: "2026-02-13T00:00:01.000Z",
      streaming: true,
    };
    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("running", LIVE_TURN_ID),
        messages: [streamingMessage],
      }),
    );
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-streaming"));
    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();
    now.mockClear();

    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("running", LIVE_TURN_ID),
        messages: [{ ...streamingMessage, text: "first chunk, second chunk" }],
      }),
    );
    await flushDrain();

    expect(now).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("does not drain a claimed thread, then drains after ChatView unmounts", async () => {
    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("ready"),
      }),
    );
    claimQueuedComposerAutoDispatch(THREAD_ID);
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-open"));

    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();
    expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns).toHaveLength(
      1,
    );

    releaseQueuedComposerAutoDispatch(THREAD_ID);

    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledTimes(1);
    });
    expect(useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns ?? []).toEqual(
      [],
    );
  });

  it("does not drain while an approval is pending", async () => {
    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("ready"),
        hasPendingApprovals: true,
        activities: [
          makeActivity({
            id: "approval-requested",
            kind: "approval.requested",
            summary: "Command approval requested",
            tone: "approval",
            payload: {
              requestId: "req-drain-approval",
              lifecycleGeneration: "generation-drain",
              requestKind: "command",
            },
          }),
        ],
        pendingInteractions: [
          {
            interactionKind: "approval",
            requestId: ApprovalRequestId.makeUnsafe("req-drain-approval"),
            threadId: THREAD_ID,
            turnId: null,
            lifecycleGeneration: "generation-drain",
            status: "pending",
            decision: null,
            responseCommandId: null,
            responseRequestedAt: null,
            createdAt: "2026-02-13T00:00:01.000Z",
            resolvedAt: null,
          },
        ],
      }),
    );
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-approval"));

    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("does not let ChatView send the same queue head the watcher already started", async () => {
    let resolveDispatch: ((value: boolean) => void) | undefined;
    dispatch.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveDispatch = resolve;
        }),
    );
    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("ready"),
      }),
    );
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-overlap-focus"));

    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledTimes(1);
    });

    claimQueuedComposerAutoDispatch(THREAD_ID);
    expect(tryBeginQueuedComposerAutoDispatch(THREAD_ID)).toBe(false);

    resolveDispatch?.(true);
    await vi.waitFor(() => {
      expect(
        useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns ?? [],
      ).toEqual([]);
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("does not let the watcher send a queue head ChatView already started after unmount", async () => {
    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("ready"),
      }),
    );
    claimQueuedComposerAutoDispatch(THREAD_ID);
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-overlap-unmount"));
    expect(tryBeginQueuedComposerAutoDispatch(THREAD_ID)).toBe(true);

    releaseQueuedComposerAutoDispatch(THREAD_ID);
    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();

    endQueuedComposerAutoDispatch(THREAD_ID);
    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledTimes(1);
    });
  });

  it("keeps holding the queue for a send ChatView made just before it unmounted", async () => {
    vi.useFakeTimers();
    const idleThread = makeThread({ id: THREAD_ID, session: makeSession("ready") });
    seedThread(idleThread);
    claimQueuedComposerAutoDispatch(THREAD_ID);
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-after-chat-send"));
    updateThreadDispatch(THREAD_ID, (current) => ({
      ...current,
      localDispatch: createLocalDispatchSnapshot(idleThread),
    }));
    releaseQueuedComposerAutoDispatch(THREAD_ID);
    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();
    expect(isQueuedComposerAwaitingTurnStart(THREAD_ID)).toBe(true);

    seedThread(makeThread({ id: THREAD_ID, session: makeSession("running", LIVE_TURN_ID) }));
    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();

    seedThread(idleThread);
    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledTimes(1);
    });
    expect(dispatch.mock.calls[0]?.[0].queuedTurn.id).toBe("queued-after-chat-send");
  });

  it("drains after a new turn completes before send acknowledgement", async () => {
    vi.useFakeTimers();
    const steeredThread = makeThread({
      id: THREAD_ID,
      session: makeSession("running", LIVE_TURN_ID),
      latestTurn: makeLatestTurn("running"),
    });
    seedThread(steeredThread);
    claimQueuedComposerAutoDispatch(THREAD_ID);
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-behind-steer"));
    updateThreadDispatch(THREAD_ID, (current) => ({
      ...current,
      localDispatch: createLocalDispatchSnapshot(steeredThread),
    }));
    const steer = startHeldSend();
    releaseQueuedComposerAutoDispatch(THREAD_ID);
    await flushDrain();

    const nextId = TurnId.makeUnsafe("turn-early");
    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("running", nextId),
        latestTurn: makeLatestTurn("running", nextId),
      }),
    );
    await flushDrain();
    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("ready"),
        latestTurn: makeLatestTurn("completed", nextId),
      }),
    );
    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();
    steer.settle(true);
    await steer.send;
    await flushDrain();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("holds the queue for a slow steer that outlives its turn and its view", async () => {
    vi.useFakeTimers();
    const steeredThread = makeThread({
      id: THREAD_ID,
      session: makeSession("running", LIVE_TURN_ID),
      latestTurn: makeLatestTurn("running"),
    });
    seedThread(steeredThread);
    claimQueuedComposerAutoDispatch(THREAD_ID);
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-behind-steer"));
    updateThreadDispatch(THREAD_ID, (current) => ({
      ...current,
      localDispatch: createLocalDispatchSnapshot(steeredThread),
    }));
    const steer = startHeldSend();
    releaseQueuedComposerAutoDispatch(THREAD_ID);
    await flushDrain();

    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("ready"),
        latestTurn: makeLatestTurn("completed"),
      }),
    );
    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(LOCAL_DISPATCH_TURN_TAKEOVER_TIMEOUT_MS + 1);
    expect(dispatch).not.toHaveBeenCalled();
    steer.settle(true);
    await steer.send;
    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();
    expect(
      useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]?.queuedTurns.map(({ id }) => id),
    ).toEqual(["queued-behind-steer"]);

    const steerTurnId = TurnId.makeUnsafe("turn-steer");
    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("running", steerTurnId),
        latestTurn: makeLatestTurn("running", steerTurnId),
      }),
    );
    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();
    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("ready"),
        latestTurn: makeLatestTurn("completed", steerTurnId),
      }),
    );
    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledTimes(1);
    });
    expect(dispatch.mock.calls[0]?.[0].queuedTurn.id).toBe("queued-behind-steer");
  });

  it("drains once a send that was still running settles", async () => {
    seedThread(makeThread({ id: THREAD_ID, session: makeSession("ready") }));
    const send = startHeldSend();
    useComposerDraftStore.getState().enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("after-send"));
    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();

    send.settle(false);
    await send.send;
    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledTimes(1);
    });
  });

  it("keeps waiting after the composer marker clears until the lost-turn deadline", async () => {
    vi.useFakeTimers();
    const idleThread = makeThread({ id: THREAD_ID, session: makeSession("ready") });
    seedThread(idleThread);
    claimQueuedComposerAutoDispatch(THREAD_ID);
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-after-lost-send"));
    updateThreadDispatch(THREAD_ID, (current) => ({
      ...current,
      localDispatch: createLocalDispatchSnapshot(idleThread),
    }));
    releaseQueuedComposerAutoDispatch(THREAD_ID);
    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();

    updateThreadDispatch(THREAD_ID, (current) => ({ ...current, localDispatch: null }));
    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(LOCAL_DISPATCH_TURN_TAKEOVER_TIMEOUT_MS + 1);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("waits through long worktree setup without polling and drains after cancellation", async () => {
    vi.useFakeTimers();
    const idleThread = makeThread({ id: THREAD_ID, session: makeSession("ready") });
    seedThread(idleThread);
    claimQueuedComposerAutoDispatch(THREAD_ID);
    const messageId = MessageId.makeUnsafe("worktree-send");
    updateThreadDispatch(THREAD_ID, (current) => ({
      ...current,
      localDispatch: createLocalDispatchSnapshot(idleThread, {
        worktreeSetupStepId: "create-branch",
        expectedUserMessageId: messageId,
      }),
    }));
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("after-setup"));
    releaseQueuedComposerAutoDispatch(THREAD_ID);
    await flushDrain();

    await vi.advanceTimersByTimeAsync(LOCAL_DISPATCH_TURN_TAKEOVER_TIMEOUT_MS + 1);
    expect(dispatch).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    updateThreadDispatch(THREAD_ID, (current) => ({ ...current, localDispatch: null }));
    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();

    cancelQueuedComposerWorktreeHandoff(THREAD_ID, messageId);
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
    expect(dispatch.mock.calls[0]?.[0].queuedTurn.id).toBe("after-setup");
  });

  it("restores the shared steer gate after ChatView unmounts and remounts during the interrupt gap", async () => {
    seedThread(
      makeThread({
        id: THREAD_ID,
        session: makeSession("ready"),
      }),
    );
    const armedGate = {
      sawInterruptGap: false,
      gapStartedAt: null,
      armedActiveTurnId: "turn-original",
    };
    armQueuedComposerSteerGate(THREAD_ID, armedGate);
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(THREAD_ID, makeQueuedChatTurn("queued-steer-remount"));

    claimQueuedComposerAutoDispatch(THREAD_ID);
    releaseQueuedComposerAutoDispatch(THREAD_ID);
    await flushDrain();
    expect(dispatch).not.toHaveBeenCalled();

    const restoredGate = getQueuedComposerSteerGate(THREAD_ID);
    expect(restoredGate).not.toBeNull();
    claimQueuedComposerAutoDispatch(THREAD_ID);
    expect(getQueuedComposerSteerGate(THREAD_ID)).toEqual(restoredGate);
    expect(
      shouldAutoDispatchQueuedComposerTurn({
        ...OPEN_GATES,
        steerGate: restoredGate,
      }),
    ).toBe(false);
  });
});
