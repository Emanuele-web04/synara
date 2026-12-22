import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it, vi } from "vitest";
import { compactClaudeCopy } from "./claudeCompactCopy.ts";

const boundary = {
  type: "system",
  subtype: "compact_boundary",
  session_id: "copy",
  compact_metadata: { trigger: "manual", pre_tokens: 26_055, post_tokens: 660 },
};
const result = {
  type: "result",
  session_id: "copy",
  subtype: "success",
  is_error: false,
  local_command: "compact",
};

type Input = Parameters<typeof compactClaudeCopy>[0];

function fixture(...events: unknown[]) {
  const query = {
    close: vi.fn(),
    async *[Symbol.asyncIterator]() {
      yield* events as SDKMessage[];
    },
  };
  const input = {
    sessionId: "copy",
    cwd: "/fixture",
    model: "fixture-model",
    binaryPath: "/fixture/bin/claude",
    env: { CLAUDE_CONFIG_DIR: "/fixture/account" },
    controller: new AbortController(),
    spawnClaudeCodeProcess: vi.fn<Input["spawnClaudeCodeProcess"]>(),
    createQuery: vi.fn<Input["createQuery"]>(() => query),
  };
  return { query, input };
}

describe("compactClaudeCopy", () => {
  it("only sends /compact to the isolated copy and reports the boundary counts", async () => {
    const { query, input } = fixture(boundary, result);
    await expect(compactClaudeCopy(input)).resolves.toEqual({ before: 26_055, after: 660 });
    const { prompt, options } = input.createQuery.mock.calls[0]![0];
    expect(options).toEqual({
      resume: "copy",
      cwd: input.cwd,
      model: input.model,
      env: input.env,
      pathToClaudeCodeExecutable: input.binaryPath,
      abortController: input.controller,
      spawnClaudeCodeProcess: input.spawnClaudeCodeProcess,
      settingSources: [],
      tools: [],
      permissionMode: "dontAsk",
      strictMcpConfig: true,
      promptSuggestions: false,
      settings: { disableAllHooks: true, precomputeCompactionEnabled: false },
    });
    const messages = [];
    for await (const message of prompt) messages.push(message.message);
    expect(messages).toEqual([{ role: "user", content: "/compact" }]);
    expect(query.close).toHaveBeenCalledOnce();
  });

  it.each([
    ["failed /compact reported as success", [{ ...result, result: "Error during compaction" }]],
    ["missing result", [boundary]],
    ["duplicate boundary", [boundary, boundary, result]],
    ["another session's boundary", [{ ...boundary, session_id: "original" }, result]],
    ["error result", [boundary, { ...result, is_error: true }]],
    ["another session", [boundary, { ...result, session_id: "original" }]],
    ["another command", [boundary, { ...result, local_command: "context" }]],
    [
      "automatic boundary",
      [
        { ...boundary, compact_metadata: { ...boundary.compact_metadata, trigger: "auto" } },
        result,
      ],
    ],
    [
      "missing size",
      [{ ...boundary, compact_metadata: { trigger: "manual", pre_tokens: 42 } }, result],
    ],
    [
      "invalid size",
      [{ ...boundary, compact_metadata: { ...boundary.compact_metadata, pre_tokens: 0 } }, result],
    ],
  ] as const)("rejects %s", async (_, events) => {
    const { input, query } = fixture(...events);
    await expect(compactClaudeCopy(input)).rejects.toThrow("did not confirm");
    expect(query.close).toHaveBeenCalledOnce();
  });

  it("propagates stream failures and closes the copy", async () => {
    const { input, query } = fixture();
    const failure = new Error("stream failed");
    input.createQuery.mockReturnValue({
      close: query.close,
      [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(failure) }),
    });
    await expect(compactClaudeCopy(input)).rejects.toBe(failure);
    expect(query.close).toHaveBeenCalledOnce();
  });

  it("closes an idle query on cancellation without waiting for its iterator", async () => {
    const { input, query } = fixture();
    const pending = Promise.withResolvers<IteratorResult<SDKMessage>>();
    const started = Promise.withResolvers<void>();
    input.createQuery.mockReturnValue({
      close: query.close,
      [Symbol.asyncIterator]: () => ({
        next: () => {
          started.resolve();
          return pending.promise;
        },
      }),
    });
    const operation = compactClaudeCopy(input);
    await started.promise;
    input.controller.abort(new Error("cancelled"));
    await expect(operation).rejects.toThrow("cancelled");
    expect(query.close).toHaveBeenCalledOnce();
    pending.resolve({ done: true, value: undefined });
  });

  it("closes a query that opens after cancellation", async () => {
    const { input, query } = fixture();
    const opening = Promise.withResolvers<typeof query>();
    input.createQuery.mockReturnValue(opening.promise);
    const operation = compactClaudeCopy(input);
    input.controller.abort(new Error("cancelled"));
    await expect(operation).rejects.toThrow("cancelled");
    opening.resolve(query);
    await opening.promise;
    expect(query.close).toHaveBeenCalledOnce();
  });
});
