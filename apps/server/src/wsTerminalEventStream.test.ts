import type { TerminalEvent } from "@synara/contracts";
import { Cause, Effect, Exit, Stream } from "effect";
import { expect, it } from "vitest";

import { terminalEventStream } from "./wsTerminalEventStream.ts";

function output(data: string): TerminalEvent {
  return {
    type: "output",
    threadId: "thread",
    terminalId: "default",
    createdAt: "2026-01-01T00:00:00.000Z",
    data,
  } as TerminalEvent;
}

function fakeTerminals() {
  const listeners = new Set<(event: TerminalEvent) => void>();
  return {
    listeners,
    emit: (event: TerminalEvent) => listeners.forEach((listener) => listener(event)),
    subscribe: (listener: (event: TerminalEvent) => void) =>
      Effect.sync(() => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      }),
  };
}

it("drops a stalled client once its buffered output passes the byte limit", async () => {
  const terminals = fakeTerminals();
  let acknowledge!: () => void;
  const acknowledged = new Promise<void>((resolve) => (acknowledge = resolve));
  const client = Effect.runPromiseExit(
    terminalEventStream(terminals.subscribe).pipe(
      Stream.runForEach(() => Effect.promise(() => acknowledged)),
    ),
  );
  await expect.poll(() => terminals.listeners.size).toBe(1);
  for (let index = 0; index < 17; index += 1) terminals.emit(output("x".repeat(1024 * 1024)));
  await expect.poll(() => terminals.listeners.size).toBe(0);

  acknowledge();
  const result = await client;
  expect(Exit.isFailure(result)).toBe(true);
  if (Exit.isFailure(result)) {
    // Without a code the client reconnects its socket, which is what reloads terminal history.
    const error = Cause.squash(result.cause) as { _tag?: string; code?: string };
    expect(error._tag).toBe("WsRpcError");
    expect(error.code).toBeUndefined();
  }
});

it("delivers every event in order to a client that keeps up", async () => {
  const terminals = fakeTerminals();
  const received: number[] = [];
  const client = Effect.runPromise(
    terminalEventStream(terminals.subscribe).pipe(
      Stream.take(20),
      Stream.runForEach((event) =>
        Effect.sync(() => {
          if (event.type === "output") received.push(Number.parseInt(event.data, 10));
        }),
      ),
    ),
  );
  await expect.poll(() => terminals.listeners.size).toBe(1);
  for (let index = 0; index < 20; index += 1) {
    terminals.emit(output(`${index}`.padEnd(1024 * 1024, ".")));
    await expect.poll(() => received.length).toBe(index + 1);
  }
  await client;
  expect(received).toEqual(Array.from({ length: 20 }, (_, index) => index));
});
