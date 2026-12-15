// FILE: PiAdapter.test.ts
// Purpose: Verifies Pi adapter model discovery respects auth and SDK-supported thinking levels.
// Layer: Provider adapter tests
// Depends on: PiAdapter discovery helpers and Pi model metadata shapes.

import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import { SYNARA_COMPUTER_TOOL_NAMES } from "../../agentGateway/computerToolPermission.ts";
import {
  applyPiRuntimeApiKeysFromEnvironment,
  createPiModelRuntime,
  ensurePiAnthropicCatalogModels,
  getPiDiscoverableModels,
  findModelInRegistry,
  getPiSupportedThinkingOptions,
  buildPiAgentGatewayCustomTools,
  piInstalledGatewayToolNames,
  makePiBashProcessSupervisor,
  makePiExtensionModeCoordinator,
  makePiRuntimeEventBase,
  makePiUserInputOptions,
  toPiProviderModelDescriptor,
  resolvePiStartInstanceId,
  resolvePiExtensionMode,
} from "./PiAdapter";
import { importTestPiPackage } from "../testing/piSdkFixture.ts";
import { makePiStoragePaths } from "../piStoragePaths.ts";

const createTestPiModelRuntime = (
  agentDir: string,
  sdk: Parameters<typeof createPiModelRuntime>[1],
  signal?: AbortSignal,
  environment?: Readonly<Record<string, string>>,
  instanceId?: string,
) =>
  createPiModelRuntime(agentDir, sdk, importTestPiPackage, signal, environment, instanceId, {
    stateDir: path.join(agentDir, "state"),
    homeDir: agentDir,
  });

describe("makePiStoragePaths", () => {
  it("resolves modelSelection-only account identity before Pi storage setup", () => {
    expect(
      resolvePiStartInstanceId({
        modelSelection: {
          provider: "pi",
          instanceId: "pi_work",
          model: "pi/model",
        },
      } as never),
    ).toBe("pi_work");
  });

  it("keeps legacy defaults byte-for-byte without an account boundary", () => {
    expect(
      makePiStoragePaths({
        stateDir: "/state",
        homeDir: "/home/user",
        sdkAgentDir: "/sdk/default-agent",
      }),
    ).toEqual({ agentDir: "/sdk/default-agent" });
  });

  it("uses selected Pi roots and never falls back to the global session directory", () => {
    expect(
      makePiStoragePaths({
        agentDir: "~/configured-agent",
        environment: {
          HOME: "/accounts/b",
          PI_CODING_AGENT_DIR: "/ignored/env-agent",
          PI_CODING_AGENT_SESSION_DIR: "/accounts/b/selected-sessions",
        },
        instanceId: "pi_work",
        stateDir: "/state",
        homeDir: "/home/user",
        sdkAgentDir: "/sdk/default-agent",
      }),
    ).toEqual({
      agentDir: "/accounts/b/configured-agent",
      sessionDir: "/accounts/b/selected-sessions",
    });
  });

  it("derives persistent synthetic agent and session roots for nondefault instances", () => {
    const paths = makePiStoragePaths({
      instanceId: "pi_work",
      stateDir: "/state",
      homeDir: "/home/user",
      sdkAgentDir: "/sdk/default-agent",
    });
    expect(paths.agentDir).toContain("/state/provider-homes/pi/");
    expect(paths.agentDir.endsWith("/.pi/agent")).toBe(true);
    expect(paths.sessionDir).toBe(`${paths.agentDir}/sessions`);
  });

  it("expands configured tilde paths against the synthetic account home", () => {
    const paths = makePiStoragePaths({
      agentDir: "~/.custom-pi",
      instanceId: "pi_work",
      stateDir: "/state",
      homeDir: "/real/server-home",
      sdkAgentDir: "/sdk/default-agent",
    });
    expect(paths.agentDir).toContain("/state/provider-homes/pi/");
    expect(paths.agentDir).toContain("/.custom-pi");
    expect(paths.agentDir).not.toContain("/real/server-home");
  });

  it("falls back to synthetic storage for relative configured agent dirs", () => {
    const paths = makePiStoragePaths({
      agentDir: "relative-agent",
      instanceId: "pi_work",
      stateDir: "/state",
      homeDir: "/real/server-home",
      sdkAgentDir: "/sdk/default-agent",
    });
    expect(paths.agentDir).toContain("/state/provider-homes/pi/");
    expect(paths.agentDir).toContain("/.pi/agent");
  });
});

describe("resolvePiExtensionMode", () => {
  it("preserves default-only extension behavior", () => {
    expect(
      resolvePiExtensionMode({
        isolatedAccount: false,
        hasExtensionEnabledDefault: false,
        hasIsolatedMode: false,
      }),
    ).toEqual({ noExtensions: false });
  });

  it("forces noExtensions for isolated accounts and coexisting default discovery", () => {
    expect(
      resolvePiExtensionMode({
        isolatedAccount: true,
        hasExtensionEnabledDefault: false,
        hasIsolatedMode: false,
      }),
    ).toEqual({ noExtensions: true });
    expect(
      resolvePiExtensionMode({
        isolatedAccount: false,
        hasExtensionEnabledDefault: false,
        hasIsolatedMode: true,
      }),
    ).toEqual({ noExtensions: true });
  });

  it("rejects isolated startup while an extension-enabled default is active", () => {
    expect(() =>
      resolvePiExtensionMode({
        isolatedAccount: true,
        hasExtensionEnabledDefault: true,
        hasIsolatedMode: false,
      }),
    ).toThrow(/Stop extension-enabled default Pi sessions/);
  });
});

describe("Pi extension mode in-flight reservations", () => {
  const coordinator = () =>
    makePiExtensionModeCoordinator(() => ({
      hasExtensionEnabledDefault: false,
      hasIsolatedMode: false,
    }));

  it("rejects concurrent isolated work after extension-enabled discovery reserves first", async () => {
    const modes = coordinator();
    let releaseDiscovery!: () => void;
    const discoveryGate = new Promise<void>((resolve) => {
      releaseDiscovery = resolve;
    });
    const defaultDiscovery = (async () => {
      const reservation = modes.reserve(false);
      try {
        await discoveryGate;
      } finally {
        reservation.release();
      }
    })();
    await Promise.resolve();
    const [isolatedStart] = await Promise.allSettled([
      Promise.resolve().then(() => modes.reserve(true)),
    ]);
    expect(isolatedStart?.status).toBe("rejected");
    releaseDiscovery();
    await defaultDiscovery;
    expect(modes.reserve(true).noExtensions).toBe(true);
  });

  it("forces concurrent default work into noExtensions after isolated start reserves first", async () => {
    const modes = coordinator();
    let releaseStart!: () => void;
    const startGate = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    const isolatedStart = (async () => {
      const reservation = modes.reserve(true);
      try {
        await startGate;
      } finally {
        reservation.release();
      }
    })();
    await Promise.resolve();
    const defaultDiscovery = await Promise.resolve().then(() => modes.reserve(false));
    expect(defaultDiscovery.noExtensions).toBe(true);
    defaultDiscovery.release();
    releaseStart();
    await isolatedStart;
    expect(modes.reserve(false).noExtensions).toBe(false);
  });

  it("allows same-thread default to isolated replacement without exposing the transition", () => {
    const modes = makePiExtensionModeCoordinator(() => ({
      hasExtensionEnabledDefault: true,
      hasIsolatedMode: false,
    }));
    expect(() => modes.reserve(true)).toThrow(/Stop extension-enabled default Pi sessions/);
    const replacement = modes.reserve(true, {
      hasExtensionEnabledDefault: false,
      hasIsolatedMode: false,
    });
    expect(replacement.noExtensions).toBe(true);
    expect(() => modes.reserve(false)).toThrow(/account-mode transition/);
    replacement.release();
  });

  it("allows same-thread isolated to default replacement in noExtensions mode", () => {
    const modes = makePiExtensionModeCoordinator(() => ({
      hasExtensionEnabledDefault: false,
      hasIsolatedMode: true,
    }));
    const replacement = modes.reserve(false, {
      hasExtensionEnabledDefault: false,
      hasIsolatedMode: false,
    });
    expect(replacement.noExtensions).toBe(false);
    replacement.release();
  });
});

describe("Pi native Synara gateway tools", () => {
  it("uses canonical MCP schemas and keeps same-cwd thread tokens distinct", async () => {
    const requests: Array<{ readonly token: string | null; readonly body: any }> = [];
    const fetch = async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      requests.push({
        token: new Headers(init?.headers).get("Authorization"),
        body,
      });
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        result:
          body.method === "tools/list"
            ? {
                tools: [
                  {
                    name: "synara_list_threads",
                    description: "List Synara threads.",
                    inputSchema: {
                      type: "object",
                      properties: { limit: { type: "number" } },
                    },
                  },
                ],
              }
            : {
                content: [{ type: "text", text: body.params.arguments.owner }],
              },
      });
    };
    const defineTool = (tool: any) => tool;
    const firstConnection = {
      url: "http://127.0.0.1:3773/mcp",
      bearerToken: "token-a",
    };
    const first = await buildPiAgentGatewayCustomTools({
      connection: firstConnection,
      defineTool,
      fetch,
    });
    const second = await buildPiAgentGatewayCustomTools({
      connection: { url: "http://127.0.0.1:3773/mcp", bearerToken: "token-b" },
      defineTool,
      fetch,
    });

    expect(first[0]?.parameters).toEqual({
      type: "object",
      properties: { limit: { type: "number" } },
    });
    await expect(
      first[0]?.execute("call-a", { owner: "thread-a" }, undefined, undefined, {} as never),
    ).resolves.toMatchObject({ content: [{ type: "text", text: "thread-a" }] });
    await expect(
      second[0]?.execute("call-b", { owner: "thread-b" }, undefined, undefined, {} as never),
    ).resolves.toMatchObject({ content: [{ type: "text", text: "thread-b" }] });
    expect(requests.map((request) => request.token)).toEqual([
      "Bearer token-a",
      "Bearer token-b",
      "Bearer token-a",
      "Bearer token-b",
    ]);
    expect(requests[2]?.body.params.arguments).toEqual({ owner: "thread-a" });
    expect(requests[3]?.body.params.arguments).toEqual({ owner: "thread-b" });
    Object.assign(firstConnection, { bearerToken: "token-c" });
    await first[0]?.execute("call-c", {}, undefined, undefined, {} as never);
    expect(requests[4]?.token).toBe("Bearer token-c");
  });

  it("forwards Pi tool cancellation to the in-flight MCP request", async () => {
    let callSignal: AbortSignal | null = null;
    const fetch = async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.method === "tools/list") {
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            tools: [
              {
                name: "synara_create_threads",
                description: "Create Synara threads.",
                inputSchema: { type: "object", properties: {} },
              },
            ],
          },
        });
      }

      callSignal = init?.signal ?? null;
      return await new Promise<Response>((_resolve, reject) => {
        const rejectAborted = () =>
          reject(
            callSignal?.reason ?? new DOMException("The operation was aborted.", "AbortError"),
          );
        if (callSignal?.aborted) {
          rejectAborted();
          return;
        }
        callSignal?.addEventListener("abort", rejectAborted, { once: true });
      });
    };
    const tools = await buildPiAgentGatewayCustomTools({
      connection: { url: "http://127.0.0.1:3773/mcp", bearerToken: "token-a" },
      defineTool: (tool) => tool,
      fetch,
    });
    const controller = new AbortController();
    const execution = tools[0]?.execute("call-a", {}, controller.signal, undefined, {} as never);

    controller.abort();

    await expect(execution).rejects.toMatchObject({ name: "AbortError" });
    expect(callSignal).toBe(controller.signal);
    expect(controller.signal.aborted).toBe(true);
  });

  it("only adds specialist routes when the catalog advertises a canonical Computer tool", () => {
    expect(piInstalledGatewayToolNames(["synara_list_threads"])).toEqual(
      new Set(["synara_list_threads"]),
    );
    for (const unrelated of ["computer_future_tool", "mcp__other__computer_click"]) {
      expect(piInstalledGatewayToolNames([unrelated])).toEqual(new Set([unrelated]));
    }
    expect(piInstalledGatewayToolNames(["synara_list_threads", "computer_run"])).toEqual(
      new Set(["synara_list_threads", ...SYNARA_COMPUTER_TOOL_NAMES]),
    );
  });

  it.each([
    ["help-only", ["computer_help"]],
    ["list-only", ["computer_list_windows"]],
    ["read-only", ["computer_list_windows", "computer_get_state", "computer_screenshot"]],
    ["actions-only", ["computer_click", "computer_press_key", "computer_run"]],
  ] as const)(
    "rejects an enabled %s catalog before creating compatibility forwarders",
    async (_, names) => {
      let defined = 0;
      await expect(
        buildPiAgentGatewayCustomTools({
          connection: { url: "http://127.0.0.1:3773/mcp", bearerToken: "token-a" },
          enableComputerControl: true,
          defineTool: (tool) => {
            defined += 1;
            return tool;
          },
          fetch: async (_input, init) =>
            Response.json({
              jsonrpc: "2.0",
              id: JSON.parse(String(init?.body)).id,
              result: {
                tools: names.map((name) => ({
                  name,
                  description: name,
                  inputSchema: { type: "object", properties: {} },
                })),
              },
            }),
        }),
      ).rejects.toThrow("missing required Computer tools");
      expect(defined).toBe(0);
    },
  );

  it("retains enabled specialist routes, no idle schemas, and gateway denials after revocation", async () => {
    const computerTool = {
      name: "computer_click",
      description: "Click.",
      inputSchema: { type: "object", properties: { x: { type: "number" } } },
    };
    const ordinaryTool = {
      name: "synara_list_threads",
      description: "List Synara threads.",
      inputSchema: { type: "object", properties: {} },
    };
    let enabled = true;
    const calls: Array<{ name: string; args: unknown; token: string | null; signal: unknown }> = [];
    const fetch = async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.method === "tools/call") {
        calls.push({
          name: body.params.name,
          args: body.params.arguments,
          token: new Headers(init?.headers).get("Authorization"),
          signal: init?.signal,
        });
      }
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        result:
          body.method === "tools/list"
            ? { tools: enabled ? [ordinaryTool, computerTool] : [ordinaryTool] }
            : enabled
              ? { content: [{ type: "text", text: "ok" }] }
              : { isError: true, content: [{ type: "text", text: "capability_denied" }] },
      });
    };
    const connection = { url: "http://127.0.0.1:3773/mcp", bearerToken: "t" };
    const projection = () =>
      buildPiAgentGatewayCustomTools({
        connection,
        defineTool: (tool) => tool,
        fetch,
      });
    const on = await projection();
    expect(new Set(on.map((tool) => tool.name))).toEqual(
      new Set([ordinaryTool.name, ...SYNARA_COMPUTER_TOOL_NAMES]),
    );
    expect(on[1]?.parameters).toEqual(computerTool.inputSchema);
    const controller = new AbortController();
    for (const name of [
      "computer_read_clipboard",
      "computer_zoom",
      "computer_get_accessibility_tree",
      "computer_get_cursor_position",
    ]) {
      const specialist = on.find((tool) => tool.name === name)!;
      expect(specialist.description).toContain(`computer_help({tool:"${name}"})`);
      const args = name === "computer_zoom" ? { x: 5, y: 6, width: 40, height: 30 } : {};
      await expect(
        specialist.execute(name, args, controller.signal, undefined, {} as never),
      ).resolves.toMatchObject({ content: [{ type: "text", text: "ok" }] });
      expect(calls.at(-1)).toEqual({
        name,
        args,
        token: "Bearer t",
        signal: controller.signal,
      });
    }

    enabled = false;
    connection.bearerToken = "revoked";
    const off = await projection();
    expect(off.map((tool) => tool.name)).toEqual([ordinaryTool.name]);
    // A tool closure already issued to an earlier turn still reaches the
    // authoritative gateway refusal; no idle model-facing stub is needed.
    await expect(
      on[1]!.execute("stale", { x: 1 }, undefined, undefined, {} as never),
    ).rejects.toThrow("capability_denied");
    await expect(
      on
        .find((tool) => tool.name === "computer_read_clipboard")!
        .execute("stale-specialist", {}, undefined, undefined, {} as never),
    ).rejects.toThrow("capability_denied");
    expect(calls.at(-1)?.token).toBe("Bearer revoked");
  });
});

describe("Pi Bash process supervision", () => {
  it.each(["printf '%s\\n' 'first line'\nprintf '%s\\n' 'second line'", ""])(
    "passes the Pi env transport command through the isolated shell environment (%j)",
    async (command) => {
      const cwd = mkdtempSync(path.join(tmpdir(), "synara-pi-bash-"));
      const shell = "bash.exe";
      const args = ["-c", 'eval -- "$PI_BASH_COMMAND"'];
      try {
        const supervisor = makePiBashProcessSupervisor({
          getShellConfig: () => ({ shell, args, commandTransport: "env" }),
          environment: { HOME: cwd, PI_BASH_COMMAND: "stale configured command" },
          spawnProcess: (executable, argv, options) => {
            expect(executable).toBe(shell);
            expect(argv).toEqual(args);
            expect(options.stdio).toEqual(["ignore", "pipe", "pipe"]);
            expect(options.env).toMatchObject({ HOME: cwd, PI_BASH_COMMAND: command });
            expect(options.env).not.toHaveProperty("OPENAI_API_KEY");
            expect(options.env).not.toHaveProperty("SYNARA_AUTH_TOKEN");
            const child = new EventEmitter();
            queueMicrotask(() => child.emit("exit", 0, null));
            return child as ChildProcess;
          },
        });

        await expect(
          supervisor.operations.exec(command, cwd, {
            env: { OPENAI_API_KEY: "ambient-key", SYNARA_AUTH_TOKEN: "ambient-token" },
            onData: () => undefined,
          }),
        ).resolves.toEqual({ exitCode: 0 });
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );

  it("keeps an aborted command pending until process-tree exit is proven", async () => {
    const child = Object.assign(new EventEmitter(), {
      pid: 64_201,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    }) as unknown as ChildProcess;
    let proveExit!: () => void;
    const exitProof = new Promise<void>((resolve) => {
      proveExit = resolve;
    });
    let observeTeardown!: () => void;
    const teardownStarted = new Promise<void>((resolve) => {
      observeTeardown = resolve;
    });
    const supervisor = makePiBashProcessSupervisor({
      getShellConfig: () => ({ shell: "/bin/sh", args: ["-c"] }),
      spawnProcess: () => child,
      teardownProcessTree: async (input) => {
        observeTeardown();
        await exitProof;
        (child as ChildProcess & { exitCode: number | null }).exitCode = 0;
        child.emit("exit", 0, null);
        await input.rootExited;
        return { escalated: false, signalErrors: [] };
      },
    });
    const abortController = new AbortController();
    const command = supervisor.operations.exec("sleep 10", "/tmp", {
      signal: abortController.signal,
      onData: () => undefined,
    });
    let settled = false;
    void command.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );

    abortController.abort();
    await teardownStarted;
    await Promise.resolve();
    expect(settled).toBe(false);

    proveExit();
    await expect(command).rejects.toThrow("aborted");
    expect(settled).toBe(true);
  });
});

function makePiModel(input: {
  reasoning: boolean;
  thinkingLevelMap?: Model<Api>["thinkingLevelMap"];
}): Pick<Model<Api>, "reasoning" | "thinkingLevelMap"> {
  return {
    reasoning: input.reasoning,
    ...(input.thinkingLevelMap !== undefined ? { thinkingLevelMap: input.thinkingLevelMap } : {}),
  };
}

describe("getPiDiscoverableModels", () => {
  it("normalizes the malformed Pi extension model metadata before returning it through RPC", () => {
    const descriptor = toPiProviderModelDescriptor(
      {
        provider: "openrouter",
        id: "google/gemma-4-26b-a4b-it",
        name: "Google: Gemma 4 26B A4B ",
        reasoning: false,
      } as Model<Api>,
      () => " OpenRouter ",
    );

    expect(descriptor).toMatchObject({
      slug: "openrouter/google/gemma-4-26b-a4b-it",
      name: "Google: Gemma 4 26B A4B",
      upstreamProviderId: "openrouter",
      upstreamProviderName: "OpenRouter",
    });
  });

  it("omits models whose normalized identity would no longer resolve in the registry", () => {
    expect(
      toPiProviderModelDescriptor(
        {
          provider: " openrouter",
          id: "google/gemma-4-26b-a4b-it",
          name: "Google: Gemma 4 26B A4B",
          reasoning: false,
        } as Model<Api>,
        () => "OpenRouter",
      ),
    ).toBeNull();
    expect(
      toPiProviderModelDescriptor(
        {
          provider: "openrouter",
          id: " google/gemma-4-26b-a4b-it",
          name: "Google: Gemma 4 26B A4B",
          reasoning: false,
        } as Model<Api>,
        () => "OpenRouter",
      ),
    ).toBeNull();
  });

  it("discovers a native provider's models even when a concurrent refresh supersedes the snapshot", async () => {
    const agentDir = mkdtempSync(path.join(tmpdir(), "synara-pi-native-auth-race-"));
    let releaseDiscoveryAuth!: () => void;
    const discoveryAuthGate = new Promise<void>((resolve) => {
      releaseDiscoveryAuth = resolve;
    });
    let releaseSupersedingAuth!: () => void;
    const supersedingAuthGate = new Promise<void>((resolve) => {
      releaseSupersedingAuth = resolve;
    });
    let markDiscoveryEntered!: () => void;
    const discoveryEntered = new Promise<void>((resolve) => {
      markDiscoveryEntered = resolve;
    });
    let markSupersedingEntered!: () => void;
    const supersedingEntered = new Promise<void>((resolve) => {
      markSupersedingEntered = resolve;
    });
    let markInitialRefreshEntered!: () => void;
    const initialRefreshEntered = new Promise<void>((resolve) => {
      markInitialRefreshEntered = resolve;
    });
    let providerConfigured = false;
    let supersedingRefreshStarted = false;
    let supersedingRefresh: Promise<unknown> | undefined;
    const lateModel = {
      provider: "late-native",
      id: "late-model",
      name: "Late Model",
      api: "openai-completions",
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 4_096,
    } as Model<Api>;

    try {
      const runtime = await ModelRuntime.create({
        authPath: path.join(agentDir, "auth.json"),
        modelsPath: path.join(agentDir, "models.json"),
        allowModelNetwork: false,
      });
      runtime.registerNativeProvider({
        id: "late-native",
        name: "Late Native",
        auth: {
          apiKey: {
            name: "Late Native",
            resolve: async ({ signal }) => {
              if (!providerConfigured) {
                markInitialRefreshEntered();
                return undefined;
              }
              if (supersedingRefreshStarted) {
                markSupersedingEntered();
                await supersedingAuthGate;
              } else {
                markDiscoveryEntered();
                await discoveryAuthGate;
              }
              signal.throwIfAborted();
              return { auth: { apiKey: "late-key" }, source: "late native test" };
            },
          },
        },
        getModels: () => [lateModel],
        stream: () => {
          throw new Error("unused in discovery test");
        },
        streamSimple: () => {
          throw new Error("unused in discovery test");
        },
      });
      // Drain the background refresh fired by registerNativeProvider while the
      // provider is still unconfigured so the snapshot starts empty and quiet.
      await initialRefreshEntered;
      await runtime.refresh({ allowNetwork: false });
      providerConfigured = true;

      const discovery = getPiDiscoverableModels(runtime);
      await discoveryEntered;

      // Start a second availability refresh while discovery is in flight so
      // ModelRuntime's snapshot sequence advances before discovery settles.
      supersedingRefreshStarted = true;
      supersedingRefresh = runtime.refresh({ allowNetwork: false });
      await supersedingEntered;

      releaseDiscoveryAuth();
      const models = await discovery;
      expect(
        models.some((model) => model.provider === "late-native" && model.id === "late-model"),
      ).toBe(true);
    } finally {
      releaseDiscoveryAuth();
      releaseSupersedingAuth();
      await supersedingRefresh?.catch(() => {});
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it("propagates abort signals to Pi model availability discovery", async () => {
    const agentDir = mkdtempSync(path.join(tmpdir(), "synara-pi-abort-discovery-"));
    try {
      const runtime = await ModelRuntime.create({
        authPath: path.join(agentDir, "auth.json"),
        modelsPath: path.join(agentDir, "models.json"),
        allowModelNetwork: false,
      });
      const controller = new AbortController();
      controller.abort(new Error("discovery cancelled"));
      await expect(getPiDiscoverableModels(runtime, controller.signal)).rejects.toThrow(
        "discovery cancelled",
      );
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it("isolates extension providers between sessions that share an agent directory", async () => {
    const agentDir = mkdtempSync(path.join(tmpdir(), "synara-pi-runtime-isolation-"));

    try {
      const firstRuntime = await createTestPiModelRuntime(
        agentDir,
        { ModelRuntime },
        AbortSignal.abort(),
        { OPENAI_API_KEY: "instance-openai-key" },
      );
      const secondRuntime = await createTestPiModelRuntime(
        agentDir,
        { ModelRuntime },
        AbortSignal.abort(),
      );
      const firstRegistry = new ModelRegistry(firstRuntime);
      const secondRegistry = new ModelRegistry(secondRuntime);

      expect(firstRuntime.hasConfiguredAuth("openai")).toBe(true);
      expect(secondRuntime.hasConfiguredAuth("openai")).toBe(false);

      firstRegistry.registerProvider("project-local", {
        baseUrl: "http://127.0.0.1:11434/v1",
        api: "openai-completions",
        apiKey: "test-key",
        models: [
          {
            id: "project-model",
            name: "Project Model",
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128_000,
            maxTokens: 16_384,
          },
        ],
      });

      expect(firstRegistry.find("project-local", "project-model")).toBeDefined();
      expect(secondRegistry.find("project-local", "project-model")).toBeUndefined();
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it("blocks ambient API-key fallback for an isolated Pi instance", async () => {
    const agentDir = mkdtempSync(path.join(tmpdir(), "synara-pi-account-isolation-"));
    const previousOpenAiKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "ambient-account-key";

    try {
      const isolatedRuntime = await createTestPiModelRuntime(
        agentDir,
        { ModelRuntime },
        undefined,
        {},
        "pi_work",
      );
      const defaultRuntime = await createTestPiModelRuntime(agentDir, { ModelRuntime });

      expect(isolatedRuntime.hasConfiguredAuth("openai")).toBe(false);
      await expect(isolatedRuntime.getAuth("openai")).resolves.toBeUndefined();
      expect(defaultRuntime.hasConfiguredAuth("openai")).toBe(true);
    } finally {
      if (previousOpenAiKey === undefined) {
        delete process.env.OPENAI_API_KEY;
      } else {
        process.env.OPENAI_API_KEY = previousOpenAiKey;
      }
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it("resolves custom provider config only from the selected Pi environment", async () => {
    const agentDir = mkdtempSync(path.join(tmpdir(), "synara-pi-custom-config-isolation-"));
    const previousCustomKey = process.env.CUSTOM_KEY;
    const previousCustomHeader = process.env.CUSTOM_HEADER;
    process.env.CUSTOM_KEY = "ambient-account-key";
    process.env.CUSTOM_HEADER = "ambient-account-header";
    const commandConfig = `!${JSON.stringify(process.execPath)} -p ${JSON.stringify(
      "process.env.CUSTOM_KEY",
    )}`;

    try {
      writeFileSync(
        path.join(agentDir, "models.json"),
        JSON.stringify({
          providers: {
            custom: {
              api: "openai-completions",
              baseUrl: "http://127.0.0.1:11434/v1",
              apiKey: "$CUSTOM_KEY",
              headers: { "X-Custom": "$CUSTOM_HEADER" },
              models: [{ id: "custom-model" }],
            },
            "custom-command": {
              api: "openai-completions",
              baseUrl: "http://127.0.0.1:11434/v1",
              apiKey: commandConfig,
              models: [{ id: "command-model" }],
            },
          },
        }),
      );
      const selected = await createTestPiModelRuntime(
        agentDir,
        { ModelRuntime },
        undefined,
        { CUSTOM_KEY: "selected-account-key", CUSTOM_HEADER: "selected-account-header" },
        "pi_work",
      );
      const empty = await createTestPiModelRuntime(
        agentDir,
        { ModelRuntime },
        undefined,
        {},
        "pi_empty",
      );
      const customModel = selected.getModel("custom", "custom-model");
      if (!customModel) throw new Error("Expected custom Pi model.");

      await expect(selected.getAuth(customModel)).resolves.toMatchObject({
        auth: {
          apiKey: "selected-account-key",
          headers: { "X-Custom": "selected-account-header" },
        },
      });
      await expect(selected.getAuth("custom-command")).resolves.toMatchObject({
        auth: { apiKey: "selected-account-key" },
      });
      expect(empty.hasConfiguredAuth("custom")).toBe(false);
      expect(empty.hasConfiguredAuth("custom-command")).toBe(false);
    } finally {
      if (previousCustomKey === undefined) delete process.env.CUSTOM_KEY;
      else process.env.CUSTOM_KEY = previousCustomKey;
      if (previousCustomHeader === undefined) delete process.env.CUSTOM_HEADER;
      else process.env.CUSTOM_HEADER = previousCustomHeader;
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it("keeps identical config commands scoped to each immutable Pi environment", async () => {
    const agentDir = mkdtempSync(path.join(tmpdir(), "synara-pi-command-isolation-"));
    const commandConfig = `!${JSON.stringify(process.execPath)} -p ${JSON.stringify(
      "process.env.CUSTOM_KEY",
    )}`;

    try {
      writeFileSync(
        path.join(agentDir, "models.json"),
        JSON.stringify({
          providers: {
            custom: {
              api: "openai-completions",
              baseUrl: "http://127.0.0.1:11434/v1",
              apiKey: commandConfig,
              models: [{ id: "command-model" }],
            },
          },
        }),
      );
      const accountAEnvironment = { CUSTOM_KEY: "selected-account-a" };
      const accountA = await createTestPiModelRuntime(
        agentDir,
        { ModelRuntime },
        undefined,
        accountAEnvironment,
        "pi_account_a",
      );
      accountAEnvironment.CUSTOM_KEY = "mutated-after-snapshot";
      const accountB = await createTestPiModelRuntime(
        agentDir,
        { ModelRuntime },
        undefined,
        { CUSTOM_KEY: "selected-account-b" },
        "pi_account_b",
      );

      await expect(
        Promise.all([accountA.getAuth("custom"), accountB.getAuth("custom")]),
      ).resolves.toMatchObject([
        { auth: { apiKey: "selected-account-a" } },
        { auth: { apiKey: "selected-account-b" } },
      ]);
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it.each([
    ["amazon-bedrock", "stored-bedrock", "Amazon Bedrock"],
    ["azure-openai-responses", "stored-azure", "Azure OpenAI"],
    ["azure", "stored-azure", "Azure OpenAI"],
    ["google-vertex", "gcp-vertex-credentials", "Vertex ADC"],
  ])("fails closed for isolated %s ambient-chain auth", async (provider, key, message) => {
    const agentDir = mkdtempSync(path.join(tmpdir(), "synara-pi-routing-isolation-"));
    try {
      writeFileSync(
        path.join(agentDir, "auth.json"),
        JSON.stringify({ [provider]: { type: "api_key", key } }),
      );
      const runtime = await createTestPiModelRuntime(
        agentDir,
        { ModelRuntime },
        undefined,
        {},
        "pi_work",
      );

      await expect(runtime.getAuth(provider)).rejects.toThrow(message);
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it("resolves Cloudflare routing only from the selected instance", async () => {
    const agentDir = mkdtempSync(path.join(tmpdir(), "synara-pi-cloudflare-isolation-"));
    try {
      const runtime = await createTestPiModelRuntime(
        agentDir,
        { ModelRuntime },
        undefined,
        {
          CLOUDFLARE_ACCOUNT_ID: "account-b",
          CLOUDFLARE_GATEWAY_ID: "gateway-b",
          CLOUDFLARE_API_KEY: "key-b",
        },
        "pi_work",
      );

      await expect(runtime.getAuth("cloudflare-ai-gateway")).resolves.toMatchObject({
        env: {
          CLOUDFLARE_ACCOUNT_ID: "account-b",
          CLOUDFLARE_GATEWAY_ID: "gateway-b",
        },
      });
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it("suppresses ambient OpenAI and Anthropic routing credentials", async () => {
    const agentDir = mkdtempSync(path.join(tmpdir(), "synara-pi-header-isolation-"));
    const previousOpenAiOrg = process.env.OPENAI_ORG_ID;
    const previousAnthropicToken = process.env.ANTHROPIC_AUTH_TOKEN;
    process.env.OPENAI_ORG_ID = "ambient-org";
    process.env.ANTHROPIC_AUTH_TOKEN = "ambient-token";
    try {
      const runtime = await createTestPiModelRuntime(
        agentDir,
        { ModelRuntime },
        undefined,
        { OPENAI_API_KEY: "selected-openai", ANTHROPIC_API_KEY: "selected-anthropic" },
        "pi_work",
      );

      await expect(runtime.getAuth("openai")).resolves.not.toMatchObject({
        auth: { headers: expect.objectContaining({ "OpenAI-Organization": "ambient-org" }) },
      });
      await expect(runtime.getAuth("anthropic")).resolves.not.toMatchObject({
        auth: { headers: expect.objectContaining({ Authorization: "Bearer ambient-token" }) },
      });
    } finally {
      if (previousOpenAiOrg === undefined) delete process.env.OPENAI_ORG_ID;
      else process.env.OPENAI_ORG_ID = previousOpenAiOrg;
      if (previousAnthropicToken === undefined) delete process.env.ANTHROPIC_AUTH_TOKEN;
      else process.env.ANTHROPIC_AUTH_TOKEN = previousAnthropicToken;
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it.each([
    { provider: "zai", id: "glm-5.3-flash", auth: { type: "api_key", key: "test-key" } },
    {
      provider: "openai-codex",
      id: "gpt-6-astra",
      auth: { type: "oauth", access: "tok", refresh: "ref", expires: 4_102_444_800_000 },
    },
  ])(
    "discovers bundled $provider/$id with configured credentials",
    async ({ provider, id, auth }) => {
      const agentDir = mkdtempSync(path.join(tmpdir(), "synara-pi-bundled-models-"));
      try {
        const authPath = path.join(agentDir, "auth.json");
        writeFileSync(authPath, JSON.stringify({ [provider]: auth }));
        const runtime = await ModelRuntime.create({
          authPath,
          modelsPath: path.join(agentDir, "models.json"),
          allowModelNetwork: false,
        });
        const registry = new ModelRegistry(runtime);
        const model = (await getPiDiscoverableModels(runtime)).find(
          (candidate) => candidate.provider === provider && candidate.id === id,
        );

        expect(model).toBeDefined();
        if (!model) throw new Error(`Missing bundled model: ${provider}/${id}`);
        expect(findModelInRegistry(registry, `${provider}/${id}`)).toEqual(model);
        expect(toPiProviderModelDescriptor(model, (name) => name)).toMatchObject({
          slug: `${provider}/${id}`,
          upstreamProviderId: provider,
          supportedReasoningEfforts: expect.arrayContaining([
            {
              value: "high",
              label: expect.any(String),
              description: expect.any(String),
            },
          ]),
        });
      } finally {
        rmSync(agentDir, { recursive: true, force: true });
      }
    },
  );

  it.each([
    {
      label: "legacy default profile",
      baseUrl: "https://api.kimi.com/coding",
      expected: "https://api.kimi.com/coding/v1/chat/completions",
      isolated: false,
    },
    {
      label: "legacy isolated profile",
      baseUrl: "https://api.kimi.com/coding",
      expected: "https://api.kimi.com/coding/v1/chat/completions",
      isolated: true,
    },
    {
      label: "legacy trailing slash",
      baseUrl: "https://api.kimi.com/coding/",
      expected: "https://api.kimi.com/coding/v1/chat/completions",
      isolated: false,
    },
    {
      label: "current endpoint",
      baseUrl: "https://api.kimi.com/coding/v1",
      expected: "https://api.kimi.com/coding/v1/chat/completions",
      isolated: false,
    },
    {
      label: "custom endpoint",
      baseUrl: "https://custom.example/coding",
      expected: "https://custom.example/coding/chat/completions",
      isolated: false,
    },
    {
      label: "explicit Anthropic protocol",
      baseUrl: "https://api.kimi.com/coding",
      expected: "https://api.kimi.com/coding/v1/messages",
      isolated: false,
      api: "anthropic-messages",
    },
  ])(
    "preserves Kimi request routing for $label across refresh",
    async ({ baseUrl, expected, isolated, ...config }) => {
      const agentDir = mkdtempSync(path.join(tmpdir(), "synara-pi-kimi-"));
      const authPath = path.join(agentDir, "auth.json");
      const modelsPath = path.join(agentDir, "models.json");
      const auth = JSON.stringify({ "kimi-coding": { type: "api_key", key: "selected-kimi-key" } });
      const models = JSON.stringify({
        providers: {
          "kimi-coding": {
            baseUrl,
            modelOverrides: { "kimi-for-coding": { contextWindow: 8192, maxTokens: 1024 } },
            ...("api" in config
              ? {
                  models: [
                    {
                      id: "kimi-for-coding",
                      api: config.api,
                      name: "Kimi",
                      reasoning: false,
                      input: ["text"],
                      contextWindow: 8192,
                      maxTokens: 1024,
                      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                    },
                  ],
                }
              : {}),
          },
        },
      });
      try {
        writeFileSync(authPath, auth);
        writeFileSync(modelsPath, models);
        const runtime = await createTestPiModelRuntime(
          agentDir,
          { ModelRuntime },
          undefined,
          isolated ? {} : undefined,
          isolated ? "pi_work" : undefined,
        );
        const selected = findModelInRegistry(
          new ModelRegistry(runtime),
          "kimi-coding/kimi-for-coding",
        );
        expect(selected).toMatchObject({
          provider: "kimi-coding",
          id: "kimi-for-coding",
          contextWindow: 8192,
          maxTokens: 1024,
        });
        const requests: Array<{ url: string; headers: Headers; body: string }> = [];
        const fetch = (async (
          input: Parameters<typeof globalThis.fetch>[0],
          init: Parameters<typeof globalThis.fetch>[1],
        ) => {
          requests.push({
            url: String(input),
            headers: new Headers(init?.headers),
            body: String(init?.body),
          });
          return Response.json(
            { error: { message: "synthetic stop", type: "invalid_request_error" } },
            { status: 400 },
          );
        }) as typeof globalThis.fetch;
        const context = { messages: [{ role: "user" as const, content: "hello", timestamp: 0 }] };
        await runtime.complete(selected!, context, { fetch, maxRetries: 0 });
        await runtime.refresh({ allowNetwork: false });
        await runtime.streamSimple(selected!, context, { fetch, maxRetries: 0 }).result();
        expect(
          requests.map((request) => {
            const url = new URL(request.url);
            return url.origin + url.pathname;
          }),
        ).toEqual([expected, expected]);
        for (const request of requests) {
          expect(
            [...request.headers.values()].some((value) => value.includes("selected-kimi-key")),
          ).toBe(true);
          expect(JSON.parse(request.body).model).toBe("kimi-for-coding");
        }
        expect(readFileSync(authPath, "utf8")).toBe(auth);
        expect(readFileSync(modelsPath, "utf8")).toBe(models);
      } finally {
        rmSync(agentDir, { recursive: true, force: true });
      }
    },
  );

  it("registers the legacy Azure alias offline during runtime startup", async () => {
    const agentDir = mkdtempSync(path.join(tmpdir(), "synara-pi-azure-start-"));
    try {
      vi.stubEnv("PI_OFFLINE", "1");
      const runtime = await ModelRuntime.create({
        authPath: path.join(agentDir, "auth.json"),
        modelsPath: path.join(agentDir, "models.json"),
      });
      vi.spyOn(ModelRuntime, "create").mockResolvedValueOnce(runtime);
      const snapshot = await runtime.refresh({ allowNetwork: false });
      let registrationFinished = false;
      const refresh = vi.spyOn(runtime, "refresh").mockResolvedValue(snapshot);
      // Only the registration refresh waits for I/O. A competing call can
      // finish immediately, without proving that the first one has returned.
      refresh.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        registrationFinished = true;
        return snapshot;
      });
      const ready = await createTestPiModelRuntime(agentDir, { ModelRuntime });
      expect(ready.getProvider("azure-openai-responses")).toBeDefined();
      expect(registrationFinished).toBe(true);
      expect(refresh).toHaveBeenCalledExactlyOnceWith({ allowNetwork: false });
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it("preserves legacy Azure profiles and model selections alongside the renamed provider", async () => {
    const agentDir = mkdtempSync(path.join(tmpdir(), "synara-pi-azure-"));
    const legacyProvider = "azure-openai-responses";
    const authPath = path.join(agentDir, "auth.json");
    const modelsPath = path.join(agentDir, "models.json");
    const settingsPath = path.join(agentDir, "settings.json");
    const auth = JSON.stringify({
      [legacyProvider]: { type: "api_key", key: "legacy-azure-key" },
      azure: { type: "api_key", key: "new-azure-key" },
    });
    const models = JSON.stringify({
      providers: {
        [legacyProvider]: {
          baseUrl: "https://legacy-azure.openai.azure.com/openai/v1",
          modelOverrides: { "gpt-5.4": { contextWindow: 8192, maxTokens: 1024 } },
        },
        azure: { baseUrl: "https://new-azure.openai.azure.com/openai/v1" },
      },
    });
    const settings = JSON.stringify({ defaultProvider: legacyProvider, defaultModel: "gpt-5.4" });
    try {
      writeFileSync(authPath, auth);
      writeFileSync(modelsPath, models);
      writeFileSync(settingsPath, settings);
      const runtime = await createTestPiModelRuntime(agentDir, { ModelRuntime });
      const registry = new ModelRegistry(runtime);
      const selected = findModelInRegistry(registry, `${legacyProvider}/gpt-5.4`);
      expect(selected).toMatchObject({
        provider: legacyProvider,
        id: "gpt-5.4",
        contextWindow: 8192,
        maxTokens: 1024,
      });
      expect(await getPiDiscoverableModels(runtime)).toContainEqual(selected);
      const requests: Array<{ url: string; headers: Headers; body: string }> = [];
      const fetch = (async (
        input: Parameters<typeof globalThis.fetch>[0],
        init: Parameters<typeof globalThis.fetch>[1],
      ) => {
        requests.push({
          url: String(input),
          headers: new Headers(init?.headers),
          body: String(init?.body),
        });
        return Response.json(
          { error: { message: "synthetic stop", type: "invalid_request_error" } },
          { status: 400 },
        );
      }) as typeof globalThis.fetch;
      for (const provider of [legacyProvider, "azure"]) {
        const model = registry.find(provider, "gpt-5.4");
        expect(model).toBeDefined();
        await runtime.complete(
          model!,
          { messages: [{ role: "user", content: "hello", timestamp: 0 }] },
          { fetch, env: {}, maxRetries: 0 },
        );
      }
      expect(requests.map((request) => new URL(request.url).hostname)).toEqual([
        "legacy-azure.openai.azure.com",
        "new-azure.openai.azure.com",
      ]);
      expect(requests.map((request) => request.headers.get("api-key"))).toEqual([
        "legacy-azure-key",
        "new-azure-key",
      ]);
      expect(requests.map((request) => JSON.parse(request.body).model)).toEqual([
        "gpt-5.4",
        "gpt-5.4",
      ]);
      const restarted = await createTestPiModelRuntime(agentDir, { ModelRuntime });
      expect(
        findModelInRegistry(new ModelRegistry(restarted), `${legacyProvider}/gpt-5.4`),
      ).toEqual(selected);
      expect(readFileSync(authPath, "utf8")).toBe(auth);
      expect(readFileSync(modelsPath, "utf8")).toBe(models);
      expect(readFileSync(settingsPath, "utf8")).toBe(settings);
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it("discovers and sends with the selected account's current ChatGPT login", async () => {
    const agentDir = mkdtempSync(path.join(tmpdir(), "synara-pi-chatgpt-"));
    const otherAgentDir = mkdtempSync(path.join(tmpdir(), "synara-pi-chatgpt-other-"));
    try {
      // Shape written by Pi's /login openai; it does not use openai-codex's store key.
      writeFileSync(
        path.join(agentDir, "auth.json"),
        JSON.stringify({
          openai: {
            type: "oauth",
            access: "selected-chatgpt-token",
            refresh: "test-refresh",
            expires: 4_102_444_800_000,
            clientId: "test-client",
            scopes: ["chatgpt.tokens.use.direct", "resource.invoke"],
          },
        }),
      );
      const runtime = await createTestPiModelRuntime(
        agentDir,
        { ModelRuntime },
        undefined,
        { PI_OFFLINE: "1" },
        "pi_work",
      );
      const otherRuntime = await createTestPiModelRuntime(
        otherAgentDir,
        { ModelRuntime },
        undefined,
        { PI_OFFLINE: "1" },
        "pi_personal",
      );
      const registry = new ModelRegistry(runtime);
      const model = (await getPiDiscoverableModels(runtime)).find(
        (candidate) => candidate.provider === "openai" && candidate.id === "gpt-5.4",
      );
      expect(model).toBeDefined();
      if (!model) throw new Error("ChatGPT-authenticated OpenAI model was not discovered.");
      expect(findModelInRegistry(registry, "openai/gpt-5.4")).toEqual(model);
      expect(
        (await getPiDiscoverableModels(otherRuntime)).some(
          (candidate) => candidate.provider === "openai",
        ),
      ).toBe(false);

      const requests: Array<{ url: string; headers: Headers; body: string }> = [];
      const item = { type: "message", id: "msg_test", role: "assistant", content: [] };
      const result = await runtime.complete(
        model,
        {
          messages: [{ role: "user", content: "Say hello", timestamp: 1 }],
        },
        {
          maxRetries: 0,
          fetch: (async (input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]) => {
            requests.push({
              url: String(input),
              headers: new Headers(init?.headers),
              body: String(init?.body),
            });
            const events = [
              { type: "response.output_item.added", output_index: 0, item },
              {
                type: "response.content_part.added",
                output_index: 0,
                content_index: 0,
                part: { type: "output_text", text: "", annotations: [] },
              },
              {
                type: "response.output_text.delta",
                output_index: 0,
                content_index: 0,
                delta: "Hello",
              },
              {
                type: "response.output_item.done",
                output_index: 0,
                item: {
                  ...item,
                  content: [{ type: "output_text", text: "Hello", annotations: [] }],
                },
              },
              {
                type: "response.completed",
                response: {
                  id: "resp_test",
                  status: "completed",
                  usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
                },
              },
            ];
            return new Response(
              events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
              {
                headers: { "content-type": "text/event-stream" },
              },
            );
          }) as typeof fetch,
        },
      );
      expect(requests).toHaveLength(1);
      expect(requests[0]?.url).toBe("https://api.openai.com/v1/responses");
      expect(requests[0]?.headers.get("authorization")).toBe("Bearer selected-chatgpt-token");
      expect(JSON.parse(requests[0]!.body)).toMatchObject({ model: "gpt-5.4", stream: true });
      expect(result).toMatchObject({
        stopReason: "stop",
        content: [{ type: "text", text: "Hello" }],
      });
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
      rmSync(otherAgentDir, { recursive: true, force: true });
    }
  });

  it("includes custom-provider models authenticated through auth.json semantics", async () => {
    const agentDir = mkdtempSync(path.join(tmpdir(), "synara-pi-models-"));
    const modelsPath = path.join(agentDir, "models.json");
    const authPath = path.join(agentDir, "auth.json");

    try {
      writeFileSync(
        modelsPath,
        JSON.stringify({
          providers: {
            local: {
              api: "openai-completions",
              baseUrl: "http://127.0.0.1:11434/v1",
              models: [{ id: "glm-5.2" }],
            },
          },
        }),
      );
      writeFileSync(
        authPath,
        JSON.stringify({
          local: { type: "api_key", key: "test-key" },
        }),
      );
      const modelRuntime = await ModelRuntime.create({
        authPath,
        modelsPath,
        allowModelNetwork: false,
      });

      const models = await getPiDiscoverableModels(modelRuntime);

      expect(models.some((model) => model.provider === "local" && model.id === "glm-5.2")).toBe(
        true,
      );
      expect(models.some((model) => model.provider === "anthropic")).toBe(false);
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it("restores Fable 5 and Opus 4.8 after an extension replaces the Anthropic catalog", async () => {
    const agentDir = mkdtempSync(path.join(tmpdir(), "synara-pi-anthropic-"));
    const modelsPath = path.join(agentDir, "models.json");
    const authPath = path.join(agentDir, "auth.json");

    try {
      writeFileSync(modelsPath, "{}");
      writeFileSync(
        authPath,
        JSON.stringify({
          anthropic: {
            type: "oauth",
            access: "tok",
            refresh: "ref",
            expires: Date.now() + 60_000,
          },
        }),
      );
      const modelRuntime = await ModelRuntime.create({
        authPath,
        modelsPath,
        allowModelNetwork: false,
      });
      const registry = new ModelRegistry(modelRuntime);
      registry.registerProvider("anthropic", {
        baseUrl: "https://api.anthropic.com",
        api: "anthropic-messages",
        apiKey: "test-key",
        models: [
          {
            id: "claude-opus-4-7",
            name: "Claude Opus 4.7",
            api: "anthropic-messages",
            reasoning: true,
            input: ["text", "image"],
            cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
            contextWindow: 1_000_000,
            maxTokens: 128_000,
          },
        ],
      });

      expect(
        registry
          .getAll()
          .filter((model) => model.provider === "anthropic")
          .map((model) => model.id),
      ).toEqual(["claude-opus-4-7"]);
      const models = await getPiDiscoverableModels(modelRuntime);

      expect(
        models.some((model) => model.provider === "anthropic" && model.id === "claude-fable-5"),
      ).toBe(true);
      expect(
        models.some((model) => model.provider === "anthropic" && model.id === "claude-opus-4-8"),
      ).toBe(true);
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });
});

describe("ensurePiAnthropicCatalogModels", () => {
  it("restores Fable 5.1, Fable 5, and Opus 4.8 when an oauth catalog omitted them", () => {
    const peer = {
      id: "claude-opus-4-7",
      name: "Claude Opus 4.7",
      api: "anthropic-messages" as const,
      provider: "anthropic",
      baseUrl: "https://api.anthropic.com",
      reasoning: true,
      input: ["text", "image"] as Array<"text" | "image">,
      cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
      contextWindow: 1_000_000,
      maxTokens: 128_000,
    };
    const models = ensurePiAnthropicCatalogModels([peer], [peer]);

    expect(models.map((model) => model.id)).toEqual([
      "claude-opus-4-7",
      "claude-fable-5-1",
      "claude-fable-5",
      "claude-opus-4-8",
    ]);
    expect(models.find((model) => model.id === "claude-fable-5-1")).toMatchObject({
      provider: "anthropic",
      name: "Claude Fable 5.1",
      reasoning: true,
      contextWindow: 1_000_000,
      maxTokens: 128_000,
    });
    expect(models.find((model) => model.id === "claude-fable-5")).toMatchObject({
      provider: "anthropic",
      name: "Claude Fable 5",
      reasoning: true,
    });
    expect(models.find((model) => model.id === "claude-opus-4-8")).toMatchObject({
      provider: "anthropic",
      name: "Claude Opus 4.8",
      reasoning: true,
    });
  });
});

describe("getPiSupportedThinkingOptions", () => {
  it("hides thinking controls for non-reasoning models", () => {
    expect(getPiSupportedThinkingOptions(makePiModel({ reasoning: false }))).toEqual([]);
  });

  it("advertises xhigh and max only when the concrete Pi model supports them", () => {
    const withoutExtended = getPiSupportedThinkingOptions(makePiModel({ reasoning: true }));
    const withXHigh = getPiSupportedThinkingOptions(
      makePiModel({ reasoning: true, thinkingLevelMap: { xhigh: "xhigh" } }),
    );
    const withMax = getPiSupportedThinkingOptions(
      makePiModel({ reasoning: true, thinkingLevelMap: { max: "max" } }),
    );

    expect(withoutExtended.map((option) => option.value)).toEqual([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
    ]);
    expect(withXHigh.map((option) => option.value)).toEqual([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    expect(withMax.map((option) => option.value)).toEqual([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "max",
    ]);
  });

  it("preserves kimi-k3 style ladders that expose low, high, and max", () => {
    const options = getPiSupportedThinkingOptions(
      makePiModel({
        reasoning: true,
        thinkingLevelMap: {
          off: null,
          minimal: null,
          low: "low",
          medium: null,
          high: "high",
          xhigh: null,
          max: "max",
        },
      }),
    );

    expect(options.map((option) => option.value)).toEqual(["low", "high", "max"]);
  });
});

describe("applyPiRuntimeApiKeysFromEnvironment", () => {
  it("maps Pi provider-instance API keys into runtime auth without mutating process.env", async () => {
    const previousOpenAiKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "global-openai-key";
    const runtimeKeys = new Map<string, string>();

    try {
      await applyPiRuntimeApiKeysFromEnvironment(
        {
          async setRuntimeApiKey(provider, apiKey) {
            runtimeKeys.set(provider, apiKey);
          },
        },
        {
          OPENAI_API_KEY: "instance-openai-key",
          ANTHROPIC_API_KEY: "anthropic-api-key",
          ANTHROPIC_OAUTH_TOKEN: "anthropic-oauth-token",
          OPENCODE_API_KEY: "opencode-key",
        },
      );
    } finally {
      if (previousOpenAiKey === undefined) {
        delete process.env.OPENAI_API_KEY;
      } else {
        process.env.OPENAI_API_KEY = previousOpenAiKey;
      }
    }

    expect(runtimeKeys.get("openai")).toBe("instance-openai-key");
    expect(runtimeKeys.get("anthropic")).toBe("anthropic-oauth-token");
    expect(runtimeKeys.get("opencode")).toBe("opencode-key");
    expect(runtimeKeys.get("opencode-go")).toBe("opencode-key");
    expect(process.env.OPENAI_API_KEY).toBe(previousOpenAiKey);
  });
});

describe("Pi extension UI helpers", () => {
  it("stamps events from the lifecycle generation captured by the session context", () => {
    const eventBase = makePiRuntimeEventBase({
      lifecycleGeneration: "generation-pi-7",
      session: { threadId: "thread-pi" as never },
      activeTurnId: "turn-pi" as never,
    });

    expect(eventBase).toMatchObject({
      provider: "pi",
      threadId: "thread-pi",
      turnId: "turn-pi",
      lifecycleGeneration: "generation-pi-7",
    });
  });

  it("keeps original select values while showing normalized unique labels", () => {
    const mappings = makePiUserInputOptions(["  OpenRouter  ", "", "OpenRouter"]);

    expect(mappings.map((mapping) => mapping.value)).toEqual(["  OpenRouter  ", "", "OpenRouter"]);
    expect(mappings.map((mapping) => mapping.option.label)).toEqual([
      "OpenRouter",
      "Option 2",
      "OpenRouter (2)",
    ]);
  });
});
