import type { ProviderKind, ProviderRuntimeEvent, ThreadId } from "@synara/contracts";
import { Cause, Effect, Stream } from "effect";
import * as Semaphore from "effect/Semaphore";
import type { SecretValueRegistryShape } from "../secrets/secretValueRegistry.ts";
import { makeRuntimeEventRedactor } from "./providerRuntimeEventSecrets.ts";
import { reportReliabilityIssue } from "../reliability";

import { normalizeOptionalRuntimeDetail } from "./providerRuntimeEventDetail.ts";
import type {
  ProviderRuntimeEventPumpHealth,
  ProviderRuntimeEventPumpStatus,
} from "./Services/ProviderService.ts";
import {
  compatibleAssistantText,
  isBatchableAssistantText,
  PROVIDER_RUNTIME_TEXT_BATCH_MAX_BYTES,
  PROVIDER_RUNTIME_TEXT_BATCH_MAX_EVENTS,
  PROVIDER_RUNTIME_TEXT_BATCH_WINDOW_MS,
} from "./providerRuntimeTextBatch.ts";

const DEFAULT_RETRY_BASE_DELAY_MS = 25;
const DEFAULT_RETRY_MAX_DELAY_MS = 2_000;
const DEFAULT_DEGRADED_HEAL_AFTER_SUCCESSES = 100;

export interface ProviderRuntimeEventPumpOptions<R> {
  readonly provider: ProviderKind;
  readonly stream: Stream.Stream<ProviderRuntimeEvent>;
  readonly processEvent: (event: ProviderRuntimeEvent) => Effect.Effect<void, unknown, R>;
  readonly updateHealth: (health: ProviderRuntimeEventPumpHealth) => void;
  readonly isPermanentFailure?: (cause: Cause.Cause<unknown>) => boolean;
  readonly quarantineEvent?: (
    event: ProviderRuntimeEvent,
    cause: string,
  ) => Effect.Effect<void, unknown, R>;
  readonly retryBaseDelayMs?: number;
  readonly retryMaxDelayMs?: number;
  readonly shutdownRetryDeadline?: () => number | undefined;
  readonly degradedHealAfterSuccesses?: number;
  readonly secretValues?: SecretValueRegistryShape;
  readonly batchAssistantText?: boolean;
  readonly onTextBatchFlusher?: (
    flush: ((threadId?: ThreadId) => Effect.Effect<void, never, R>) | undefined,
  ) => void;
}

export function makeProviderRuntimeEventPumpHealthRegistry(
  providers: ReadonlyArray<ProviderKind>,
): {
  readonly update: (health: ProviderRuntimeEventPumpHealth) => void;
  readonly snapshot: () => ReadonlyArray<ProviderRuntimeEventPumpHealth>;
} {
  const healthByProvider = new Map<ProviderKind, ProviderRuntimeEventPumpHealth>(
    providers.map((provider) => [
      provider,
      {
        provider,
        status: "starting",
        consecutiveFailures: 0,
        updatedAt: new Date().toISOString(),
      },
    ]),
  );

  return {
    update: (health) => {
      healthByProvider.set(health.provider, health);
    },
    snapshot: () =>
      providers.map((provider) => {
        const current = healthByProvider.get(provider);
        if (!current) {
          throw new Error(`Missing runtime-event pump health for provider '${provider}'.`);
        }
        return current;
      }),
  };
}

function retryDelayMs(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const exponent = Math.min(8, Math.max(0, attempt - 1));
  return Math.min(maxDelayMs, baseDelayMs * 2 ** exponent);
}

function shouldLogRetry(attempt: number): boolean {
  return attempt === 1 || (attempt & (attempt - 1)) === 0;
}

function health(input: {
  readonly provider: ProviderKind;
  readonly status: ProviderRuntimeEventPumpStatus;
  readonly consecutiveFailures: number;
  readonly lastEventAt?: string;
  readonly lastError?: string;
  readonly quarantinedEvents?: number;
  readonly lastQuarantinedEventId?: string;
  readonly lastQuarantinedAt?: string;
}): ProviderRuntimeEventPumpHealth {
  return {
    provider: input.provider,
    status: input.status,
    consecutiveFailures: input.consecutiveFailures,
    updatedAt: new Date().toISOString(),
    ...(input.lastEventAt !== undefined ? { lastEventAt: input.lastEventAt } : {}),
    ...(input.lastError !== undefined ? { lastError: input.lastError } : {}),
    ...(input.quarantinedEvents !== undefined
      ? { quarantinedEvents: input.quarantinedEvents }
      : {}),
    ...(input.lastQuarantinedEventId !== undefined
      ? { lastQuarantinedEventId: input.lastQuarantinedEventId }
      : {}),
    ...(input.lastQuarantinedAt !== undefined
      ? { lastQuarantinedAt: input.lastQuarantinedAt }
      : {}),
  };
}

export function runProviderRuntimeEventPump<R>(
  options: ProviderRuntimeEventPumpOptions<R>,
): Effect.Effect<void, never, R> {
  const retryBaseDelayMs = Math.max(
    1,
    Math.floor(options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS),
  );
  const retryMaxDelayMs = Math.max(
    retryBaseDelayMs,
    Math.floor(options.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS),
  );
  const degradedHealAfterSuccesses = Math.max(
    1,
    Math.floor(options.degradedHealAfterSuccesses ?? DEFAULT_DEGRADED_HEAL_AFTER_SUCCESSES),
  );
  let lastEventAt: string | undefined;
  let quarantinedEvents = 0;
  let successesSinceQuarantine = 0;
  let lastQuarantinedEventId: string | undefined;
  let lastQuarantinedAt: string | undefined;

  const failureDetail = (cause: Cause.Cause<unknown>) => {
    const text = Cause.pretty(cause);
    return options.secretValues?.scrub(text) ?? text;
  };

  const noteSuccessAndMaybeHeal = (): boolean => {
    if (quarantinedEvents === 0) return false;
    successesSinceQuarantine += 1;
    if (successesSinceQuarantine < degradedHealAfterSuccesses) return false;
    quarantinedEvents = 0;
    successesSinceQuarantine = 0;
    return true;
  };

  const setHealth = (
    status: ProviderRuntimeEventPumpStatus,
    consecutiveFailures: number,
    lastError?: string,
  ) =>
    Effect.sync(() =>
      options.updateHealth(
        health({
          provider: options.provider,
          status,
          consecutiveFailures,
          ...(lastEventAt !== undefined ? { lastEventAt } : {}),
          ...(lastError !== undefined ? { lastError } : {}),
          quarantinedEvents,
          ...(lastQuarantinedEventId !== undefined ? { lastQuarantinedEventId } : {}),
          ...(lastQuarantinedAt !== undefined ? { lastQuarantinedAt } : {}),
        }),
      ),
    );

  const waitBeforePersistenceRetry = (event: ProviderRuntimeEvent, delayMs: number) =>
    Effect.suspend(() => {
      const deadline = options.shutdownRetryDeadline?.();
      if (deadline === undefined) return Effect.sleep(delayMs);
      const remainingMs = deadline - performance.now();
      if (remainingMs > 0) return Effect.sleep(Math.min(delayMs, remainingMs));
      return Effect.logWarning("provider.runtime_event_pump.shutdown_retry_exhausted", {
        provider: options.provider,
        eventId: event.eventId,
        eventType: event.type,
      }).pipe(Effect.andThen(Effect.interrupt));
    });

  const persistQuarantineReliably = (
    event: ProviderRuntimeEvent,
    detail: string,
    attempt = 1,
  ): Effect.Effect<void, never, R> =>
    Effect.suspend(() => {
      if (!options.quarantineEvent) {
        return Effect.void;
      }
      return options.quarantineEvent(event, detail).pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) {
            return Effect.interrupt;
          }
          const delayMs = retryDelayMs(attempt, retryBaseDelayMs, retryMaxDelayMs);
          const quarantineDetail = failureDetail(cause);
          return setHealth("recovering", attempt, quarantineDetail).pipe(
            Effect.andThen(
              Effect.logWarning("provider.runtime_event_pump.retrying_quarantine", {
                provider: options.provider,
                eventId: event.eventId,
                eventType: event.type,
                attempt,
                delayMs,
                cause: quarantineDetail,
              }),
            ),
            Effect.andThen(waitBeforePersistenceRetry(event, delayMs)),
            Effect.andThen(persistQuarantineReliably(event, detail, attempt + 1)),
          );
        }),
      );
    });

  const processEventReliably = (
    rawEvent: ProviderRuntimeEvent,
    attempt = 1,
  ): Effect.Effect<void, never, R> =>
    Effect.suspend(() => {
      const event = normalizeOptionalRuntimeDetail(rawEvent);
      return options.processEvent(event).pipe(
        Effect.tap(() =>
          Effect.suspend(() => {
            lastEventAt = event.createdAt;
            const healed = noteSuccessAndMaybeHeal();
            return (
              healed
                ? Effect.logInfo("provider.runtime_event_pump.recovered_from_degraded", {
                    provider: options.provider,
                    consecutiveSuccesses: degradedHealAfterSuccesses,
                  })
                : Effect.void
            ).pipe(Effect.andThen(setHealth(quarantinedEvents > 0 ? "degraded" : "healthy", 0)));
          }),
        ),
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) {
            return Effect.interrupt;
          }

          const detail = failureDetail(cause);
          if (options.isPermanentFailure?.(cause) === true) {
            return persistQuarantineReliably(event, detail).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  reportReliabilityIssue("provider.event_quarantined");
                  quarantinedEvents += 1;
                  successesSinceQuarantine = 0;
                  lastQuarantinedEventId = event.eventId;
                  lastQuarantinedAt = new Date().toISOString();
                }),
              ),
              Effect.andThen(
                Effect.logError("provider.runtime_event_pump.quarantined_event", {
                  provider: options.provider,
                  eventId: event.eventId,
                  eventType: event.type,
                  threadId: event.threadId,
                  turnId: event.turnId,
                  cause: detail,
                }),
              ),
              Effect.andThen(setHealth("degraded", 0, detail)),
            );
          }

          const delayMs = retryDelayMs(attempt, retryBaseDelayMs, retryMaxDelayMs);
          if (attempt === 1) reportReliabilityIssue("provider.event_retry");
          const retryLog = shouldLogRetry(attempt)
            ? Effect.logWarning("provider.runtime_event_pump.retrying_event", {
                provider: options.provider,
                eventId: event.eventId,
                eventType: event.type,
                threadId: event.threadId,
                turnId: event.turnId,
                attempt,
                delayMs,
                cause: detail,
              })
            : Effect.void;
          return setHealth("recovering", attempt, detail).pipe(
            Effect.andThen(retryLog),
            Effect.andThen(waitBeforePersistenceRetry(event, delayMs)),
            Effect.andThen(processEventReliably(event, attempt + 1)),
          );
        }),
      );
    });

  const runStreamOnce = () => {
    if (options.batchAssistantText !== true && !options.secretValues) {
      return Stream.runForEach(options.stream, processEventReliably);
    }
    return Effect.scoped(
      Effect.gen(function* () {
        const lock = yield* Semaphore.make(1);
        let pending: Extract<ProviderRuntimeEvent, { readonly type: "content.delta" }> | undefined;
        let previous: typeof pending;
        let leading = false;
        let pendingBytes = 0;
        let pendingCount = 0;
        let timerGeneration = 0;

        const redactor = options.secretValues && makeRuntimeEventRedactor(options.secretValues);
        const processAll = (events: ProviderRuntimeEvent[]) =>
          Effect.forEach(events, (event) => processEventReliably(event), { discard: true });
        const process = (event: ProviderRuntimeEvent) =>
          !redactor || redactor.isIdle()
            ? processEventReliably(event)
            : processAll(redactor.accept(event));
        const flush = Effect.suspend(() => {
          const current = pending;
          if (current === undefined) return Effect.void;
          return process(current).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                previous = { ...current, payload: { ...current.payload, delta: "" } };
                pending = undefined;
                pendingBytes = 0;
                pendingCount = 0;
                timerGeneration += 1;
              }),
            ),
          );
        });
        const flushThread = (threadId?: ThreadId) =>
          lock.withPermits(1)(
            Effect.gen(function* () {
              if (threadId === undefined || pending?.threadId === threadId) yield* flush;
              if (redactor) yield* processAll(redactor.flush(threadId));
            }),
          );
        options.onTextBatchFlusher?.(flushThread);
        const accept = (event: ProviderRuntimeEvent, endOfChunk: boolean) =>
          Effect.uninterruptible(
            lock.withPermits(1)(
              Effect.gen(function* () {
                const bytes =
                  event.type === "content.delta" ? Buffer.byteLength(event.payload.delta) : 0;
                if (
                  pending !== undefined &&
                  compatibleAssistantText(pending, event) &&
                  pendingBytes + bytes <= PROVIDER_RUNTIME_TEXT_BATCH_MAX_BYTES &&
                  pendingCount < PROVIDER_RUNTIME_TEXT_BATCH_MAX_EVENTS
                ) {
                  pending = {
                    ...pending,
                    payload: {
                      ...pending.payload,
                      delta: pending.payload.delta + event.payload.delta,
                    },
                  };
                  pendingBytes += bytes;
                  pendingCount += 1;
                } else {
                  yield* flush;
                  if (
                    !isBatchableAssistantText(event) ||
                    bytes >= PROVIDER_RUNTIME_TEXT_BATCH_MAX_BYTES
                  ) {
                    previous = undefined;
                    yield* process(event);
                    return;
                  }
                  pending = event;
                  pendingBytes = bytes;
                  pendingCount = 1;
                  leading = !previous || !compatibleAssistantText(previous, event);
                  if (!leading) {
                    const generation = ++timerGeneration;
                    yield* Effect.sleep(PROVIDER_RUNTIME_TEXT_BATCH_WINDOW_MS).pipe(
                      Effect.andThen(
                        lock.withPermits(1)(
                          Effect.suspend(() =>
                            timerGeneration === generation ? flush : Effect.void,
                          ),
                        ),
                      ),
                      Effect.forkScoped,
                    );
                  }
                }
                if (
                  (leading && endOfChunk) ||
                  pendingBytes >= PROVIDER_RUNTIME_TEXT_BATCH_MAX_BYTES ||
                  pendingCount >= PROVIDER_RUNTIME_TEXT_BATCH_MAX_EVENTS
                )
                  yield* flush;
              }),
            ),
          );
        const consume = options.batchAssistantText
          ? Stream.runForEachArray(options.stream, (chunk) =>
              Effect.forEach(chunk, (event, index) => accept(event, index === chunk.length - 1), {
                discard: true,
              }),
            )
          : Stream.runForEach(options.stream, (event) =>
              redactor?.isIdle()
                ? processEventReliably(event)
                : lock.withPermits(1)(Effect.suspend(() => process(event))),
            );
        yield* consume.pipe(
          Effect.ensuring(flushThread()),
          Effect.ensuring(Effect.sync(() => options.onTextBatchFlusher?.(undefined))),
        );
      }),
    );
  };

  const supervise = (restartAttempt = 0): Effect.Effect<void, never, R> =>
    setHealth(restartAttempt === 0 ? "healthy" : "recovering", restartAttempt).pipe(
      Effect.andThen(runStreamOnce()),
      Effect.matchCauseEffect({
        onFailure: (cause) => {
          if (Cause.hasInterruptsOnly(cause)) {
            return Effect.interrupt;
          }
          const attempt = restartAttempt + 1;
          const delayMs = retryDelayMs(attempt, retryBaseDelayMs, retryMaxDelayMs);
          const detail = failureDetail(cause);
          return setHealth("recovering", attempt, detail).pipe(
            Effect.andThen(
              Effect.logError("provider.runtime_event_pump.stream_failed", {
                provider: options.provider,
                attempt,
                delayMs,
                cause: detail,
              }),
            ),
            Effect.andThen(Effect.sleep(delayMs)),
            Effect.andThen(supervise(attempt)),
          );
        },
        onSuccess: () => {
          const attempt = restartAttempt + 1;
          const delayMs = retryDelayMs(attempt, retryBaseDelayMs, retryMaxDelayMs);
          const detail = "Adapter runtime event stream ended unexpectedly.";
          return setHealth("recovering", attempt, detail).pipe(
            Effect.andThen(
              Effect.logWarning("provider.runtime_event_pump.stream_ended", {
                provider: options.provider,
                attempt,
                delayMs,
              }),
            ),
            Effect.andThen(Effect.sleep(delayMs)),
            Effect.andThen(supervise(attempt)),
          );
        },
      }),
    );

  return supervise();
}
