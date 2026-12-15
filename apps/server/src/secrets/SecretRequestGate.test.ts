import { SECRET_VALUE_MAX_LENGTH, SecretRequestAnswerInput, ThreadId } from "@synara/contracts";
import { Effect, Schema } from "effect";
import { describe, expect, it, vi } from "vitest";

import { SECRET_REQUEST_THREAD_LIMIT, SecretRequestGate } from "./SecretRequestGate.ts";

const THREAD = "thread-secret";
const issue = {
  number: 42,
  title: "Test",
  state: "open",
  url: "https://github.com/org/project/issues/42",
} as const;

function startRequest(
  gate: SecretRequestGate,
  options: {
    signal?: AbortSignal;
    timeoutMs?: number;
    threadId?: string;
    useSecret?: Parameters<SecretRequestGate["request"]>[0]["useSecret"];
  } = {},
) {
  const settled: string[] = [];
  let resolvePublished!: (requestId: string) => void;
  const published = new Promise<string>((resolve) => {
    resolvePublished = resolve;
  });
  const outcome = gate.request({
    threadId: options.threadId ?? THREAD,
    useSecret: options.useSecret ?? (async () => issue),
    timeoutMs: options.timeoutMs ?? 60_000,
    signal: options.signal ?? new AbortController().signal,
    publish: async (requestId) => resolvePublished(requestId),
    onSettled: async (_requestId, status) => void settled.push(status),
  });
  return { outcome, published, settled };
}

const answerInput = (requestId: string, secret: string, threadId = THREAD) => ({
  threadId: ThreadId.makeUnsafe(threadId),
  requestId,
  answer: { type: "save" as const, secret },
});

describe("SecretRequestGate", () => {
  it("redacts secrets from wire decoding errors", async () => {
    const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(SecretRequestAnswerInput));
    const marker = "SYNTHETIC_PROOF";
    const failures = await Promise.all([
      Effect.runPromise(
        Effect.flip(decode(answerInput("request", marker.repeat(SECRET_VALUE_MAX_LENGTH)))),
      ),
      Effect.runPromise(
        Effect.flip(
          decode({
            ...answerInput("request", marker),
            answer: { type: "malformed", secret: marker },
          }),
        ),
      ),
    ]);
    for (const failure of failures) {
      expect(String(failure.issue)).toContain("<redacted>");
      expect(String(failure.issue)).not.toContain(marker);
    }
  });

  it("declines the request without calling the host operation", async () => {
    const gate = new SecretRequestGate();
    const useSecret = vi.fn(async () => issue);
    const { outcome, published, settled } = startRequest(gate, { useSecret });
    await gate.answer({
      threadId: ThreadId.makeUnsafe(THREAD),
      requestId: await published,
      answer: { type: "decline" },
    });
    expect(await outcome).toEqual({ status: "declined" });
    expect(settled).toEqual(["declined"]);
    expect(useSecret).not.toHaveBeenCalled();
  });

  it("refuses an answer from another chat", async () => {
    const gate = new SecretRequestGate();
    const controller = new AbortController();
    const { outcome, published } = startRequest(gate, { signal: controller.signal });
    const requestId = await published;
    await expect(gate.answer(answerInput(requestId, "x", "other-thread"))).rejects.toThrow(
      /no longer waiting/,
    );
    controller.abort();
    expect(await outcome).toEqual({ status: "cancelled" });
  });

  it("cancels when the caller's signal aborts and rejects a late answer", async () => {
    const gate = new SecretRequestGate();
    const controller = new AbortController();
    const { outcome, published, settled } = startRequest(gate, { signal: controller.signal });
    const requestId = await published;
    controller.abort();
    expect(await outcome).toEqual({ status: "cancelled" });
    expect(settled).toEqual(["cancelled"]);
    await expect(gate.answer(answerInput(requestId, "late"))).rejects.toThrow(/no longer waiting/);
  });

  it("cancels the approved operation on Stop and prevents concurrent answers", async () => {
    const gate = new SecretRequestGate();
    const controller = new AbortController();
    const useSecret = vi.fn(
      async (_token: string, signal: AbortSignal) =>
        new Promise<typeof issue>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("token must stay private")), {
            once: true,
          });
        }),
    );
    const { outcome, published } = startRequest(gate, { signal: controller.signal, useSecret });
    const requestId = await published;
    const answer = expect(gate.answer(answerInput(requestId, "private"))).rejects.toThrow(
      "This secret request is no longer waiting.",
    );
    await expect(gate.answer(answerInput(requestId, "another"))).rejects.toThrow(
      /already being answered/,
    );
    controller.abort();
    await answer;
    expect(await outcome).toEqual({ status: "cancelled" });
    expect(useSecret).toHaveBeenCalledTimes(1);
  });

  it("returns a fixed error on credential failure and lets the user retry", async () => {
    const gate = new SecretRequestGate();
    const useSecret = vi.fn(async () => issue).mockRejectedValueOnce(new Error("leak-me"));
    const { published, outcome } = startRequest(gate, { useSecret });
    const requestId = await published;
    await expect(gate.answer(answerInput(requestId, "wrong"))).rejects.toThrow(
      "GitHub could not read this issue with the supplied token.",
    );
    await gate.answer(answerInput(requestId, "right"));
    expect(await outcome).toEqual({ status: "saved", issue });
  });

  it("times out without an answer", async () => {
    const gate = new SecretRequestGate();
    const { outcome } = startRequest(gate, { timeoutMs: 5 });
    expect(await outcome).toEqual({ status: "timed_out" });
  });

  it("limits how many requests wait in one chat", async () => {
    const gate = new SecretRequestGate();
    const controller = new AbortController();
    const waiting = Array.from({ length: SECRET_REQUEST_THREAD_LIMIT }, () =>
      startRequest(gate, { signal: controller.signal }),
    );
    await Promise.all(waiting.map((request) => request.published));
    await expect(startRequest(gate).outcome).rejects.toThrow(/Too many secret requests/);
    controller.abort();
    await Promise.all(waiting.map((request) => request.outcome));
  });
});
