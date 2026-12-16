import { Cause, Deferred, Effect, Fiber, Layer, Option, Queue, Schema, Stream } from "effect";
import { describe, expect, it } from "vitest";
import {
  EventId,
  ProviderKind,
  ProviderRuntimeEvent,
  type RuntimeEventRawSource,
  RuntimeItemId,
  ThreadId,
  TurnId,
} from "@synara/contracts";
import { it as effectIt } from "@effect/vitest";
import { TestClock } from "effect/testing";
import { ProviderRuntimeEventRepositoryLive } from "../persistence/Layers/ProviderRuntimeEvents.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { ProviderRuntimeEventRepository } from "../persistence/Services/ProviderRuntimeEvents.ts";
import { SecretValueRegistry, SecretValueRegistryLive } from "../secrets/secretValueRegistry.ts";
import { makeRuntimeEventRedactor } from "./providerRuntimeEventSecrets.ts";
import { freshMappedRuntimeEvents } from "./providerRuntimeTextBatch.ts";
import { makeAcpContentDeltaEvent } from "./acp/AcpCoreRuntimeEvents.ts";

import {
  makeProviderRuntimeEventPumpHealthRegistry,
  runProviderRuntimeEventPump,
} from "./providerRuntimeEventPump.ts";

const THREAD_ID = ThreadId.makeUnsafe("thread-runtime-pump");
const TURN_ID = TurnId.makeUnsafe("turn-runtime-pump");
type TextEvent = Extract<ProviderRuntimeEvent, { readonly type: "content.delta" }>;

function completedEvent(eventId: string): ProviderRuntimeEvent {
  return {
    type: "turn.completed",
    eventId: EventId.makeUnsafe(eventId),
    provider: "codex",
    createdAt: "2026-07-23T20:00:00.000Z",
    threadId: THREAD_ID,
    turnId: TURN_ID,
    payload: { state: "completed" },
  };
}

function requestOpenedEvent(
  eventId: string,
  detail: string,
): Extract<ProviderRuntimeEvent, { readonly type: "request.opened" }> {
  return {
    type: "request.opened",
    eventId: EventId.makeUnsafe(eventId),
    provider: "codex",
    createdAt: "2026-07-23T20:00:00.000Z",
    threadId: THREAD_ID,
    turnId: TURN_ID,
    payload: { requestType: "command_execution_approval", detail },
  };
}

function unmappedEvent(
  eventId: string,
  detail: string,
): Extract<ProviderRuntimeEvent, { readonly type: "event.unmapped" }> {
  return {
    type: "event.unmapped",
    eventId: EventId.makeUnsafe(eventId),
    provider: "codex",
    createdAt: "2026-07-23T20:00:00.000Z",
    threadId: THREAD_ID,
    turnId: TURN_ID,
    payload: { nativeType: "item/future/outputDelta", detail },
  };
}

function textEvent(eventId: string, delta: string): TextEvent {
  return {
    ...completedEvent(eventId),
    type: "content.delta",
    itemId: RuntimeItemId.makeUnsafe("item-runtime-pump"),
    payload: { streamKind: "assistant_text", delta },
    raw: { source: "claude.sdk.message", method: "text_delta", payload: {} },
  };
}

async function processTextBurst(
  events: ReadonlyArray<ProviderRuntimeEvent>,
  provider: ProviderKind = "codex",
  diagnosticSource?: RuntimeEventRawSource,
) {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const processed: ProviderRuntimeEvent[] = [];
        const completed = yield* Deferred.make<void>();
        const terminal = { ...completedEvent("burst-terminal"), provider };
        const stream = Stream.fromIterable([...events, terminal]);
        yield* runProviderRuntimeEventPump({
          provider,
          stream: diagnosticSource
            ? freshMappedRuntimeEvents(stream, diagnosticSource).streamEvents
            : stream,
          batchAssistantText: true,
          processEvent: (event) =>
            Effect.sync(() => processed.push(event)).pipe(
              Effect.andThen(
                event.eventId === terminal.eventId
                  ? Deferred.succeed(completed, undefined)
                  : Effect.void,
              ),
              Effect.asVoid,
            ),
          updateHealth: () => {},
        }).pipe(Effect.forkScoped);
        yield* Deferred.await(completed);
        return processed.slice(0, -1);
      }),
    ),
  );
}

describe("providerRuntimeEventPump assistant text batching", () => {
  it.each(ProviderKind.literals)(
    "batches mapped %s text without crossing subagent boundaries",
    async (provider) => {
      const source = (
        {
          codex: "codex.app-server.notification",
          claudeAgent: "claude.sdk.message",
          cursor: "acp.jsonrpc",
          antigravity: "acp.jsonrpc",
          grok: "acp.jsonrpc",
          droid: "acp.jsonrpc",
          devin: "acp.jsonrpc",
          omp: "acp.jsonrpc",
          pi: "pi.sdk.event",
          opencode: "opencode.sdk.event",
        } as const satisfies Record<ProviderKind, RuntimeEventRawSource>
      )[provider];
      const minimal = source === "codex.app-server.notification" || source === "claude.sdk.message";
      const delta = (text: string, parent: string): ProviderRuntimeEvent => {
        const base = textEvent(text, text);
        const providerRefs = { providerParentThreadId: parent };
        if (source === "acp.jsonrpc") {
          return makeAcpContentDeltaEvent({
            stamp: { eventId: base.eventId, createdAt: base.createdAt },
            provider,
            threadId: THREAD_ID,
            turnId: TURN_ID,
            itemId: "item-runtime-pump",
            text,
            providerRefs,
            rawPayload: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
          });
        }
        return {
          ...base,
          provider,
          providerRefs,
          raw: { source, payload: minimal ? {} : { delta: text } },
        };
      };
      const events = [delta("A", "one"), delta("B", "one"), delta("C", "two")];
      const result = await processTextBurst(events, provider, minimal ? undefined : source);
      expect(result).toMatchObject([
        {
          eventId: "A",
          provider,
          payload: { delta: "AB" },
          providerRefs: { providerParentThreadId: "one" },
          raw: { source, payload: {} },
        },
        {
          eventId: "C",
          provider,
          payload: { delta: "C" },
          providerRefs: { providerParentThreadId: "two" },
        },
      ]);
    },
  );

  it("keeps diagnostic payloads on unmapped sources, turnless text, reasoning and unknown fields", async () => {
    const raw = { source: "pi.sdk.event" as const, payload: { delta: "native" } };
    const base = { ...textEvent("mapped", "A"), provider: "pi" as const, raw };
    const { turnId: _turnId, ...turnless } = base;
    const events = [
      turnless,
      { ...base, raw: { ...raw, source: "acp.jsonrpc" as const } },
      { ...base, payload: { ...base.payload, streamKind: "reasoning_text" as const } },
      { ...base, providerOnly: true },
    ];
    expect(await processTextBurst(events, "pi", raw.source)).toEqual(events);
  });

  it("accepts contiguous text as one immutable event before a terminal boundary", async () => {
    const first = textEvent("text-first", "Hello ");
    const second = { ...textEvent("text-second", "world"), createdAt: "2026-07-23T20:00:00.005Z" };
    expect(await processTextBurst([first, second])).toEqual([
      { ...first, payload: { streamKind: "assistant_text", delta: "Hello world" } },
    ]);
  });

  effectIt.effect(
    "persists the first chunk immediately and keeps the next 40 ms deadline fixed",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<ProviderRuntimeEvent>();
          const events: ProviderRuntimeEvent[] = [];
          yield* runProviderRuntimeEventPump({
            provider: "codex",
            stream: Stream.fromQueue(queue),
            batchAssistantText: true,
            processEvent: (event) =>
              Effect.sync(() => {
                events.push(event);
              }),
            updateHealth: () => {},
          }).pipe(Effect.forkScoped);
          const first = textEvent("leading", "Ready");
          yield* Queue.offer(queue, first);
          yield* TestClock.adjust("0 millis");
          expect(events).toEqual([first]);
          yield* Queue.offer(queue, textEvent("deadline-first", "A"));
          yield* TestClock.adjust("39 millis");
          expect(events).toEqual([first]);
          yield* Queue.offer(queue, textEvent("deadline-second", "B"));
          yield* TestClock.adjust("1 millis");
          expect(events).toEqual([first, textEvent("deadline-first", "AB")]);
          const next = {
            ...textEvent("new-message", "Next"),
            itemId: RuntimeItemId.makeUnsafe("next"),
          };
          yield* Queue.offer(queue, next);
          yield* TestClock.adjust("0 millis");
          expect(events.at(-1)).toEqual(next);
        }),
      ),
  );

  it.each([
    [
      "thread",
      (event: TextEvent) => ({
        ...event,
        threadId: ThreadId.makeUnsafe("other-thread"),
      }),
    ],
    ["turn", (event: TextEvent) => ({ ...event, turnId: TurnId.makeUnsafe("other-turn") })],
    [
      "item",
      (event: TextEvent) => ({
        ...event,
        itemId: RuntimeItemId.makeUnsafe("other-item"),
      }),
    ],
    ["generation", (event: TextEvent) => ({ ...event, lifecycleGeneration: "other-generation" })],
    [
      "refs",
      (event: TextEvent) => ({
        ...event,
        providerRefs: { providerParentThreadId: "child-parent" },
      }),
    ],
    [
      "reasoning",
      (event: TextEvent) => ({
        ...event,
        payload: { streamKind: "reasoning_text" as const, delta: "B" },
      }),
    ],
    [
      "content index",
      (event: TextEvent) => ({
        ...event,
        payload: { streamKind: "assistant_text" as const, delta: "B", contentIndex: 1 },
      }),
    ],
    [
      "unknown raw metadata",
      (event: TextEvent) => ({
        ...event,
        raw: { source: "claude.sdk.message" as const, payload: { signature: "opaque" } },
      }),
    ],
    [
      "unknown payload metadata",
      (event: TextEvent) => ({
        ...event,
        payload: { streamKind: "assistant_text" as const, delta: "B", providerOnly: true },
      }),
    ],
    ["unknown envelope metadata", (event: TextEvent) => ({ ...event, providerOnly: true })],
    [
      "unknown refs metadata",
      (event: TextEvent) =>
        ({ ...event, providerRefs: { providerOnly: true } }) as unknown as ProviderRuntimeEvent,
    ],
  ] as const)("preserves %s boundaries without coalescing", async (_name, change) => {
    const first = textEvent("boundary-first", "A");
    const second = change(textEvent("boundary-second", "B"));
    expect(await processTextBurst([first, second])).toEqual([first, second]);
  });

  it("passes turnless deltas and unknown metadata through unchanged", async () => {
    const { turnId: _turnId, ...turnless } = textEvent("turnless-first", "A");
    const first = {
      ...turnless,
      raw: { source: "claude.sdk.message" as const, payload: { signature: "same" } },
    };
    const second = {
      ...first,
      eventId: EventId.makeUnsafe("turnless-second"),
      payload: { streamKind: "assistant_text" as const, delta: "B" },
    };
    expect(await processTextBurst([first, second])).toEqual([first, second]);
  });

  it.each(["raw", "payload", "envelope", "refs"] as const)(
    "does not coalesce even identical unknown %s metadata",
    async (where) => {
      const known = textEvent("opaque-first", "A");
      const first = {
        ...known,
        ...(where === "raw"
          ? { raw: { source: "claude.sdk.message", payload: { signature: "opaque" } } }
          : {}),
        ...(where === "payload"
          ? { payload: { streamKind: "assistant_text", delta: "A", opaque: "same" } }
          : {}),
        ...(where === "envelope" ? { opaque: "same" } : {}),
        ...(where === "refs" ? { providerRefs: { opaque: "same" } } : {}),
      } as ProviderRuntimeEvent;
      const second = { ...first, eventId: EventId.makeUnsafe("opaque-second") };
      expect(await processTextBurst([first, second])).toEqual([first, second]);
    },
  );

  it("preserves opaque raw payload objects without enumerable keys", async () => {
    const first = {
      ...textEvent("opaque-object-first", "A"),
      raw: { source: "claude.sdk.message" as const, payload: new Date(0) },
    };
    const second = { ...first, eventId: EventId.makeUnsafe("opaque-object-second") };
    expect(await processTextBurst([first, second])).toEqual([first, second]);
  });

  it("bounds UTF-8 text at 32 KiB and source events at 256", async () => {
    const bytes = await processTextBurst([
      textEvent("bytes-first", "é".repeat(8192)),
      textEvent("bytes-second", "é".repeat(8192)),
      textEvent("bytes-last", "x"),
    ]);
    expect(
      bytes.map((event) =>
        event.type === "content.delta" ? Buffer.byteLength(event.payload.delta) : 0,
      ),
    ).toEqual([32768, 1]);
    const events = await processTextBurst(
      Array.from({ length: 257 }, (_, index) => textEvent(`count-${index}`, "x")),
    );
    expect(
      events.map((event) => (event.type === "content.delta" ? event.payload.delta.length : 0)),
    ).toEqual([256, 1]);
  });

  it("retries the same combined envelope after an uncertain commit before terminal acceptance", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const done = yield* Deferred.make<void>();
          const attempts: ProviderRuntimeEvent[] = [];
          const first = textEvent("retry-first", "A");
          yield* runProviderRuntimeEventPump({
            provider: "codex",
            stream: Stream.fromIterable([
              first,
              textEvent("retry-second", "B"),
              completedEvent("retry-terminal"),
            ]),
            batchAssistantText: true,
            processEvent: (event) =>
              Effect.gen(function* () {
                attempts.push(event);
                if (attempts.length === 1)
                  return yield* Effect.fail(new Error("commit result uncertain"));
                if (event.type === "turn.completed") yield* Deferred.succeed(done, undefined);
              }),
            updateHealth: () => {},
            retryBaseDelayMs: 1,
            retryMaxDelayMs: 1,
          }).pipe(Effect.forkScoped);
          yield* Deferred.await(done);
          expect(attempts).toHaveLength(3);
          expect(attempts[0]).toBe(attempts[1]);
          expect(attempts[0]?.payload).toEqual({ streamKind: "assistant_text", delta: "AB" });
          expect(attempts[2]?.type).toBe("turn.completed");
        }),
      ),
    );
  });

  effectIt.effect("flushes buffered text on scope interruption", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<ProviderRuntimeEvent>();
        const accepted = yield* Deferred.make<void>();
        const events: ProviderRuntimeEvent[] = [];
        const fiber = yield* runProviderRuntimeEventPump({
          provider: "codex",
          stream: Stream.fromQueue(queue),
          batchAssistantText: true,
          processEvent: (event) =>
            Effect.sync(() => {
              events.push(event);
            }).pipe(Effect.andThen(Deferred.succeed(accepted, undefined)), Effect.asVoid),
          updateHealth: () => {},
        }).pipe(Effect.forkScoped);
        const first = textEvent("leading", "First");
        yield* Queue.offer(queue, first);
        yield* Deferred.await(accepted);
        const event = textEvent("cancel-buffer", "Keep me");
        yield* Queue.offer(queue, event);
        yield* TestClock.adjust("0 millis");
        expect(events).toEqual([first]);
        yield* Fiber.interrupt(fiber);
        expect(events).toEqual([first, event]);
      }),
    ),
  );

  it.each(["end", "defect"] as const)(
    "flushes pending text before a stream %s and its restart",
    async (mode) => {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            let subscriptions = 0;
            const events: ProviderRuntimeEvent[] = [];
            const done = yield* Deferred.make<void>();
            yield* runProviderRuntimeEventPump({
              provider: "codex",
              stream: Stream.unwrap(
                Effect.sync(() => {
                  subscriptions += 1;
                  if (subscriptions > 1) return Stream.succeed(completedEvent("restart-terminal"));
                  const source = Stream.make(
                    textEvent("restart-first", "A"),
                    textEvent("restart-second", "B"),
                  );
                  return mode === "end"
                    ? source
                    : Stream.concat(source, Stream.die(new Error("source died")));
                }),
              ),
              batchAssistantText: true,
              processEvent: (event) =>
                Effect.sync(() => {
                  events.push(event);
                }).pipe(
                  Effect.andThen(
                    event.type === "turn.completed"
                      ? Deferred.succeed(done, undefined)
                      : Effect.void,
                  ),
                  Effect.asVoid,
                ),
              updateHealth: () => {},
              retryBaseDelayMs: 1,
              retryMaxDelayMs: 1,
            }).pipe(Effect.forkScoped);
            yield* Deferred.await(done);
            expect(events).toHaveLength(2);
            expect(events[0]?.payload).toEqual({ streamKind: "assistant_text", delta: "AB" });
            expect(events[1]?.type).toBe("turn.completed");
          }),
        ),
      );
    },
  );
});

describe("providerRuntimeEventPump", () => {
  it("retries the current event before consuming the next queue item", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<ProviderRuntimeEvent>();
          const completed = yield* Deferred.make<void>();
          const health = makeProviderRuntimeEventPumpHealthRegistry(["codex"]);
          const processed: string[] = [];
          let attempts = 0;

          const fiber = yield* runProviderRuntimeEventPump({
            provider: "codex",
            stream: Stream.fromQueue(queue),
            processEvent: (event) =>
              Effect.gen(function* () {
                attempts += 1;
                if (attempts === 1) {
                  return yield* Effect.fail(new Error("sqlite busy"));
                }
                processed.push(event.eventId);
                yield* Deferred.succeed(completed, undefined);
              }),
            updateHealth: health.update,
            retryBaseDelayMs: 1,
            retryMaxDelayMs: 2,
          }).pipe(Effect.forkScoped);

          yield* Queue.offer(queue, completedEvent("event-retried"));
          yield* Deferred.await(completed);
          yield* Effect.sleep(5);
          yield* Fiber.interrupt(fiber);

          expect(attempts).toBe(2);
          expect(processed).toEqual(["event-retried"]);
          expect(health.snapshot()[0]).toMatchObject({
            provider: "codex",
            status: "healthy",
            consecutiveFailures: 0,
          });
        }),
      ),
    );
  });

  it("restarts an Adapter stream that dies unexpectedly", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<ProviderRuntimeEvent>();
          const completed = yield* Deferred.make<void>();
          const health = makeProviderRuntimeEventPumpHealthRegistry(["codex"]);
          let subscriptions = 0;

          const stream = Stream.unwrap(
            Effect.sync(() => {
              subscriptions += 1;
              return subscriptions === 1
                ? Stream.die(new Error("adapter stream defect"))
                : Stream.fromQueue(queue);
            }),
          );
          const fiber = yield* runProviderRuntimeEventPump({
            provider: "codex",
            stream,
            processEvent: () => Deferred.succeed(completed, undefined).pipe(Effect.asVoid),
            updateHealth: health.update,
            retryBaseDelayMs: 1,
            retryMaxDelayMs: 2,
          }).pipe(Effect.forkScoped);

          yield* Queue.offer(queue, completedEvent("event-after-restart"));
          yield* Deferred.await(completed);
          yield* Effect.sleep(5);
          yield* Fiber.interrupt(fiber);

          expect(subscriptions).toBeGreaterThanOrEqual(2);
          expect(health.snapshot()[0]?.status).toBe("healthy");
        }),
      ),
    );
  });

  it("quarantines a permanent event failure and continues with later events", async () => {
    class PermanentEventError extends Error {}

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<ProviderRuntimeEvent>();
          const completed = yield* Deferred.make<void>();
          const health = makeProviderRuntimeEventPumpHealthRegistry(["codex"]);
          const processed: string[] = [];
          const quarantined: string[] = [];

          const fiber = yield* runProviderRuntimeEventPump({
            provider: "codex",
            stream: Stream.fromQueue(queue),
            processEvent: (event) =>
              event.eventId === "event-poison"
                ? Effect.fail(new PermanentEventError("invalid canonical event"))
                : Effect.sync(() => processed.push(event.eventId)).pipe(
                    Effect.andThen(Deferred.succeed(completed, undefined)),
                    Effect.asVoid,
                  ),
            updateHealth: health.update,
            isPermanentFailure: (cause) =>
              Option.match(Cause.findErrorOption(cause), {
                onNone: () => false,
                onSome: (error) => error instanceof PermanentEventError,
              }),
            quarantineEvent: (event) =>
              Effect.sync(() => {
                quarantined.push(event.eventId);
              }),
            retryBaseDelayMs: 1,
            retryMaxDelayMs: 2,
          }).pipe(Effect.forkScoped);

          yield* Queue.offerAll(queue, [
            completedEvent("event-poison"),
            completedEvent("event-after-poison"),
          ]);
          yield* Deferred.await(completed);
          yield* Effect.sleep(5);
          yield* Fiber.interrupt(fiber);

          expect(processed).toEqual(["event-after-poison"]);
          expect(quarantined).toEqual(["event-poison"]);
          expect(health.snapshot()[0]).toMatchObject({
            status: "degraded",
            quarantinedEvents: 1,
            lastQuarantinedEventId: "event-poison",
          });
        }),
      ),
    );
  });

  it.each([false, true])(
    "normalizes diagnostic details without changing approval args (batching: %s)",
    async (batchAssistantText) => {
      const requestedCommand = "  printf 'ready'  \n";
      const request = {
        ...requestOpenedEvent("request-trim", requestedCommand),
        payload: {
          requestType: "command_execution_approval" as const,
          detail: requestedCommand,
          args: { command: requestedCommand },
        },
      };
      const unmapped = unmappedEvent("unmapped-trim", "  raw tool output\n");
      const emptyRequest = requestOpenedEvent("request-empty", "   \n");
      const emptyUnmapped = unmappedEvent("unmapped-empty", "   \n");
      const unchanged = requestOpenedEvent("request-unchanged", "already normalized");
      const events = [request, unmapped, emptyRequest, emptyUnmapped, unchanged];

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const queue = yield* Queue.unbounded<ProviderRuntimeEvent>();
            const completed = yield* Deferred.make<void>();
            const processed: ProviderRuntimeEvent[] = [];
            let firstRequestAttempts = 0;
            yield* runProviderRuntimeEventPump({
              provider: "codex",
              stream: Stream.fromQueue(queue),
              batchAssistantText,
              processEvent: (event) =>
                Effect.gen(function* () {
                  processed.push(event);
                  if (event.eventId === request.eventId && firstRequestAttempts++ === 0) {
                    return yield* Effect.fail(new Error("transient persistence failure"));
                  }
                  if (event.eventId === unchanged.eventId) {
                    yield* Deferred.succeed(completed, undefined);
                  }
                }),
              updateHealth: () => {},
              retryBaseDelayMs: 1,
              retryMaxDelayMs: 1,
            }).pipe(Effect.forkScoped);

            yield* Queue.offerAll(queue, events);
            yield* Deferred.await(completed);

            expect(processed).toEqual([
              { ...request, payload: { ...request.payload, detail: requestedCommand.trim() } },
              { ...request, payload: { ...request.payload, detail: requestedCommand.trim() } },
              { ...unmapped, payload: { ...unmapped.payload, detail: "raw tool output" } },
              { ...emptyRequest, payload: { ...emptyRequest.payload, detail: undefined } },
              { ...emptyUnmapped, payload: { ...emptyUnmapped.payload, detail: undefined } },
              unchanged,
            ]);
            const encodeEvent = Schema.encodeSync(Schema.fromJsonString(ProviderRuntimeEvent));
            const serialized = processed.map((event) => encodeEvent(event));
            expect(JSON.parse(serialized[3]!).payload).not.toHaveProperty("detail");
            expect(JSON.parse(serialized[4]!).payload).not.toHaveProperty("detail");
            expect(processed[0]).toBe(processed[1]);
            expect(processed.at(-1)).toBe(unchanged);
            expect(request.payload.detail).toBe(requestedCommand);
            expect(unmapped.payload.detail).toBe("  raw tool output\n");
          }),
        ),
      );
    },
  );

  it("heals a degraded pump after sustained successful processing", async () => {
    class PermanentEventError extends Error {}

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<ProviderRuntimeEvent>();
          const completed = yield* Deferred.make<void>();
          const health = makeProviderRuntimeEventPumpHealthRegistry(["codex"]);
          const processed: string[] = [];

          const fiber = yield* runProviderRuntimeEventPump({
            provider: "codex",
            stream: Stream.fromQueue(queue),
            processEvent: (event) =>
              event.eventId === "event-poison"
                ? Effect.fail(new PermanentEventError("invalid canonical event"))
                : Effect.sync(() => {
                    processed.push(event.eventId);
                  }).pipe(
                    Effect.andThen(
                      event.eventId === "event-heal-3"
                        ? Deferred.succeed(completed, undefined).pipe(Effect.asVoid)
                        : Effect.void,
                    ),
                  ),
            updateHealth: health.update,
            isPermanentFailure: (cause) =>
              Option.match(Cause.findErrorOption(cause), {
                onNone: () => false,
                onSome: (error) => error instanceof PermanentEventError,
              }),
            quarantineEvent: () => Effect.void,
            retryBaseDelayMs: 1,
            retryMaxDelayMs: 2,
            degradedHealAfterSuccesses: 3,
          }).pipe(Effect.forkScoped);

          yield* Queue.offerAll(queue, [
            completedEvent("event-poison"),
            completedEvent("event-heal-1"),
            completedEvent("event-heal-2"),
            completedEvent("event-heal-3"),
          ]);
          yield* Deferred.await(completed);
          yield* Effect.sleep(5);
          yield* Fiber.interrupt(fiber);

          expect(processed).toEqual(["event-heal-1", "event-heal-2", "event-heal-3"]);
          expect(health.snapshot()[0]).toMatchObject({
            status: "healthy",
            quarantinedEvents: 0,
            lastQuarantinedEventId: "event-poison",
          });
        }),
      ),
    );
  });
});

describe("secret redaction before provider event persistence", () => {
  const secret = "example-token-123456";

  effectIt.effect("keeps split values and raw tool output out of the SQLite journal", () =>
    Effect.gen(function* () {
      const journal = yield* ProviderRuntimeEventRepository;
      const registry = yield* SecretValueRegistry;
      registry.register(secret);
      registry.register("completed");
      const events: ProviderRuntimeEvent[] = [
        ...["key example-t", "oken-1", "23456 done"].map((delta, index) =>
          Object.assign(textEvent(`delta-${index}`, delta), {
            raw: { source: "claude.sdk.message" as const, payload: { delta } },
          }),
        ),
        {
          ...completedEvent("item"),
          type: "item.completed",
          payload: {
            itemType: "command_execution",
            status: "completed",
            detail: `out ${secret}`,
            data: [{ value: secret }],
          },
          raw: {
            source: "codex.app-server.notification",
            payload: { output: secret, [secret]: "test" },
          },
        },
        completedEvent("done"),
      ];
      const done = yield* Deferred.make<void>();
      yield* runProviderRuntimeEventPump({
        provider: "codex",
        stream: Stream.fromIterable(events),
        secretValues: registry,
        processEvent: (event) =>
          journal
            .append(event)
            .pipe(
              Effect.andThen(
                event.eventId === "done" ? Deferred.succeed(done, undefined) : Effect.void,
              ),
              Effect.asVoid,
            ),
        updateHealth: () => {},
      }).pipe(Effect.forkScoped);
      yield* Deferred.await(done);
      const persisted = yield* journal.readAfter({
        sequenceExclusive: 0,
        throughSequenceInclusive: yield* journal.getHighWaterSequence,
        limit: 10,
      });
      expect(persisted.map(({ event }) => event.eventId)).toEqual(
        events.map((event) => event.eventId),
      );
      expect(
        persisted
          .map(({ event }) => (event.type === "content.delta" ? event.payload.delta : ""))
          .join(""),
      ).toBe("key [redacted] done");
      expect(JSON.stringify(persisted)).not.toMatch(/example-t|oken-1|23456/);
      expect(persisted[3]?.event).toMatchObject({
        payload: { status: "completed", detail: "out [redacted]", data: [{ value: "[redacted]" }] },
        raw: { payload: { output: "[redacted]" } },
      });
    }).pipe(
      Effect.provide(
        Layer.merge(
          SecretValueRegistryLive,
          ProviderRuntimeEventRepositoryLive.pipe(Layer.provide(SqlitePersistenceMemory)),
        ),
      ),
    ),
  );

  effectIt.effect(
    "does not combine distinct child streams and flushes unmatched prefixes in order",
    () =>
      Effect.gen(function* () {
        const registry = yield* SecretValueRegistry;
        registry.register(secret);
        const events = [
          textEvent("first", "example-"),
          { ...textEvent("child", "token-123456"), providerRefs: { providerThreadId: "child" } },
          textEvent("third", "ends in ex"),
          completedEvent("terminal"),
          textEvent("tail", "ends in example"),
        ];
        const redactor = makeRuntimeEventRedactor(registry);
        const out = events.flatMap(redactor.accept);
        expect([...out, ...redactor.flush()]).toEqual(events);
      }).pipe(Effect.provide(SecretValueRegistryLive)),
  );
});
