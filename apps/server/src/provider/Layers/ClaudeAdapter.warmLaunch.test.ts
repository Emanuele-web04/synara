// The warm slot holds at most one prewarmed Claude runtime for a draft that has
// typed input. These tests pin who may adopt it and every way it is torn down.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import type { Options as ClaudeQueryOptions, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { ProviderInstanceId, ThreadId } from "@synara/contracts";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, vi } from "vitest";

import {
  AgentGatewayCredentials,
  type AgentGatewayCredentialsShape,
} from "../../agentGateway/Services/AgentGatewayCredentials.ts";
import { ServerConfig } from "../../config.ts";
import * as claudeUsage from "../../providerUsage/providers/claude.ts";
import { shouldCheckClaudeChatIdentity } from "../claudeChatIdentity.ts";
import { withoutProviderAccountIdentity } from "../providerStatusCache.ts";
import { ClaudeAdapter, type ClaudeAdapterShape } from "../Services/ClaudeAdapter.ts";
import { ProviderHealth } from "../Services/ProviderHealth.ts";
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
  reconnectGate: Promise<void> | undefined;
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
    await this.reconnectGate;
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
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(baseDir, { recursive: true, force: true });
});

// The first runtime a harness spawns is the prewarmed one.
const WARM_PID = 4101;

function makeHarness(
  options: {
    readonly gateway?: boolean;
    readonly reconnectFails?: boolean;
    /** Give every runtime a process whose exit proof the test settles by hand. */
    readonly processes?: boolean;
    /** Hold every runtime's creation until the test calls `releaseQueries`. */
    readonly holdQueries?: boolean;
    readonly authType?: string;
    readonly fromDiskCache?: () => boolean;
  } = {},
) {
  const queries: FakeQuery[] = [];
  const launches: ClaudeQueryOptions[] = [];
  const revokedTokens: string[] = [];
  // One entry per exit proof requested for the prewarmed runtime's process.
  const warmExitProofs: Array<{ readonly succeed: () => void; readonly fail: () => void }> = [];
  let releaseQueries: () => void = () => undefined;
  const queriesReleased = new Promise<void>((resolve) => {
    releaseQueries = resolve;
  });
  let nextPid = WARM_PID;
  const children = new Map<number, { exitCode: number | null }>();
  let layer = makeClaudeAdapterLive({
    createQuery: (input) => {
      launches.push(input.options);
      const query = new FakeQuery();
      // Only the prewarmed runtime is ever asked to reconnect.
      query.reconnectFails = options.reconnectFails === true;
      queries.push(query);
      if (options.processes) input.options.spawnClaudeCodeProcess?.({} as never);
      return options.holdQueries ? queriesReleased.then(() => query) : query;
    },
    ...(options.processes
      ? {
          spawnClaudeCodeProcess: () => {
            const child = {
              pid: nextPid++,
              exitCode: null as number | null,
              signalCode: null,
              once: () => undefined,
              removeListener: () => undefined,
            };
            children.set(child.pid, child);
            return child as never;
          },
          teardownProcessTree: ({ rootPid }) => {
            const proven = { escalated: false, signalErrors: [] };
            const exit = () => {
              const child = children.get(rootPid);
              if (child) child.exitCode = 0;
              return proven;
            };
            // An exited process proves at once, however often the proof is asked for.
            if (rootPid !== WARM_PID || children.get(rootPid)?.exitCode === 0) {
              return Promise.resolve(exit());
            }
            return new Promise((resolve, reject) => {
              warmExitProofs.push({
                succeed: () => resolve(exit()),
                fail: () => reject(new Error("exit unproven")),
              });
            });
          },
        }
      : {}),
  }).pipe(
    Layer.provide(
      Layer.succeed(ProviderHealth, {
        getStatuses: Effect.sync(() => {
          const status = {
            provider: "claudeAgent",
            driver: "claudeAgent",
            instanceId: "claudeAgent",
            status: "ready",
            available: true,
            checkedAt: "2026-01-01T00:00:00.000Z",
            authStatus: "authenticated",
            authType: options.authType ?? "team",
            accountEmail: "test@example.com",
          } as const;
          return [options.fromDiskCache?.() ? withoutProviderAccountIdentity(status) : status];
        }),
        refresh: Effect.die("Unexpected refresh"),
        updateProvider: () => Effect.die("Unexpected update"),
        streamChanges: Stream.empty,
      }),
    ),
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
  // Lets the prewarmed process exit, so nothing is left for the layer's shutdown to wait on.
  const releaseWarmExit = Effect.sync(() => {
    for (const proof of warmExitProofs) proof.succeed();
    const warm = children.get(WARM_PID);
    if (warm) warm.exitCode = 0;
  });
  return {
    layer,
    queries,
    launches,
    revokedTokens,
    warmExitProofs,
    releaseWarmExit,
    releaseQueries,
  };
}

const prewarm = (adapter: ClaudeAdapterShape, input: StartInput) => {
  if (!adapter.prewarmSession) return assert.fail("Claude must support draft prewarm.");
  return adapter.prewarmSession(input);
};

describe("Claude chat identity", () => {
  beforeEach(() => {
    for (const key of [
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_API_KEY",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "CLAUDE_CONFIG_DIR",
      "CLAUDE_SECURESTORAGE_CONFIG_DIR",
      "CLAUDE_CODE_ENTRYPOINT",
      "CLAUDE_AGENT_SDK_CLIENT_APP",
    ])
      vi.stubEnv(key, undefined);
    vi.stubEnv("SYNARA_CLAUDE_CHAT_IDENTITY", undefined);
    vi.spyOn(claudeUsage, "hasNativeClaudeChatProfile").mockResolvedValue(true);
  });

  const chat = () => startInput(DRAFT, { cwd: baseDir, interactiveChat: {} });

  it("defaults on for chats and respects the host kill switch", () => {
    assert.isTrue(shouldCheckClaudeChatIdentity(chat()));
    vi.stubEnv("SYNARA_CLAUDE_CHAT_IDENTITY", "1");
    assert.isTrue(shouldCheckClaudeChatIdentity(chat()));
    for (const flag of ["0", "", "custom"]) {
      vi.stubEnv("SYNARA_CLAUDE_CHAT_IDENTITY", flag);
      assert.isFalse(shouldCheckClaudeChatIdentity(chat()));
    }
    vi.stubEnv("SYNARA_CLAUDE_CHAT_IDENTITY", "1");
    assert.isFalse(shouldCheckClaudeChatIdentity(startInput(DRAFT, { cwd: baseDir })));
    assert.isFalse(shouldCheckClaudeChatIdentity({ ...chat(), runtimeMode: "auto" }));
    assert.isFalse(shouldCheckClaudeChatIdentity({ ...chat(), autoApproveSynaraTools: true }));
    assert.isFalse(shouldCheckClaudeChatIdentity({ ...chat(), additionalDirectories: ["/extra"] }));
    assert.isFalse(
      shouldCheckClaudeChatIdentity({
        ...chat(),
        providerInstanceId: ProviderInstanceId.makeUnsafe("secondary"),
      }),
    );
    for (const claudeAgent of [
      { binaryPath: "/custom" },
      { homePath: "/custom" },
      { permissionMode: "auto" },
      { environment: { ANTHROPIC_API_KEY: "fixture" } },
    ]) {
      assert.isFalse(
        shouldCheckClaudeChatIdentity({ ...chat(), providerOptions: { claudeAgent } }),
      );
    }
    vi.stubEnv("ANTHROPIC_API_KEY", "fixture");
    assert.isFalse(shouldCheckClaudeChatIdentity(chat()));
  });

  it.effect("reads the plan however the CLI spells it", () =>
    Effect.forEach(
      [
        ["max_5", true],
        ["Max20", true],
        ["max plan", true],
        ["pro", true],
        ["enterprise", false],
        ["free", false],
        ["apiKey", false],
      ] as const,
      ([authType, identified]) => {
        const harness = makeHarness({ authType });
        return Effect.gen(function* () {
          const adapter = yield* ClaudeAdapter;
          yield* adapter.startSession(chat());
          assert.equal(
            harness.launches[0]?.env?.CLAUDE_CODE_ENTRYPOINT,
            identified ? "synara" : undefined,
            authType,
          );
        }).pipe(Effect.provide(harness.layer));
      },
      { discard: true },
    ),
  );

  it.effect("keeps the normal query configuration and never exports the host flag", () => {
    const harness = makeHarness({ authType: "max" });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const input = {
        ...chat(),
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-opus-4-6",
          options: { effort: "high" },
        },
      } as const;
      vi.stubEnv("SYNARA_CLAUDE_CHAT_IDENTITY", "0");
      yield* adapter.startSession(input);
      assert.equal(vi.mocked(claudeUsage.hasNativeClaudeChatProfile).mock.calls.length, 0);
      vi.stubEnv("SYNARA_CLAUDE_CHAT_IDENTITY", undefined);
      yield* adapter.startSession({ ...input, threadId: OTHER_DRAFT });
      const [ordinary, experimental] = harness.launches;
      assert.isDefined(ordinary);
      assert.isDefined(experimental);
      assert.isUndefined(ordinary.env?.CLAUDE_CODE_ENTRYPOINT);
      assert.equal(experimental.env?.CLAUDE_CODE_ENTRYPOINT, "synara");
      assert.match(experimental.env?.CLAUDE_AGENT_SDK_CLIENT_APP ?? "", /^synara\//);
      assert.isUndefined(experimental.env?.SYNARA_CLAUDE_CHAT_IDENTITY);
      assert.deepEqual(experimental.systemPrompt, ordinary.systemPrompt);
      assert.equal(experimental.model, ordinary.model);
      assert.equal(experimental.permissionMode, ordinary.permissionMode);
      assert.deepInclude(ordinary.settings, { effortLevel: "high" });
      assert.deepEqual(experimental.settings, {
        ...(typeof ordinary.settings === "object" ? ordinary.settings : {}),
        enableArtifact: false,
        autoDreamEnabled: false,
      });
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    "adopts a matching chat with Artifacts opted in and rechecks the profile at send",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const input = { ...chat(), providerOptions: { claudeAgent: { enableArtifacts: true } } };
        yield* prewarm(adapter, input);
        yield* adapter.startSession(input);
        assert.equal(vi.mocked(claudeUsage.hasNativeClaudeChatProfile).mock.calls.length, 2);
        assert.lengthOf(harness.launches, 1);
        assert.equal(harness.launches[0]?.env?.CLAUDE_CODE_ENTRYPOINT, "synara");
        assert.equal(harness.launches[0]?.env?.CLAUDE_CODE_ARTIFACT, "1");
        assert.notProperty(harness.launches[0]?.settings, "enableArtifact");
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("replaces a cached-status draft when a live account check arrives before send", () => {
    let cached = true;
    const harness = makeHarness({ fromDiskCache: () => cached });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      assert.isTrue(yield* prewarm(adapter, chat()));
      assert.isUndefined(harness.launches[0]?.env?.CLAUDE_CODE_ENTRYPOINT);
      assert.isUndefined(harness.launches[0]?.env?.CLAUDE_AGENT_SDK_CLIENT_APP);
      assert.equal(vi.mocked(claudeUsage.hasNativeClaudeChatProfile).mock.calls.length, 0);

      cached = false;
      yield* adapter.startSession(chat());
      assert.equal(harness.queries[0]?.closeCalls, 1);
      assert.lengthOf(harness.launches, 2);
      assert.equal(harness.launches[1]?.env?.CLAUDE_CODE_ENTRYPOINT, "synara");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("keeps API-key logins on the SDK without reading a profile", () => {
    const harness = makeHarness({ authType: "apiKey" });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession(chat());
      assert.equal(vi.mocked(claudeUsage.hasNativeClaudeChatProfile).mock.calls.length, 0);
      assert.isUndefined(harness.launches[0]?.env?.CLAUDE_CODE_ENTRYPOINT);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("checks both worktree scopes without adding the main checkout to the CLI", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const projectRoot = "/tmp/provider-main";
      yield* adapter.startSession({ ...chat(), interactiveChat: { projectRoot } });
      assert.deepInclude(vi.mocked(claudeUsage.hasNativeClaudeChatProfile).mock.calls[0]?.[0], {
        workingDirectory: baseDir,
        projectRoot,
      });
      assert.equal(harness.launches[0]?.env?.CLAUDE_CODE_ENTRYPOINT, "synara");
      assert.notInclude(harness.launches[0]?.additionalDirectories ?? [], projectRoot);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("falls back to the SDK when the profile check stalls", () => {
    const harness = makeHarness({ authType: "pro" });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const pending = Promise.withResolvers<boolean>();
      vi.mocked(claudeUsage.hasNativeClaudeChatProfile).mockReturnValueOnce(pending.promise);
      const starting = yield* adapter.startSession(chat()).pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(starting);
      pending.resolve(true);
      assert.lengthOf(harness.launches, 1);
      assert.isUndefined(harness.launches[0]?.env?.CLAUDE_CODE_ENTRYPOINT);
    }).pipe(Effect.provide(harness.layer));
  });

  for (const reason of ["automation", "profile change", "read error"] as const) {
    it.effect(`discards the identified warm process on ${reason}`, () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* prewarm(adapter, chat());
        const check = vi.mocked(claudeUsage.hasNativeClaudeChatProfile);
        if (reason === "profile change") check.mockResolvedValue(false);
        if (reason === "read error") check.mockRejectedValue(new Error("read failed"));
        yield* adapter.startSession(
          reason === "automation" ? startInput(DRAFT, { cwd: baseDir }) : chat(),
        );
        assert.equal(harness.queries[0]?.closeCalls, 1);
        assert.lengthOf(harness.launches, 2);
        assert.equal(harness.launches[0]?.env?.CLAUDE_CODE_ENTRYPOINT, "synara");
        assert.isUndefined(harness.launches[1]?.env?.CLAUDE_CODE_ENTRYPOINT);
        assert.isUndefined(harness.launches[1]?.env?.CLAUDE_AGENT_SDK_CLIENT_APP);
      }).pipe(Effect.provide(harness.layer));
    });
  }
});

describe("Claude chat identity route failure", () => {
  beforeEach(() => {
    vi.stubEnv("SYNARA_CLAUDE_CHAT_IDENTITY", undefined);
    vi.spyOn(claudeUsage, "hasNativeClaudeChatProfile").mockResolvedValue(true);
  });

  it.effect("closes the draft's warm process when the first start cannot resolve its route", () => {
    let broken = false;
    const harness = makeHarness({
      fromDiskCache: () => {
        if (broken) throw new Error("status read failed");
        return false;
      },
    });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const input = startInput(DRAFT, { cwd: baseDir, interactiveChat: {} });
      assert.isTrue(yield* prewarm(adapter, input));
      broken = true;
      const exit = yield* Effect.exit(adapter.startSession(input));
      assert.isTrue(exit._tag === "Failure");
      assert.equal(harness.queries[0]?.closeCalls, 1);
      assert.lengthOf(harness.launches, 1);
      assert.isFalse(yield* adapter.hasSession(DRAFT));
    }).pipe(Effect.provide(harness.layer));
  });
});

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

  it.effect("retires an adopted launch when first-turn reconnect is interrupted", () => {
    const harness = makeHarness({ gateway: true, processes: true });
    const reconnect = Promise.withResolvers<void>();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* prewarm(adapter, startInput(DRAFT));
      harness.queries[0]!.reconnectGate = reconnect.promise;
      const starting = yield* adapter.startSession(startInput(DRAFT)).pipe(Effect.forkChild);
      yield* settleMicrotasks;
      assert.deepEqual(harness.queries[0]?.reconnectCalls, ["synara"]);

      const cancelling = yield* Fiber.interrupt(starting).pipe(Effect.forkChild);
      yield* settleMicrotasks;
      assert.equal(harness.queries[0]?.closeCalls, 1);
      assert.equal(harness.revokedTokens.length, 1);
      assert.equal(harness.warmExitProofs.length, 1);
      yield* harness.releaseWarmExit;
      yield* Fiber.join(cancelling);

      assert.isFalse(yield* adapter.hasSession(DRAFT));
      yield* adapter.stopAll();
      assert.equal(harness.queries[0]?.closeCalls, 1);
      assert.equal(harness.queries.length, 1);
    }).pipe(
      Effect.ensuring(harness.releaseWarmExit),
      Effect.ensuring(Effect.sync(reconnect.resolve)),
      Effect.provide(harness.layer),
    );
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

  // A turn that cannot adopt the prewarmed runtime must cost what a cold start
  // costs: it closes that runtime and starts, while the exit proof runs behind it.
  const settleMicrotasks = Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 20)));

  it.effect(
    "starts a differing first turn without waiting for the discarded runtime to exit",
    () => {
      const harness = makeHarness({ processes: true });
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* prewarm(adapter, startInput(DRAFT));

        // Would never resolve if the start waited: the exit proof is still pending.
        yield* adapter.startSession(startInput(DRAFT, { runtimeMode: "approval-required" }));

        assert.equal(harness.queries.length, 2);
        assert.equal(harness.queries[0]?.closeCalls, 1);
        assert.isTrue(yield* adapter.hasSession(DRAFT));
        yield* settleMicrotasks;
        assert.equal(harness.warmExitProofs.length, 1);

        // The unproven process is still owned: stopAll does not finish before it exits.
        let stopped = false;
        const stopping = yield* adapter.stopAll().pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              stopped = true;
            }),
          ),
          Effect.forkChild,
        );
        yield* settleMicrotasks;
        assert.isFalse(stopped);
        yield* harness.releaseWarmExit;
        yield* Fiber.join(stopping);
        assert.isTrue(stopped);
      }).pipe(Effect.ensuring(harness.releaseWarmExit), Effect.provide(harness.layer));
    },
  );

  it.effect("starts cold after a failed gateway reconnect without waiting for the exit", () => {
    const harness = makeHarness({ gateway: true, reconnectFails: true, processes: true });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* prewarm(adapter, startInput(DRAFT));

      yield* adapter.startSession(startInput(DRAFT));

      assert.equal(harness.queries.length, 2);
      assert.equal(harness.queries[0]?.closeCalls, 1);
      assert.equal(harness.revokedTokens.length, 1);
      assert.isTrue(yield* adapter.hasSession(DRAFT));
      yield* settleMicrotasks;
      assert.equal(harness.warmExitProofs.length, 1);
    }).pipe(Effect.ensuring(harness.releaseWarmExit), Effect.provide(harness.layer));
  });

  it.effect("replaces a prewarmed runtime without waiting for the old one to exit", () => {
    const harness = makeHarness({ processes: true });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* prewarm(adapter, startInput(DRAFT));

      // A model or mode switch in the draft: the new launch is ready before the old exit is proven.
      assert.isTrue(
        yield* prewarm(adapter, startInput(DRAFT, { runtimeMode: "approval-required" })),
      );
      yield* adapter.startSession(startInput(DRAFT, { runtimeMode: "approval-required" }));

      assert.equal(harness.queries.length, 2);
      assert.equal(harness.queries[0]?.closeCalls, 1);
      assert.equal(harness.queries[1]?.closeCalls, 0);
      yield* settleMicrotasks;
      assert.equal(harness.warmExitProofs.length, 1);
    }).pipe(Effect.ensuring(harness.releaseWarmExit), Effect.provide(harness.layer));
  });

  it.effect("proves a failed background exit again before the thread's next start", () => {
    const harness = makeHarness({ processes: true });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* prewarm(adapter, startInput(DRAFT));
      yield* adapter.startSession(startInput(DRAFT, { runtimeMode: "approval-required" }));
      yield* settleMicrotasks;
      harness.warmExitProofs[0]?.fail();
      yield* settleMicrotasks;

      // The next start for the thread owes that proof first, and waits for it.
      let restarted = false;
      const restarting = yield* adapter.startSession(startInput(DRAFT)).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            restarted = true;
          }),
        ),
        Effect.forkChild,
      );
      yield* settleMicrotasks;
      assert.equal(harness.warmExitProofs.length, 2);
      assert.isFalse(restarted);
      yield* harness.releaseWarmExit;
      yield* Fiber.join(restarting);

      // Proven now, so nothing is owed any more.
      yield* adapter.stopAll();
      assert.equal(harness.warmExitProofs.length, 2);
    }).pipe(Effect.ensuring(harness.releaseWarmExit), Effect.provide(harness.layer));
  });

  it.effect("keeps a runtime owned when its prewarm request is cancelled mid-launch", () => {
    const harness = makeHarness({ holdQueries: true });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const prewarming = yield* prewarm(adapter, startInput(DRAFT)).pipe(Effect.forkChild);
      yield* settleMicrotasks;
      assert.equal(harness.queries.length, 1);

      // The socket drops while the CLI is still starting.
      const cancelling = yield* Fiber.interrupt(prewarming).pipe(Effect.forkChild);
      yield* settleMicrotasks;
      harness.releaseQueries();
      yield* Fiber.join(cancelling);

      // The runtime exists, so something has to own it: the slot does, and stopAll closes it.
      assert.equal(harness.queries[0]?.closeCalls, 0);
      yield* adapter.stopAll();
      assert.equal(harness.queries[0]?.closeCalls, 1);
    }).pipe(Effect.ensuring(Effect.sync(harness.releaseQueries)), Effect.provide(harness.layer));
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
