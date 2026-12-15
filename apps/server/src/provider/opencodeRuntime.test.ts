// FILE: opencodeRuntime.test.ts
// Purpose: Covers OpenCode runtime parsing and local server startup diagnostics.
// Layer: Provider runtime tests
// Exports: Vitest suites for opencodeRuntime.ts

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  Cause,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  Scope,
  Sink,
  Stream,
} from "effect";
import { systemError } from "effect/PlatformError";
import type { OpencodeClient } from "@opencode-ai/sdk/v2";
import { type ChildProcess, ChildProcessSpawner } from "effect/unstable/process";
import { TestClock } from "effect/testing";
import type { ChatAttachment } from "@synara/contracts";
import { resolveWindowsComSpec } from "@synara/shared/windowsProcess";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildOpenCodePermissionRules,
  openCodeRuntimeErrorDetail,
  OpenCodeRuntime,
  OpenCodeRuntimeError,
  makeOpenCodeRuntimeLive,
  OPENCODE_CLI_SPEC,
  OPENCODE_LOCAL_SERVER_IDLE_TTL_MS,
  parseOpenCodeCliModelsOutput,
  parseOpenCodeCredentialProviderIDs,
  toOpenCodeFileParts,
  KILO_CLI_SPEC,
  buildOpenCodeServerProcessEnv as buildIsolatedOpenCodeServerProcessEnv,
  type OpenCodeRuntimeLiveOptions,
} from "./opencodeRuntime.ts";
import { buildOpenCodeServerProcessEnv } from "./providerBinaryResolution.ts";
import type { TeardownProcessChildrenSnapshotObserver } from "../platform/windowsProcessSnapshot.ts";
import { ProviderProcessExitUnprovenError } from "../platform/supervisedProcessTeardown.ts";

const encoder = new TextEncoder();
let testHome: string;
beforeEach(() => {
  testHome = mkdtempSync(join(tmpdir(), "synara-opencode-runtime-"));
  vi.stubEnv("HOME", testHome);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(testHome, { recursive: true, force: true });
});

const legacyProbeResponse = (url: string | URL | Request) =>
  Promise.resolve(
    String(url).endsWith("/api/info")
      ? new Response("<html>OpenCode</html>", { headers: { "content-type": "text/html" } })
      : Response.json({ all: [], connected: [], default: {} }),
  );

describe("OpenCode permission policy", () => {
  it("keeps full access non-interactive while enforcing read-only Plan turns", () => {
    expect(buildOpenCodePermissionRules("full-access")).toEqual([
      { permission: "*", pattern: "*", action: "allow" },
    ]);
    expect(buildOpenCodePermissionRules("full-access", "plan")).toEqual([
      { permission: "*", pattern: "*", action: "deny" },
      { permission: "read", pattern: "*", action: "allow" },
      { permission: "glob", pattern: "*", action: "allow" },
      { permission: "grep", pattern: "*", action: "allow" },
      { permission: "list", pattern: "*", action: "allow" },
      { permission: "lsp", pattern: "*", action: "allow" },
      { permission: "webfetch", pattern: "*", action: "allow" },
      { permission: "websearch", pattern: "*", action: "allow" },
      { permission: "codesearch", pattern: "*", action: "allow" },
      { permission: "todoread", pattern: "*", action: "allow" },
      { permission: "todowrite", pattern: "*", action: "allow" },
      { permission: "question", pattern: "*", action: "allow" },
    ]);
  });
});

function mockOpenCodeServerHandle(input: {
  stdout: string;
  stderr: string;
  onStdoutConsumed?: Effect.Effect<void>;
  onStderrConsumed?: Effect.Effect<void>;
  pid?: number;
  exitCode?: Effect.Effect<ChildProcessSpawner.ExitCode, never>;
  kill?: () => Effect.Effect<void, never>;
}) {
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(input.pid ?? 0x7fff_fffe),
    exitCode: input.exitCode ?? Effect.never,
    isRunning: Effect.succeed(true),
    kill: input.kill ?? (() => Effect.void),
    stdin: Sink.drain,
    stdout: Stream.make(encoder.encode(input.stdout)).pipe(
      Stream.ensuring(input.onStdoutConsumed ?? Effect.void),
    ),
    stderr: Stream.make(encoder.encode(input.stderr)).pipe(
      Stream.ensuring(input.onStderrConsumed ?? Effect.void),
    ),
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

function mockOpenCodeServerSpawnerLayer(
  input: Parameters<typeof mockOpenCodeServerHandle>[0] & {
    spawnedCommands?: Array<ChildProcess.StandardCommand>;
  },
) {
  return Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make((command) => {
      if (command._tag === "StandardCommand") input.spawnedCommands?.push(command);
      return Effect.succeed(mockOpenCodeServerHandle(input));
    }),
  );
}

function mockPooledOpenCodeServerSpawnerLayer(state: {
  spawnUrls: Array<string>;
  spawnCwds?: Array<string | undefined>;
  spawnEnvironments?: Array<NodeJS.ProcessEnv | undefined>;
  killUrls: Array<string>;
  processUrls?: Map<number, string>;
  readyPrefix?: string;
  serverExits?: Array<Effect.Effect<ChildProcessSpawner.ExitCode, never>>;
}) {
  return Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make((command) => {
      const cmd = command as unknown as {
        options?: { cwd?: string; env?: NodeJS.ProcessEnv };
      };
      const url = `http://127.0.0.1:${59000 + state.spawnUrls.length}`;
      const pid = 59_000 + state.spawnUrls.length;
      state.spawnUrls.push(url);
      state.spawnCwds?.push(cmd.options?.cwd);
      state.spawnEnvironments?.push(cmd.options?.env);
      state.processUrls?.set(pid, url);
      return Effect.succeed(
        mockOpenCodeServerHandle({
          stdout: `${state.readyPrefix ?? OPENCODE_CLI_SPEC.serverReadyPrefix} on ${url}\n`,
          stderr: "",
          pid,
          ...(state.serverExits?.[state.spawnUrls.length - 1] !== undefined
            ? { exitCode: state.serverExits[state.spawnUrls.length - 1] }
            : {}),
          kill: () =>
            Effect.sync(() => {
              state.killUrls.push(url);
            }),
        }),
      );
    }),
  );
}

const advanceOpenCodePoolIdleClock = Effect.gen(function* () {
  yield* Effect.yieldNow;
  yield* TestClock.adjust(Duration.millis(OPENCODE_LOCAL_SERVER_IDLE_TTL_MS + 1));
  yield* Effect.yieldNow;
});

const advanceOpenCodePoolAlmostToIdle = Effect.gen(function* () {
  yield* Effect.yieldNow;
  yield* TestClock.adjust(Duration.millis(OPENCODE_LOCAL_SERVER_IDLE_TTL_MS - 1));
  yield* Effect.yieldNow;
});

function openCodeRuntimePoolTestLayer(
  state: {
    spawnUrls: Array<string>;
    spawnCwds?: Array<string | undefined>;
    spawnEnvironments?: Array<NodeJS.ProcessEnv | undefined>;
    killUrls: Array<string>;
    readyPrefix?: string;
  },
  observeTeardown?: (url: string) => void,
) {
  const processUrls = new Map<number, string>();
  return Layer.merge(
    makeOpenCodeRuntimeLive({
      netService: {
        canListenOnHost: () => Effect.succeed(true),
        isPortAvailableOnLoopback: () => Effect.succeed(true),
        reserveLoopbackPort: () => Effect.succeed(59_000),
        findAvailablePort: () => Effect.succeed(59_000),
      },
      fetchImpl: legacyProbeResponse,
      teardownProcessTree: async ({ rootPid }) => {
        const url = processUrls.get(rootPid);
        if (url) {
          state.killUrls.push(url);
          observeTeardown?.(url);
        }
        // A pool close tears down a running root, so its snapshot came first.
        return { escalated: false, signalErrors: [], capturedBeforeRootExit: true };
      },
    }).pipe(Layer.provide(mockPooledOpenCodeServerSpawnerLayer({ ...state, processUrls }))),
    TestClock.layer(),
  );
}

it("bounds optional console discovery and aborts its stalled HTTP request", async () => {
  const requested = Effect.runSync(Deferred.make<void>());
  let requestSignal: AbortSignal | undefined;
  const client = {
    provider: { list: async () => ({ data: { all: [], connected: [], default: {} } }) },
    app: { agents: async () => ({ data: [] }) },
    experimental: {
      console: {
        get: async (_input: unknown, options?: { signal?: AbortSignal }) => {
          requestSignal = options?.signal;
          Effect.runSync(Deferred.succeed(requested, undefined));
          return await new Promise(() => {});
        },
      },
    },
  } as unknown as OpencodeClient;
  const inventory = await Effect.runPromise(
    Effect.gen(function* () {
      const runtime = yield* OpenCodeRuntime;
      const loading = yield* runtime.loadOpenCodeInventory(client).pipe(Effect.forkChild);
      yield* Deferred.await(requested);
      yield* TestClock.adjust("2 seconds");
      return yield* Fiber.join(loading);
    }).pipe(
      Effect.provide(openCodeRuntimePoolTestLayer({ spawnUrls: [], killUrls: [] })),
      Effect.scoped,
    ),
  );
  expect(inventory).toEqual({
    providerList: { all: [], connected: [], default: {} },
    agents: [],
    consoleState: null,
  });
  expect(requestSignal?.aborted).toBe(true);
});

describe("toOpenCodeFileParts", () => {
  it("materializes image attachments as SDK file parts", () => {
    const attachment = {
      type: "image",
      id: "thread-attachment-image",
      name: "screenshot.png",
      mimeType: "image/png",
      sizeBytes: 12,
    } satisfies ChatAttachment;

    expect(
      toOpenCodeFileParts({
        attachments: [attachment],
        resolveAttachmentPath: () => "/tmp/synara-attachments/screenshot.png",
      }),
    ).toEqual([
      {
        type: "file",
        mime: "image/png",
        filename: "screenshot.png",
        url: pathToFileURL("/tmp/synara-attachments/screenshot.png").href,
      },
    ]);
  });

  it("leaves generic files for prompt-path projection", () => {
    const attachment = {
      type: "file",
      id: "thread-attachment-file",
      name: "notes.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      sizeBytes: 12,
    } satisfies ChatAttachment;

    expect(
      toOpenCodeFileParts({
        attachments: [attachment],
        resolveAttachmentPath: () => "/tmp/synara-attachments/notes.docx",
      }),
    ).toEqual([]);
  });
});

describe("buildOpenCodeServerProcessEnv", () => {
  it("does not override file-based config with synthetic empty config content", () => {
    const env = buildOpenCodeServerProcessEnv({
      baseEnv: {
        PATH: "/usr/bin",
      },
    });

    expect(env.OPENCODE_CONFIG_CONTENT).toBeUndefined();
    expect(env.PATH?.split(delimiter)[0]).toBe("/usr/bin");
  });

  it("preserves an explicitly configured config-content environment value", () => {
    const env = buildOpenCodeServerProcessEnv({
      baseEnv: {
        OPENCODE_CONFIG_CONTENT: '{"provider":{"openai":{}}}',
      },
    });

    expect(env.OPENCODE_CONFIG_CONTENT).toBe('{"provider":{"openai":{}}}');
  });

  it("strips inherited Synara authority from managed server processes", () => {
    const env = buildOpenCodeServerProcessEnv({
      baseEnv: {
        OPENAI_API_KEY: "provider-key",
        SYNARA_AUTH_TOKEN: "server-secret",
        SYNARA_BROWSER_USE_PIPE_PATH: "/tmp/browser.sock",
      },
    });

    expect(env.OPENAI_API_KEY).toBe("provider-key");
    expect(env.SYNARA_AUTH_TOKEN).toBeUndefined();
    expect(env.SYNARA_BROWSER_USE_PIPE_PATH).toBeUndefined();
  });

  it("scrubs ambient account config before applying a selected instance environment", () => {
    const env = buildIsolatedOpenCodeServerProcessEnv({
      instanceId: "opencode_work",
      baseEnv: {
        PATH: "/usr/bin",
        HTTPS_PROXY: "http://proxy.example",
        OPENAI_API_KEY: "ambient-account-a",
        OPENCODE_CONFIG_CONTENT: '{"provider":{"openai":{"account":"a"}}}',
      },
      environment: {
        ANTHROPIC_API_KEY: "selected-account-b",
      },
    });

    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.OPENCODE_CONFIG_CONTENT).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBe("selected-account-b");
    expect(env.PATH?.split(delimiter)[0]).toBe("/usr/bin");
    expect(env.HTTPS_PROXY).toBe("http://proxy.example");
  });

  it("appends install directories containing the CLI to PATH", () => {
    const home = mkdtempSync(join(tmpdir(), "synara-opencode-env-"));
    try {
      mkdirSync(join(home, ".opencode", "bin"), { recursive: true });
      const binary = join(home, ".opencode", "bin", "opencode");
      writeFileSync(binary, "#!/bin/sh\n");
      chmodSync(binary, 0o755);
      const env = buildOpenCodeServerProcessEnv({
        baseEnv: {
          PATH: "/usr/bin",
          HOME: home,
        },
      });
      expect(env.PATH?.split(":")).toContain(join(home, ".opencode", "bin"));
      expect(env.PATH?.startsWith("/usr/bin")).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("parseOpenCodeCliModelsOutput", () => {
  it("preserves nested provider model slugs used by OmniRoute", () => {
    const models = parseOpenCodeCliModelsOutput(
      [
        "omniroute/antigravity/gemini-3.7-flash-high",
        '  {"id":"antigravity/gemini-3.7-flash-high","name":"Gemini 3.7 Flash","providerID":"omniroute"}',
      ].join("\n"),
    );

    expect(models).toEqual([
      expect.objectContaining({
        slug: "omniroute/antigravity/gemini-3.7-flash-high",
        providerID: "omniroute",
        modelID: "antigravity/gemini-3.7-flash-high",
      }),
    ]);
  });
});

describe("OpenCodeRuntime startup diagnostics", () => {
  it.each([undefined, null, 123, "   "])("preserves SDK details with message %s", (message) => {
    const cause = Object.assign(new Error(), {
      message,
      response: { status: 503 },
      error: { message: "unavailable" },
    });
    expect(openCodeRuntimeErrorDetail(cause)).toBe('status=503 body={"message":"unavailable"}');
  });

  it("describes a message-less timeout without throwing", async () => {
    const cause = await Effect.runPromise(Effect.never.pipe(Effect.timeout(0), Effect.flip));
    expect(openCodeRuntimeErrorDetail(cause)).toBe(
      "the provider did not respond before the request timed out",
    );
  });

  it.each([true, false])(
    "uses a private model-list server only when CLI help advertises standalone support (%s)",
    async (supportsStandalone) => {
      const commands: Array<ChildProcess.StandardCommand> = [];
      const spawnerLayer = Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make((command) => {
          if (command._tag !== "StandardCommand") throw new Error("Expected a standard command");
          commands.push(command);
          const first = commands.length === 1;
          return Effect.succeed(
            mockOpenCodeServerHandle({
              stdout: first
                ? supportsStandalone
                  ? "FLAGS\n  --standalone  Run with a private server\n"
                  : ""
                : "opencode/account-model\n",
              stderr: first ? "Unrecognized flag: --verbose in command opencode models" : "",
              exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(first ? 1 : 0)),
            }),
          );
        }),
      );
      const models = await Effect.runPromise(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          return yield* runtime.listOpenCodeCliModels({
            binaryPath: "opencode",
            instanceId: "opencode_second",
            isolationRootDir: testHome,
          });
        }).pipe(Effect.provide(makeOpenCodeRuntimeLive().pipe(Layer.provide(spawnerLayer)))),
      );

      expect(commands.map((command) => command.args)).toEqual([
        ["models", "--verbose"],
        supportsStandalone ? ["models", "--standalone"] : ["models"],
      ]);
      expect(commands[0]!.options.env?.HOME).toBe(commands[1]!.options.env?.HOME);
      expect(commands[1]!.options.env?.HOME).toContain("provider-homes");
      expect(models.map((model) => model.slug)).toEqual(["opencode/account-model"]);
    },
  );

  it("wraps Windows .cmd server shims before spawning", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const spawnedCommands: Array<ChildProcess.StandardCommand> = [];

    try {
      const server = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* OpenCodeRuntime;
            return yield* runtime.startOpenCodeServerProcess({
              binaryPath: "C:\\Users\\Test User\\AppData\\Roaming\\npm\\opencode.cmd",
              hostname: "127.0.0.1",
              port: 58_123,
            });
          }),
        ).pipe(
          Effect.provide(
            makeOpenCodeRuntimeLive({
              fetchImpl: legacyProbeResponse,
              teardownProcessTree: async () => ({
                escalated: false,
                signalErrors: [],
              }),
            }).pipe(
              Layer.provide(
                mockOpenCodeServerSpawnerLayer({
                  stdout: "opencode server listening on http://127.0.0.1:58123\n",
                  stderr: "",
                  spawnedCommands,
                }),
              ),
            ),
          ),
        ),
      );

      expect(server.url).toBe("http://127.0.0.1:58123");
      expect(server.serverPassword).toMatch(/^[A-Za-z0-9_-]{32,}$/u);
      expect(spawnedCommands).toHaveLength(1);
      expect(spawnedCommands[0]).toMatchObject({
        command: resolveWindowsComSpec(),
        args: [
          "/d",
          "/s",
          "/v:off",
          "/c",
          'call "C:\\Users\\Test User\\AppData\\Roaming\\npm\\opencode.cmd" "serve" "--hostname" "127.0.0.1" "--port" "58123"',
        ],
        options: {
          shell: false,
          windowsVerbatimArguments: true,
        },
      });
      const spawnOptions = spawnedCommands[0]?.options as { env?: NodeJS.ProcessEnv } | undefined;
      expect(spawnOptions?.env?.OPENCODE_SERVER_USERNAME).toBe("opencode");
      expect(spawnOptions?.env?.OPENCODE_SERVER_PASSWORD).toBe(server.serverPassword);
    } finally {
      platformSpy.mockRestore();
    }
  });

  it("includes command and partial process output when server startup times out", async () => {
    const stdoutConsumed = Effect.runSync(Deferred.make<void>());
    const stderrConsumed = Effect.runSync(Deferred.make<void>());
    const error = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          const starting = yield* runtime
            .startOpenCodeServerProcess({
              binaryPath: "/custom/bin/opencode",
              hostname: "127.0.0.1",
              port: 58123,
              timeoutMs: 5,
            })
            .pipe(Effect.flip, Effect.forkChild);
          yield* Deferred.await(stdoutConsumed);
          yield* Deferred.await(stderrConsumed);
          yield* TestClock.adjust("5 millis");
          return yield* Fiber.join(starting);
        }),
      ).pipe(
        Effect.provide(
          Layer.merge(
            makeOpenCodeRuntimeLive({
              teardownProcessTree: async () => ({
                escalated: false,
                signalErrors: [],
              }),
            }).pipe(
              Layer.provide(
                mockOpenCodeServerSpawnerLayer({
                  stdout: "booting custom OpenCode wrapper\n",
                  stderr: "loading provider credentials\n",
                  onStdoutConsumed: Deferred.succeed(stdoutConsumed, undefined).pipe(Effect.asVoid),
                  onStderrConsumed: Deferred.succeed(stderrConsumed, undefined).pipe(Effect.asVoid),
                }),
              ),
            ),
            TestClock.layer(),
          ),
        ),
      ),
    );

    expect(OpenCodeRuntimeError.is(error)).toBe(true);
    expect(error.detail).toContain("Timed out waiting for OpenCode server start after 5ms.");
    expect(error.detail).toContain(
      "command: /custom/bin/opencode serve --hostname 127.0.0.1 --port 58123",
    );
    expect(error.detail).toContain('OpenCode ready prefix: "server listening"');
    expect(error.detail).toContain("stdout:\nbooting custom OpenCode wrapper");
    expect(error.detail).toContain("stderr:\nloading provider credentials");
  });

  it("accepts the OpenCode 2.x server startup marker", async () => {
    vi.stubEnv("OPENCODE_PASSWORD", "inherited-mismatch");
    const spawnedCommands: Array<ChildProcess.StandardCommand> = [];
    const urls: string[] = [];
    const server = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          return yield* runtime.startOpenCodeServerProcess({
            binaryPath: "opencode",
            hostname: "127.0.0.1",
            port: 58_123,
          });
        }),
      ).pipe(
        Effect.provide(
          makeOpenCodeRuntimeLive({
            fetchImpl: async (url) => {
              urls.push(String(url));
              return Response.json({ version: "2.0.25", pid: 1, urls: [] });
            },
            teardownProcessTree: async () => ({
              escalated: false,
              signalErrors: [],
            }),
          }).pipe(
            Layer.provide(
              mockOpenCodeServerSpawnerLayer({
                spawnedCommands,
                stdout: "server listening on http://127.0.0.1:58123\n",
                stderr: "",
              }),
            ),
          ),
        ),
      ),
    );

    expect(server.url).toBe("http://127.0.0.1:58123");
    expect(urls).toEqual(["http://127.0.0.1:58123/api/info"]);
    expect(spawnedCommands[0]?.options.env?.OPENCODE_PASSWORD).toBe(server.serverPassword);
    expect(server.serverPassword).not.toBe("inherited-mismatch");
  });

  it("fails startup when the server does not serve a supported V1 or V2 API", async () => {
    const error = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          return yield* runtime
            .startOpenCodeServerProcess({
              binaryPath: "opencode",
              hostname: "127.0.0.1",
              port: 58_123,
            })
            .pipe(Effect.flip);
        }),
      ).pipe(
        Effect.provide(
          makeOpenCodeRuntimeLive({
            fetchImpl: () => Promise.resolve(new Response("{}", { status: 404 })),
            teardownProcessTree: async () => ({
              escalated: false,
              signalErrors: [],
            }),
          }).pipe(
            Layer.provide(
              mockOpenCodeServerSpawnerLayer({
                stdout: "server listening on http://127.0.0.1:58123\n",
                stderr: "",
              }),
            ),
          ),
        ),
      ),
    );

    expect(OpenCodeRuntimeError.is(error)).toBe(true);
    expect(error.detail).toContain("does not serve a supported V1 or V2 API");
    expect(error.detail).toContain("GET /provider → HTTP 404");
    expect(error.detail).not.toContain("2.x");
  });

  it("retries the surface probe through a transient failure before succeeding", async () => {
    let probeCalls = 0;
    const server = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          return yield* runtime.startOpenCodeServerProcess({
            binaryPath: "opencode",
            hostname: "127.0.0.1",
            port: 58_123,
          });
        }),
      ).pipe(
        Effect.provide(
          makeOpenCodeRuntimeLive({
            fetchImpl: (url) => {
              if (String(url).endsWith("/api/info")) return legacyProbeResponse(url);
              probeCalls += 1;
              return probeCalls === 1
                ? Promise.resolve(new Response("{}", { status: 500 }))
                : legacyProbeResponse(url);
            },
            teardownProcessTree: async () => ({
              escalated: false,
              signalErrors: [],
            }),
          }).pipe(
            Layer.provide(
              mockOpenCodeServerSpawnerLayer({
                stdout: "server listening on http://127.0.0.1:58123\n",
                stderr: "",
              }),
            ),
          ),
        ),
      ),
    );

    expect(server.url).toBe("http://127.0.0.1:58123");
    expect(probeCalls).toBe(2);
  });

  it("reports a distinct probe error for non-surface statuses like 401", async () => {
    const error = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          return yield* runtime
            .startOpenCodeServerProcess({
              binaryPath: "opencode",
              hostname: "127.0.0.1",
              port: 58_123,
            })
            .pipe(Effect.flip);
        }),
      ).pipe(
        Effect.provide(
          makeOpenCodeRuntimeLive({
            fetchImpl: () => Promise.resolve(new Response("{}", { status: 401 })),
            teardownProcessTree: async () => ({
              escalated: false,
              signalErrors: [],
            }),
          }).pipe(
            Layer.provide(
              mockOpenCodeServerSpawnerLayer({
                stdout: "server listening on http://127.0.0.1:58123\n",
                stderr: "",
              }),
            ),
          ),
        ),
      ),
    );

    expect(OpenCodeRuntimeError.is(error)).toBe(true);
    expect(error.detail).toContain("rejected the server password");
    expect(error.detail).toContain("HTTP 401");
    expect(error.detail).not.toContain("2.x");
  });

  it("adds the install hint to spawn permission failures", async () => {
    const error = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          return yield* runtime
            .startOpenCodeServerProcess({
              binaryPath: "opencode",
              hostname: "127.0.0.1",
              port: 58_123,
            })
            .pipe(Effect.flip);
        }),
      ).pipe(
        Effect.provide(
          makeOpenCodeRuntimeLive({
            teardownProcessTree: async () => ({
              escalated: false,
              signalErrors: [],
            }),
          }).pipe(
            Layer.provide(
              Layer.succeed(
                ChildProcessSpawner.ChildProcessSpawner,
                ChildProcessSpawner.make(() =>
                  Effect.fail(
                    systemError({
                      _tag: "PermissionDenied",
                      module: "ChildProcess",
                      method: "spawn",
                      description: "spawn opencode: EACCES",
                    }),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );

    expect(OpenCodeRuntimeError.is(error)).toBe(true);
    expect(error.detail).toContain("install it (https://opencode.ai)");
  });

  it("redacts likely secrets from startup timeout diagnostics and causes", async () => {
    const error = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          return yield* runtime
            .startOpenCodeServerProcess({
              binaryPath: "/custom/bin/opencode",
              hostname: "127.0.0.1",
              port: 58123,
              timeoutMs: 5,
            })
            .pipe(Effect.flip);
        }),
      ).pipe(
        Effect.provide(
          makeOpenCodeRuntimeLive({
            teardownProcessTree: async () => ({
              escalated: false,
              signalErrors: [],
            }),
          }).pipe(
            Layer.provide(
              mockOpenCodeServerSpawnerLayer({
                stdout: "OPENAI_API_KEY=sk-live-123\nauth_token: token-abc\nsafe line\n",
                stderr: 'Authorization: Bearer auth-secret\nserverPassword="pw-secret"\n',
              }),
            ),
          ),
        ),
      ),
    );
    const causeJson = JSON.stringify(error.cause);

    expect(error.detail).toContain("OPENAI_API_KEY=[redacted]");
    expect(error.detail).toContain("auth_token: [redacted]");
    expect(error.detail).toContain("Authorization: Bearer [redacted]");
    expect(error.detail).toContain('serverPassword="[redacted]"');
    expect(error.detail).toContain("safe line");
    for (const secret of ["sk-live-123", "token-abc", "auth-secret", "pw-secret"]) {
      expect(error.detail).not.toContain(secret);
      expect(causeJson).not.toContain(secret);
    }
  });
});

describe("OpenCodeRuntime local server pool", () => {
  it("waits for successful Windows observer readiness before spawning a provider", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const created = Effect.runSync(Deferred.make<void>());
    let finishPreparation!: (ready: boolean) => void;
    const preparation = new Promise<boolean>((resolve) => {
      finishPreparation = resolve;
    });
    const observer = {
      capture: async () => null,
      captureWithin: async () => null,
      waitUntilReady: vi.fn(() => preparation),
      retryDelayMs: () => 0,
      dispose: vi.fn(),
    };
    const spawnedCommands: Array<ChildProcess.StandardCommand> = [];
    const teardownProcessTree = vi.fn(async () => ({ escalated: false, signalErrors: [] }));
    const layer = makeOpenCodeRuntimeLive({
      createWindowsTeardownObserver: () => {
        Effect.runSync(Deferred.succeed(created, undefined));
        return observer;
      },
      teardownProcessTree,
      fetchImpl: legacyProbeResponse,
    }).pipe(
      Layer.provide(
        mockOpenCodeServerSpawnerLayer({
          stdout: "server listening on http://127.0.0.1:59000\n",
          stderr: "",
          spawnedCommands,
        }),
      ),
    );
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* OpenCodeRuntime;
            const starting = yield* runtime
              .startOpenCodeServerProcess({ binaryPath: "opencode", port: 59_000 })
              .pipe(Effect.scoped, Effect.forkChild);
            yield* Deferred.await(created);
            expect(spawnedCommands).toHaveLength(0);
            expect(starting.pollUnsafe()).toBeUndefined();
            finishPreparation(true);
            yield* Fiber.join(starting);
            expect(observer.waitUntilReady).toHaveBeenCalledTimes(1);
            expect(spawnedCommands).toHaveLength(1);
            expect(teardownProcessTree).toHaveBeenCalledTimes(1);
            expect(observer.dispose).toHaveBeenCalledTimes(1);
          }),
        ).pipe(Effect.provide(layer)),
      );
    } finally {
      finishPreparation(false);
      platformSpy.mockRestore();
    }
  });

  it("refuses provider creation when Windows observer readiness fails", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const observer = {
      capture: async () => null,
      captureWithin: async () => null,
      waitUntilReady: vi.fn(async () => false),
      retryDelayMs: () => 0,
      dispose: vi.fn(),
    };
    const spawnedCommands: Array<ChildProcess.StandardCommand> = [];
    const teardownProcessTree = vi.fn(async () => ({ escalated: false, signalErrors: [] }));
    const layer = makeOpenCodeRuntimeLive({
      createWindowsTeardownObserver: () => observer,
      teardownProcessTree,
      fetchImpl: legacyProbeResponse,
    }).pipe(
      Layer.provide(
        mockOpenCodeServerSpawnerLayer({
          stdout: "server listening on http://127.0.0.1:59000\n",
          stderr: "",
          spawnedCommands,
        }),
      ),
    );
    try {
      const exit = await Effect.runPromiseExit(
        Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* OpenCodeRuntime;
            return yield* runtime.startOpenCodeServerProcess({
              binaryPath: "opencode",
              port: 59_000,
            });
          }),
        ).pipe(Effect.provide(layer)),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(Cause.squash(exit.cause)).toMatchObject({
          operation: "startOpenCodeServerProcess",
          detail: expect.stringContaining("Windows process observer"),
        });
      }
      expect(spawnedCommands).toHaveLength(0);
      expect(teardownProcessTree).not.toHaveBeenCalled();
      expect(observer.dispose).toHaveBeenCalledTimes(1);
    } finally {
      platformSpy.mockRestore();
    }
  });

  it("disposes pending readiness on cancellation without ever spawning a provider", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const created = Effect.runSync(Deferred.make<void>());
    let finishPreparation!: (ready: boolean) => void;
    const preparation = new Promise<boolean>((resolve) => {
      finishPreparation = resolve;
    });
    const observer = {
      capture: async () => null,
      captureWithin: async () => null,
      waitUntilReady: vi.fn(() => preparation),
      retryDelayMs: () => 0,
      dispose: vi.fn(() => finishPreparation(false)),
    };
    const spawnedCommands: Array<ChildProcess.StandardCommand> = [];
    const teardownProcessTree = vi.fn(async () => ({ escalated: false, signalErrors: [] }));
    const layer = makeOpenCodeRuntimeLive({
      createWindowsTeardownObserver: () => {
        Effect.runSync(Deferred.succeed(created, undefined));
        return observer;
      },
      teardownProcessTree,
      fetchImpl: legacyProbeResponse,
    }).pipe(
      Layer.provide(
        mockOpenCodeServerSpawnerLayer({
          stdout: "booting\n",
          stderr: "",
          spawnedCommands,
        }),
      ),
    );
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* OpenCodeRuntime;
            const starting = yield* runtime
              .startOpenCodeServerProcess({ binaryPath: "opencode", port: 59_000 })
              .pipe(Effect.scoped, Effect.forkChild);
            yield* Deferred.await(created);
            yield* Fiber.interrupt(starting);
            finishPreparation(true);
            yield* Effect.yieldNow;
            expect(spawnedCommands).toHaveLength(0);
            expect(teardownProcessTree).not.toHaveBeenCalled();
            expect(observer.dispose).toHaveBeenCalledTimes(1);
          }),
        ).pipe(Effect.provide(layer)),
      );
    } finally {
      finishPreparation(false);
      platformSpy.mockRestore();
    }
  });

  it("bounds Windows readiness by the existing startup budget before provider creation", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const created = Effect.runSync(Deferred.make<void>());
    const observer = {
      capture: async () => null,
      captureWithin: async () => null,
      waitUntilReady: vi.fn(() => new Promise<boolean>(() => {})),
      retryDelayMs: () => 0,
      dispose: vi.fn(),
    };
    const spawnedCommands: Array<ChildProcess.StandardCommand> = [];
    const teardownProcessTree = vi.fn(async () => ({ escalated: false, signalErrors: [] }));
    const layer = Layer.merge(
      makeOpenCodeRuntimeLive({
        createWindowsTeardownObserver: () => {
          Effect.runSync(Deferred.succeed(created, undefined));
          return observer;
        },
        teardownProcessTree,
        fetchImpl: legacyProbeResponse,
      }).pipe(
        Layer.provide(
          mockOpenCodeServerSpawnerLayer({ stdout: "booting\n", stderr: "", spawnedCommands }),
        ),
      ),
      TestClock.layer(),
    );
    try {
      const exit = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* OpenCodeRuntime;
            const starting = yield* runtime
              .startOpenCodeServerProcess({ binaryPath: "opencode", port: 59_000, timeoutMs: 100 })
              .pipe(Effect.scoped, Effect.forkChild);
            yield* Deferred.await(created);
            yield* TestClock.adjust("99 millis");
            expect(starting.pollUnsafe()).toBeUndefined();
            yield* TestClock.adjust("1 millis");
            return yield* Fiber.await(starting);
          }),
        ).pipe(Effect.provide(layer)),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(Cause.squash(exit.cause)).toMatchObject({
          operation: "startOpenCodeServerProcess",
          detail: expect.stringContaining("Windows process observer"),
        });
      }
      expect(spawnedCommands).toHaveLength(0);
      expect(teardownProcessTree).not.toHaveBeenCalled();
      expect(observer.dispose).toHaveBeenCalledTimes(1);
    } finally {
      platformSpy.mockRestore();
    }
  });

  it("charges successful Windows preparation to the existing server readiness budget", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const preparing = Effect.runSync(Deferred.make<void>());
    const spawned = Effect.runSync(Deferred.make<void>());
    let finishPreparation!: (ready: boolean) => void;
    const preparation = new Promise<boolean>((resolve) => {
      finishPreparation = resolve;
    });
    const observer = {
      capture: async () => null,
      captureWithin: async () => null,
      waitUntilReady: vi.fn(() => {
        Effect.runSync(Deferred.succeed(preparing, undefined));
        return preparation;
      }),
      retryDelayMs: () => 0,
      dispose: vi.fn(),
    };
    const teardownProcessTree = vi.fn(async () => ({ escalated: false, signalErrors: [] }));
    const layer = Layer.merge(
      makeOpenCodeRuntimeLive({
        createWindowsTeardownObserver: () => observer,
        teardownProcessTree,
        fetchImpl: legacyProbeResponse,
      }).pipe(
        Layer.provide(
          Layer.succeed(
            ChildProcessSpawner.ChildProcessSpawner,
            ChildProcessSpawner.make(() =>
              Effect.sync(() => {
                Effect.runSync(Deferred.succeed(spawned, undefined));
                return mockOpenCodeServerHandle({ stdout: "booting\n", stderr: "" });
              }),
            ),
          ),
        ),
      ),
      TestClock.layer(),
    );
    try {
      const exit = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* OpenCodeRuntime;
            const starting = yield* runtime
              .startOpenCodeServerProcess({ binaryPath: "opencode", port: 59_000, timeoutMs: 100 })
              .pipe(Effect.scoped, Effect.forkChild);
            yield* Deferred.await(preparing);
            yield* TestClock.adjust("80 millis");
            finishPreparation(true);
            yield* Deferred.await(spawned);
            yield* TestClock.adjust("19 millis");
            expect(starting.pollUnsafe()).toBeUndefined();
            yield* TestClock.adjust("1 millis");
            return yield* Fiber.await(starting);
          }),
        ).pipe(Effect.provide(layer)),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(Cause.squash(exit.cause)).toMatchObject({
          operation: "startOpenCodeServerProcess",
          detail: expect.stringContaining(
            "Timed out waiting for OpenCode server start after 100ms",
          ),
        });
      }
      expect(teardownProcessTree).toHaveBeenCalledTimes(1);
      expect(observer.dispose).toHaveBeenCalledTimes(1);
    } finally {
      finishPreparation(false);
      platformSpy.mockRestore();
    }
  });

  it("disposes a ready Windows observer when the provider fails to spawn", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const observer = {
      capture: async () => null,
      captureWithin: async () => null,
      waitUntilReady: vi.fn(async () => true),
      retryDelayMs: () => 0,
      dispose: vi.fn(),
    };
    const spawnFailure = systemError({
      _tag: "PermissionDenied",
      module: "ChildProcess",
      method: "spawn",
      description: "spawn opencode: EACCES",
    });
    const teardownProcessTree = vi.fn(async () => ({ escalated: false, signalErrors: [] }));
    const layer = makeOpenCodeRuntimeLive({
      createWindowsTeardownObserver: () => observer,
      teardownProcessTree,
      fetchImpl: legacyProbeResponse,
    }).pipe(
      Layer.provide(
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.fail(spawnFailure)),
        ),
      ),
    );
    try {
      const exit = await Effect.runPromiseExit(
        Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* OpenCodeRuntime;
            return yield* runtime.startOpenCodeServerProcess({
              binaryPath: "opencode",
              port: 59_000,
            });
          }),
        ).pipe(Effect.provide(layer)),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(Cause.squash(exit.cause)).toMatchObject({
          operation: "startOpenCodeServerProcess",
          cause: spawnFailure,
        });
      }
      expect(observer.waitUntilReady).toHaveBeenCalledTimes(1);
      expect(teardownProcessTree).not.toHaveBeenCalled();
      expect(observer.dispose).toHaveBeenCalledTimes(1);
    } finally {
      platformSpy.mockRestore();
    }
  });

  it("preserves an initialization error and releases its observer without spawning", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const originalFailure = new Error("controlled initialization failure");
    const observer = {
      capture: async () => null,
      captureWithin: async () => null,
      waitUntilReady: vi.fn(async () => {
        throw originalFailure;
      }),
      retryDelayMs: () => 0,
      dispose: vi.fn(),
    };
    const spawnedCommands: Array<ChildProcess.StandardCommand> = [];
    const teardownProcessTree = vi.fn(async () => ({ escalated: false, signalErrors: [] }));
    const layer = makeOpenCodeRuntimeLive({
      createWindowsTeardownObserver: () => observer,
      teardownProcessTree,
      fetchImpl: legacyProbeResponse,
    }).pipe(
      Layer.provide(
        mockOpenCodeServerSpawnerLayer({
          stdout: "server listening on http://127.0.0.1:59000\n",
          stderr: "",
          spawnedCommands,
        }),
      ),
    );
    try {
      const exit = await Effect.runPromiseExit(
        Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* OpenCodeRuntime;
            return yield* runtime.startOpenCodeServerProcess({
              binaryPath: "opencode",
              port: 59_000,
            });
          }),
        ).pipe(Effect.provide(layer)),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(Cause.squash(exit.cause)).toMatchObject({
          operation: "startOpenCodeServerProcess",
          cause: originalFailure,
        });
      }
      expect(spawnedCommands).toHaveLength(0);
      expect(teardownProcessTree).not.toHaveBeenCalled();
      expect(observer.dispose).toHaveBeenCalledTimes(1);
    } finally {
      platformSpy.mockRestore();
    }
  });

  it("retains the prepared Windows observer until owned teardown settles", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const observer: TeardownProcessChildrenSnapshotObserver = {
      capture: async () => null,
      captureWithin: async () => null,
      retryDelayMs: () => 0,
      dispose: vi.fn(),
    };
    const createWindowsTeardownObserver = vi.fn(() => observer);
    const teardownStarted = Effect.runSync(Deferred.make<void>());
    const exitProof = Effect.runSync(Deferred.make<void>());
    const teardownProcessTree = vi.fn<
      NonNullable<OpenCodeRuntimeLiveOptions["teardownProcessTree"]>
    >(async (_input, dependencies) => {
      expect(dependencies?.windowsProcessSnapshotObserver).toBe(observer);
      expect(observer.dispose).not.toHaveBeenCalled();
      Effect.runSync(Deferred.succeed(teardownStarted, undefined));
      await Effect.runPromise(Deferred.await(exitProof));
      return { escalated: false, signalErrors: [] };
    });
    const layer = makeOpenCodeRuntimeLive({
      createWindowsTeardownObserver,
      teardownProcessTree,
      fetchImpl: legacyProbeResponse,
    }).pipe(
      Layer.provide(
        mockOpenCodeServerSpawnerLayer({
          stdout: "server listening on http://127.0.0.1:59000\n",
          stderr: "",
        }),
      ),
    );
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* OpenCodeRuntime;
            const serverScope = yield* Scope.make();
            yield* runtime
              .startOpenCodeServerProcess({ binaryPath: "opencode", port: 59_000 })
              .pipe(Effect.provideService(Scope.Scope, serverScope));
            expect(createWindowsTeardownObserver).toHaveBeenCalledTimes(1);
            expect(observer.dispose).not.toHaveBeenCalled();
            const closing = yield* Scope.close(serverScope, Exit.void).pipe(Effect.forkChild);
            yield* Effect.gen(function* () {
              yield* Deferred.await(teardownStarted);
              expect(closing.pollUnsafe()).toBeUndefined();
              expect(observer.dispose).not.toHaveBeenCalled();
            }).pipe(Effect.ensuring(Deferred.succeed(exitProof, undefined)));
            yield* Fiber.join(closing);
            expect(observer.dispose).toHaveBeenCalledTimes(1);
          }),
        ).pipe(Effect.provide(layer)),
      );
    } finally {
      platformSpy.mockRestore();
    }
    expect(teardownProcessTree).toHaveBeenCalledTimes(1);
  });

  it("disposes the Windows observer after failed teardown and preserves the original cause", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const observer: TeardownProcessChildrenSnapshotObserver = {
      capture: async () => null,
      captureWithin: async () => null,
      retryDelayMs: () => 0,
      dispose: vi.fn(),
    };
    const originalFailure = new Error("controlled owned process exit remains unproven");
    const layer = makeOpenCodeRuntimeLive({
      createWindowsTeardownObserver: () => observer,
      teardownProcessTree: async () => {
        throw originalFailure;
      },
      fetchImpl: legacyProbeResponse,
    }).pipe(
      Layer.provide(
        mockOpenCodeServerSpawnerLayer({
          stdout: "server listening on http://127.0.0.1:59000\n",
          stderr: "",
        }),
      ),
    );
    try {
      const exit = await Effect.runPromiseExit(
        Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* OpenCodeRuntime;
            yield* runtime.startOpenCodeServerProcess({ binaryPath: "opencode", port: 59_000 });
          }),
        ).pipe(Effect.provide(layer)),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(Cause.squash(exit.cause)).toMatchObject({
          operation: "stopOpenCodeServerProcess",
          cause: originalFailure,
        });
      }
      expect(observer.dispose).toHaveBeenCalledTimes(1);
    } finally {
      platformSpy.mockRestore();
    }
  });

  it("disposes its prepared Windows observer when startup is interrupted", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const observer: TeardownProcessChildrenSnapshotObserver = {
      capture: async () => null,
      captureWithin: async () => null,
      retryDelayMs: () => 0,
      dispose: vi.fn(),
    };
    const prepared = Effect.runSync(Deferred.make<void>());
    const spawned = Effect.runSync(Deferred.make<void>());
    const teardownProcessTree = vi.fn(async () => ({ escalated: false, signalErrors: [] }));
    const layer = makeOpenCodeRuntimeLive({
      createWindowsTeardownObserver: () => {
        Effect.runSync(Deferred.succeed(prepared, undefined));
        return observer;
      },
      teardownProcessTree,
      fetchImpl: legacyProbeResponse,
    }).pipe(
      Layer.provide(
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() =>
            Effect.sync(() => {
              Effect.runSync(Deferred.succeed(spawned, undefined));
              return mockOpenCodeServerHandle({ stdout: "booting\n", stderr: "" });
            }),
          ),
        ),
      ),
    );
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* OpenCodeRuntime;
            const starting = yield* runtime
              .startOpenCodeServerProcess({ binaryPath: "opencode", port: 59_000 })
              .pipe(Effect.scoped, Effect.forkChild);
            yield* Deferred.await(prepared);
            // Preparation now precedes spawn; keep this original case at its
            // post-spawn cancellation boundary and preserve both cleanup assertions.
            yield* Deferred.await(spawned);
            yield* Fiber.interrupt(starting);
            expect(teardownProcessTree).toHaveBeenCalledTimes(1);
            expect(observer.dispose).toHaveBeenCalledTimes(1);
          }),
        ).pipe(Effect.provide(layer)),
      );
    } finally {
      platformSpy.mockRestore();
    }
  });

  it("retains one Windows observer across the warm pool and does not prepare external servers", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const observer: TeardownProcessChildrenSnapshotObserver = {
      capture: async () => null,
      captureWithin: async () => null,
      retryDelayMs: () => 0,
      dispose: vi.fn(),
    };
    const createWindowsTeardownObserver = vi.fn(() => observer);
    const state = { spawnUrls: [] as string[], killUrls: [] as string[] };
    const teardownProcessTree = vi.fn(async () => {
      expect(observer.dispose).not.toHaveBeenCalled();
      return { escalated: false, signalErrors: [] };
    });
    const layer = Layer.merge(
      makeOpenCodeRuntimeLive({
        createWindowsTeardownObserver,
        teardownProcessTree,
        fetchImpl: legacyProbeResponse,
        netService: {
          canListenOnHost: () => Effect.succeed(true),
          isPortAvailableOnLoopback: () => Effect.succeed(true),
          reserveLoopbackPort: () => Effect.succeed(59_000),
          findAvailablePort: () => Effect.succeed(59_000),
        },
      }).pipe(Layer.provide(mockPooledOpenCodeServerSpawnerLayer(state))),
      TestClock.layer(),
    );
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* OpenCodeRuntime;
            const external = yield* runtime.connectToOpenCodeServer({
              binaryPath: "opencode",
              serverUrl: "http://127.0.0.1:9999",
            });
            expect(external.external).toBe(true);
            expect(createWindowsTeardownObserver).not.toHaveBeenCalled();
            const firstScope = yield* Scope.make();
            const first = yield* runtime
              .connectToOpenCodeServer({ binaryPath: "opencode" })
              .pipe(Effect.provideService(Scope.Scope, firstScope));
            expect(createWindowsTeardownObserver).toHaveBeenCalledTimes(1);
            yield* Scope.close(firstScope, Exit.void);
            yield* advanceOpenCodePoolAlmostToIdle;
            expect(observer.dispose).not.toHaveBeenCalled();
            const secondScope = yield* Scope.make();
            const second = yield* runtime
              .connectToOpenCodeServer({ binaryPath: "opencode" })
              .pipe(Effect.provideService(Scope.Scope, secondScope));
            expect(second.url).toBe(first.url);
            expect(createWindowsTeardownObserver).toHaveBeenCalledTimes(1);
            yield* Scope.close(secondScope, Exit.void);
            yield* advanceOpenCodePoolIdleClock;
            expect(teardownProcessTree).toHaveBeenCalledTimes(1);
            expect(observer.dispose).toHaveBeenCalledTimes(1);
          }),
        ).pipe(Effect.provide(layer)),
      );
    } finally {
      platformSpy.mockRestore();
    }
  });

  it("keeps server scope closure pending until process-tree exit is proven", async () => {
    let proveExit: (() => void) | undefined;
    const exitProof = new Promise<void>((resolve) => {
      proveExit = resolve;
    });
    let teardownCalls = 0;
    const layer = makeOpenCodeRuntimeLive({
      netService: {
        canListenOnHost: () => Effect.succeed(true),
        isPortAvailableOnLoopback: () => Effect.succeed(true),
        reserveLoopbackPort: () => Effect.succeed(59_000),
        findAvailablePort: () => Effect.succeed(59_000),
      },
      fetchImpl: legacyProbeResponse,
      teardownProcessTree: async ({ rootPid }) => {
        teardownCalls += 1;
        expect(rootPid).toBe(0x7fff_fffe);
        await exitProof;
        return { escalated: false, signalErrors: [] };
      },
    }).pipe(
      Layer.provide(
        mockOpenCodeServerSpawnerLayer({
          stdout: "opencode server listening on http://127.0.0.1:59000\n",
          stderr: "",
        }),
      ),
    );

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          const serverScope = yield* Scope.make("sequential");
          yield* runtime
            .startOpenCodeServerProcess({ binaryPath: "opencode" })
            .pipe(Effect.provideService(Scope.Scope, serverScope));

          const closing = yield* Scope.close(serverScope, Exit.void).pipe(Effect.forkChild);
          yield* Effect.yieldNow;
          expect(teardownCalls).toBe(1);
          expect(closing.pollUnsafe()).toBeUndefined();

          proveExit?.();
          yield* Fiber.join(closing);
        }),
      ).pipe(Effect.provide(layer)),
    );
  });

  it("reuses a local server while scoped sessions are active and closes it after idling", async () => {
    const state = { spawnUrls: [] as Array<string>, killUrls: [] as Array<string> };

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          const firstScope = yield* Scope.make();
          const secondScope = yield* Scope.make();

          const first = yield* runtime
            .connectToOpenCodeServer({ binaryPath: "opencode" })
            .pipe(Effect.provideService(Scope.Scope, firstScope));
          const second = yield* runtime
            .connectToOpenCodeServer({ binaryPath: "opencode" })
            .pipe(Effect.provideService(Scope.Scope, secondScope));

          expect(first.external).toBe(false);
          expect(first.url).toBe(second.url);
          expect(state.spawnUrls).toEqual(["http://127.0.0.1:59000"]);

          yield* Scope.close(firstScope, Exit.void);
          yield* advanceOpenCodePoolIdleClock;
          expect(state.killUrls).toEqual([]);
          expect(yield* first.poolEntryState!).toBe("serving");

          yield* Scope.close(secondScope, Exit.void);
          yield* advanceOpenCodePoolIdleClock;
          expect(state.killUrls).toEqual(["http://127.0.0.1:59000"]);
          // The idle close proved the tree exited; released callers can see it.
          expect(yield* first.poolEntryState!).toBe("stopped");

          const thirdScope = yield* Scope.make();
          const third = yield* runtime
            .connectToOpenCodeServer({ binaryPath: "opencode" })
            .pipe(Effect.provideService(Scope.Scope, thirdScope));
          expect(third.url).toBe("http://127.0.0.1:59001");
          expect(state.spawnUrls).toEqual(["http://127.0.0.1:59000", "http://127.0.0.1:59001"]);
          // The same key now maps to a new entry; the retired one keeps its proof.
          expect(yield* third.poolEntryState!).toBe("serving");
          expect(yield* first.poolEntryState!).toBe("stopped");
          yield* Scope.close(thirdScope, Exit.void);
        }),
      ).pipe(Effect.provide(openCodeRuntimePoolTestLayer(state))),
    );
  });

  it("isolates same-cwd owners and closes private servers immediately on release", async () => {
    const state = { spawnUrls: [] as Array<string>, killUrls: [] as Array<string> };

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          const firstScope = yield* Scope.make();
          const secondScope = yield* Scope.make();
          const first = yield* runtime
            .connectToOpenCodeServer({
              binaryPath: "opencode",
              cwd: "/repo",
              poolIsolationKey: "synara-thread-a",
            })
            .pipe(Effect.provideService(Scope.Scope, firstScope));
          const second = yield* runtime
            .connectToOpenCodeServer({
              binaryPath: "opencode",
              cwd: "/repo",
              poolIsolationKey: "synara-thread-b",
            })
            .pipe(Effect.provideService(Scope.Scope, secondScope));

          expect(first.url).not.toBe(second.url);
          expect(state.spawnUrls).toEqual(["http://127.0.0.1:59000", "http://127.0.0.1:59001"]);

          yield* Scope.close(firstScope, Exit.void);
          expect(state.killUrls).toEqual(["http://127.0.0.1:59000"]);
          yield* Scope.close(secondScope, Exit.void);
          expect(state.killUrls).toEqual(["http://127.0.0.1:59000", "http://127.0.0.1:59001"]);
        }),
      ).pipe(Effect.provide(openCodeRuntimePoolTestLayer(state))),
    );
  });

  it("detaches a pooled server whose exit proof fails so the next acquire starts fresh", async () => {
    const state = { spawnUrls: [] as Array<string>, killUrls: [] as Array<string> };
    const processUrls = new Map<number, string>();
    const unprovenUrl = "http://127.0.0.1:59000";
    const layer = Layer.merge(
      makeOpenCodeRuntimeLive({
        netService: {
          canListenOnHost: () => Effect.succeed(true),
          isPortAvailableOnLoopback: () => Effect.succeed(true),
          reserveLoopbackPort: () => Effect.succeed(59_000),
          findAvailablePort: () => Effect.succeed(59_000),
        },
        fetchImpl: legacyProbeResponse,
        teardownProcessTree: async ({ rootPid }) => {
          const url = processUrls.get(rootPid);
          if (url) state.killUrls.push(url);
          if (url === unprovenUrl) {
            throw new ProviderProcessExitUnprovenError({
              rootPid,
              rootExited: true,
              remainingDescendantPids: null,
              captureComplete: false,
              captureError: "ps failed: timed out",
            });
          }
          return { escalated: false, signalErrors: [] };
        },
      }).pipe(Layer.provide(mockPooledOpenCodeServerSpawnerLayer({ ...state, processUrls }))),
      TestClock.layer(),
    );

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          const firstScope = yield* Scope.make();
          const first = yield* runtime
            .connectToOpenCodeServer({
              binaryPath: "opencode",
              cwd: "/repo",
              poolIsolationKey: "synara-thread-unproven",
            })
            .pipe(Effect.provideService(Scope.Scope, firstScope));

          // The unproven teardown still surfaces to the caller.
          const closeExit = yield* Effect.exit(Scope.close(firstScope, Exit.void));
          expect(Exit.isFailure(closeExit)).toBe(true);
          expect(yield* first.poolEntryState!).toBe("stop-unproven");

          // It must not stay registered: a closed, half-released entry would make
          // every later session start fail on the same unprovable tree.
          const secondScope = yield* Scope.make();
          const second = yield* runtime
            .connectToOpenCodeServer({
              binaryPath: "opencode",
              cwd: "/repo",
              poolIsolationKey: "synara-thread-unproven",
            })
            .pipe(Effect.provideService(Scope.Scope, secondScope));
          expect(second.url).toBe("http://127.0.0.1:59001");
          expect(state.spawnUrls).toEqual(["http://127.0.0.1:59000", "http://127.0.0.1:59001"]);
          yield* Scope.close(secondScope, Exit.void);
        }),
      ).pipe(Effect.provide(layer)),
    );
  });

  it("detaches a pooled server from the exit watcher when its exit proof fails", async () => {
    const state = { spawnUrls: [] as Array<string>, killUrls: [] as Array<string> };
    const messages: string[] = [];
    const logger = Logger.make(({ message }) => messages.push(JSON.stringify(message)));
    const processUrls = new Map<number, string>();
    const unprovenUrl = "http://127.0.0.1:59000";
    const serverExit = Deferred.makeUnsafe<ChildProcessSpawner.ExitCode>();
    const layer = Layer.merge(
      makeOpenCodeRuntimeLive({
        netService: {
          canListenOnHost: () => Effect.succeed(true),
          isPortAvailableOnLoopback: () => Effect.succeed(true),
          reserveLoopbackPort: () => Effect.succeed(59_000),
          findAvailablePort: () => Effect.succeed(59_000),
        },
        fetchImpl: legacyProbeResponse,
        teardownProcessTree: async ({ rootPid }) => {
          const url = processUrls.get(rootPid);
          if (url) state.killUrls.push(url);
          if (url === unprovenUrl) {
            throw new ProviderProcessExitUnprovenError({
              rootPid,
              rootExited: true,
              remainingDescendantPids: null,
              captureComplete: false,
              captureError: "ps failed: timed out",
            });
          }
          return { escalated: false, signalErrors: [] };
        },
      }).pipe(
        Layer.provide(
          mockPooledOpenCodeServerSpawnerLayer({
            ...state,
            processUrls,
            serverExits: [Deferred.await(serverExit)],
          }),
        ),
      ),
      TestClock.layer(),
    );

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          const firstScope = yield* Scope.make();
          const first = yield* runtime
            .connectToOpenCodeServer({
              binaryPath: "opencode",
              cwd: "/repo",
              poolIsolationKey: "synara-thread-watcher",
            })
            .pipe(Effect.provideService(Scope.Scope, firstScope));

          // The server process exits on its own. The watcher cannot prove the tree
          // stopped, so it must still drop the entry instead of keeping a dead one.
          yield* Deferred.succeed(serverExit, ChildProcessSpawner.ExitCode(0));
          yield* Effect.forEach([1, 2, 3], () => Effect.yieldNow, { discard: true });
          expect(yield* first.poolEntryState!).toBe("stop-unproven");

          const secondScope = yield* Scope.make();
          const second = yield* runtime
            .connectToOpenCodeServer({
              binaryPath: "opencode",
              cwd: "/repo",
              poolIsolationKey: "synara-thread-watcher",
            })
            .pipe(Effect.provideService(Scope.Scope, secondScope));
          expect(second.url).toBe("http://127.0.0.1:59001");
          expect(state.spawnUrls).toEqual(["http://127.0.0.1:59000", "http://127.0.0.1:59001"]);
          // The exit watcher must not hide the failed proof from the owner.
          const firstClose = yield* Effect.exit(Scope.close(firstScope, Exit.void));
          expect(Exit.isFailure(firstClose)).toBe(true);
          if (Exit.isFailure(firstClose)) {
            expect(Cause.squash(firstClose.cause)).toMatchObject({
              operation: "stopOpenCodeServerProcess",
            });
          }
          yield* Scope.close(secondScope, Exit.void);
        }),
      ).pipe(
        Effect.provide(
          layer.pipe(Layer.provideMerge(Logger.layer([logger], { mergeWithExisting: false }))),
        ),
      ),
    );
    const warning = messages.find((message) => message.includes("without process-exit proof"));
    expect(warning).toContain("ps failed: timed out");
    expect(warning).not.toContain(unprovenUrl);
  });

  it.each([
    ["snapshot taken after the root exited", false, "root-stopped"],
    ["snapshot taken while the root ran", true, "stopped"],
  ] as const)(
    "reports a pool entry the exit watcher retired with a %s",
    async (_case, capturedBeforeRootExit, expectedState) => {
      const state = { spawnUrls: [] as Array<string>, killUrls: [] as Array<string> };
      const processUrls = new Map<number, string>();
      const serverExit = Deferred.makeUnsafe<ChildProcessSpawner.ExitCode>();
      const layer = Layer.merge(
        makeOpenCodeRuntimeLive({
          netService: {
            canListenOnHost: () => Effect.succeed(true),
            isPortAvailableOnLoopback: () => Effect.succeed(true),
            reserveLoopbackPort: () => Effect.succeed(59_000),
            findAvailablePort: () => Effect.succeed(59_000),
          },
          fetchImpl: legacyProbeResponse,
          teardownProcessTree: async ({ rootPid }) => {
            const url = processUrls.get(rootPid);
            if (url) state.killUrls.push(url);
            return { escalated: false, signalErrors: [], capturedBeforeRootExit };
          },
        }).pipe(
          Layer.provide(
            mockPooledOpenCodeServerSpawnerLayer({
              ...state,
              processUrls,
              serverExits: [Deferred.await(serverExit)],
            }),
          ),
        ),
        TestClock.layer(),
      );

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* OpenCodeRuntime;
            const scope = yield* Scope.make();
            const connection = yield* runtime
              .connectToOpenCodeServer({ binaryPath: "opencode", cwd: "/repo" })
              .pipe(Effect.provideService(Scope.Scope, scope));
            expect(yield* connection.poolEntryState!).toBe("serving");

            yield* Deferred.succeed(serverExit, ChildProcessSpawner.ExitCode(0));
            yield* Effect.forEach([1, 2, 3], () => Effect.yieldNow, { discard: true });

            // Only a snapshot taken before the root exited proves the whole tree.
            expect(yield* connection.poolEntryState!).toBe(expectedState);
            expect(state.killUrls).toEqual(["http://127.0.0.1:59000"]);
            yield* Scope.close(scope, Exit.void);
          }),
        ).pipe(Effect.provide(layer)),
      );
    },
  );

  it("retains failed exit proofs after retiring the rest of the server pool", async () => {
    const state = { spawnUrls: [] as Array<string>, killUrls: [] as Array<string> };
    const firstFailure = new Error("The checkout did not prove process exit.");
    const secondFailure = new Error("The checkout did not prove process exit.");
    const layer = openCodeRuntimePoolTestLayer(state, (url) => {
      if (url === "http://127.0.0.1:59000") throw firstFailure;
      if (url === "http://127.0.0.1:59001") throw secondFailure;
    });
    const exit = await Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          for (const directory of ["first", "second", "third"]) {
            yield* runtime.connectToOpenCodeServer({
              binaryPath: "opencode",
              cwd: join(testHome, directory),
            });
          }
        }),
      ).pipe(Effect.provide(layer)),
    );

    expect(state.killUrls).toEqual(state.spawnUrls);
    expect(state.spawnUrls).toHaveLength(3);
    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const defects = exit.cause.reasons.filter(Cause.isDieReason).map((reason) => reason.defect);
      expect(defects).toEqual([
        expect.objectContaining({ operation: "stopOpenCodeServerProcess", cause: firstFailure }),
        expect.objectContaining({ operation: "stopOpenCodeServerProcess", cause: secondFailure }),
      ]);
      expect(OpenCodeRuntimeError.is(defects[0]) && defects[0].cause).toBe(firstFailure);
      expect(OpenCodeRuntimeError.is(defects[1]) && defects[1].cause).toBe(secondFailure);
    }
  });

  it("reports teardown proof failure alongside a failure during managed startup", async () => {
    const teardownFailure = new Error("The test process tree did not prove exit.");
    const layer = makeOpenCodeRuntimeLive({
      fetchImpl: () => Promise.resolve(new Response("{}", { status: 404 })),
      teardownProcessTree: async () => {
        throw teardownFailure;
      },
    }).pipe(
      Layer.provide(
        mockOpenCodeServerSpawnerLayer({
          stdout: "server listening on http://127.0.0.1:59000\n",
          stderr: "",
        }),
      ),
    );

    const exit = await Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          yield* runtime.connectToOpenCodeServer({ binaryPath: "opencode", port: 59_000 });
        }),
      ).pipe(Effect.provide(layer)),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(exit.cause.reasons.filter(Cause.isFailReason).map((reason) => reason.error)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ operation: "startOpenCodeServerProcess" }),
        ]),
      );
      expect(exit.cause.reasons.filter(Cause.isDieReason).map((reason) => reason.defect)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            operation: "stopOpenCodeServerProcess",
            cause: teardownFailure,
          }),
        ]),
      );
    }
  });

  it("does not spawn or pool when an external OpenCode server URL is configured", async () => {
    const state = { spawnUrls: [] as Array<string>, killUrls: [] as Array<string> };

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          const connection = yield* runtime.connectToOpenCodeServer({
            binaryPath: "opencode",
            serverUrl: " http://127.0.0.1:9999 ",
          });

          expect(connection).toMatchObject({
            url: "http://127.0.0.1:9999",
            exitCode: null,
            external: true,
          });
          expect(state.spawnUrls).toEqual([]);
          expect(state.killUrls).toEqual([]);
        }),
      ).pipe(Effect.provide(openCodeRuntimePoolTestLayer(state))),
    );
  });

  it("keeps the warm server alive when a new session starts before idle expiry", async () => {
    const state = { spawnUrls: [] as Array<string>, killUrls: [] as Array<string> };

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          const firstScope = yield* Scope.make();
          const first = yield* runtime
            .connectToOpenCodeServer({ binaryPath: "opencode" })
            .pipe(Effect.provideService(Scope.Scope, firstScope));

          yield* Scope.close(firstScope, Exit.void);
          yield* advanceOpenCodePoolAlmostToIdle;

          const secondScope = yield* Scope.make();
          const second = yield* runtime
            .connectToOpenCodeServer({ binaryPath: "opencode" })
            .pipe(Effect.provideService(Scope.Scope, secondScope));

          expect(second.url).toBe(first.url);
          expect(state.spawnUrls).toEqual(["http://127.0.0.1:59000"]);

          yield* advanceOpenCodePoolIdleClock;
          expect(state.killUrls).toEqual([]);

          yield* Scope.close(secondScope, Exit.void);
          yield* advanceOpenCodePoolIdleClock;
          expect(state.killUrls).toEqual(["http://127.0.0.1:59000"]);
        }),
      ).pipe(Effect.provide(openCodeRuntimePoolTestLayer(state))),
    );
  });

  it("keeps incompatible local server keys separate", async () => {
    const state = { spawnUrls: [] as Array<string>, killUrls: [] as Array<string> };

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          const firstScope = yield* Scope.make();
          const secondScope = yield* Scope.make();

          const defaultServer = yield* runtime
            .connectToOpenCodeServer({ binaryPath: "opencode" })
            .pipe(Effect.provideService(Scope.Scope, firstScope));
          const customServer = yield* runtime
            .connectToOpenCodeServer({ binaryPath: "/custom/bin/opencode" })
            .pipe(Effect.provideService(Scope.Scope, secondScope));

          expect(defaultServer.url).toBe("http://127.0.0.1:59000");
          expect(customServer.url).toBe("http://127.0.0.1:59001");
          expect(state.spawnUrls).toEqual(["http://127.0.0.1:59000", "http://127.0.0.1:59001"]);

          yield* Scope.close(firstScope, Exit.void);
          yield* Scope.close(secondScope, Exit.void);
        }),
      ).pipe(Effect.provide(openCodeRuntimePoolTestLayer(state))),
    );
  });

  it("keeps custom Synara account roots separate in the managed pool", async () => {
    const state = { spawnUrls: [] as string[], killUrls: [] as string[] };
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          const firstScope = yield* Scope.make();
          const secondScope = yield* Scope.make();
          const first = yield* runtime
            .connectToOpenCodeServer({
              binaryPath: "opencode",
              instanceId: "opencode_work",
              homeDir: "/home/user",
              isolationRootDir: "/tmp/synara-state-a",
            })
            .pipe(Effect.provideService(Scope.Scope, firstScope));
          const second = yield* runtime
            .connectToOpenCodeServer({
              binaryPath: "opencode",
              instanceId: "opencode_work",
              homeDir: "/home/user",
              isolationRootDir: "/tmp/synara-state-b",
            })
            .pipe(Effect.provideService(Scope.Scope, secondScope));
          expect(first.url).not.toBe(second.url);
          yield* Scope.close(firstScope, Exit.void);
          yield* Scope.close(secondScope, Exit.void);
        }),
      ).pipe(Effect.provide(openCodeRuntimePoolTestLayer(state))),
    );
  });

  it.each([
    { displayName: "OpenCode", binaryPath: "opencode", cliSpec: OPENCODE_CLI_SPEC },
    { displayName: "Kilo", binaryPath: "kilo", cliSpec: KILO_CLI_SPEC },
  ])(
    "$displayName does not reuse an ambient server for an explicit empty environment, or vice versa",
    async ({ binaryPath, cliSpec }) => {
      const previousOpenAiKey = process.env.OPENAI_API_KEY;
      process.env.OPENAI_API_KEY = "ambient-account-a";

      try {
        for (const firstUsesEmptyEnvironment of [false, true]) {
          const state = {
            spawnUrls: [] as Array<string>,
            spawnEnvironments: [] as Array<NodeJS.ProcessEnv | undefined>,
            killUrls: [] as Array<string>,
            readyPrefix: cliSpec.serverReadyPrefix,
          };

          await Effect.runPromise(
            Effect.scoped(
              Effect.gen(function* () {
                const runtime = yield* OpenCodeRuntime;
                const firstScope = yield* Scope.make();
                const secondScope = yield* Scope.make();
                const first = yield* runtime
                  .connectToOpenCodeServer({
                    binaryPath,
                    cliSpec,
                    ...(firstUsesEmptyEnvironment ? { environment: {} } : {}),
                  })
                  .pipe(Effect.provideService(Scope.Scope, firstScope));
                const second = yield* runtime
                  .connectToOpenCodeServer({
                    binaryPath,
                    cliSpec,
                    ...(!firstUsesEmptyEnvironment ? { environment: {} } : {}),
                  })
                  .pipe(Effect.provideService(Scope.Scope, secondScope));

                expect(first.url).toBe("http://127.0.0.1:59000");
                expect(second.url).toBe("http://127.0.0.1:59001");

                yield* Scope.close(firstScope, Exit.void);
                yield* Scope.close(secondScope, Exit.void);
              }),
            ).pipe(Effect.provide(openCodeRuntimePoolTestLayer(state))),
          );

          expect(state.spawnEnvironments).toHaveLength(2);
          expect(state.spawnEnvironments[0]?.OPENAI_API_KEY).toBe(
            firstUsesEmptyEnvironment ? undefined : "ambient-account-a",
          );
          expect(state.spawnEnvironments[1]?.OPENAI_API_KEY).toBe(
            firstUsesEmptyEnvironment ? "ambient-account-a" : undefined,
          );
        }
      } finally {
        if (previousOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
        else process.env.OPENAI_API_KEY = previousOpenAiKey;
      }
    },
  );

  it("keeps servers separate when environment values collide under the old 32-bit hash", async () => {
    const state = { spawnUrls: [] as Array<string>, killUrls: [] as Array<string> };

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          const firstScope = yield* Scope.make();
          const secondScope = yield* Scope.make();
          const first = yield* runtime
            .connectToOpenCodeServer({
              binaryPath: "opencode",
              environment: { OPENAI_API_KEY: "a02hh7njhk5" },
            })
            .pipe(Effect.provideService(Scope.Scope, firstScope));
          const second = yield* runtime
            .connectToOpenCodeServer({
              binaryPath: "opencode",
              environment: { OPENAI_API_KEY: "p7fe9wsknu9" },
            })
            .pipe(Effect.provideService(Scope.Scope, secondScope));

          expect(first.url).toBe("http://127.0.0.1:59000");
          expect(second.url).toBe("http://127.0.0.1:59001");

          yield* Scope.close(firstScope, Exit.void);
          yield* Scope.close(secondScope, Exit.void);
        }),
      ).pipe(Effect.provide(openCodeRuntimePoolTestLayer(state))),
    );
  });

  it("starts local servers in the requested cwd and separates cwd-specific pools", async () => {
    const state = {
      spawnUrls: [] as Array<string>,
      spawnCwds: [] as Array<string | undefined>,
      killUrls: [] as Array<string>,
    };

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* OpenCodeRuntime;
          const firstScope = yield* Scope.make();
          const secondScope = yield* Scope.make();
          const thirdScope = yield* Scope.make();

          const first = yield* runtime
            .connectToOpenCodeServer({ binaryPath: "opencode", cwd: "/repo/alpha" })
            .pipe(Effect.provideService(Scope.Scope, firstScope));
          const second = yield* runtime
            .connectToOpenCodeServer({ binaryPath: "opencode", cwd: "/repo/beta" })
            .pipe(Effect.provideService(Scope.Scope, secondScope));
          const third = yield* runtime
            .connectToOpenCodeServer({ binaryPath: "opencode", cwd: "/repo/alpha" })
            .pipe(Effect.provideService(Scope.Scope, thirdScope));

          expect(first.url).toBe("http://127.0.0.1:59000");
          expect(second.url).toBe("http://127.0.0.1:59001");
          expect(third.url).toBe(first.url);
          expect(state.spawnCwds).toEqual(["/repo/alpha", "/repo/beta"]);

          yield* Scope.close(firstScope, Exit.void);
          yield* Scope.close(secondScope, Exit.void);
          yield* Scope.close(thirdScope, Exit.void);
        }),
      ).pipe(Effect.provide(openCodeRuntimePoolTestLayer(state))),
    );
  });
});

describe("parseOpenCodeCliModelsOutput", () => {
  it("parses verbose OpenCode model output with metadata blocks", () => {
    const models = parseOpenCodeCliModelsOutput(`
openai/gpt-5.4
{
  "id": "gpt-5.4",
  "providerID": "openai",
  "name": "GPT-5.4",
  "variants": {
    "low": {
      "reasoningEffort": "low"
    },
    "high": {
      "reasoningEffort": "high"
    }
  }
}
opencode/gpt-5-nano
{
  "id": "gpt-5-nano",
  "providerID": "opencode",
  "name": "GPT-5 Nano",
  "variants": {}
}
`);

    expect(models).toEqual([
      {
        slug: "opencode/gpt-5-nano",
        providerID: "opencode",
        modelID: "gpt-5-nano",
        name: "GPT-5 Nano",
        variants: [],
        supportedReasoningEfforts: [],
      },
      {
        slug: "openai/gpt-5.4",
        providerID: "openai",
        modelID: "gpt-5.4",
        name: "GPT-5.4",
        variants: ["high", "low"],
        supportedReasoningEfforts: [
          {
            value: "low",
            kind: "level",
            rank: 3,
          },
          {
            value: "high",
            kind: "level",
            rank: 5,
          },
        ],
      },
    ]);
  });

  it("falls back to slug-derived metadata when only plain model lines are present", () => {
    const models = parseOpenCodeCliModelsOutput(`
warning: cached model metadata is unavailable
openai/gpt-5.4
opencode/minimax-m2.5-free
`);

    expect(models).toEqual([
      {
        slug: "openai/gpt-5.4",
        providerID: "openai",
        modelID: "gpt-5.4",
        name: "gpt-5.4",
        variants: [],
        supportedReasoningEfforts: [],
      },
      {
        slug: "opencode/minimax-m2.5-free",
        providerID: "opencode",
        modelID: "minimax-m2.5-free",
        name: "minimax-m2.5-free",
        variants: [],
        supportedReasoningEfforts: [],
      },
    ]);
  });

  it("deduplicates repeated slug entries by keeping the latest descriptor", () => {
    const models = parseOpenCodeCliModelsOutput(`
openai/gpt-5.4
{
  "id": "gpt-5.4",
  "providerID": "openai",
  "name": "GPT-5.4"
}
openai/gpt-5.4
{
  "id": "gpt-5.4",
  "providerID": "openai",
  "name": "GPT-5.4 Latest"
}
`);

    expect(models).toEqual([
      {
        slug: "openai/gpt-5.4",
        providerID: "openai",
        modelID: "gpt-5.4",
        name: "GPT-5.4 Latest",
        variants: [],
        supportedReasoningEfforts: [],
      },
    ]);
  });

  it("keeps verbose reasoning metadata from CLI output", () => {
    const models = parseOpenCodeCliModelsOutput(`
openai/gpt-5.4
{
  "id": "gpt-5.4",
  "providerID": "openai",
  "name": "GPT-5.4",
  "options": {
    "reasoningEffort": "medium"
  },
  "variants": {
    "none": {
      "reasoningEffort": "none"
    },
    "low": {
      "reasoningEffort": "low"
    },
    "medium": {
      "reasoningEffort": "medium"
    },
    "high": {
      "reasoningEffort": "high"
    }
  }
}
`);

    expect(models).toEqual([
      {
        slug: "openai/gpt-5.4",
        providerID: "openai",
        modelID: "gpt-5.4",
        name: "GPT-5.4",
        variants: ["high", "low", "medium", "none"],
        supportedReasoningEfforts: [
          { value: "none", kind: "level", rank: 1 },
          { value: "low", kind: "level", rank: 3 },
          { value: "medium", kind: "level", rank: 4 },
          { value: "high", kind: "level", rank: 5 },
        ],
        defaultReasoningEffort: "medium",
      },
    ]);
  });

  it.each([{ reasoningOptions: [{ type: "effort", values: ["low", "high", "max"] }] }])(
    "preserves normalized CLI variants when raw metadata is %j",
    ({ reasoningOptions }) => {
      const models = parseOpenCodeCliModelsOutput(
        `anthropic/claude-test\n${JSON.stringify({
          reasoning_options: reasoningOptions,
          variants: { high: { thinking: { budgetTokens: 4096 } } },
        })}`,
      );

      expect(models[0]?.supportedReasoningEfforts).toEqual([
        { value: "high", kind: "level", rank: 5 },
      ]);
    },
  );

  it("matches uppercase thinking levels while preserving the exact variant key", () => {
    const [model] = parseOpenCodeCliModelsOutput(`google/gemini
{
  "defaultReasoningEffort":"high",
  "variants": {
    "Quick":{"thinkingConfig":{"thinkingLevel":"LOW"}},
    "Deep":{"thinkingConfig":{"thinkingLevel":"HIGH"}}
  }
}`);
    expect(model?.defaultReasoningEffort).toBe("Deep");
    expect(model?.supportedReasoningEfforts[1]).toMatchObject({
      value: "Deep",
      apiEffortValue: "high",
    });
  });

  it("does not reuse one group label for every level", () => {
    const [model] = parseOpenCodeCliModelsOutput(`custom/chat
{ "reasoning_options":[{"type":"effort","label":"Effort","values":["low","high"]}] }
`);
    expect(model?.supportedReasoningEfforts.map((d) => d.label ?? d.value)).toEqual([
      "low",
      "high",
    ]);
  });

  it("keeps a default that names a preset effort", () => {
    const models = parseOpenCodeCliModelsOutput(`
openai/gpt-5.4
{
  "id": "gpt-5.4",
  "providerID": "openai",
  "name": "GPT-5.4",
  "options": { "effort": "turbo" },
  "reasoning_options": [{ "type": "effort", "values": ["turbo", "low"] }]
}
`);

    expect(models[0]?.supportedReasoningEfforts).toEqual([
      { value: "low", kind: "level", rank: 3 },
      { value: "turbo", kind: "preset" },
    ]);
    expect(models[0]?.defaultReasoningEffort).toBe("turbo");
  });

  it.each([{ variants: {} }, { variants: { creative: { temperature: 0.9 } } }])(
    "does not restore reasoning disabled in normalized CLI variants: %j",
    ({ variants }) => {
      const models = parseOpenCodeCliModelsOutput(
        `anthropic/claude-test\n${JSON.stringify({
          reasoning_options: [{ type: "effort", values: ["low", "high"] }],
          variants,
        })}`,
      );

      expect(models[0]?.supportedReasoningEfforts).toEqual([]);
    },
  );

  it("reads models.dev reasoning_options when verbose output has no variants", () => {
    const models = parseOpenCodeCliModelsOutput(`
opencode-go/muse-spark-1.3-contributor
{
  "id": "muse-spark-1.3-contributor",
  "providerID": "opencode-go",
  "name": "Muse Spark 1.3 Contributor",
  "reasoning_options": [
    {
      "type": "effort",
      "values": ["minimal", "low", "medium", "high", "xhigh"]
    }
  ]
}
`);

    expect(models).toEqual([
      {
        slug: "opencode-go/muse-spark-1.3-contributor",
        providerID: "opencode-go",
        modelID: "muse-spark-1.3-contributor",
        name: "Muse Spark 1.3 Contributor",
        variants: [],
        supportedReasoningEfforts: [
          { value: "minimal", kind: "level", rank: 2 },
          { value: "low", kind: "level", rank: 3 },
          { value: "medium", kind: "level", rank: 4 },
          { value: "high", kind: "level", rank: 5 },
          { value: "xhigh", kind: "level", rank: 6 },
        ],
      },
    ]);
  });

  it("reads current OpenCode variant effort shapes from verbose CLI output", () => {
    const models = parseOpenCodeCliModelsOutput(`
opencode/claude-opus-4-7
{
  "id": "claude-opus-4-7",
  "providerID": "opencode",
  "name": "Claude Opus 4.7",
  "options": {
    "effort": "high"
  },
  "variants": {
    "low": {
      "thinking": {
        "type": "adaptive"
      }
    },
    "medium": {
      "thinking": {
        "type": "adaptive"
      },
      "effort": "medium"
    },
    "high": {
      "thinking": {
        "type": "adaptive"
      },
      "effort": "high"
    },
    "xhigh": {
      "thinking": {
        "type": "adaptive"
      },
      "effort": "xhigh"
    },
    "max": {
      "thinking": {
        "type": "adaptive"
      },
      "effort": "max"
    }
  }
}
opencode/gemini-3-flash
{
  "id": "gemini-3-flash",
  "providerID": "opencode",
  "name": "Gemini 3 Flash",
  "variants": {
    "minimal": {
      "thinkingConfig": {
        "thinkingLevel": "minimal"
      }
    },
    "high": {
      "thinkingConfig": {
        "thinkingLevel": "high"
      }
    }
  }
}
openrouter/grok-3-mini
{
  "id": "grok-3-mini",
  "providerID": "openrouter",
  "name": "Grok 3 Mini",
  "variants": {
    "low": {
      "reasoning": {
        "effort": "low"
      }
    },
    "high": {
      "reasoning": {
        "effort": "high"
      }
    }
  }
}
amazon-bedrock/nova-reel
{
  "id": "nova-reel",
  "providerID": "amazon-bedrock",
  "name": "Nova Reel",
  "variants": {
    "medium": {
      "reasoningConfig": {
        "maxReasoningEffort": "medium"
      }
    }
  }
}
`);

    expect(models).toEqual([
      {
        slug: "opencode/claude-opus-4-7",
        providerID: "opencode",
        modelID: "claude-opus-4-7",
        name: "Claude Opus 4.7",
        variants: ["high", "low", "max", "medium", "xhigh"],
        supportedReasoningEfforts: [
          { value: "low", kind: "level", rank: 3 },
          { value: "medium", kind: "level", rank: 4 },
          { value: "high", kind: "level", rank: 5 },
          { value: "xhigh", kind: "level", rank: 6 },
          { value: "max", kind: "level", rank: 7 },
        ],
        defaultReasoningEffort: "high",
      },
      {
        slug: "opencode/gemini-3-flash",
        providerID: "opencode",
        modelID: "gemini-3-flash",
        name: "Gemini 3 Flash",
        variants: ["high", "minimal"],
        supportedReasoningEfforts: [
          { value: "minimal", kind: "level", rank: 2 },
          { value: "high", kind: "level", rank: 5 },
        ],
      },
      {
        slug: "openrouter/grok-3-mini",
        providerID: "openrouter",
        modelID: "grok-3-mini",
        name: "Grok 3 Mini",
        variants: ["high", "low"],
        supportedReasoningEfforts: [
          { value: "low", kind: "level", rank: 3 },
          { value: "high", kind: "level", rank: 5 },
        ],
      },
      {
        slug: "amazon-bedrock/nova-reel",
        providerID: "amazon-bedrock",
        modelID: "nova-reel",
        name: "Nova Reel",
        variants: ["medium"],
        supportedReasoningEfforts: [{ value: "medium", kind: "level", rank: 4 }],
      },
    ]);
  });
  it("keeps a variant key that differs from its inner effort", () => {
    const models = parseOpenCodeCliModelsOutput(`
openai/gpt-5.4
{
  "id": "gpt-5.4",
  "providerID": "openai",
  "name": "GPT-5.4",
  "options": { "effort": "high" },
  "variants": {
    "fast": { "reasoningEffort": "high" },
    "deep": { "reasoningEffort": "xhigh" }
  }
}
`);

    expect(models[0]?.supportedReasoningEfforts).toEqual([
      { value: "fast", kind: "level", rank: 5, apiEffortValue: "high" },
      { value: "deep", kind: "level", rank: 6, apiEffortValue: "xhigh" },
    ]);
    expect(models[0]?.defaultReasoningEffort).toBe("fast");
  });
});

describe("parseOpenCodeCredentialProviderIDs", () => {
  it("returns top-level provider ids from the OpenCode credential store", () => {
    const providerIDs = parseOpenCodeCredentialProviderIDs(`{
  "openai": {
    "type": "oauth"
  },
  "opencode": {
    "type": "api"
  }
}`);

    expect(providerIDs).toEqual(["openai", "opencode"]);
  });

  it("ignores non-object entries and empty keys", () => {
    const providerIDs = parseOpenCodeCredentialProviderIDs(`{
  "": {
    "type": "oauth"
  },
  "openai": {
    "type": "oauth"
  },
  "broken": "nope"
}`);

    expect(providerIDs).toEqual(["openai"]);
  });
});
