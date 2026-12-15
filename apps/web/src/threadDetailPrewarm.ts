import type { ThreadId } from "@synara/contracts";
import { useEffect, useRef } from "react";
import { hasThreadDetailResumeCursor } from "./threadDetailResumeCursors";
import { retainThreadDetailSubscription } from "./threadDetailSubscriptionRetention";

export const THREAD_DETAIL_PREWARM_RELEASE_MS = 10_000;
export const THREAD_DETAIL_PREWARM_LIMIT = 5;

type TimeoutHandle = ReturnType<typeof setTimeout>;
type RetainThreadDetailSubscription = typeof retainThreadDetailSubscription;

interface ThreadDetailPrewarmClock {
  setTimeout(callback: () => void, delayMs: number): TimeoutHandle;
  clearTimeout(timeoutId: TimeoutHandle): void;
}

interface RetainedThreadPrewarmEntry {
  release: () => void;
  timeoutId: TimeoutHandle;
}

export interface ThreadDetailPrewarmController {
  prewarmThreadDetail(threadId: ThreadId): void;
  prewarmThreadDetailForActivation(threadId: ThreadId): void;
  prewarmThreadDetails(threadIds: readonly ThreadId[]): void;
  dispose(): void;
}

export interface ThreadDetailPrewarmControllerOptions {
  retainThreadDetailSubscription?: RetainThreadDetailSubscription | undefined;
  canPrewarmThreadDetail?: ((threadId: ThreadId) => boolean) | undefined;
  releaseMs?: number | undefined;
  maxRetainedThreads?: number | undefined;
  clock?: ThreadDetailPrewarmClock | undefined;
}

const DEFAULT_CLOCK: ThreadDetailPrewarmClock = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (timeoutId) => clearTimeout(timeoutId),
};

function uniqueEligibleThreadIds(
  threadIds: readonly ThreadId[],
  limit: number,
  isEligible: (threadId: ThreadId) => boolean,
): ThreadId[] {
  const nextThreadIds: ThreadId[] = [];
  const seenThreadIds = new Set<ThreadId>();

  for (const threadId of threadIds) {
    if (seenThreadIds.has(threadId)) {
      continue;
    }
    seenThreadIds.add(threadId);
    // Filter eligibility before the limit so cold threads do not consume slots a later cached thread could use.
    if (!isEligible(threadId)) {
      continue;
    }
    nextThreadIds.push(threadId);
    if (nextThreadIds.length >= limit) {
      break;
    }
  }

  return nextThreadIds;
}

export function createThreadDetailPrewarmController(
  options: ThreadDetailPrewarmControllerOptions = {},
): ThreadDetailPrewarmController {
  const retainThreadDetail =
    options.retainThreadDetailSubscription ?? retainThreadDetailSubscription;
  // A prewarm is only cheap when it resumes from a cursor; a cold one opens a full-history stream competing with navigation.
  const canPrewarmThreadDetail = options.canPrewarmThreadDetail ?? hasThreadDetailResumeCursor;
  const releaseMs = options.releaseMs ?? THREAD_DETAIL_PREWARM_RELEASE_MS;
  const maxRetainedThreads = options.maxRetainedThreads ?? THREAD_DETAIL_PREWARM_LIMIT;
  const clock = options.clock ?? DEFAULT_CLOCK;
  const retainedThreadById = new Map<ThreadId, RetainedThreadPrewarmEntry>();
  let coldActivationThreadId: ThreadId | null = null;

  const releaseThread = (threadId: ThreadId) => {
    const entry = retainedThreadById.get(threadId);
    if (!entry) {
      return;
    }
    clock.clearTimeout(entry.timeoutId);
    entry.release();
    retainedThreadById.delete(threadId);
    if (coldActivationThreadId === threadId) coldActivationThreadId = null;
  };

  const prewarmThreadDetail = (threadId: ThreadId) => {
    const existing = retainedThreadById.get(threadId);
    if (!existing && !canPrewarmThreadDetail(threadId)) {
      return;
    }
    retainThread(threadId, existing);
  };

  const prewarmThreadDetailForActivation = (threadId: ThreadId) => {
    const existing = retainedThreadById.get(threadId);
    if (existing || canPrewarmThreadDetail(threadId)) {
      retainThread(threadId, existing);
      return;
    }
    // Hold one speculative cold snapshot subscription at a time so bursts of presses cannot fan out streams.
    if (coldActivationThreadId !== null) releaseThread(coldActivationThreadId);
    retainThread(threadId, undefined, { speculative: true });
    coldActivationThreadId = threadId;
  };

  const retainThread = (
    threadId: ThreadId,
    existing: RetainedThreadPrewarmEntry | undefined,
    options?: Parameters<RetainThreadDetailSubscription>[1],
  ) => {
    if (existing) {
      clock.clearTimeout(existing.timeoutId);
    }

    const release = existing?.release ?? retainThreadDetail(threadId, options);
    const timeoutId = clock.setTimeout(() => {
      const current = retainedThreadById.get(threadId);
      if (!current || current.release !== release) {
        return;
      }
      current.release();
      retainedThreadById.delete(threadId);
      if (coldActivationThreadId === threadId) coldActivationThreadId = null;
    }, releaseMs);

    retainedThreadById.set(threadId, { release, timeoutId });
  };

  return {
    prewarmThreadDetail,
    prewarmThreadDetailForActivation,
    prewarmThreadDetails(threadIds) {
      const nextThreadIds = uniqueEligibleThreadIds(
        threadIds,
        maxRetainedThreads,
        (threadId) => retainedThreadById.has(threadId) || canPrewarmThreadDetail(threadId),
      );
      const nextThreadIdSet = new Set(nextThreadIds);

      for (const threadId of nextThreadIds) {
        prewarmThreadDetail(threadId);
      }
      for (const threadId of retainedThreadById.keys()) {
        if (!nextThreadIdSet.has(threadId)) {
          releaseThread(threadId);
        }
      }
    },
    dispose() {
      for (const threadId of retainedThreadById.keys()) {
        releaseThread(threadId);
      }
    },
  };
}

export function useThreadDetailPrewarm(): Omit<ThreadDetailPrewarmController, "dispose"> {
  const controllerRef = useRef<ThreadDetailPrewarmController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = createThreadDetailPrewarmController();
  }

  useEffect(
    () => () => {
      controllerRef.current?.dispose();
      controllerRef.current = null;
    },
    [],
  );

  const prewarmThreadDetail = (threadId: ThreadId) => {
    controllerRef.current?.prewarmThreadDetail(threadId);
  };

  const prewarmThreadDetailForActivation = (threadId: ThreadId) => {
    controllerRef.current?.prewarmThreadDetailForActivation(threadId);
  };

  const prewarmThreadDetails = (threadIds: readonly ThreadId[]) => {
    controllerRef.current?.prewarmThreadDetails(threadIds);
  };

  return {
    prewarmThreadDetail,
    prewarmThreadDetailForActivation,
    prewarmThreadDetails,
  };
}
