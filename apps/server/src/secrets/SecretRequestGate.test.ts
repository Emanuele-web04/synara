import {
  CommandId,
  EventId,
  SECRET_VALUE_MAX_LENGTH,
  SecretRequestAnswerInput,
  ThreadId,
} from "@synara/contracts";
import { Effect, Schema } from "effect";
import { describe, expect, it, vi } from "vitest";

import {
  isReservedSecretCommand,
  SECRET_REQUEST_THREAD_LIMIT,
  SecretRequestGate,
} from "./SecretRequestGate.ts";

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
  const { promise: published, resolve: resolvePublished } = Promise.withResolvers<string>();
  const outcome = gate.request({
    threadId: options.threadId ?? THREAD,
    turnId: "active",
    assertActive: async () => {},
    useSecret: options.useSecret ?? (async () => issue),
    timeoutMs: options.timeoutMs ?? 60_000,
    signal: options.signal ?? new AbortController().signal,
    publish: async (requestId) => resolvePublished(requestId),
    onSettled: async (_requestId, status) => void settled.push(status),
  });
  return { outcome, published, settled };
}

function startFileRequest(gate: SecretRequestGate, dispatch?: Promise<void>) {
  const controller = new AbortController();
  const published = Promise.withResolvers<string>();
  const outcome = gate.requestFile({
    threadId: THREAD,
    turnId: "active",
    signal: controller.signal,
    timeoutMs: 60_000,
    assertActive: async () => {},
    publish: async (id) => {
      published.resolve(id);
      await dispatch;
    },
    onSettled: async () => {},
  });
  return { controller, outcome, published: published.promise };
}

const shareInput = (requestId: string) => ({
  threadId: ThreadId.makeUnsafe(THREAD),
  requestId,
  answer: { type: "share24h" as const, secret: "fixture" },
});

const answerInput = (requestId: string, secret: string, threadId = THREAD) => ({
  threadId: ThreadId.makeUnsafe(threadId),
  requestId,
  answer: { type: "save" as const, secret },
});

describe("SecretRequestGate", () => {
  it("reserves the secret card and its lifecycle for gateway events", () => {
    const reserved = (kind: string, id = "activity", commandId = "command") =>
      isReservedSecretCommand({
        type: "thread.activity.append",
        commandId: CommandId.makeUnsafe(commandId),
        threadId: ThreadId.makeUnsafe(THREAD),
        createdAt: "2026-01-01T00:00:00Z",
        activity: {
          id: EventId.makeUnsafe(id),
          createdAt: "2026-01-01T00:00:00Z",
          turnId: null,
          summary: "test",
          tone: "info",
          kind,
          payload: {},
        },
      });
    expect(reserved("secret.requested")).toBe(true);
    expect(reserved("secret.resolved")).toBe(true);
    expect(reserved("info", "secret:test")).toBe(true);
    expect(reserved("info", "normal", "secret:test")).toBe(true);
    expect(reserved("info")).toBe(false);
  });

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
    const started = Promise.withResolvers<void>();
    const useSecret = vi.fn(
      async (_token: string, signal: AbortSignal) =>
        new Promise<typeof issue>((_resolve, reject) => {
          started.resolve();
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
    await started.promise;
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

  it("keeps permission for host-only use separate from permission to share a file", async () => {
    const write = vi.fn(async () => "file");
    const gate = new SecretRequestGate({ write, remove: async () => {} });
    const host = startRequest(gate);
    const file = startFileRequest(gate);
    const id = await host.published;
    await expect(gate.answer(shareInput(id))).rejects.toThrow(/mismatch/);
    await expect(gate.answer(answerInput(await file.published, "fixture"))).rejects.toThrow(
      /mismatch/,
    );
    expect(write).not.toHaveBeenCalled();
    await gate.answer(answerInput(id, "fixture"));
    expect(await host.outcome).toEqual({ status: "saved", issue });
    gate.cancelTurn(THREAD, (turn) => turn === "active");
    expect(await file.outcome).toEqual({ status: "cancelled" });
  });

  it("never writes if the card could not be published", async () => {
    const write = vi.fn(async () => "fixture");
    const gate = new SecretRequestGate({ write, remove: async () => {} });
    const published = Promise.withResolvers<void>();
    const file = startFileRequest(gate, published.promise);
    const response = gate.answer(shareInput(await file.published));
    published.reject(new Error("dispatch failed"));
    await Promise.all([
      expect(response).rejects.toThrow(/no longer waiting/),
      expect(file.outcome).rejects.toThrow(/dispatch failed/),
    ]);
    expect(write).not.toHaveBeenCalled();
  });

  it("removes a file if cancellation wins the race with a write", async () => {
    const writing = Promise.withResolvers<void>();
    const path = Promise.withResolvers<string>();
    const remove = vi.fn(async () => {});
    const gate = new SecretRequestGate({
      write: () => {
        writing.resolve();
        return path.promise;
      },
      remove,
    });
    const { controller, outcome, published } = startFileRequest(gate);
    const response = gate.answer(shareInput(await published));
    await writing.promise;
    controller.abort();
    path.resolve("fixture-path");
    await expect(response).rejects.toThrow(/no longer waiting/);
    expect(await outcome).toEqual({ status: "cancelled" });
    expect(remove).toHaveBeenCalledExactlyOnceWith("fixture-path");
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
