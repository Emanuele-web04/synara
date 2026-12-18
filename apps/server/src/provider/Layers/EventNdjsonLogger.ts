import path from "node:path";

import type { ThreadId } from "@synara/contracts";
import { RotatingFileSink } from "@synara/shared/logging";
import { Effect } from "effect";

import type { SecretValueRegistryShape } from "../../secrets/secretValueRegistry.ts";
import { scrubProviderData } from "../providerRuntimeEventSecrets.ts";
import { stripDiagnosticImages } from "../stripDiagnosticImages.ts";
import { toSafeThreadAttachmentSegment } from "../../attachmentStore.ts";
import {
  ensurePrivateDirectorySync,
  ensurePrivateFileSync,
  PRIVATE_FILE_MODE,
} from "../../privatePathPermissions.ts";

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_FILES = 10;
const DEFAULT_BATCH_WINDOW_MS = 200;
const GLOBAL_THREAD_SEGMENT = "_global";
const LOG_SCOPE = "provider-observability";

export type EventNdjsonStream = "native" | "canonical" | "orchestration";

export interface EventNdjsonLogger {
  readonly filePath: string;
  write: (event: unknown, threadId: ThreadId | null) => Effect.Effect<void>;
  close: () => Effect.Effect<void>;
}

export interface EventNdjsonLoggerOptions {
  readonly stream: EventNdjsonStream;
  readonly secretValues?: SecretValueRegistryShape;
  readonly maxBytes?: number;
  readonly maxFiles?: number;
  readonly batchWindowMs?: number;
}

interface ThreadWriter {
  writeMessage: (message: string) => Effect.Effect<void>;
  close: () => Effect.Effect<void>;
}

function logWarning(message: string, context: Record<string, unknown>): Effect.Effect<void> {
  return Effect.logWarning(message, context).pipe(Effect.annotateLogs({ scope: LOG_SCOPE }));
}

function resolveThreadSegment(raw: string | null | undefined): string {
  const normalized = typeof raw === "string" ? toSafeThreadAttachmentSegment(raw) : null;
  return normalized ?? GLOBAL_THREAD_SEGMENT;
}

function formatThreadLogLine(streamLabel: string, message: string): string {
  return `[${new Date().toISOString()}] ${streamLabel}: ${message}\n`;
}

function resolveStreamLabel(stream: EventNdjsonStream): string {
  switch (stream) {
    case "native":
      return "NTIVE";
    case "canonical":
    case "orchestration":
    default:
      return "CANON";
  }
}

function toLogMessage(
  event: unknown,
  secrets?: SecretValueRegistryShape,
): Effect.Effect<string | undefined> {
  return Effect.gen(function* () {
    const serialized = yield* Effect.sync(() => {
      try {
        const data = stripDiagnosticImages(event);
        return {
          ok: true as const,
          value: JSON.stringify(secrets ? scrubProviderData(data, secrets) : data),
        };
      } catch (error) {
        return { ok: false as const, error };
      }
    });

    if (!serialized.ok) {
      yield* logWarning("failed to serialize provider event log record", {
        error: serialized.error,
      });
      return undefined;
    }

    if (typeof serialized.value !== "string") {
      return undefined;
    }

    return serialized.value;
  });
}

function makeThreadWriter(input: {
  readonly filePath: string;
  readonly maxBytes: number;
  readonly maxFiles: number;
  readonly batchWindowMs: number;
  readonly streamLabel: string;
}): Effect.Effect<ThreadWriter | undefined> {
  return Effect.gen(function* () {
    const sinkResult = yield* Effect.sync(() => {
      try {
        ensurePrivateFileSync(input.filePath);
        return {
          ok: true as const,
          sink: new RotatingFileSink({
            filePath: input.filePath,
            maxBytes: input.maxBytes,
            maxFiles: input.maxFiles,
            throwOnError: true,
            mode: PRIVATE_FILE_MODE,
          }),
        };
      } catch (error) {
        return { ok: false as const, error };
      }
    });

    if (!sinkResult.ok) {
      yield* logWarning("failed to initialize provider thread log file", {
        filePath: input.filePath,
        error: sinkResult.error,
      });
      return undefined;
    }

    const sink = sinkResult.sink;
    // One-shot timer armed only while lines are buffered avoids a perpetual per-thread 200ms fiber once a thread goes idle.
    let pending: string[] = [];
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;

    const flushPendingSync = ():
      | { readonly ok: true }
      | { readonly ok: false; readonly error: unknown } => {
      if (pending.length === 0) return { ok: true };
      const batch = pending;
      pending = [];
      try {
        for (const line of batch) {
          sink.write(line);
        }
        return { ok: true };
      } catch (error) {
        return { ok: false, error };
      }
    };

    const flushPending = Effect.gen(function* () {
      const flushResult = yield* Effect.sync(flushPendingSync);
      if (!flushResult.ok) {
        yield* logWarning("provider event log batch flush failed", {
          filePath: input.filePath,
          error: flushResult.error,
        });
      }
    });

    return {
      writeMessage(message: string) {
        if (closed) return Effect.void;
        const line = formatThreadLogLine(input.streamLabel, message);
        if (input.batchWindowMs <= 0) {
          pending.push(line);
          return flushPending;
        }
        return Effect.sync(() => {
          if (closed) return;
          pending.push(line);
          if (flushTimer === undefined) {
            flushTimer = setTimeout(() => {
              flushTimer = undefined;
              const flushResult = flushPendingSync();
              if (!flushResult.ok) {
                void Effect.runFork(
                  logWarning("provider event log batch flush failed", {
                    filePath: input.filePath,
                    error: flushResult.error,
                  }),
                );
              }
            }, input.batchWindowMs);
            flushTimer.unref?.();
          }
        });
      },
      close() {
        return Effect.gen(function* () {
          closed = true;
          if (flushTimer !== undefined) {
            clearTimeout(flushTimer);
            flushTimer = undefined;
          }
          yield* flushPending;
        });
      },
    } satisfies ThreadWriter;
  });
}

export function makeEventNdjsonLogger(
  filePath: string,
  options: EventNdjsonLoggerOptions,
): Effect.Effect<EventNdjsonLogger | undefined> {
  return Effect.gen(function* () {
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
    const batchWindowMs = options.batchWindowMs ?? DEFAULT_BATCH_WINDOW_MS;
    const streamLabel = resolveStreamLabel(options.stream);

    const directoryReady = yield* Effect.sync(() => {
      try {
        ensurePrivateDirectorySync(path.dirname(filePath));
        return true;
      } catch (error) {
        return { ok: false as const, error };
      }
    });
    if (directoryReady !== true) {
      yield* logWarning("failed to create provider event log directory", {
        filePath,
        error: directoryReady.error,
      });
      return undefined;
    }

    const threadWriters = new Map<string, ThreadWriter>();
    const failedSegments = new Set<string>();

    const resolveThreadWriter = (threadSegment: string): Effect.Effect<ThreadWriter | undefined> =>
      Effect.gen(function* () {
        if (failedSegments.has(threadSegment)) {
          return undefined;
        }
        const existing = threadWriters.get(threadSegment);
        if (existing) {
          return existing;
        }

        const writer = yield* makeThreadWriter({
          filePath: path.join(path.dirname(filePath), `${threadSegment}.log`),
          maxBytes,
          maxFiles,
          batchWindowMs,
          streamLabel,
        });
        if (!writer) {
          failedSegments.add(threadSegment);
          return undefined;
        }

        threadWriters.set(threadSegment, writer);
        return writer;
      });

    return {
      filePath,
      write(event: unknown, threadId: ThreadId | null) {
        return Effect.gen(function* () {
          const threadSegment = resolveThreadSegment(threadId);
          const message = yield* toLogMessage(event, options.secretValues);
          if (!message) {
            return;
          }

          const writer = yield* resolveThreadWriter(threadSegment);
          if (!writer) {
            return;
          }

          yield* writer.writeMessage(message);
        });
      },
      close() {
        return Effect.gen(function* () {
          for (const writer of threadWriters.values()) {
            yield* writer.close();
          }
          threadWriters.clear();
        });
      },
    } satisfies EventNdjsonLogger;
  });
}
