import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { expect, it } from "vitest";

import { cancellableClaudeMessageStream } from "./claudeMessageStream.ts";

function collectGarbage(): void {
  setFlagsFromString("--expose-gc");
  try {
    (runInNewContext("gc") as () => void)();
  } finally {
    setFlagsFromString("--no-expose-gc");
  }
}

function fakeQuery(next: () => Promise<IteratorResult<SDKMessage>>): AsyncIterable<SDKMessage> {
  return { [Symbol.asyncIterator]: () => ({ next }) };
}

it("does not retain consumed messages while the session stays open", async () => {
  const messages: Array<WeakRef<object>> = [];
  const stream = cancellableClaudeMessageStream(
    fakeQuery(async () => {
      const message = { type: "assistant", body: Array.from({ length: 100 }, () => ({})) };
      messages.push(new WeakRef(message));
      return { done: false, value: message as unknown as SDKMessage };
    }),
    { prestart: false },
  );
  const iterator = stream[Symbol.asyncIterator]();
  for (let index = 0; index < 200; index += 1) await iterator.next();

  await new Promise((resolve) => setImmediate(resolve));
  collectGarbage();

  expect(messages.filter((message) => message.deref() !== undefined).length).toBeLessThan(10);
  expect(await iterator.return?.()).toEqual({ done: true, value: undefined });
});

it("settles a pending read on return and swallows the late SDK rejection", async () => {
  let rejectRead!: (error: Error) => void;
  const stream = cancellableClaudeMessageStream(
    fakeQuery(() => new Promise((_resolve, reject) => (rejectRead = reject))),
    { prestart: true },
  );
  const iterator = stream[Symbol.asyncIterator]();
  const pending = iterator.next();
  await iterator.return?.();
  await expect(pending).resolves.toEqual({ done: true, value: undefined });
  rejectRead(new Error("query closed"));
  await expect(iterator.next()).resolves.toEqual({ done: true, value: undefined });
});

it("surfaces an SDK failure while open", async () => {
  const stream = cancellableClaudeMessageStream(
    fakeQuery(() => Promise.reject(new Error("transport failed"))),
    { prestart: true },
  );
  await expect(stream[Symbol.asyncIterator]().next()).rejects.toThrow("transport failed");
});
