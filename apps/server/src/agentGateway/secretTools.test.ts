import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type OrchestrationEvent, ThreadId } from "@synara/contracts";
import { outboundHttp } from "@synara/shared/outboundHttp";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createTemporarySecretFiles,
  type TemporarySecretFiles,
} from "../secrets/TemporarySecretFiles.ts";
import { SecretRequestGate, settleSecretRequests } from "../secrets/SecretRequestGate.ts";
import type { McpToolCallResult } from "./protocol.ts";
import { type AgentGatewaySecretToolsInput, makeAgentGatewaySecretTools } from "./secretTools.ts";
import { GatewayToolError, type ToolContext } from "./toolRuntime.ts";

const THREAD_ID = "thread-secret-tool";

type Appended = Parameters<AgentGatewaySecretToolsInput["appendActivity"]>[0];

function makeContext(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    principal: {
      kind: "provider-session",
      sessionKey: "gateway-session:secret",
      threadId: THREAD_ID,
      provider: "claudeAgent",
      turnId: "turn-1",
    },
    callerThreadId: THREAD_ID,
    callerThreadLabel: "Secrets",
    callerSessionKey: "gateway-session:secret",
    callerProvider: "claudeAgent",
    callerCapabilities: new Set(["thread:read", "thread:write"]),
    callerTurnId: "turn-1",
    assertCallerTurnActive: () => Effect.void,
    jsonRpcRequestId: 1,
    ...overrides,
  };
}

const json = (result: McpToolCallResult) =>
  JSON.parse(result.content[0]?.type === "text" ? result.content[0].text : "null");

const args = { owner: "org", repo: "project", issueNumber: 42 };
const fileArgs = { label: "API key", reason: "Authenticate a request to the test API." };
const token = "github_pat_fixtureSecret";
afterEach(() => vi.restoreAllMocks());

function setup(files?: TemporarySecretFiles) {
  const write = vi.fn(files?.write ?? (async () => "fixture-path"));
  const gate = new SecretRequestGate({ write, remove: files?.remove ?? (async () => {}) });
  const appended: Appended[] = [];
  const card = Promise.withResolvers<Appended>();
  const [tool] = makeAgentGatewaySecretTools({
    gate,
    appendActivity: (input) =>
      Effect.sync(() => {
        appended.push(input);
        if (input.kind === "secret.requested") card.resolve(input);
      }),
  });
  return { gate, appended, tool: tool!, requested: card.promise, write };
}

describe("synara_request_secret", () => {
  it("shares the path only and keeps the file after the turn ends", async ({ onTestFinished }) => {
    const stateDir = await mkdtemp(join(tmpdir(), "synara-secret-tool-"));
    onTestFinished(() => rm(stateDir, { recursive: true, force: true }));
    const files = await createTemporarySecretFiles(stateDir);
    onTestFinished(() => files.close());
    const { gate, appended, tool, requested, write } = setup(files);
    const call = Effect.runPromise(tool.handler(fileArgs, makeContext()));
    const { requestId, payload } = await requested;
    expect(payload).toEqual({ requestId, ...fileArgs, delivery: "temporary_file" });
    expect(write).not.toHaveBeenCalled();
    const value = "  fixture password  ";
    await gate.answer({
      threadId: ThreadId.makeUnsafe(THREAD_ID),
      requestId,
      answer: { type: "share24h", secret: value },
    });
    const result = json(await call);
    expect(result).toEqual({ status: "fulfilled", path: expect.any(String) });
    const path = result.path;
    const threadId = ThreadId.makeUnsafe(THREAD_ID);
    // A live diff can arrive while the agent is still working.
    await settleSecretRequests(
      {
        type: "thread.turn-diff-completed",
        payload: {
          threadId,
          turnId: "turn-1",
          checkpointRef: "provider-diff:1",
          status: "missing",
        },
      } as OrchestrationEvent,
      gate,
    );
    expect(await readFile(path, "utf8")).toBe(value);
    await settleSecretRequests(
      {
        type: "thread.session-set",
        payload: { threadId, session: { status: "ready", activeTurnId: null } },
      } as OrchestrationEvent,
      gate,
    );
    expect(await readFile(path, "utf8")).toBe(value);
    expect(write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ value }));
    expect(appended[1]?.payload).toEqual({ requestId, status: "saved" });
    expect(JSON.stringify(appended)).not.toContain(value.trim());
    expect(JSON.stringify(appended)).not.toContain(path);
  });

  it("cancels without writing when the requesting turn ends before the user shares", async () => {
    const { gate, tool, requested, write } = setup();
    let active = true;
    const context = makeContext({
      assertCallerTurnActive: () =>
        active ? Effect.void : Effect.fail(new GatewayToolError("turn_inactive", "Turn ended.")),
    });
    const call = Effect.runPromise(tool.handler(fileArgs, context));
    const { requestId } = await requested;
    active = false;
    await expect(
      gate.answer({
        threadId: ThreadId.makeUnsafe(THREAD_ID),
        requestId,
        answer: { type: "share24h", secret: "fixture password" },
      }),
    ).rejects.toThrow(/no longer waiting/);
    expect(json(await call).status).toBe("cancelled");
    expect(write).not.toHaveBeenCalled();
  });

  it("honors a decline without writing a file", async () => {
    const { gate, tool, requested, write } = setup();
    const call = Effect.runPromise(tool.handler(fileArgs, makeContext()));
    const { requestId } = await requested;
    await gate.answer({
      threadId: ThreadId.makeUnsafe(THREAD_ID),
      requestId,
      answer: { type: "decline" },
    });
    expect(json(await call)).toMatchObject({
      status: "declined",
      note: expect.stringMatching(/Don't ask/),
    });
    expect(write).not.toHaveBeenCalled();
  });

  it("preserves timeout bounds for file requests and hides internal errors", async () => {
    const { gate, tool } = setup();
    const request = vi
      .spyOn(gate, "requestFile")
      .mockResolvedValueOnce({ status: "timed_out" })
      .mockRejectedValueOnce(new Error("private fixture details"));
    const call = (timeoutMs: number) =>
      Effect.runPromise(tool.handler({ ...fileArgs, timeoutMs }, makeContext()));
    expect(json(await call(1)).status).toBe("timed_out");
    expect(request.mock.calls[0]?.[0].timeoutMs).toBe(10_000);
    const failed = await call(9_999_999);
    expect(request.mock.calls[1]?.[0].timeoutMs).toBe(3_600_000);
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed)).not.toContain("private fixture details");
  });

  it("rejects mixed, extra, incomplete and unsafe card arguments before publishing", async () => {
    const { tool, appended } = setup();
    for (const invalid of [
      { ...args, ...fileArgs },
      { ...args, label: null },
      { ...args, secret: token },
      { ...fileArgs, url: "https://example.com" },
      { ...fileArgs, placeholder: "Password" },
      { ...fileArgs, secret: token },
      { ...fileArgs, timeoutMs: null },
      { ...fileArgs, timeoutMs: 10_000.5 },
      { label: "API key" },
      { reason: "Test" },
      { ...fileArgs, label: "   " },
      { ...fileArgs, label: "a".repeat(81) },
      { ...fileArgs, reason: "a".repeat(321) },
      { ...fileArgs, label: "key\n" },
      { ...fileArgs, reason: "test\u0000API" },
      { ...fileArgs, reason: "test\u202eAPI" },
      { ...fileArgs, label: "key\u2066" },
    ]) {
      const result = await Effect.runPromise(tool.handler(invalid, makeContext()));
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain(token);
    }
    expect(appended).toEqual([]);
  });

  it("limits references to the approved check and never writes a file", async () => {
    const { gate, tool, requested, write, appended } = setup();
    const http = vi.spyOn(outboundHttp, "request").mockResolvedValue({
      status: 200,
      headers: new Headers(),
      body: new TextEncoder().encode(token),
      url: "https://api.openai.com/v1/models",
    });
    const run = (args: Record<string, unknown>) =>
      Effect.runPromise(tool.handler(args, makeContext()));
    const call = run({ ...fileArgs, target: "openai" });
    const { requestId, payload } = await requested;
    const threadId = ThreadId.makeUnsafe(THREAD_ID);
    expect(payload).toMatchObject({ target: "openai", delivery: "secretRef" });
    await expect(
      gate.answer({ threadId, requestId, answer: { type: "share24h", secret: token } }),
    ).rejects.toThrow(/mismatch/);
    await gate.answer({ threadId, requestId, answer: { type: "authorize", secret: token } });
    const saved = json(await call);
    expect(saved).toEqual({ status: "saved", secretRef: expect.stringMatching(/^secret-ref:/) });
    expect(write).not.toHaveBeenCalled();
    expect(http).not.toHaveBeenCalled();
    expect(JSON.stringify([appended, saved])).not.toContain(token);
    expect(JSON.stringify(appended)).not.toContain(saved.secretRef);
    const ref = { secretRef: saved.secretRef };
    expect(json(await run(ref))).toEqual({ target: "openai", httpStatus: 200 });
    expect((await run(ref)).isError).toBe(true);
    expect(http).toHaveBeenCalledTimes(1);
  });

  it("shows the destination before sending the token and gives the agent only issue metadata", async () => {
    const { gate, appended, tool, requested } = setup();
    const request = vi.spyOn(outboundHttp, "request").mockResolvedValue({
      status: 200,
      headers: new Headers(),
      body: new TextEncoder().encode(
        JSON.stringify({
          number: 42,
          title: `Do not echo ${token}`,
          state: "open",
          body: token,
        }),
      ),
      url: "https://api.github.com/repos/org/project/issues/42",
    });
    const call = Effect.runPromise(tool.handler(args, makeContext()));
    const card = await requested;
    expect(request).not.toHaveBeenCalled();
    expect(card.payload).toMatchObject({
      label: "GitHub token for org/project #42",
      url: "https://github.com/org/project/issues/42",
    });
    await gate.answer({
      threadId: ThreadId.makeUnsafe(THREAD_ID),
      requestId: card.requestId,
      answer: { type: "save", secret: token },
    });
    expect(request).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        url: "https://api.github.com/repos/org/project/issues/42",
        method: "GET",
        headers: expect.objectContaining({ Authorization: `Bearer ${token}` }),
        policy: expect.objectContaining({
          allowedOrigins: ["https://api.github.com"],
          maxRedirects: 0,
          requirePublicAddress: true,
        }),
      }),
    );
    expect(json(await call)).toEqual({
      status: "saved",
      issue: {
        number: 42,
        title: "[redacted]",
        state: "open",
        url: "https://github.com/org/project/issues/42",
      },
    });
    expect(appended[1]?.payload).toEqual({ requestId: card.requestId, status: "saved" });
    expect(JSON.stringify(appended)).not.toContain(token);
  });

  it("tells the agent not to ask again after a decline", async () => {
    const { gate, tool, requested } = setup();
    const call = Effect.runPromise(tool.handler(args, makeContext()));
    const card = await requested;
    await gate.answer({
      threadId: ThreadId.makeUnsafe(THREAD_ID),
      requestId: card.requestId,
      answer: { type: "decline" },
    });
    const result = json(await call);
    expect(result.status).toBe("declined");
    expect(result.note).toMatch(/Don't ask for it in chat/);
  });

  it("rejects bad arguments and calls outside a turn without publishing", async () => {
    const { appended, tool } = setup();
    const bad = [
      [{ ...args, owner: "other.example/path" }, /owner name/],
      [{ ...args, repo: ".." }, /repository name/],
      [{ ...args, issueNumber: 0 }, /positive GitHub issue number/],
    ] as const;
    for (const [args, message] of bad) {
      const result = await Effect.runPromise(tool.handler({ ...args }, makeContext()));
      expect(result.isError).toBe(true);
      expect(result.content[0]?.type === "text" && result.content[0].text).toMatch(message);
    }
    const noTurn = await Effect.runPromise(tool.handler(args, makeContext({ callerTurnId: null })));
    expect(noTurn.isError).toBe(true);
    expect(appended).toEqual([]);
  });
});
