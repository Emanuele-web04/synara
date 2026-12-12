// FILE: SessionTeardownGate.ts
// Purpose: Prevents a replacement ACP runtime from starting before its predecessor exits.
// Layer: Provider ACP lifecycle coordination

import type { ThreadId } from "@synara/contracts";
import { Deferred, Effect } from "effect";

export interface SessionTeardownGate {
  readonly track: (threadId: ThreadId, completion: Deferred.Deferred<void>) => void;
  readonly isPending: (threadId: ThreadId) => boolean;
  readonly awaitPending: (threadId: ThreadId) => Effect.Effect<void>;
  readonly complete: (
    threadId: ThreadId,
    completion: Deferred.Deferred<void>,
  ) => Effect.Effect<void>;
}

export function makeSessionTeardownGate(): SessionTeardownGate {
  const pendingByThreadId = new Map<ThreadId, Set<Deferred.Deferred<void>>>();

  return {
    track: (threadId, completion) => {
      const pending = pendingByThreadId.get(threadId);
      if (pending) pending.add(completion);
      else pendingByThreadId.set(threadId, new Set([completion]));
    },
    isPending: (threadId) => pendingByThreadId.has(threadId),
    awaitPending: (threadId) =>
      Effect.gen(function* () {
        // Another session can begin closing while this caller is suspended.
        while (true) {
          const next = pendingByThreadId.get(threadId)?.values().next().value;
          if (!next) return;
          yield* Deferred.await(next);
        }
      }),
    complete: (threadId, completion) =>
      Effect.sync(() => {
        // Remove ownership and wake waiters in the same synchronous step.
        const pending = pendingByThreadId.get(threadId);
        if (pending?.delete(completion) && pending.size === 0) pendingByThreadId.delete(threadId);
        Deferred.doneUnsafe(completion, Effect.void);
      }),
  };
}
