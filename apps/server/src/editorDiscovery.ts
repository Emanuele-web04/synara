import { SHARE_ENV, Worker } from "node:worker_threads";
import { EDITORS, type EditorId } from "@synara/contracts";
import { Deferred, Effect } from "effect";

const SCAN_DEADLINE_MS = 15_000;

/** A single in-flight scan per server. Each later request checks installed editors afresh. */
export const makeEditorDiscovery = Effect.gen(function* () {
  type Editors = ReadonlyArray<EditorId>;
  let worker: Worker | undefined;
  let failure: Error | undefined;
  let pending: Deferred.Deferred<Editors, Error> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  function finish(result: Effect.Effect<Editors, Error>) {
    clearTimeout(deadline);
    const scan = pending;
    pending = undefined;
    if (scan) Deferred.doneUnsafe(scan, result);
  }

  function retire(error: Error) {
    if (worker && !failure) {
      // A worker in a native filesystem call can remain alive after terminate().
      // Keep its slot until exit so retries cannot accumulate blocked threads.
      failure = error;
      void worker.terminate();
      worker.unref();
    }
    finish(Effect.fail(error));
  }

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closed = true;
      retire(new Error("Editor discovery shut down."));
    }),
  );

  return Effect.suspend(() => {
    if (closed) return Effect.fail(new Error("Editor discovery shut down."));
    if (failure) return Effect.fail(failure);
    if (pending) return Deferred.await(pending);
    const scan = (pending = Deferred.makeUnsafe<Editors, Error>());
    try {
      if (!worker) {
        const source = import.meta.url.endsWith(".ts");
        worker = new Worker(
          new URL(
            source ? "./editorDiscoveryWorker.ts" : "./editorDiscoveryWorker.mjs",
            import.meta.url,
          ),
          { workerData: EDITORS, env: SHARE_ENV },
        );
        worker.on("message", (editors: Editors) => {
          if (!failure) finish(Effect.succeed(editors));
        });
        worker.on("error", retire);
        worker.once("exit", () => {
          worker = undefined;
          failure = undefined;
          finish(Effect.fail(new Error("Editor discovery worker exited.")));
        });
      }
      deadline = setTimeout(
        () => retire(new Error("Editor discovery timed out.")),
        SCAN_DEADLINE_MS,
      ).unref();
      worker.postMessage(null, []);
    } catch (error) {
      retire(error instanceof Error ? error : new Error(String(error)));
    }
    return Deferred.await(scan);
  });
});
