import { Effect, FileSystem, Logger } from "effect";
import * as Layer from "effect/Layer";

import { ServerConfig } from "./config";
import { ensurePrivateDirectorySync, ensurePrivateFileSync } from "./privatePathPermissions";

const DEFAULT_SERVER_LOG_BATCH_WINDOW_MS = 1_000;

/**
 * File logger that matches `Logger.toFile` formatting and batching semantics
 * without keeping a perpetual timer/fiber awake while no logs are arriving.
 */
export const makeOnDemandFileLogger = (
  filePath: string,
  options?: {
    readonly batchWindowMs?: number;
  },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const logFile = yield* fs.open(filePath, { flag: "a+" });
    const encoder = new TextEncoder();
    const batchWindowMs = Math.max(0, options?.batchWindowMs ?? DEFAULT_SERVER_LOG_BATCH_WINDOW_MS);

    let pending: string[] = [];
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    let flushChain: Promise<void> = Promise.resolve();

    const enqueueFlush = () => {
      if (pending.length === 0) return;
      const batch = pending;
      pending = [];
      const payload = encoder.encode(`${batch.join("\n")}\n`);
      flushChain = flushChain.then(() =>
        Effect.runPromise(Effect.ignore(logFile.write(payload))).then(() => undefined),
      );
    };

    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        closed = true;
        if (flushTimer !== undefined) {
          clearTimeout(flushTimer);
          flushTimer = undefined;
        }
        enqueueFlush();
        await flushChain;
      }),
    );

    return Logger.make<unknown, void>((logOptions) => {
      if (closed) return;
      pending.push(Logger.formatSimple.log(logOptions));
      if (batchWindowMs === 0) {
        enqueueFlush();
        return;
      }
      if (flushTimer === undefined) {
        flushTimer = setTimeout(() => {
          flushTimer = undefined;
          enqueueFlush();
        }, batchWindowMs);
        flushTimer.unref?.();
      }
    });
  });

export const ServerLoggerLive = Effect.gen(function* () {
  const { logsDir, serverLogPath } = yield* ServerConfig;

  yield* Effect.sync(() => {
    ensurePrivateDirectorySync(logsDir);
    ensurePrivateFileSync(serverLogPath);
  });

  const fileLogger = yield* makeOnDemandFileLogger(serverLogPath);

  return Logger.layer([Logger.defaultLogger, fileLogger], {
    mergeWithExisting: false,
  });
}).pipe(Layer.unwrap);
