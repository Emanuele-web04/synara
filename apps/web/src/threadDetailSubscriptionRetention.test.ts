import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageId, ThreadId, TurnId, WS_STREAM_LIMITS } from "@synara/contracts";
import { useStore } from "./store";
import { makeActivity } from "./storeTestFixtures";
import {
  MAX_CACHED_THREAD_DETAIL_BYTES,
  MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS,
  THREAD_DETAIL_RETENTION_EVICTION_MS,
  getRetainedThreadDetailIdsSnapshot,
  isThreadDetailRetained,
  isThreadDetailVisible,
  resetRetainedThreadDetailSubscriptionsForTests,
  resolveThreadDetailSubscriptionLeaseIds,
  retainThreadDetailSubscription,
  setRetainedThreadDetailByteBudgetForTests,
  setVisibleThreadDetailIds,
  shouldReconcileThreadDetailRetention,
  subscribeThreadDetailEvictions,
  subscribeVisibleThreadDetailIds,
} from "./threadDetailSubscriptionRetention";

const seedThreadDetail = (threadId: ThreadId, messageCount: number, textLength: number) => {
  registerIdleSidebarThread(threadId);
  const messageIds = Array.from({ length: messageCount }, (_, index) =>
    MessageId.makeUnsafe(`${threadId}-m-${index}`),
  );
  const messages = Object.fromEntries(
    messageIds.map((id) => [
      id,
      {
        id,
        role: "user" as const,
        text: "x".repeat(textLength),
        createdAt: "2026-01-01T00:00:00.000Z",
        streaming: false,
      },
    ]),
  );
  useStore.setState({
    messageIdsByThreadId: {
      ...useStore.getState().messageIdsByThreadId,
      [threadId]: messageIds,
    },
    messageByThreadId: {
      ...useStore.getState().messageByThreadId,
      [threadId]: messages,
    },
  });
};

const registerIdleSidebarThread = (threadId: ThreadId) => {
  useStore.setState({
    sidebarThreadSummaryById: {
      ...useStore.getState().sidebarThreadSummaryById,
      [threadId]: {
        id: threadId,
        projectId: "project-1" as never,
        title: "Idle thread",
        modelSelection: { provider: "codex", model: "gpt-5.4" },
        interactionMode: "default",
        envMode: "local",
        branch: null,
        worktreePath: null,
        session: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        archivedAt: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
        latestTurn: null,
        latestUserMessageAt: null,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        hasActionableProposedPlan: false,
        hasLiveTailWork: false,
        pendingBackgroundWorkCount: 0,
      },
    },
  });
};

describe("threadDetailSubscriptionRetention", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetRetainedThreadDetailSubscriptionsForTests();
    useStore.setState(useStore.getInitialState(), true);
  });

  it("retains a thread while any caller still holds a retain handle", () => {
    const threadId = ThreadId.makeUnsafe("thread-1");

    const releaseOne = retainThreadDetailSubscription(threadId);
    const releaseTwo = retainThreadDetailSubscription(threadId);

    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([threadId]);

    releaseOne();
    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([threadId]);

    releaseTwo();
    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([threadId]);
  });

  it("drops unused cold prewarms but retains a thread that the user opened", () => {
    const unused = ThreadId.makeUnsafe("unused");
    const opened = ThreadId.makeUnsafe("opened");
    registerIdleSidebarThread(unused);
    registerIdleSidebarThread(opened);
    const releaseUnused = retainThreadDetailSubscription(unused, { speculative: true });
    const releasePrewarm = retainThreadDetailSubscription(opened, { speculative: true });
    const releaseOpen = retainThreadDetailSubscription(opened);

    releaseUnused();
    releaseOpen();
    releasePrewarm();

    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([opened]);
  });

  it("makes each retain handle idempotent so one caller cannot release another lease", () => {
    vi.useFakeTimers();
    const threadId = ThreadId.makeUnsafe("thread-idempotent");
    const releaseOne = retainThreadDetailSubscription(threadId);
    const releaseTwo = retainThreadDetailSubscription(threadId);

    releaseOne();
    releaseOne();
    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS);
    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([threadId]);

    releaseTwo();
    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS);
    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([]);
  });

  it("cancels eviction when a thread is retained again before timeout", () => {
    vi.useFakeTimers();
    const threadId = ThreadId.makeUnsafe("thread-3");

    const firstRelease = retainThreadDetailSubscription(threadId);
    firstRelease();
    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS - 1);

    const secondRelease = retainThreadDetailSubscription(threadId);
    vi.advanceTimersByTime(1);

    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([threadId]);

    secondRelease();
    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS);

    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([]);
  });

  it("does not postpone idle eviction when unrelated store state changes", () => {
    vi.useFakeTimers();
    const threadId = ThreadId.makeUnsafe("thread-stable-deadline");
    const release = retainThreadDetailSubscription(threadId);
    release();

    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS - 1_000);
    useStore.setState({ threadsHydrated: !useStore.getState().threadsHydrated });
    vi.advanceTimersByTime(1_000);

    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([]);
  });

  it("skips retention scans for message-only streaming updates", () => {
    const previous = useStore.getState();
    const current = {
      ...previous,
      messageByThreadId: { ...previous.messageByThreadId },
    };

    expect(shouldReconcileThreadDetailRetention(current, previous)).toBe(false);
    expect(
      shouldReconcileThreadDetailRetention(
        { ...current, threadSessionById: { ...current.threadSessionById } },
        previous,
      ),
    ).toBe(true);
  });

  it("keeps non-idle threads retained past the idle timeout until they settle", () => {
    vi.useFakeTimers();
    const threadId = ThreadId.makeUnsafe("thread-busy");

    useStore.setState({
      ...useStore.getState(),
      sidebarThreadSummaryById: {
        ...useStore.getState().sidebarThreadSummaryById,
        [threadId]: {
          id: threadId,
          projectId: "project-1" as never,
          title: "Busy thread",
          modelSelection: { provider: "codex", model: "gpt-5.4" },
          interactionMode: "default",
          envMode: "local",
          branch: null,
          worktreePath: null,
          session: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          archivedAt: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
          latestTurn: null,
          latestUserMessageAt: null,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          hasActionableProposedPlan: false,
          hasLiveTailWork: true,
          pendingBackgroundWorkCount: 0,
        },
      },
    });

    const release = retainThreadDetailSubscription(threadId);
    release();
    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS);

    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([threadId]);

    useStore.setState({
      ...useStore.getState(),
      sidebarThreadSummaryById: {
        ...useStore.getState().sidebarThreadSummaryById,
        [threadId]: {
          ...useStore.getState().sidebarThreadSummaryById[threadId]!,
          hasLiveTailWork: false,
        },
      },
    });

    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS);

    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([]);
  });

  it("evicts idle threads that still show an unimplemented plan, keeping the sidebar flag", () => {
    const threadIds = Array.from(
      { length: MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS + 5 },
      (_, index) => ThreadId.makeUnsafe(`thread-plan-${index}`),
    );
    for (const threadId of threadIds) {
      registerIdleSidebarThread(threadId);
      const summaries = useStore.getState().sidebarThreadSummaryById;
      useStore.setState({
        sidebarThreadSummaryById: {
          ...summaries,
          [threadId]: { ...summaries[threadId]!, hasActionableProposedPlan: true },
        },
      });
      retainThreadDetailSubscription(threadId)();
    }

    expect(getRetainedThreadDetailIdsSnapshot()).toHaveLength(
      MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS,
    );
    expect(getRetainedThreadDetailIdsSnapshot()).not.toContain(threadIds[0]);
    expect(
      useStore.getState().sidebarThreadSummaryById[threadIds[0]!]?.hasActionableProposedPlan,
    ).toBe(true);
  });

  it("pins a plan implementation only until its turn starts", () => {
    vi.useFakeTimers();
    const threadId = ThreadId.makeUnsafe("thread-plan-turn");
    const plan = { threadId, planId: "plan-1" as never };
    registerIdleSidebarThread(threadId);
    useStore.setState({
      threadTurnStateById: {
        [threadId]: { latestTurn: null, pendingSourceProposedPlan: plan },
      },
    });
    retainThreadDetailSubscription(threadId)();
    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS);
    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([threadId]);

    useStore.setState({
      threadTurnStateById: {
        [threadId]: {
          latestTurn: {
            turnId: "turn-1" as never,
            state: "completed",
            requestedAt: "2026-01-01T00:00:00.000Z",
            startedAt: "2026-01-01T00:00:00.000Z",
            completedAt: "2026-01-01T00:01:00.000Z",
            assistantMessageId: null,
            sourceProposedPlan: { ...plan },
          },
          pendingSourceProposedPlan: plan,
        },
      },
    });
    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS);
    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([]);
  });

  it("evicts idle ready sessions once released instead of pinning them in memory", () => {
    vi.useFakeTimers();
    const threadId = ThreadId.makeUnsafe("thread-idle-ready");
    registerIdleSidebarThread(threadId);
    const summary = useStore.getState().sidebarThreadSummaryById[threadId]!;
    useStore.setState({
      sidebarThreadSummaryById: {
        ...useStore.getState().sidebarThreadSummaryById,
        [threadId]: {
          ...summary,
          session: {
            provider: "claudeAgent",
            status: "ready",
            orchestrationStatus: "ready",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        },
      },
      messageIdsByThreadId: { [threadId]: [] },
      messageByThreadId: { [threadId]: {} },
    });

    const release = retainThreadDetailSubscription(threadId);
    release();
    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS);

    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([]);
    expect(useStore.getState().messageByThreadId?.[threadId]).toBeUndefined();
  });

  it("bounds the idle cache size", () => {
    vi.useFakeTimers();

    const releases = Array.from({ length: 40 }, (_, index) =>
      retainThreadDetailSubscription(ThreadId.makeUnsafe(`thread-${index}`)),
    );

    for (const release of releases) {
      release();
    }

    expect(getRetainedThreadDetailIdsSnapshot().length).toBeLessThanOrEqual(
      MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS,
    );
  });

  it("keeps the full entry count of short threads, so a typical user loses nothing", () => {
    const threadIds = Array.from({ length: MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS }, (_, index) =>
      ThreadId.makeUnsafe(`thread-short-${index}`),
    );
    const releases = threadIds.map((threadId) => {
      seedThreadDetail(threadId, 12, 400);
      return retainThreadDetailSubscription(threadId);
    });
    for (const release of releases) {
      release();
    }

    expect(getRetainedThreadDetailIdsSnapshot()).toHaveLength(
      MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS,
    );
  });

  it("evicts the largest idle thread instead of short ones once the byte budget trips", () => {
    setRetainedThreadDetailByteBudgetForTests(400_000);
    const longThread = ThreadId.makeUnsafe("thread-long");
    const shortThreads = [
      ThreadId.makeUnsafe("thread-short-a"),
      ThreadId.makeUnsafe("thread-short-b"),
      ThreadId.makeUnsafe("thread-short-c"),
    ];
    seedThreadDetail(longThread, 600, 800);
    const releaseLong = retainThreadDetailSubscription(longThread);
    const releases = shortThreads.map((threadId) => {
      seedThreadDetail(threadId, 40, 400);
      return retainThreadDetailSubscription(threadId);
    });
    releaseLong();
    for (const release of releases) {
      release();
    }

    expect(isThreadDetailRetained(longThread)).toBe(false);
    expect(useStore.getState().messageByThreadId?.[longThread]).toBeUndefined();
    for (const threadId of shortThreads) {
      expect(isThreadDetailRetained(threadId)).toBe(true);
    }
  });

  it.each(["before release", "after release"] as const)(
    "counts nested tool output received %s against the idle cache budget",
    (timing) => {
      setRetainedThreadDetailByteBudgetForTests(4_000);
      const small = ThreadId.makeUnsafe("small");
      const large = ThreadId.makeUnsafe("large");
      seedThreadDetail(small, 1, 100);
      retainThreadDetailSubscription(small)();
      registerIdleSidebarThread(large);
      const release = retainThreadDetailSubscription(large);
      if (timing === "after release") release();

      const activity = makeActivity({
        kind: "tool.completed",
        payload: { data: { results: [{ output: "x".repeat(3_000) }] } },
      });
      useStore.setState({
        activityIdsByThreadId: { [large]: [activity.id] },
        activityByThreadId: { [large]: { [activity.id]: activity } },
      });
      if (timing === "before release") {
        expect(isThreadDetailRetained(large)).toBe(true);
        release();
      }

      expect(getRetainedThreadDetailIdsSnapshot()).toEqual([small]);
      expect(useStore.getState().activityByThreadId?.[large]).toBeUndefined();
    },
  );

  it.each(["while retained", "while still visible after release"] as const)(
    "accounts for growth to an existing message %s",
    (scenario) => {
      const threadId = ThreadId.makeUnsafe("thread-growing");
      setRetainedThreadDetailByteBudgetForTests(4_000);
      seedThreadDetail(threadId, 1, 20);
      const release = retainThreadDetailSubscription(threadId);

      const staysVisible = scenario === "while still visible after release";
      if (staysVisible) {
        setVisibleThreadDetailIds([threadId]);
        release();
      }
      seedThreadDetail(threadId, 1, 3_000);
      expect(isThreadDetailRetained(threadId)).toBe(true);

      if (staysVisible) setVisibleThreadDetailIds([]);
      else release();
      expect(isThreadDetailRetained(threadId)).toBe(false);
      expect(useStore.getState().messageByThreadId?.[threadId]).toBeUndefined();
    },
  );

  it("counts synchronous nested evictions before removing another idle thread", () => {
    const large = ThreadId.makeUnsafe("thread-largest");
    const medium = ThreadId.makeUnsafe("thread-middle");
    const small = ThreadId.makeUnsafe("thread-smallest");
    seedThreadDetail(large, 1, 1_900);
    seedThreadDetail(medium, 1, 900);
    seedThreadDetail(small, 1, 20);
    for (const id of [large, medium, small]) retainThreadDetailSubscription(id)();

    const unsubscribe = subscribeThreadDetailEvictions((threadId) => {
      if (threadId === large) {
        useStore.setState((state) => ({
          sidebarThreadSummaryById: { ...state.sidebarThreadSummaryById },
        }));
      }
    });
    try {
      setRetainedThreadDetailByteBudgetForTests(2_000);
      const trigger = ThreadId.makeUnsafe("thread-eviction-trigger");
      retainThreadDetailSubscription(trigger)();
      expect(isThreadDetailRetained(large)).toBe(false);
      expect(isThreadDetailRetained(medium)).toBe(false);
      expect(isThreadDetailRetained(small)).toBe(true);
    } finally {
      unsubscribe();
    }
  });

  it("does not reuse an evicted entry's deadline after a nested eviction", () => {
    vi.useFakeTimers();
    const archived = ThreadId.makeUnsafe("thread-archive-trigger");
    const replaced = ThreadId.makeUnsafe("thread-reopened-after-eviction");
    seedThreadDetail(archived, 1, 20);
    seedThreadDetail(replaced, 1, 2_000);
    retainThreadDetailSubscription(archived)();
    retainThreadDetailSubscription(replaced)();

    const unsubscribe = subscribeThreadDetailEvictions((threadId) => {
      if (threadId === archived) {
        useStore.setState((state) => ({
          sidebarThreadSummaryById: { ...state.sidebarThreadSummaryById },
        }));
      }
    });
    try {
      setRetainedThreadDetailByteBudgetForTests(1_000);
      useStore.setState((state) => ({
        sidebarThreadSummaryById: {
          ...state.sidebarThreadSummaryById,
          [archived]: {
            ...state.sidebarThreadSummaryById[archived]!,
            archivedAt: "2026-01-02T00:00:00.000Z",
          },
        },
      }));
      expect(isThreadDetailRetained(replaced)).toBe(false);
    } finally {
      unsubscribe();
    }

    vi.advanceTimersByTime(60 * 1000);
    setRetainedThreadDetailByteBudgetForTests(null);
    seedThreadDetail(replaced, 1, 20);
    retainThreadDetailSubscription(replaced)();
    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS - 60 * 1000);
    expect(isThreadDetailRetained(replaced)).toBe(true);
    vi.advanceTimersByTime(60 * 1000);
    expect(isThreadDetailRetained(replaced)).toBe(false);
  });

  it("respects the shipped byte ceiling for twelve full threads", () => {
    expect(MAX_CACHED_THREAD_DETAIL_BYTES).toBeLessThan(12 * 5_000 * 1_090);
  });

  it("never evicts visible or live detail to meet the byte budget", () => {
    setRetainedThreadDetailByteBudgetForTests(64_000);
    const visibleThread = ThreadId.makeUnsafe("thread-visible-bytes");
    const runningThread = ThreadId.makeUnsafe("thread-running-bytes");
    seedThreadDetail(visibleThread, 200, 800);
    seedThreadDetail(runningThread, 200, 800);
    setVisibleThreadDetailIds([visibleThread]);
    const summary = useStore.getState().sidebarThreadSummaryById[runningThread]!;
    useStore.setState({
      sidebarThreadSummaryById: {
        ...useStore.getState().sidebarThreadSummaryById,
        [runningThread]: {
          ...summary,
          latestTurn: {
            turnId: TurnId.makeUnsafe("turn-live"),
            state: "running",
            requestedAt: "2026-01-01T00:00:00.000Z",
            startedAt: "2026-01-01T00:00:00.000Z",
            completedAt: null,
            assistantMessageId: null,
          },
        },
      },
    });

    const releaseVisible = retainThreadDetailSubscription(visibleThread);
    const releaseRunning = retainThreadDetailSubscription(runningThread);
    const idleReleases = Array.from({ length: 4 }, (_, index) => {
      const threadId = ThreadId.makeUnsafe(`thread-idle-bytes-${index}`);
      seedThreadDetail(threadId, 200, 800);
      return retainThreadDetailSubscription(threadId);
    });
    releaseVisible();
    releaseRunning();
    for (const release of idleReleases) {
      release();
    }

    expect(isThreadDetailRetained(visibleThread)).toBe(true);
    expect(isThreadDetailRetained(runningThread)).toBe(true);
    expect(getRetainedThreadDetailIdsSnapshot()).toHaveLength(2);
  });

  it("reopens an evicted thread onto a fresh snapshot instead of stale detail", () => {
    setRetainedThreadDetailByteBudgetForTests(2_000_000);
    const evicted = ThreadId.makeUnsafe("thread-reopen");
    seedThreadDetail(evicted, 800, 800);
    const releaseEvicted = retainThreadDetailSubscription(evicted);
    const releasePinned = retainThreadDetailSubscription(ThreadId.makeUnsafe("thread-pinned"));
    releaseEvicted();
    expect(isThreadDetailRetained(evicted)).toBe(true);

    const larger = ThreadId.makeUnsafe("thread-larger");
    seedThreadDetail(larger, 400, 800);
    retainThreadDetailSubscription(larger)();

    expect(isThreadDetailRetained(evicted)).toBe(false);
    expect(useStore.getState().messageByThreadId?.[evicted]).toBeUndefined();

    const releaseReopened = retainThreadDetailSubscription(evicted);
    expect(isThreadDetailRetained(evicted)).toBe(true);
    expect(useStore.getState().messageByThreadId?.[evicted]).toBeUndefined();
    expect(useStore.getState().threadDetailSyncById?.[evicted]).toBeUndefined();

    seedThreadDetail(evicted, 3, 40);
    expect(useStore.getState().messageIdsByThreadId?.[evicted]).toHaveLength(3);
    releaseReopened();
    releasePinned();
  });

  it("never evicts a visible thread, even when the cache is over capacity", () => {
    const visibleThreadId = ThreadId.makeUnsafe("thread-visible");
    setVisibleThreadDetailIds([visibleThreadId]);

    retainThreadDetailSubscription(visibleThreadId)();
    const releases = Array.from(
      { length: MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS + 10 },
      (_, index) => retainThreadDetailSubscription(ThreadId.makeUnsafe(`thread-idle-${index}`)),
    );
    for (const release of releases) {
      release();
    }

    expect(getRetainedThreadDetailIdsSnapshot()).toContain(visibleThreadId);
  });

  it("evicts released terminal detail without a shell row or sidebar summary", () => {
    vi.useFakeTimers();
    const threadId = ThreadId.makeUnsafe("thread-subagent-child");
    useStore.setState({
      messageIdsByThreadId: { [threadId]: [] },
      messageByThreadId: { [threadId]: {} },
      threadSessionById: {
        [threadId]: {
          provider: "claudeAgent",
          status: "ready",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:01:00.000Z",
          orchestrationStatus: "ready",
        },
      },
    });

    const release = retainThreadDetailSubscription(threadId);
    release();
    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS);

    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([]);
    expect(useStore.getState().messageByThreadId?.[threadId]).toBeUndefined();
  });

  it("keeps a released hidden subagent while its normalized turn is still running", () => {
    vi.useFakeTimers();
    const threadId = ThreadId.makeUnsafe("thread-running-subagent-child");
    useStore.setState({
      messageIdsByThreadId: { [threadId]: [] },
      messageByThreadId: { [threadId]: {} },
      threadSessionById: {
        [threadId]: {
          provider: "claudeAgent",
          status: "running",
          activeTurnId: TurnId.makeUnsafe("turn-running"),
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:01:00.000Z",
          orchestrationStatus: "running",
        },
      },
    });

    const release = retainThreadDetailSubscription(threadId);
    release();
    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS);

    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([threadId]);
    expect(useStore.getState().messageByThreadId?.[threadId]).toBeDefined();
  });

  it("bounds released hidden terminal subagent detail", () => {
    const releases = Array.from(
      { length: MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS + 10 },
      (_, index) => {
        const threadId = ThreadId.makeUnsafe(`thread-terminal-subagent-${index}`);
        useStore.setState({
          messageIdsByThreadId: {
            ...useStore.getState().messageIdsByThreadId,
            [threadId]: [],
          },
          messageByThreadId: {
            ...useStore.getState().messageByThreadId,
            [threadId]: {},
          },
          threadSessionById: {
            ...useStore.getState().threadSessionById,
            [threadId]: {
              provider: "claudeAgent",
              status: "ready",
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:01:00.000Z",
              orchestrationStatus: "ready",
            },
          },
        });
        return retainThreadDetailSubscription(threadId);
      },
    );

    for (const release of releases) {
      release();
    }

    expect(getRetainedThreadDetailIdsSnapshot().length).toBeLessThanOrEqual(
      MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS,
    );
  });

  it("prioritizes visible leases and stays within connection admission", () => {
    const visible = [ThreadId.makeUnsafe("visible-1"), ThreadId.makeUnsafe("visible-2")];
    const retained = Array.from({ length: WS_STREAM_LIMITS.threadPerClient }, (_, index) =>
      ThreadId.makeUnsafe(`retained-${index}`),
    );

    expect(
      resolveThreadDetailSubscriptionLeaseIds({
        visibleThreadIds: visible,
        retainedThreadIds: retained,
        serverThreadIds: new Set(retained),
      }),
    ).toEqual([
      ...visible,
      ...retained.slice(0, WS_STREAM_LIMITS.threadPerClient - visible.length),
    ]);
  });

  it("leases retained threads with live work before idle ones", () => {
    const visible = ThreadId.makeUnsafe("visible-live-priority");
    const idle = Array.from({ length: WS_STREAM_LIMITS.threadPerClient }, (_, index) =>
      ThreadId.makeUnsafe(`idle-${index}`),
    );
    const running = ThreadId.makeUnsafe("running-background");
    const awaitingApproval = ThreadId.makeUnsafe("awaiting-approval-background");
    for (const threadId of [...idle, running, awaitingApproval]) {
      registerIdleSidebarThread(threadId);
    }
    const summaries = useStore.getState().sidebarThreadSummaryById;
    useStore.setState({
      sidebarThreadSummaryById: {
        ...summaries,
        [running]: {
          ...summaries[running]!,
          latestTurn: {
            turnId: TurnId.makeUnsafe("turn-background"),
            state: "running",
            requestedAt: "2026-01-01T00:00:00.000Z",
            startedAt: "2026-01-01T00:00:00.000Z",
            completedAt: null,
            assistantMessageId: null,
          },
        },
        [awaitingApproval]: { ...summaries[awaitingApproval]!, hasPendingApprovals: true },
      },
    });
    const retained = [...idle, running, awaitingApproval];

    expect(
      resolveThreadDetailSubscriptionLeaseIds({
        visibleThreadIds: [visible],
        retainedThreadIds: retained,
        serverThreadIds: new Set(retained),
      }),
    ).toEqual([
      visible,
      running,
      awaitingApproval,
      ...idle.slice(0, WS_STREAM_LIMITS.threadPerClient - 3),
    ]);
  });

  it("leases a mate chat on the Mates page only when it is named visible", () => {
    // The Mates page shows a mate chat without a thread route; counted only as retained it loses every slot to running threads.
    const running = Array.from({ length: WS_STREAM_LIMITS.threadPerClient }, (_, index) =>
      ThreadId.makeUnsafe(`running-${index}`),
    );
    const mateChat = ThreadId.makeUnsafe("mate-chat");
    for (const threadId of [...running, mateChat]) {
      registerIdleSidebarThread(threadId);
    }
    const summaries = useStore.getState().sidebarThreadSummaryById;
    useStore.setState({
      sidebarThreadSummaryById: {
        ...summaries,
        ...Object.fromEntries(
          running.map((threadId) => [
            threadId,
            {
              ...summaries[threadId]!,
              latestTurn: {
                turnId: TurnId.makeUnsafe(`turn-${threadId}`),
                state: "running" as const,
                requestedAt: "2026-01-01T00:00:00.000Z",
                startedAt: "2026-01-01T00:00:00.000Z",
                completedAt: null,
                assistantMessageId: null,
              },
            },
          ]),
        ),
      },
    });
    const retained = [mateChat, ...running];
    const serverThreadIds = new Set(retained);

    const offScreen = resolveThreadDetailSubscriptionLeaseIds({
      visibleThreadIds: [],
      retainedThreadIds: retained,
      serverThreadIds,
    });
    expect(offScreen).not.toContain(mateChat);

    const onScreen = resolveThreadDetailSubscriptionLeaseIds({
      visibleThreadIds: [mateChat],
      retainedThreadIds: retained,
      serverThreadIds,
    });
    expect(onScreen[0]).toBe(mateChat);
    expect(onScreen).toHaveLength(WS_STREAM_LIMITS.threadPerClient);
  });

  it("leases background work ahead of sessions that are only alive", () => {
    const ready = Array.from({ length: WS_STREAM_LIMITS.threadPerClient }, (_, index) =>
      ThreadId.makeUnsafe(`ready-${index}`),
    );
    const backgrounded = ThreadId.makeUnsafe("backgrounded");
    for (const threadId of [...ready, backgrounded]) {
      registerIdleSidebarThread(threadId);
    }
    const summaries = useStore.getState().sidebarThreadSummaryById;
    const readySession = {
      provider: "claudeAgent" as const,
      status: "ready" as const,
      orchestrationStatus: "ready" as const,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    useStore.setState({
      sidebarThreadSummaryById: Object.fromEntries(
        [...ready, backgrounded].map((threadId) => [
          threadId,
          {
            ...summaries[threadId]!,
            session: readySession,
            pendingBackgroundWorkCount: threadId === backgrounded ? 1 : 0,
          },
        ]),
      ),
    });
    const retained = [...ready, backgrounded];

    expect(
      resolveThreadDetailSubscriptionLeaseIds({
        visibleThreadIds: [],
        retainedThreadIds: retained,
        serverThreadIds: new Set(retained),
      }),
    ).toEqual([backgrounded, ...ready.slice(0, WS_STREAM_LIMITS.threadPerClient - 1)]);
  });

  it("does not keep hidden side chats subscribed through cache retention", () => {
    const visibleSidechat = ThreadId.makeUnsafe("sidechat-visible");
    const hiddenSidechat = ThreadId.makeUnsafe("sidechat-hidden");

    expect(
      resolveThreadDetailSubscriptionLeaseIds({
        visibleThreadIds: [visibleSidechat],
        retainedThreadIds: [visibleSidechat, hiddenSidechat],
        serverThreadIds: new Set([visibleSidechat, hiddenSidechat]),
        retentionExcludedThreadIds: new Set([visibleSidechat, hiddenSidechat]),
      }),
    ).toEqual([visibleSidechat]);
  });

  it("notifies eviction subscribers so lease owners can refresh wiped detail", () => {
    vi.useFakeTimers();
    const threadId = ThreadId.makeUnsafe("thread-eviction-listener");
    const listener = vi.fn();
    const unsubscribe = subscribeThreadDetailEvictions(listener);

    const release = retainThreadDetailSubscription(threadId);
    release();
    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS);

    expect(listener).toHaveBeenCalledWith(threadId);

    unsubscribe();
    const secondThreadId = ThreadId.makeUnsafe("thread-eviction-listener-2");
    const releaseSecond = retainThreadDetailSubscription(secondThreadId);
    releaseSecond();
    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS);

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("releases normalized detail when an idle lease is evicted", () => {
    vi.useFakeTimers();
    const threadId = ThreadId.makeUnsafe("thread-detail-eviction");
    registerIdleSidebarThread(threadId);
    useStore.setState({
      messageIdsByThreadId: { [threadId]: [] },
      messageByThreadId: { [threadId]: {} },
      activityIdsByThreadId: { [threadId]: [] },
      activityByThreadId: { [threadId]: {} },
    });

    const release = retainThreadDetailSubscription(threadId);
    release();
    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS);

    const state = useStore.getState();
    expect(state.messageIdsByThreadId?.[threadId]).toBeUndefined();
    expect(state.messageByThreadId?.[threadId]).toBeUndefined();
    expect(state.activityIdsByThreadId?.[threadId]).toBeUndefined();
    expect(state.activityByThreadId?.[threadId]).toBeUndefined();
  });

  it("reports retention ownership so lease owners can free detail nothing owns", () => {
    vi.useFakeTimers();
    const threadId = ThreadId.makeUnsafe("thread-ownership");

    const release = retainThreadDetailSubscription(threadId);
    expect(isThreadDetailRetained(threadId)).toBe(true);

    release();
    expect(isThreadDetailRetained(threadId)).toBe(true);

    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS);
    expect(isThreadDetailRetained(threadId)).toBe(false);
  });

  it("stops owning an evicted thread whose detail a raced snapshot restored", () => {
    vi.useFakeTimers();
    const threadId = ThreadId.makeUnsafe("thread-raced-snapshot");

    const release = retainThreadDetailSubscription(threadId);
    release();
    vi.advanceTimersByTime(THREAD_DETAIL_RETENTION_EVICTION_MS);

    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([]);

    useStore.setState({
      messageIdsByThreadId: { [threadId]: [] },
      messageByThreadId: { [threadId]: {} },
    });

    expect(isThreadDetailRetained(threadId)).toBe(false);
    expect(useStore.getState().messageByThreadId?.[threadId]).toBeDefined();

    useStore.getState().evictThreadDetail(threadId);
    expect(useStore.getState().messageByThreadId?.[threadId]).toBeUndefined();
  });

  it("immediately evicts archived threads instead of keeping detail hydrated for 15 minutes", () => {
    vi.useFakeTimers();
    const threadId = ThreadId.makeUnsafe("thread-archived-evict");
    registerIdleSidebarThread(threadId);
    useStore.setState({
      messageIdsByThreadId: { [threadId]: [] },
      messageByThreadId: { [threadId]: {} },
    });

    const release = retainThreadDetailSubscription(threadId);
    release();
    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([threadId]);

    const existingSummary = useStore.getState().sidebarThreadSummaryById[threadId]!;
    useStore.setState({
      sidebarThreadSummaryById: {
        ...useStore.getState().sidebarThreadSummaryById,
        [threadId]: {
          ...existingSummary,
          archivedAt: "2026-01-02T00:00:00.000Z",
        },
      },
    });

    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([]);
    expect(useStore.getState().messageByThreadId?.[threadId]).toBeUndefined();
  });

  it("notifies visibility subscribers synchronously when switching back to a background thread", () => {
    const threadA = ThreadId.makeUnsafe("thread-vis-a");
    const threadB = ThreadId.makeUnsafe("thread-vis-b");
    const observed: boolean[] = [];

    setVisibleThreadDetailIds([threadA]);
    const unsubscribe = subscribeVisibleThreadDetailIds(() => {
      observed.push(isThreadDetailVisible(threadB));
    });

    setVisibleThreadDetailIds([threadB]);
    expect(observed).toEqual([true]);

    unsubscribe();
    setVisibleThreadDetailIds([threadA]);
    expect(observed).toEqual([true]);
  });

  it("orders retained threads most-recently-accessed first so live leases favor recent switches", () => {
    const first = ThreadId.makeUnsafe("thread-mru-1");
    const second = ThreadId.makeUnsafe("thread-mru-2");
    const third = ThreadId.makeUnsafe("thread-mru-3");

    const releaseFirst = retainThreadDetailSubscription(first);
    const releaseSecond = retainThreadDetailSubscription(second);
    const releaseThird = retainThreadDetailSubscription(third);

    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([third, second, first]);

    const releaseFirstAgain = retainThreadDetailSubscription(first);
    expect(getRetainedThreadDetailIdsSnapshot()).toEqual([first, third, second]);

    releaseFirst();
    releaseFirstAgain();
    releaseSecond();
    releaseThird();
  });
});
