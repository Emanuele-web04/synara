// The warm slot holds at most one prewarmed Claude runtime for a draft that has
// typed input. These tests pin who may adopt it and every way it is torn down.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { ThreadId } from "@synara/contracts";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach } from "vitest";

import {
  AgentGatewayCredentials,
  type AgentGatewayCredentialsShape,
} from "../../agentGateway/Services/AgentGatewayCredentials.ts";
import { ServerConfig } from "../../config.ts";
import { ClaudeAdapter, type ClaudeAdapterShape } from "../Services/ClaudeAdapter.ts";
import { makeClaudeAdapterLive } from "./ClaudeAdapter.ts";

const DRAFT = ThreadId.makeUnsafe("thread-warm-draft");
const OTHER_DRAFT = ThreadId.makeUnsafe("thread-warm-other-draft");

type StartInput = Parameters<ClaudeAdapterShape["startSession"]>[0];
const startInput = (threadId: ThreadId, overrides: Partial<StartInput> = {}): StartInput => ({
  threadId,
  provider: "claudeAgent",
  runtimeMode: "full-access",
  ...overrides,
});

class FakeQuery implements AsyncIterable<SDKMessage> {
  closeCalls = 0;
  reconnectCalls: string[] = [];
  reconnectFails = false;
  private settle: ((result: IteratorResult<SDKMessage>) => void) | undefined;
  private done = false;

  readonly interrupt = async () => undefined;
  readonly stopTask = async () => undefined;
  readonly backgroundTasks = async () => true;
  readonly setModel = async () => undefined;
  readonly setPermissionMode = async () => undefined;
  readonly setMaxThinkingTokens = async () => undefined;
  readonly applyFlagSettings = async () => undefined;
  readonly getContextUsage = async (): Promise<never> => {
    throw new Error("Context usage unavailable in this test.");
  };
  readonly supportedCommands = async () => [];
  readonly supportedModels = async () => [];
  readonly supportedAgents = async () => [];
  readonly reconnectMcpServer = async (serverName: string) => {
    this.reconnectCalls.push(serverName);
    if (this.reconnectFails) throw new Error("gateway unreachable");
  };
  readonly close = () => {
    this.closeCalls += 1;
    this.done = true;
    this.settle?.({ done: true, value: undefined });
  };

  [Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    return {
      next: () =>
        this.done
          ? Promise.resolve({ done: true, value: undefined })
          : new Promise((resolve) => {
              this.settle = resolve;
            }),
      return: async () => ({ done: true, value: undefined }),
    };
  }
}

let baseDir: string;
beforeEach(() => {
  baseDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "synara-claude-warm-launch-")));
});
afterEach(() => {
  rmSync(baseDir, { recursive: true, force: true });
});

function makeHarness(
  options: { readonly gateway?: boolean; readonly reconnectFails?: boolean } = {},
) {
  const queries: FakeQuery[] = [];
  const revokedTokens: string[] = [];
  let layer = makeClaudeAdapterLive({
    createQuery: () => {
      const query = new FakeQuery();
      // Only the prewarmed runtime is ever asked to reconnect.
      query.reconnectFails = options.reconnectFails === true;
      queries.push(query);
      return query;
    },
  }).pipe(
    Layer.provideMerge(ServerConfig.layerTest(baseDir, baseDir)),
    Layer.provideMerge(NodeServices.layer),
  );
  if (options.gateway) {
    let sequence = 0;
    const credentials = {
      mcpEndpointUrl: "http://127.0.0.1:48123/mcp",
      setListeningPort: () => undefined,
      issueSessionToken: () => `gateway-token-${++sequence}`,
      verifySessionToken: () => null,
      verifySession: () => null,
      issueStdioBootstrapToken: () => "gateway-bootstrap",
      exchangeStdioBootstrapToken: () => null,
      bindWriteAuthority: () => null,
      verifyWriteAuthority: () => false,
      registerInFlightRequest: () => () => undefined,
      cancelInFlightRequests: () => ({ count: 0, settled: Promise.resolve() }),
      cancelSessionTurnRequests: () => Promise.resolve(),
      retireSessionTurn: () => Promise.resolve(),
      revokeSessionToken: (token: string) => {
        revokedTokens.push(token);
      },
      connectionForThread: () => ({
        url: "http://127.0.0.1:48123/mcp",
        bearerToken: `gateway-token-${++sequence}`,
      }),
      stdioProxy: { command: "node", args: ["/state/proxy.mjs"] },
    } as unknown as AgentGatewayCredentialsShape;
    layer = layer.pipe(Layer.provideMerge(Layer.succeed(AgentGatewayCredentials, credentials)));
  }
  return { layer, queries, revokedTokens };
}

const prewarm = (adapter: ClaudeAdapterShape, input: StartInput) => {
  if (!adapter.prewarmSession) return assert.fail("Claude must support draft prewarm.");
  return adapter.prewarmSession(input);
};

describe("ClaudeAdapterLive draft warm slot", () => {
  it.effect("hands the prewarmed runtime to the draft's identical first start", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      assert.isTrue(yield* prewarm(adapter, startInput(DRAFT)));
      assert.isFalse(yield* adapter.hasSession(DRAFT));

      yield* adapter.startSession({ ...startInput(DRAFT), lifecycleGeneration: "generation-1" });

      assert.equal(harness.queries.length, 1);
      assert.equal(harness.queries[0]?.closeCalls, 0);
      assert.isTrue(yield* adapter.hasSession(DRAFT));
      // The slot is empty again, so the idle deadline has nothing left to reap.
      yield* TestClock.adjust("1 minute");
      assert.equal(harness.queries[0]?.closeCalls, 0);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("discards the prewarmed runtime when the first start differs", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* prewarm(adapter, startInput(DRAFT));

      yield* adapter.startSession(startInput(DRAFT, { runtimeMode: "approval-required" }));

      assert.equal(harness.queries.length, 2);
      assert.equal(harness.queries[0]?.closeCalls, 1);
      assert.equal(harness.queries[1]?.closeCalls, 0);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("reaps an unused runtime after the idle deadline", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* prewarm(adapter, startInput(DRAFT));

      yield* TestClock.adjust("24 seconds");
      assert.equal(harness.queries[0]?.closeCalls, 0);
      yield* TestClock.adjust("2 seconds");
      assert.equal(harness.queries[0]?.closeCalls, 1);

      // A later first turn starts cold, exactly as it did before prewarm existed.
      yield* adapter.startSession(startInput(DRAFT));
      assert.equal(harness.queries.length, 2);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("extends the deadline when the same draft asks again, without a second launch", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* prewarm(adapter, startInput(DRAFT));
      yield* TestClock.adjust("20 seconds");

      assert.isFalse(yield* prewarm(adapter, startInput(DRAFT)));
      yield* TestClock.adjust("20 seconds");
      assert.equal(harness.queries.length, 1);
      assert.equal(harness.queries[0]?.closeCalls, 0);

      yield* TestClock.adjust("6 seconds");
      assert.equal(harness.queries[0]?.closeCalls, 1);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("keeps a single slot: a second draft evicts the first", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* prewarm(adapter, startInput(DRAFT));
      yield* prewarm(adapter, startInput(OTHER_DRAFT));

      assert.equal(harness.queries.length, 2);
      assert.equal(harness.queries[0]?.closeCalls, 1);
      assert.equal(harness.queries[1]?.closeCalls, 0);

      // The evicted draft starts cold and leaves the other draft's runtime alone.
      yield* adapter.startSession(startInput(DRAFT));
      assert.equal(harness.queries.length, 3);
      assert.equal(harness.queries[1]?.closeCalls, 0);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("releases only the named draft's runtime", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* prewarm(adapter, startInput(DRAFT));

      yield* adapter.releasePrewarmedSession?.(OTHER_DRAFT) ?? Effect.void;
      assert.equal(harness.queries[0]?.closeCalls, 0);
      yield* adapter.releasePrewarmedSession?.(DRAFT) ?? Effect.void;
      assert.equal(harness.queries[0]?.closeCalls, 1);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("tears the runtime down on stopAll and when the adapter shuts down", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* prewarm(adapter, startInput(DRAFT));
        yield* adapter.stopAll();
        assert.equal(harness.queries[0]?.closeCalls, 1);

        yield* prewarm(adapter, startInput(DRAFT));
        assert.equal(harness.queries[1]?.closeCalls, 0);
      }).pipe(Effect.provide(harness.layer));
      // The layer's scope has closed.
      assert.equal(harness.queries[1]?.closeCalls, 1);
    });
  });

  it.effect("never prewarms a resumed thread, an auto-mode start or a live session", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      assert.isFalse(yield* prewarm(adapter, startInput(DRAFT, { resumeCursor: { resume: "x" } })));
      assert.isFalse(yield* prewarm(adapter, startInput(DRAFT, { runtimeMode: "auto" })));
      assert.equal(harness.queries.length, 0);

      yield* adapter.startSession(startInput(DRAFT));
      assert.isFalse(yield* prewarm(adapter, startInput(DRAFT)));
      assert.equal(harness.queries.length, 1);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("reconnects the Synara gateway before a prewarmed runtime takes a turn", () => {
    const harness = makeHarness({ gateway: true });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* prewarm(adapter, startInput(DRAFT));
      assert.deepEqual(harness.queries[0]?.reconnectCalls, []);

      yield* adapter.startSession(startInput(DRAFT));

      assert.equal(harness.queries.length, 1);
      assert.deepEqual(harness.queries[0]?.reconnectCalls, ["synara"]);
      assert.deepEqual(harness.revokedTokens, []);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("starts cold when the prewarmed runtime cannot reach the gateway", () => {
    const harness = makeHarness({ gateway: true, reconnectFails: true });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* prewarm(adapter, startInput(DRAFT));

      yield* adapter.startSession(startInput(DRAFT));

      assert.equal(harness.queries.length, 2);
      assert.equal(harness.queries[0]?.closeCalls, 1);
      assert.equal(harness.queries[1]?.closeCalls, 0);
      assert.deepEqual(harness.queries[1]?.reconnectCalls, []);
      // The discarded runtime's gateway credential is revoked with it.
      assert.equal(harness.revokedTokens.length, 1);
      assert.isTrue(yield* adapter.hasSession(DRAFT));
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("revokes the gateway credential of a reaped runtime", () => {
    const harness = makeHarness({ gateway: true });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* prewarm(adapter, startInput(DRAFT));
      assert.deepEqual(harness.revokedTokens, []);

      yield* TestClock.adjust("26 seconds");

      assert.equal(harness.queries[0]?.closeCalls, 1);
      assert.equal(harness.revokedTokens.length, 1);
    }).pipe(Effect.provide(harness.layer));
  });
});
