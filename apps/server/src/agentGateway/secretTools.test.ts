import { ThreadId } from "@synara/contracts";
import { outboundHttp } from "@synara/shared/outboundHttp";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SecretRequestGate } from "../secrets/SecretRequestGate.ts";
import type { McpToolCallResult } from "./protocol.ts";
import { type AgentGatewaySecretToolsInput, makeAgentGatewaySecretTools } from "./secretTools.ts";
import type { ToolContext } from "./toolRuntime.ts";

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
const token = "github_pat_fixtureSecret";
afterEach(() => vi.restoreAllMocks());

function setup() {
  const gate = new SecretRequestGate();
  const appended: Appended[] = [];
  const [tool] = makeAgentGatewaySecretTools({
    gate,
    appendActivity: (input) => Effect.sync(() => void appended.push(input)),
  });
  const requested = async () => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const card = appended.find((entry) => entry.kind === "secret.requested");
      if (card) return card;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("no card was published");
  };
  return { gate, appended, tool: tool!, requested };
}

describe("synara_request_secret", () => {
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
    const card = await requested();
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
    const card = await requested();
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
