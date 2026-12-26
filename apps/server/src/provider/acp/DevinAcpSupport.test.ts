import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Deferred, Effect, Fiber, Layer, PlatformError, Schedule, Sink, Stream } from "effect";
import * as AcpErrors from "./AcpErrors.ts";
import * as OfficialAcp from "@agentclientprotocol/sdk";
import type * as Acp from "@agentclientprotocol/sdk";
import { ChildProcessSpawner } from "effect/unstable/process";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AcpSessionRuntime,
  buildAcpSpawnProcessEnv,
  normalizeAcpIncomingJsonMessages,
  runAcpChildStderrTap,
  type AcpSessionRuntimeOptions,
  type AcpSessionRuntimeShape,
} from "./AcpSessionRuntime.ts";
import {
  buildDevinAcpAuthenticateMeta,
  buildDevinAcpSpawnInput,
  devinSupportsMidTurnPrompts,
  discoverDevinSkillsUncached,
  makeCachedDevinSkillDiscovery,
  makeDevinAcpRuntime,
  mapDevinSkills,
  normalizeDevinGetOutputToolCall,
  parseDevinCliSkillsList,
  parseDevinCredentialsToml,
  resolveDevinBinaryPath,
  resolveDevinAcpAuthMethodId,
  resolveDevinCredentialsPath,
  runDevinAcpCompactionCommand,
  validateDevinAcpSpawnConfig,
  validateDevinApiServerUrl,
  normalizeDevinFastContextToolCall,
  normalizeDevinAcpMessage,
} from "./DevinAcpSupport.ts";

const textEncoder = new TextEncoder();

describe("resolveDevinBinaryPath", () => {
  it("discovers the official curl-installed Devin binary outside PATH on posix", () => {
    const installedPath = "/home/me/.local/bin/devin";
    expect(
      resolveDevinBinaryPath(undefined, {
        platform: "linux",
        env: { HOME: "/home/me", PATH: "/usr/bin:/bin" },
        pathExists: (path) => path === installedPath,
      }),
    ).toBe(installedPath);
  });

  it("discovers the Homebrew Devin binary outside PATH on posix", () => {
    const installedPath = "/opt/homebrew/bin/devin";
    expect(
      resolveDevinBinaryPath(undefined, {
        platform: "darwin",
        env: { HOME: "/Users/me", PATH: "/usr/bin:/bin" },
        pathExists: (path) => path === installedPath,
      }),
    ).toBe(installedPath);
  });

  it("keeps PATH-resolved Devin ahead of the posix install fallback", () => {
    expect(
      resolveDevinBinaryPath(undefined, {
        platform: "linux",
        env: { HOME: "/home/me", PATH: "/opt/devin/bin" },
        pathExists: (path) =>
          path === "/opt/devin/bin/devin" || path === "/home/me/.local/bin/devin",
      }),
    ).toBe("devin");
  });

  it("discovers native Windows Devin installs outside PATH", () => {
    const installedPath = "C:\\Users\\me\\AppData\\Local\\devin\\cli\\bin\\devin.exe";
    expect(
      resolveDevinBinaryPath(undefined, {
        platform: "win32",
        env: { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", PATH: "C:\\Windows" },
        pathExists: (path) => path === installedPath,
      }),
    ).toBe(installedPath);
  });

  it("keeps explicit and PATH-resolved Devin commands ahead of the Windows fallback", () => {
    const options = {
      platform: "win32" as const,
      env: { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", PATH: "C:\\Tools" },
      pathExists: (path: string) =>
        path.replaceAll("/", "\\") === "C:\\Tools\\devin.EXE" ||
        path === "C:\\Users\\me\\AppData\\Local\\devin\\cli\\bin\\devin.exe",
    };
    expect(resolveDevinBinaryPath(undefined, options)).toBe("devin");
    expect(resolveDevinBinaryPath("C:\\Custom\\devin.exe", options)).toBe("C:\\Custom\\devin.exe");
  });
});

type GetOutputArguments = {
  readonly shell_id: string;
  readonly timeout: number;
  readonly incremental: boolean;
};

function parseDevinGetOutputParams(value: unknown): { readonly arguments: GetOutputArguments } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw OfficialAcp.RequestError.invalidParams();
  }
  const params = value as Record<string, unknown>;
  const argumentsValue = params.arguments;
  if (
    Object.keys(params).some((key) => key !== "arguments") ||
    typeof argumentsValue !== "object" ||
    argumentsValue === null ||
    Array.isArray(argumentsValue)
  ) {
    throw OfficialAcp.RequestError.invalidParams();
  }
  const args = argumentsValue as Record<string, unknown>;
  if (
    Object.keys(args).some(
      (key) => key !== "shell_id" && key !== "timeout" && key !== "incremental",
    ) ||
    typeof args.shell_id !== "string" ||
    typeof args.timeout !== "number" ||
    typeof args.incremental !== "boolean"
  ) {
    throw OfficialAcp.RequestError.invalidParams();
  }
  return {
    arguments: {
      shell_id: args.shell_id,
      timeout: args.timeout,
      incremental: args.incremental,
    },
  };
}

async function normalizeTransportChunks(
  chunks: ReadonlyArray<Uint8Array>,
): Promise<ReadonlyArray<Record<string, unknown>>> {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const input = new ReadableStream<Uint8Array>({
    start(next) {
      controller = next;
    },
  });
  const stream = normalizeAcpIncomingJsonMessages(input, normalizeDevinGetOutputToolCall);
  const messagesPromise = (async () => {
    const messages: Record<string, unknown>[] = [];
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim()) messages.push(JSON.parse(line) as Record<string, unknown>);
      }
    }
    pending += decoder.decode();
    if (pending.trim()) messages.push(JSON.parse(pending) as Record<string, unknown>);
    return messages;
  })();
  for (const chunk of chunks) controller.enqueue(chunk);
  controller.close();
  return messagesPromise;
}

function getOutputRequest(
  id: number,
  argumentsValue: Record<string, unknown>,
  extraParams: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "get_output",
    params: { arguments: argumentsValue, ...extraParams },
  });
}

function requestArguments(message: Record<string, unknown>): Record<string, unknown> {
  return ((message.params as Record<string, unknown>).arguments ?? {}) as Record<string, unknown>;
}

describe("runAcpChildStderrTap", () => {
  const tapStream = (chunks: ReadonlyArray<Uint8Array>) =>
    Stream.fromIterable(chunks).pipe(
      Stream.schedule(Schedule.spaced(1)),
    ) as Stream.Stream<Uint8Array>;

  it("delivers complete lines across chunk boundaries", async () => {
    const lines: Array<string> = [];
    await Effect.runPromise(
      runAcpChildStderrTap(
        tapStream([
          textEncoder.encode("2026-09-02T04:02:26Z  WARN affogato::stall_watch: waited_secs=30"),
          textEncoder.encode(" what=emit(Subagent) to agent event channel\nnext line\n"),
          textEncoder.encode("trailing without newline"),
        ]),
        (line) => lines.push(line),
      ),
    );
    expect(lines).toEqual([
      "2026-09-02T04:02:26Z  WARN affogato::stall_watch: waited_secs=30 what=emit(Subagent) to agent event channel",
      "next line",
    ]);
  });

  it("consumes every byte even without a line observer", async () => {
    let drained = 0;
    const chunks = [new Uint8Array(65536), textEncoder.encode("unterminated")];
    const stderr = Stream.fromIterable(chunks).pipe(
      Stream.tap((chunk) =>
        Effect.sync(() => {
          drained += chunk.length;
        }),
      ),
    );
    await Effect.runPromise(runAcpChildStderrTap(stderr, undefined));
    expect(drained).toBe(65536 + 12);
  });

  it("preserves split UTF-8 and CRLF across a batch of diagnostic lines", async () => {
    const bytes = textEncoder.encode("one\r\nµs\r\nthree\n");
    const lines: string[] = [];
    await Effect.runPromise(
      runAcpChildStderrTap(
        tapStream([bytes.subarray(0, 4), bytes.subarray(4, 6), bytes.subarray(6)]),
        (line) => lines.push(line),
      ),
    );
    expect(lines).toEqual(["one", "µs", "three"]);
  });

  it("keeps draining when the tap throws", async () => {
    const lines: Array<string> = [];
    await Effect.runPromise(
      runAcpChildStderrTap(tapStream([textEncoder.encode("first\nsecond\n")]), (line) => {
        if (line === "first") throw new Error("tap exploded");
        lines.push(line);
      }),
    );
    expect(lines).toEqual(["second"]);
  });
});

describe("AcpSessionRuntime Devin incoming byte transport normalization", () => {
  it("normalizes one get_output request split across byte chunks", async () => {
    const request = `${getOutputRequest(1, {
      shell_id: "split-shell",
      block: true,
      timeout: 25_000,
      incremental: true,
    })}\n`;
    const splitAt = Math.floor(request.length / 2);
    const [message] = await normalizeTransportChunks([
      textEncoder.encode(request.slice(0, splitAt)),
      textEncoder.encode(request.slice(splitAt)),
    ]);
    expect(requestArguments(message!)).toEqual({
      shell_id: "split-shell",
      timeout: 25_000,
      incremental: true,
    });
  });

  it("normalizes multiple JSON lines in one chunk in order", async () => {
    const messages = await normalizeTransportChunks([
      textEncoder.encode(
        [
          getOutputRequest(1, {
            shell_id: "first-shell",
            block: false,
            timeout: 1,
            incremental: false,
          }),
          getOutputRequest(2, {
            shell_id: "second-shell",
            block: true,
            timeout: 2,
            incremental: true,
          }),
        ].join("\n") + "\n",
      ),
    ]);
    expect(messages.map(requestArguments)).toEqual([
      { shell_id: "first-shell", timeout: 1, incremental: false },
      { shell_id: "second-shell", timeout: 2, incremental: true },
    ]);
  });

  it("preserves multibyte UTF-8 split across chunks", async () => {
    const bytes = textEncoder.encode(
      `${getOutputRequest(1, {
        shell_id: "shell-雪",
        block: true,
        timeout: 3,
        incremental: true,
      })}\n`,
    );
    const multibyteStart = bytes.indexOf(0xe9);
    expect(multibyteStart).toBeGreaterThan(0);
    const [message] = await normalizeTransportChunks([
      bytes.subarray(0, multibyteStart + 1),
      bytes.subarray(multibyteStart + 1),
    ]);
    expect(requestArguments(message!)).toEqual({
      shell_id: "shell-雪",
      timeout: 3,
      incremental: true,
    });
  });

  it("flushes final valid input without a trailing newline at EOF", async () => {
    const [message] = await normalizeTransportChunks([
      textEncoder.encode(
        getOutputRequest(1, {
          shell_id: "eof-shell",
          block: true,
          timeout: 4,
          incremental: true,
        }),
      ),
    ]);
    expect(requestArguments(message!)).toEqual({
      shell_id: "eof-shell",
      timeout: 4,
      incremental: true,
    });
  });

  it("lets the SDK skip an invalid line and handle the following normalized request", async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const input = new ReadableStream<Uint8Array>({
      start(next) {
        controller = next;
      },
    });
    const handled: GetOutputArguments[] = [];
    const responses: Array<{ readonly id?: number; readonly result?: unknown }> = [];
    const output = new WritableStream<Uint8Array>({
      write(chunk) {
        responses.push(
          JSON.parse(new TextDecoder().decode(chunk).trim()) as {
            readonly id?: number;
            readonly result?: unknown;
          },
        );
      },
    });
    const connection = OfficialAcp.client({ name: "transport-recovery-test" })
      .onRequest("get_output", parseDevinGetOutputParams, ({ params }) => {
        handled.push(params.arguments);
        return { output: params.arguments.shell_id };
      })
      .connect(
        OfficialAcp.ndJsonStream(
          output,
          normalizeAcpIncomingJsonMessages(input, normalizeDevinGetOutputToolCall),
        ),
      );
    controller.enqueue(
      textEncoder.encode(
        `not-json\n${getOutputRequest(1, {
          shell_id: "recovered-shell",
          block: true,
          timeout: 5,
          incremental: true,
        })}\n`,
      ),
    );
    controller.close();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(handled).toEqual([{ shell_id: "recovered-shell", timeout: 5, incremental: true }]);
    expect(responses).toEqual([{ jsonrpc: "2.0", id: 1, result: { output: "recovered-shell" } }]);
    connection.close();
  });

  it("preserves an invalid line while normalizing the following valid JSON line", async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const input = new ReadableStream<Uint8Array>({
      start(next) {
        controller = next;
      },
    });
    const reader = normalizeAcpIncomingJsonMessages(
      input,
      normalizeDevinGetOutputToolCall,
    ).getReader();
    controller.enqueue(
      textEncoder.encode(
        `not-json\n${getOutputRequest(1, {
          shell_id: "recovered-shell",
          block: true,
          timeout: 5,
          incremental: true,
        })}\n`,
      ),
    );
    controller.close();
    const decoded: string[] = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      decoded.push(new TextDecoder().decode(value));
    }
    expect(decoded[0]).toBe("not-json\n");
    expect(requestArguments(JSON.parse(decoded[1]!) as Record<string, unknown>)).toEqual({
      shell_id: "recovered-shell",
      timeout: 5,
      incremental: true,
    });
  });
});

describe("normalizeDevinGetOutputToolCall", () => {
  it("removes only a boolean block from Devin get_output arguments", () => {
    expect(
      normalizeDevinGetOutputToolCall({
        jsonrpc: "2.0",
        id: 1,
        method: "get_output",
        params: {
          arguments: {
            shell_id: "ed1fa1",
            block: true,
            timeout: 25000,
            incremental: true,
          },
        },
      }),
    ).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "get_output",
      params: {
        arguments: { shell_id: "ed1fa1", timeout: 25000, incremental: true },
      },
    });
  });

  it("preserves unrelated unknown fields for strict validation", () => {
    const message = {
      method: "get_output",
      params: { arguments: { shell_id: "ed1fa1", block: true, timeout: 25000, extra: true } },
    };
    expect(normalizeDevinGetOutputToolCall(message)).toEqual({
      method: "get_output",
      params: { arguments: { shell_id: "ed1fa1", timeout: 25000, extra: true } },
    });
  });

  it("keeps non-boolean block values for strict validation", () => {
    const message = {
      method: "get_output",
      params: { arguments: { shell_id: "ed1fa1", block: "true", timeout: 25000 } },
    };
    expect(normalizeDevinGetOutputToolCall(message)).toBe(message);
  });
});

function initializeWithAuthMethods(ids: ReadonlyArray<string>): Acp.InitializeResponse {
  return {
    protocolVersion: 1,
    authMethods: ids.map((id) => ({ id, name: id })),
  };
}

describe("buildDevinAcpSpawnInput", () => {
  it("builds the default Devin ACP command", () => {
    const pathDirectory = mkdtempSync(join(tmpdir(), "synara-devin-path-"));
    try {
      const executableName = process.platform === "win32" ? "devin.EXE" : "devin";
      const executablePath = join(pathDirectory, executableName);
      writeFileSync(executablePath, "");
      chmodSync(executablePath, 0o755);

      expect(
        buildDevinAcpSpawnInput(undefined, "/tmp/project", "approval-required", {
          PATH: pathDirectory,
          HOME: join(pathDirectory, "missing-home"),
        }),
      ).toMatchObject({
        command: "devin",
        args: ["acp"],
        cwd: "/tmp/project",
      });
    } finally {
      rmSync(pathDirectory, { recursive: true, force: true });
    }
  });

  it("passes the model as a process-start flag", () => {
    const spawn = buildDevinAcpSpawnInput(
      { binaryPath: "/usr/local/bin/devin", model: "opus" },
      "/tmp/project",
      "approval-required",
    );

    expect(spawn).toMatchObject({
      command: "/usr/local/bin/devin",
      args: ["acp", "--model", "opus"],
      cwd: "/tmp/project",
    });
  });

  it("uses the scoped config environment without placing secrets in args", () => {
    const spawn = buildDevinAcpSpawnInput(undefined, "/tmp/project", "approval-required", {
      HOME: "/real/home",
      XDG_DATA_HOME: "/real/data",
      XDG_CONFIG_HOME: "/private/config",
      SYNARA_AGENT_GATEWAY_BOOTSTRAP_TOKEN: "bootstrap-must-not-propagate",
    });

    expect(spawn.args).toEqual(["acp"]);
    expect(spawn.env).toMatchObject({
      HOME: "/real/home",
      XDG_DATA_HOME: "/real/data",
      XDG_CONFIG_HOME: "/private/config",
    });
    expect(JSON.stringify(spawn.args)).not.toContain("bootstrap-must-not-propagate");
  });

  it("passes the process model, a non-default agent type, and refusal fallbacks as flags", () => {
    const spawn = buildDevinAcpSpawnInput(
      {
        execution: "local",
        processModel: "daemon",
        agentType: "review",
        refusalFallback: ["claude-sonnet", " gpt-5.5 ", ""],
      },
      "/tmp/project",
      "approval-required",
      {},
    );

    expect(spawn.args).toEqual([
      "acp",
      "--process-model",
      "daemon",
      "--agent-type",
      "review",
      "--refusal-fallback",
      "claude-sonnet",
      "--refusal-fallback",
      "gpt-5.5",
    ]);
  });

  it("omits the agent-type flag for the default agent type", () => {
    const spawn = buildDevinAcpSpawnInput(
      { execution: "local", agentType: "default" },
      "/tmp/project",
      "approval-required",
      {},
    );

    expect(spawn.args).toEqual(["acp"]);
  });

  it("adds --cloud and drops the ignored spawn-time --model under cloud execution", () => {
    const spawn = buildDevinAcpSpawnInput(
      { execution: "cloud", model: "swe-2" },
      "/tmp/project",
      "approval-required",
      {},
    );

    expect(spawn.args).toEqual(["acp", "--cloud"]);
  });

  it("sets the sandbox and verbosity environment only when configured", () => {
    const configured = buildDevinAcpSpawnInput(
      { sandbox: true, verbosity: "verbose" },
      "/tmp/project",
      "approval-required",
      {},
    );
    const unconfigured = buildDevinAcpSpawnInput(
      { sandbox: false },
      "/tmp/project",
      "approval-required",
      {},
    );

    expect(configured.env).toMatchObject({ DEVIN_SANDBOX: "true", DEVIN_VERBOSITY: "3" });
    expect(unconfigured.env).toBeDefined();
    expect(unconfigured.env!.DEVIN_SANDBOX).toBe("false");
    expect(unconfigured.env!.DEVIN_VERBOSITY).toBeUndefined();
  });

  it.each([
    ["quiet", "0"],
    ["compact", "1"],
    ["detailed", "2"],
    ["verbose", "3"],
  ] as const)("maps verbosity %s to DEVIN_VERBOSITY=%s", (verbosity, level) => {
    const spawn = buildDevinAcpSpawnInput({ verbosity }, "/tmp/project", "approval-required", {});

    expect(spawn.env!.DEVIN_VERBOSITY).toBe(level);
  });

  it("skips flag-like or control-character model and refusal fallback values", () => {
    const spawn = buildDevinAcpSpawnInput(
      {
        execution: "local",
        model: "--inject-flag",
        refusalFallback: ["-x", "claude-sonnet", "bad\nvalue", "nul\u0000value"],
      },
      "/tmp/project",
      "approval-required",
      {},
    );

    expect(spawn.args).toEqual(["acp", "--refusal-fallback", "claude-sonnet"]);
  });
});

describe("validateDevinAcpSpawnConfig", () => {
  it("accepts unset, empty, and local-only configurations", () => {
    expect(validateDevinAcpSpawnConfig(undefined)).toBeUndefined();
    expect(validateDevinAcpSpawnConfig(null)).toBeUndefined();
    expect(validateDevinAcpSpawnConfig({})).toBeUndefined();
    expect(
      validateDevinAcpSpawnConfig({
        execution: "local",
        processModel: "daemon",
        agentType: "review",
        sandbox: true,
      }),
    ).toBeUndefined();
    expect(validateDevinAcpSpawnConfig({ execution: "cloud" })).toBeUndefined();
  });

  it.each(["review", "codemap", "summarizer"] as const)(
    "rejects cloud with a non-default agent type (%s)",
    (agentType) => {
      const issue = validateDevinAcpSpawnConfig({ execution: "cloud", agentType });

      expect(issue).toContain("--agent-type");
      expect(issue).toContain(agentType);
      expect(issue).toContain("local execution");
    },
  );

  it("accepts cloud with the default agent type, which the spawn flags omit", () => {
    expect(
      validateDevinAcpSpawnConfig({ execution: "cloud", agentType: "default" }),
    ).toBeUndefined();
  });

  it.each(["in-process", "daemon"] as const)(
    "rejects cloud with any explicit process model (%s)",
    (processModel) => {
      const issue = validateDevinAcpSpawnConfig({ execution: "cloud", processModel });

      expect(issue).toContain("process model");
      expect(issue).toContain(processModel);
      expect(issue).toContain("local execution");
    },
  );

  it("rejects cloud with the local sandbox but allows an explicit sandbox-off", () => {
    const issue = validateDevinAcpSpawnConfig({ execution: "cloud", sandbox: true });

    expect(issue).toContain("sandbox");
    expect(issue).toContain("local execution");
    expect(validateDevinAcpSpawnConfig({ execution: "cloud", sandbox: false })).toBeUndefined();
  });

  it("accepts cloud with a model, which is applied live through config options", () => {
    // `--model` is ignored by the CLI under `--cloud` and dropped from the spawn
    // args, but the selection itself is meaningful: the session model config
    // option applies it after start. Rejecting the combination would forbid it.
    expect(validateDevinAcpSpawnConfig({ execution: "cloud", model: "swe-2" })).toBeUndefined();
  });

  it.each([
    ["unset execution", { model: "--dangerous" }],
    ["local execution", { execution: "local", model: "-x" }],
    ["cloud execution", { execution: "cloud", model: "--cloud-escape" }],
  ] as const)("rejects flag-like model values with %s", (_label, settings) => {
    const issue = validateDevinAcpSpawnConfig(settings);

    expect(issue).toBeDefined();
    expect(issue).toContain("must not start with '-'");
  });

  it("rejects control characters in the model for local and cloud execution", () => {
    for (const model of ["opus\n--inject", "op\u0000us", "opus\u007f"]) {
      expect(validateDevinAcpSpawnConfig({ model })).toContain("control characters");
      expect(validateDevinAcpSpawnConfig({ execution: "cloud", model })).toContain(
        "control characters",
      );
    }
  });

  it("rejects flag-like or control-character refusal fallback entries", () => {
    expect(validateDevinAcpSpawnConfig({ refusalFallback: ["--evil"] })).toContain(
      "must not start with '-'",
    );
    expect(
      validateDevinAcpSpawnConfig({ execution: "cloud", refusalFallback: ["fine", "bad\nvalue"] }),
    ).toContain("control characters");
    expect(validateDevinAcpSpawnConfig({ refusalFallback: ["claude-sonnet"] })).toBeUndefined();
  });
});

describe("makeDevinAcpRuntime", () => {
  const authProfiles = [{ endpoint: "https://devin.example.test" }, { endpoint: undefined }];
  it.each(authProfiles)("uses profile endpoint $endpoint", async ({ endpoint }) => {
    const fakeRuntime = {} as AcpSessionRuntimeShape;
    let capturedOptions: AcpSessionRuntimeOptions | undefined;
    const layerSpy = vi.spyOn(AcpSessionRuntime, "layer").mockImplementation((options) => {
      capturedOptions = options;
      return Layer.succeed(AcpSessionRuntime, fakeRuntime);
    });
    vi.stubEnv("HOME", "/tmp/synara-devin-acp-runtime-options-test");
    vi.stubEnv("XDG_DATA_HOME", "/tmp/synara-devin-acp-runtime-options-test");
    vi.stubEnv("APPDATA", "/tmp/synara-devin-acp-runtime-options-test");
    vi.stubEnv("WINDSURF_API_KEY", "ambient-key");
    vi.stubEnv("DEVIN_API_KEY", "");
    vi.stubEnv("WINDSURF_API_SERVER_URL", "https://ambient.example.test");
    vi.stubEnv("DEVIN_API_SERVER_URL", "");

    try {
      const runtime = await Effect.runPromise(
        makeDevinAcpRuntime({
          childProcessSpawner: {} as ChildProcessSpawner.ChildProcessSpawner["Service"],
          devinSettings: {
            environment: {
              APPDATA: "/native-profile/roaming",
              DEVIN_API_KEY: "profile-key",
              ...(endpoint ? { DEVIN_API_SERVER_URL: endpoint } : {}),
            },
          },
          runtimeMode: "approval-required",
          cwd: "/tmp/project",
          clientInfo: { name: "Synara", version: "0.0.0" },
        }).pipe(Effect.scoped),
      );

      expect(runtime).toBe(fakeRuntime);
      expect(capturedOptions?.authPolicy).toBe("on-demand");
      expect(capturedOptions?.normalizeIncomingMessage).toBe(normalizeDevinAcpMessage);
      expect(buildAcpSpawnProcessEnv(capturedOptions!.spawn)).toMatchObject({
        APPDATA: "/native-profile/roaming",
        WINDSURF_API_KEY: "profile-key",
        WINDSURF_API_SERVER_URL: endpoint ?? "",
      });
      expect(capturedOptions?.authenticateMeta).toEqual({
        headless: true,
        api_key: "profile-key",
        ...(endpoint ? { api_server_url: endpoint } : {}),
      });

      const initialize = initializeWithAuthMethods(["devin-browser"]);
      const model: Acp.SessionConfigOption = {
        id: "model",
        category: "model",
        type: "select",
        name: "Model",
        currentValue: "swe-2",
        options: [],
      };
      expect(
        capturedOptions?.authSetupHeuristic?.(initialize, {
          sessionId: "unauthenticated",
          configOptions: [model],
        }),
      ).toBe(true);
      expect(
        capturedOptions?.authSetupHeuristic?.(initialize, {
          sessionId: "authenticated",
          configOptions: [{ ...model, options: [{ value: "swe-2", name: "SWE-2" }] }],
        }),
      ).toBe(false);
      await expect(
        Effect.runPromise(capturedOptions!.resolveAuthMethodId!(initialize)),
      ).resolves.toBe("windsurf-api-key");
    } finally {
      layerSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});

describe("resolveDevinAcpAuthMethodId", () => {
  const previousWindsurfApiKey = process.env.WINDSURF_API_KEY;
  const previousDevinApiKey = process.env.DEVIN_API_KEY;

  afterEach(() => {
    if (previousWindsurfApiKey === undefined) {
      delete process.env.WINDSURF_API_KEY;
    } else {
      process.env.WINDSURF_API_KEY = previousWindsurfApiKey;
    }
    if (previousDevinApiKey === undefined) {
      delete process.env.DEVIN_API_KEY;
    } else {
      process.env.DEVIN_API_KEY = previousDevinApiKey;
    }
  });

  it("prefers the Devin API-key auth method when WINDSURF_API_KEY is present", async () => {
    process.env.WINDSURF_API_KEY = "windsurf-test-key";

    await expect(
      Effect.runPromise(
        resolveDevinAcpAuthMethodId(
          initializeWithAuthMethods(["cached_token", "windsurf.api_key"]),
        ),
      ),
    ).resolves.toBe("windsurf.api_key");
  });

  it("accepts the DEVIN_API_KEY env var as a fallback", async () => {
    delete process.env.WINDSURF_API_KEY;
    process.env.DEVIN_API_KEY = "devin-test-key";

    await expect(
      Effect.runPromise(
        resolveDevinAcpAuthMethodId(initializeWithAuthMethods(["cached_token", "api_key"])),
      ),
    ).resolves.toBe("api_key");
  });

  it("uses the canonical headless method when Devin only advertises browser auth", async () => {
    delete process.env.WINDSURF_API_KEY;
    delete process.env.DEVIN_API_KEY;

    await expect(
      Effect.runPromise(
        resolveDevinAcpAuthMethodId(initializeWithAuthMethods(["devin-browser"]), {
          apiKey: "stored-key",
        }),
      ),
    ).resolves.toBe("windsurf-api-key");
  });

  it("falls back to cached token auth when no API key is configured", async () => {
    delete process.env.WINDSURF_API_KEY;
    delete process.env.DEVIN_API_KEY;

    await expect(
      Effect.runPromise(
        resolveDevinAcpAuthMethodId(initializeWithAuthMethods(["cached_token", "api_key"])),
      ),
    ).resolves.toBe("cached_token");
  });

  it("accepts any non-interactive advertised method for `devin auth login` credentials", async () => {
    delete process.env.WINDSURF_API_KEY;
    delete process.env.DEVIN_API_KEY;

    await expect(
      Effect.runPromise(
        resolveDevinAcpAuthMethodId(initializeWithAuthMethods(["custom_token_flow"])),
      ),
    ).resolves.toBe("custom_token_flow");
  });

  it("identifies an interactive-only advertisement as missing headless credentials", async () => {
    delete process.env.WINDSURF_API_KEY;
    delete process.env.DEVIN_API_KEY;

    const error = await Effect.runPromise(
      resolveDevinAcpAuthMethodId(initializeWithAuthMethods(["devin-browser"])).pipe(Effect.flip),
    );

    expect(error).toBeInstanceOf(AcpErrors.AcpRequestError);
    expect(error.message).toContain("will not open a browser during a message send");
    expect(error.message).toContain("devin-browser");
  });

  it("allows session setup with a saved login even when Devin advertises only browser auth", async () => {
    const fakeRuntime = {} as AcpSessionRuntimeShape;
    let capturedOptions: AcpSessionRuntimeOptions | undefined;
    const layerSpy = vi.spyOn(AcpSessionRuntime, "layer").mockImplementation((options) => {
      capturedOptions = options;
      return Layer.succeed(AcpSessionRuntime, fakeRuntime);
    });
    vi.stubEnv("HOME", "/tmp/synara-devin-acp-runtime-interactive-test");
    vi.stubEnv("XDG_DATA_HOME", "/tmp/synara-devin-acp-runtime-interactive-test");
    vi.stubEnv("APPDATA", "/tmp/synara-devin-acp-runtime-interactive-test");
    vi.stubEnv("WINDSURF_API_KEY", "");
    vi.stubEnv("DEVIN_API_KEY", "");
    vi.stubEnv("windsurf_api_key", "");

    try {
      await Effect.runPromise(
        makeDevinAcpRuntime({
          childProcessSpawner: {} as ChildProcessSpawner.ChildProcessSpawner["Service"],
          devinSettings: undefined,
          runtimeMode: "approval-required",
          cwd: "/tmp/project",
          clientInfo: { name: "Synara", version: "0.0.0" },
        }).pipe(Effect.scoped),
      );

      expect(capturedOptions?.authPolicy).toBe("on-demand");
      await expect(
        Effect.runPromise(
          capturedOptions?.validateInitializeResult?.(
            initializeWithAuthMethods(["devin-browser"]),
          ) ?? Effect.void,
        ),
      ).resolves.toBeUndefined();
    } finally {
      layerSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("reports unknown or empty auth advertisements as a compatibility mismatch", async () => {
    delete process.env.WINDSURF_API_KEY;
    delete process.env.DEVIN_API_KEY;

    const emptyError = await Effect.runPromise(
      resolveDevinAcpAuthMethodId(initializeWithAuthMethods([])).pipe(Effect.flip),
    );

    expect(emptyError.message).toContain("advertised: none");
  });
});

describe("Devin stored credentials", () => {
  it("parses the API key and server URL without exposing unrelated fields", () => {
    expect(
      parseDevinCredentialsToml(`
# Devin CLI credentials
windsurf_api_key = "stored-key"
api_server_url = 'https://server.codeium.com'
devin_webapp_host = "https://app.devin.ai"
`),
    ).toEqual({
      apiKey: "stored-key",
      apiServerUrl: "https://server.codeium.com",
    });
  });

  it("resolves the platform credential path from XDG data home", () => {
    expect(
      resolveDevinCredentialsPath(
        { HOME: "/home/test", XDG_DATA_HOME: "/home/test/data" },
        "linux",
      ),
    ).toBe("/home/test/data/devin/credentials.toml");
  });

  it("passes the stored API key to Devin ACP as host auth metadata", async () => {
    await expect(
      Effect.runPromise(
        buildDevinAcpAuthenticateMeta({
          credentials: {
            apiKey: "stored-key",
            apiServerUrl: "https://server.codeium.com",
          },
          env: {},
        }),
      ),
    ).resolves.toEqual({
      headless: true,
      api_key: "stored-key",
      api_server_url: "https://server.codeium.com",
    });
  });
});

describe("validateDevinApiServerUrl", () => {
  it("accepts HTTPS URLs with a path prefix", () => {
    expect(validateDevinApiServerUrl("https://devin.internal.example/base")).toEqual({
      kind: "url",
      url: "https://devin.internal.example/base",
    });
  });

  it.each(["http://localhost:8000", "http://127.0.0.1:8000", "http://[::1]:8000"])(
    "accepts explicit loopback HTTP (%s)",
    (url) => {
      expect(validateDevinApiServerUrl(url)).toEqual({ kind: "url", url });
    },
  );

  it("normalizes trailing slashes and strips fragments", () => {
    expect(validateDevinApiServerUrl("https://server.codeium.com/")).toEqual({
      kind: "url",
      url: "https://server.codeium.com",
    });
  });

  it("rejects insecure non-loopback HTTP", () => {
    expect(validateDevinApiServerUrl("http://server.codeium.com")).toEqual({
      kind: "rejected",
      reason: "insecure_non_loopback",
    });
  });

  it("rejects malformed URLs", () => {
    expect(validateDevinApiServerUrl("not a url")).toEqual({
      kind: "rejected",
      reason: "malformed",
    });
  });

  it("rejects credential-bearing URLs", () => {
    expect(validateDevinApiServerUrl("https://user:pass@server.codeium.com")).toEqual({
      kind: "rejected",
      reason: "credentials_in_url",
    });
  });

  it.each([
    "ftp://server.codeium.com",
    "file:///etc/passwd",
    "ws://server.codeium.com",
    "javascript:alert(1)",
  ])("rejects unsafe schemes (%s)", (url) => {
    expect(validateDevinApiServerUrl(url)).toEqual({
      kind: "rejected",
      reason: "unsupported_scheme",
    });
  });

  it("treats an unset or blank URL as not configured", () => {
    expect(validateDevinApiServerUrl(undefined)).toEqual({ kind: "unset" });
    expect(validateDevinApiServerUrl("   ")).toEqual({ kind: "unset" });
  });
});

describe("buildDevinAcpAuthenticateMeta server URL validation", () => {
  it("allows an explicit loopback HTTP server URL", async () => {
    await expect(
      Effect.runPromise(
        buildDevinAcpAuthenticateMeta({
          credentials: { apiKey: "stored-key", apiServerUrl: "http://127.0.0.1:8000" },
          env: {},
        }),
      ),
    ).resolves.toEqual({
      headless: true,
      api_key: "stored-key",
      api_server_url: "http://127.0.0.1:8000",
    });
  });

  it("attaches the API key without a configured server URL", async () => {
    await expect(
      Effect.runPromise(
        buildDevinAcpAuthenticateMeta({
          credentials: { apiKey: "stored-key" },
          env: {},
        }),
      ),
    ).resolves.toEqual({ headless: true, api_key: "stored-key" });
  });

  it("refuses to attach the API key when the server URL is rejected", async () => {
    const error = await Effect.runPromise(
      buildDevinAcpAuthenticateMeta({
        credentials: { apiKey: "stored-key", apiServerUrl: "http://evil.example.com" },
        env: {},
      }).pipe(Effect.flip),
    );

    expect(error).toBeInstanceOf(AcpErrors.AcpRequestError);
    expect(error.message).not.toContain("stored-key");
    expect(error.message).not.toContain("evil.example.com");
    expect(error.message).toContain("HTTPS");
  });

  it("lets the env server URL override a rejected stored URL", async () => {
    await expect(
      Effect.runPromise(
        buildDevinAcpAuthenticateMeta({
          credentials: { apiKey: "stored-key", apiServerUrl: "http://evil.example.com" },
          env: { WINDSURF_API_SERVER_URL: "https://server.codeium.com" },
        }),
      ),
    ).resolves.toEqual({
      headless: true,
      api_key: "stored-key",
      api_server_url: "https://server.codeium.com",
    });
  });

  it("refuses to attach the key when the env server URL is rejected", async () => {
    const error = await Effect.runPromise(
      buildDevinAcpAuthenticateMeta({
        credentials: { apiKey: "stored-key", apiServerUrl: "https://server.codeium.com" },
        env: { WINDSURF_API_SERVER_URL: "http://insecure.example.com" },
      }).pipe(Effect.flip),
    );

    expect(error).toBeInstanceOf(AcpErrors.AcpRequestError);
  });
});

describe("runDevinAcpCompactionCommand", () => {
  it("runs Devin's advertised /compact command explicitly in agent mode", async () => {
    const prompts: Array<Omit<Acp.PromptRequest, "sessionId">> = [];
    const runtime = {
      getAvailableCommands: Effect.succeed([
        {
          name: "compact",
          description: "Force conversation compaction",
        },
      ]),
      prompt: (payload: Omit<Acp.PromptRequest, "sessionId">) =>
        Effect.sync(() => {
          prompts.push(payload);
          return { stopReason: "end_turn" } satisfies Acp.PromptResponse;
        }),
    };

    await expect(Effect.runPromise(runDevinAcpCompactionCommand(runtime))).resolves.toEqual({
      stopReason: "end_turn",
    });
    expect(prompts).toEqual([
      {
        prompt: [{ type: "text", text: "/compact" }],
        _meta: { mode: "agent" },
      },
    ]);
  });

  it("keeps /compact compatible when an older Devin ACP advertises no commands", async () => {
    const prompts: Array<Omit<Acp.PromptRequest, "sessionId">> = [];
    const runtime = {
      getAvailableCommands: Effect.succeed([]),
      prompt: (payload: Omit<Acp.PromptRequest, "sessionId">) =>
        Effect.sync(() => {
          prompts.push(payload);
          return { stopReason: "end_turn" } satisfies Acp.PromptResponse;
        }),
    };

    await Effect.runPromise(runDevinAcpCompactionCommand(runtime));

    expect(prompts).toHaveLength(1);
  });

  it("fails clearly when Devin advertises commands without /compact", async () => {
    let promptCalled = false;
    const runtime = {
      getAvailableCommands: Effect.succeed([
        {
          name: "plan",
          description: "Plan changes",
        },
      ]),
      prompt: (_payload: Omit<Acp.PromptRequest, "sessionId">) =>
        Effect.sync(() => {
          promptCalled = true;
          return { stopReason: "end_turn" } satisfies Acp.PromptResponse;
        }),
    };

    const error = await Effect.runPromise(runDevinAcpCompactionCommand(runtime).pipe(Effect.flip));

    expect(error).toBeInstanceOf(AcpErrors.AcpRequestError);
    expect(error.message).toContain("does not advertise the /compact command");
    expect(promptCalled).toBe(false);
  });
});

describe("devinSupportsMidTurnPrompts", () => {
  const initializeWith = (capabilities: unknown): Acp.InitializeResponse =>
    ({ agentCapabilities: capabilities }) as Acp.InitializeResponse;

  it("is true when the initialize metadata advertises cognition.ai/midTurnPrompts", () => {
    expect(
      devinSupportsMidTurnPrompts(
        initializeWith({ _meta: { "cognition.ai/midTurnPrompts": true } }),
      ),
    ).toBe(true);
  });

  it("is false when the capability is explicitly false or missing from the metadata", () => {
    expect(
      devinSupportsMidTurnPrompts(
        initializeWith({ _meta: { "cognition.ai/midTurnPrompts": false } }),
      ),
    ).toBe(false);
    expect(devinSupportsMidTurnPrompts(initializeWith({ _meta: {} }))).toBe(false);
    expect(
      devinSupportsMidTurnPrompts(
        initializeWith({ _meta: { "cognition.ai/midTurnPrompts": "true" } }),
      ),
    ).toBe(false);
  });

  it("is false when the initialize response carries no capabilities or metadata", () => {
    expect(devinSupportsMidTurnPrompts({} as Acp.InitializeResponse)).toBe(false);
    expect(devinSupportsMidTurnPrompts(initializeWith({}))).toBe(false);
    expect(devinSupportsMidTurnPrompts(initializeWith({ _meta: undefined }))).toBe(false);
  });

  it("is false when the metadata is not a plain object", () => {
    expect(devinSupportsMidTurnPrompts(initializeWith({ _meta: null }))).toBe(false);
    expect(devinSupportsMidTurnPrompts(initializeWith({ _meta: "midTurnPrompts" }))).toBe(false);
    expect(devinSupportsMidTurnPrompts(initializeWith({ _meta: 1 }))).toBe(false);
  });
});

// Golden fixture mirroring `devin skills list --json` on CLI 3000.15.x,
// including the edge cases observed in real output: plugin-namespaced skills,
// user-only triggers, a model-only builtin, an embedded builtin with an empty
// base_dir, and a broken-frontmatter skill with an empty description.
const DEVIN_SKILLS_FIXTURE_JSON = JSON.stringify([
  {
    name: "antislop",
    description: "Anti Slop: Rules for AI Coding Agents.",
    triggers: ["user", "model"],
    provider: "Devin",
    base_dir: "/home/user/.agents/skills/antislop",
    display_name: "antislop",
    warnings: [],
    errors: [],
  },
  {
    name: "interfaces:afk",
    description: "Works through a project while you're away.",
    triggers: ["user"],
    provider: "Devin",
    base_dir: "/home/user/.local/share/devin/cli/plugins_cache/cache/example/skills/afk",
    display_name: "afk",
    warnings: [],
    errors: [],
  },
  {
    name: "devin-cli",
    description: "Look up Devin CLI documentation",
    triggers: ["model"],
    provider: "Builtin",
    base_dir: "/home/user/.local/share/devin/cli/_versions/3000.15.14/share/devin",
    display_name: "devin-cli",
    warnings: [],
    errors: [],
  },
  {
    name: "upload-secrets",
    description: "Securely upload local secrets to the Devin Cloud secrets manager",
    triggers: ["model", "user"],
    provider: "Builtin",
    base_dir: "",
    display_name: "upload-secrets",
    warnings: [],
    errors: [],
  },
  {
    name: "broken-skill",
    description: "",
    triggers: ["user", "model"],
    provider: "Devin",
    base_dir: "/home/user/.config/devin/skills/broken-skill",
    display_name: "broken-skill",
    warnings: [],
    errors: [],
  },
]);

describe("parseDevinCliSkillsList", () => {
  it("parses the golden CLI fixture with per-field normalization", () => {
    const entries = parseDevinCliSkillsList(DEVIN_SKILLS_FIXTURE_JSON);

    expect(entries).toEqual([
      {
        name: "antislop",
        description: "Anti Slop: Rules for AI Coding Agents.",
        triggers: ["user", "model"],
        provider: "Devin",
        baseDir: "/home/user/.agents/skills/antislop",
        displayName: "antislop",
      },
      {
        name: "interfaces:afk",
        description: "Works through a project while you're away.",
        triggers: ["user"],
        provider: "Devin",
        baseDir: "/home/user/.local/share/devin/cli/plugins_cache/cache/example/skills/afk",
        displayName: "afk",
      },
      {
        name: "devin-cli",
        description: "Look up Devin CLI documentation",
        triggers: ["model"],
        provider: "Builtin",
        baseDir: "/home/user/.local/share/devin/cli/_versions/3000.15.14/share/devin",
        displayName: "devin-cli",
      },
      {
        name: "upload-secrets",
        description: "Securely upload local secrets to the Devin Cloud secrets manager",
        triggers: ["model", "user"],
        provider: "Builtin",
        displayName: "upload-secrets",
      },
      {
        name: "broken-skill",
        triggers: ["user", "model"],
        provider: "Devin",
        baseDir: "/home/user/.config/devin/skills/broken-skill",
        displayName: "broken-skill",
      },
    ]);
  });

  it("returns null for non-JSON output", () => {
    expect(parseDevinCliSkillsList("devin: not logged in")).toBeNull();
    expect(parseDevinCliSkillsList("")).toBeNull();
    expect(parseDevinCliSkillsList("   \n  ")).toBeNull();
  });

  it("returns null for valid JSON that is not a skills array", () => {
    expect(parseDevinCliSkillsList(JSON.stringify({ skills: [] }))).toBeNull();
    expect(parseDevinCliSkillsList('"just a string"')).toBeNull();
    expect(parseDevinCliSkillsList("42")).toBeNull();
  });

  it("treats an empty array as a valid empty inventory rather than malformed output", () => {
    expect(parseDevinCliSkillsList("[]")).toEqual([]);
  });

  it("tolerates CLI diagnostics surrounding the JSON payload", () => {
    const noisy = `2026-09-02T04:02:26Z WARN some log line\n${DEVIN_SKILLS_FIXTURE_JSON}\n`;
    expect(parseDevinCliSkillsList(noisy)).toHaveLength(5);
  });

  it("drops entries without a usable name and tolerates wrongly-typed fields", () => {
    const entries = parseDevinCliSkillsList(
      JSON.stringify([
        { name: "", base_dir: "/skills/empty-name" },
        { base_dir: "/skills/no-name" },
        "not an object",
        null,
        {
          name: "odd-types",
          description: 42,
          triggers: ["user", 7, null],
          provider: { nested: true },
          base_dir: "/skills/odd-types",
          display_name: "",
        },
      ]),
    );

    expect(entries).toEqual([
      {
        name: "odd-types",
        triggers: ["user"],
        baseDir: "/skills/odd-types",
      },
    ]);
  });

  it("keeps entries whose triggers array is absent or empty", () => {
    const entries = parseDevinCliSkillsList(
      JSON.stringify([
        { name: "no-triggers", base_dir: "/skills/no-triggers" },
        { name: "empty-triggers", triggers: [], base_dir: "/skills/empty-triggers" },
      ]),
    );

    expect(entries).toEqual([
      { name: "no-triggers", baseDir: "/skills/no-triggers" },
      { name: "empty-triggers", triggers: [], baseDir: "/skills/empty-triggers" },
    ]);
  });
});

describe("mapDevinSkills", () => {
  it("maps the golden fixture to contract descriptors", () => {
    const entries = parseDevinCliSkillsList(DEVIN_SKILLS_FIXTURE_JSON);
    if (entries === null) throw new Error("fixture must parse");

    const skills = mapDevinSkills(entries);

    // The embedded builtin with an empty base_dir cannot be file-referenced
    // and is dropped; every other entry keeps the CLI's precedence order.
    expect(skills.map((skill) => skill.name)).toEqual([
      "antislop",
      "interfaces:afk",
      "devin-cli",
      "broken-skill",
    ]);
    expect(skills[0]).toEqual({
      name: "antislop",
      path: join("/home/user/.agents/skills/antislop", "SKILL.md"),
      enabled: true,
      description: "Anti Slop: Rules for AI Coding Agents.",
      scope: "devin",
    });
    expect(skills[1]).toEqual({
      name: "interfaces:afk",
      path: join(
        "/home/user/.local/share/devin/cli/plugins_cache/cache/example/skills/afk",
        "SKILL.md",
      ),
      enabled: false,
      description: "Works through a project while you're away.",
      scope: "devin",
      interface: { displayName: "afk" },
    });
    // A model-only skill stays enabled; the unqualified display_name matching
    // the skill name carries no extra information and is omitted.
    expect(skills[2]).toEqual({
      name: "devin-cli",
      path: join("/home/user/.local/share/devin/cli/_versions/3000.15.14/share/devin", "SKILL.md"),
      enabled: true,
      description: "Look up Devin CLI documentation",
      scope: "builtin",
    });
    // Broken frontmatter surfaces as an empty description, which is omitted.
    expect(skills[3]?.description).toBeUndefined();
  });

  it("treats skills without a triggers field as enabled", () => {
    const [skill] = mapDevinSkills([{ name: "legacy", baseDir: "/skills/legacy" }]);
    expect(skill).toEqual({
      name: "legacy",
      path: join("/skills/legacy", "SKILL.md"),
      enabled: true,
    });
  });

  it("drops entries without a base directory", () => {
    expect(
      mapDevinSkills([
        { name: "embedded-builtin", provider: "Builtin" },
        { name: "real", baseDir: "/skills/real" },
      ]).map((skill) => skill.name),
    ).toEqual(["real"]);
  });
});

interface MockSkillsCommandInput {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
}

function mockSkillsProcessHandle(result: { stdout: string; stderr: string; code: number }) {
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(result.code)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    stdin: Sink.drain,
    stdout: Stream.make(textEncoder.encode(result.stdout)),
    stderr: Stream.make(textEncoder.encode(result.stderr)),
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

function mockSkillsSpawner(
  handler: (input: MockSkillsCommandInput) => { stdout: string; stderr: string; code: number },
  calls: Array<MockSkillsCommandInput> = [],
): {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly calls: Array<MockSkillsCommandInput>;
} {
  // These fixtures inspect logical CLI arguments, not the scheduling launcher.
  const spawner = ChildProcessSpawner.make((command) => {
    const cmd = command as unknown as {
      command: string;
      args: ReadonlyArray<string>;
      options?: { env?: NodeJS.ProcessEnv; cwd?: string };
    };
    const input: MockSkillsCommandInput = {
      command: cmd.command,
      args: cmd.args,
      ...(cmd.options?.env !== undefined ? { env: cmd.options.env } : {}),
      ...(cmd.options?.cwd !== undefined ? { cwd: cmd.options.cwd } : {}),
    };
    calls.push(input);
    return Effect.succeed(mockSkillsProcessHandle(handler(input)));
  });
  return { spawner, calls };
}

describe("discoverDevinSkillsUncached", () => {
  it("spawns `devin skills list --json` in the workspace cwd and maps the output", async () => {
    const { spawner, calls } = mockSkillsSpawner(() => ({
      stdout: DEVIN_SKILLS_FIXTURE_JSON,
      stderr: "",
      code: 0,
    }));

    const result = await Effect.runPromise(
      discoverDevinSkillsUncached("/opt/devin-fixture", {
        childProcessSpawner: spawner,
        cwd: "/workspace/project",
      }),
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe("/opt/devin-fixture");
    expect(calls[0]?.args).toEqual(["skills", "list", "--json", "--process-model", "in-process"]);
    expect(calls[0]?.cwd).toBe("/workspace/project");
    expect(result.source).toBe("devin-cli");
    expect(result.cached).toBe(false);
    expect(result.error).toBeUndefined();
    expect(result.skills.map((skill) => skill.name)).toEqual([
      "antislop",
      "interfaces:afk",
      "devin-cli",
      "broken-skill",
    ]);
  });

  it("isolates the inherited auth endpoint when a profile supplies its own credentials", async () => {
    vi.stubEnv("WINDSURF_API_SERVER_URL", "https://inherited-ambient.example.test");
    try {
      const { spawner, calls } = mockSkillsSpawner(() => ({ stdout: "[]", stderr: "", code: 0 }));

      await Effect.runPromise(
        discoverDevinSkillsUncached("/opt/devin-fixture", {
          childProcessSpawner: spawner,
          environment: { WINDSURF_API_KEY: "sk-profile-scoped-key" },
        }),
      );

      expect(calls).toHaveLength(1);
      expect(calls[0]?.env?.WINDSURF_API_KEY).toBe("sk-profile-scoped-key");
      // The profile's key must not mix with the ambient endpoint of another
      // profile: the inherited server URL is cleared rather than passed through.
      expect(calls[0]?.env?.WINDSURF_API_SERVER_URL ?? "").toBe("");
      expect(calls[0]?.env?.WINDSURF_API_SERVER_URL).not.toBe(
        "https://inherited-ambient.example.test",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("accepts an empty array as a valid empty inventory without an error", async () => {
    const { spawner } = mockSkillsSpawner(() => ({ stdout: "[]", stderr: "", code: 0 }));

    const result = await Effect.runPromise(
      discoverDevinSkillsUncached("/opt/devin-fixture", { childProcessSpawner: spawner }),
    );

    expect(result).toEqual({ skills: [], source: "devin-cli", cached: false });
  });

  it("reports non-zero exits with the redacted stderr text", async () => {
    const { spawner } = mockSkillsSpawner(() => ({
      stdout: "",
      stderr: "devin: not logged in",
      code: 1,
    }));

    const result = await Effect.runPromise(
      discoverDevinSkillsUncached("/opt/devin-fixture", { childProcessSpawner: spawner }),
    );

    expect(result.skills).toEqual([]);
    expect(result.error).toBe("devin: not logged in");
    expect(result.cached).toBe(false);
  });

  it("falls back to the exit code when stderr is empty", async () => {
    const { spawner } = mockSkillsSpawner(() => ({ stdout: "", stderr: "  ", code: 2 }));

    const result = await Effect.runPromise(
      discoverDevinSkillsUncached("/opt/devin-fixture", { childProcessSpawner: spawner }),
    );

    expect(result.skills).toEqual([]);
    expect(result.error).toContain("exited with code 2");
  });

  it("redacts secrets leaked into CLI stderr output", async () => {
    const { spawner } = mockSkillsSpawner(() => ({
      stdout: "",
      stderr: "auth failed: WINDSURF_API_KEY=sk-live-secret-value-123 rejected",
      code: 1,
    }));

    const result = await Effect.runPromise(
      discoverDevinSkillsUncached("/opt/devin-fixture", { childProcessSpawner: spawner }),
    );

    expect(result.error).toBeDefined();
    expect(result.error).not.toContain("sk-live-secret-value-123");
    expect(result.error).toContain("auth failed");
  });

  it("reports malformed JSON stdout instead of treating it as an empty inventory", async () => {
    const { spawner } = mockSkillsSpawner(() => ({
      stdout: "Available skills\n  /antislop [user,model]",
      stderr: "",
      code: 0,
    }));

    const result = await Effect.runPromise(
      discoverDevinSkillsUncached("/opt/devin-fixture", { childProcessSpawner: spawner }),
    );

    expect(result.skills).toEqual([]);
    expect(result.error).toContain("did not return valid JSON skill output");
  });

  it("degrades spawn failures to an error result instead of failing", async () => {
    const spawner = ChildProcessSpawner.make(() =>
      Effect.fail(
        PlatformError.badArgument({
          module: "ChildProcess",
          method: "spawn",
          description: "executable not found",
        }),
      ),
    );

    const result = await Effect.runPromise(
      discoverDevinSkillsUncached("/opt/devin-fixture-missing", { childProcessSpawner: spawner }),
    );

    expect(result.skills).toEqual([]);
    expect(result.error).toContain("executable not found");
    expect(result.cached).toBe(false);
  });
});

describe("makeCachedDevinSkillDiscovery", () => {
  const successResult = {
    skills: [
      {
        name: "antislop",
        path: "/home/user/.agents/skills/antislop/SKILL.md",
        enabled: true,
      },
    ],
    source: "devin-cli",
    cached: false,
  } as const;

  function makeDiscover(result: { readonly error?: string } | undefined) {
    let calls = 0;
    const discover = () => {
      calls += 1;
      return Effect.succeed(
        result === undefined
          ? successResult
          : {
              skills: [],
              source: "devin-cli",
              cached: false,
              ...(result.error ? { error: result.error } : {}),
            },
      );
    };
    return { discover, calls: () => calls };
  }

  const options = {
    childProcessSpawner: {} as ChildProcessSpawner.ChildProcessSpawner["Service"],
    cwd: "/workspace/project",
  };
  const binary = "/opt/devin-fixture";

  it("caches successful inventory and honors a forced reload", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { discover, calls } = makeDiscover(undefined);
          const discoverSkills = yield* makeCachedDevinSkillDiscovery(discover);
          const first = yield* discoverSkills(binary, options);
          const second = yield* discoverSkills(binary, options);
          const reloaded = yield* discoverSkills(binary, { ...options, forceReload: true });

          expect(calls()).toBe(2);
          expect([first.cached, second.cached, reloaded.cached]).toEqual([false, true, false]);
          expect(second.skills).toEqual(successResult.skills);
        }),
      ),
    ));

  it("retries discovery after an error result", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          let calls = 0;
          const discoverSkills = yield* makeCachedDevinSkillDiscovery(() =>
            Effect.sync(() =>
              ++calls === 1
                ? { skills: [], source: "devin-cli", cached: false, error: "not ready" }
                : successResult,
            ),
          );
          const first = yield* discoverSkills(binary, options);
          const second = yield* discoverSkills(binary, options);
          expect(calls).toBe(2);
          expect(first.error).toBe("not ready");
          expect(second.error).toBeUndefined();
        }),
      ),
    ));

  it("joins probes for one workspace while letting a second workspace finish independently", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          let calls = 0;
          const discoverSkills = yield* makeCachedDevinSkillDiscovery((_, input) =>
            Effect.gen(function* () {
              calls += 1;
              if (input.cwd === options.cwd) {
                yield* Deferred.succeed(started, undefined);
                yield* Deferred.await(release);
              }
              return successResult;
            }),
          );
          const first = yield* discoverSkills(binary, options).pipe(Effect.forkChild);
          yield* Deferred.await(started);
          const joined = yield* discoverSkills(binary, options).pipe(Effect.forkChild);
          const other = yield* discoverSkills(binary, { ...options, cwd: "/workspace/other" });
          expect(other.cached).toBe(false);
          yield* Deferred.succeed(release, undefined);
          expect((yield* Fiber.join(first)).cached).toBe(false);
          expect((yield* Fiber.join(joined)).cached).toBe(true);
          expect(calls).toBe(2);
        }),
      ),
    ));

  it("shares a forced refresh even when the first caller cancels", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          let calls = 0;
          const discoverSkills = yield* makeCachedDevinSkillDiscovery(() =>
            Effect.gen(function* () {
              calls += 1;
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
              return successResult;
            }),
          );
          const refresh = () =>
            discoverSkills(binary, { ...options, forceReload: true }).pipe(
              Effect.forkChild({ startImmediately: true }),
            );
          const first = yield* refresh();
          yield* Deferred.await(started);
          const joined = yield* refresh();
          yield* Fiber.interrupt(first);
          yield* Deferred.succeed(release, undefined);
          const expected = { ...successResult, cached: true };
          expect(yield* Fiber.join(joined)).toEqual(expected);
          expect(yield* discoverSkills(binary, options)).toEqual(expected);
          expect(calls).toBe(1);
        }),
      ),
    ));

  it("keys skill inventory by instance and environment", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { discover, calls } = makeDiscover(undefined);
          const discoverSkills = yield* makeCachedDevinSkillDiscovery(discover);
          yield* discoverSkills(binary, options);
          const scoped = { ...options, instanceId: "acct-1" };
          yield* discoverSkills(binary, scoped);
          yield* discoverSkills(binary, {
            ...scoped,
            environment: { DEVIN_API_SERVER_URL: "https://server.example.test" },
          });
          yield* discoverSkills(binary, scoped);
          yield* discoverSkills(binary, options);
          expect(calls()).toBe(3);
        }),
      ),
    ));

  it("runs cached discovery through the injected spawner", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { spawner, calls } = mockSkillsSpawner(() => ({
            stdout: DEVIN_SKILLS_FIXTURE_JSON,
            stderr: "",
            code: 0,
          }));
          const discoverSkills = yield* makeCachedDevinSkillDiscovery();
          const input = { ...options, childProcessSpawner: spawner };
          const first = yield* discoverSkills(binary, input);
          const second = yield* discoverSkills(binary, input);

          expect(calls).toHaveLength(1);
          expect(first.cached).toBe(false);
          expect(second.cached).toBe(true);
          expect(first.skills.map((skill) => skill.name)).toContain("interfaces:afk");
        }),
      ),
    ));
});

describe("normalizeDevinFastContextToolCall", () => {
  const fastContextCall = {
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "s-1",
      update: {
        sessionUpdate: "tool_call",
        title: "Searched for spawn arguments",
        kind: "search",
        _meta: { "cognition.ai/inferenceToolName": "find_code_context" },
      },
    },
  };

  it("prefixes fast-context tool call titles so they read distinct from plain grep", () => {
    const result = normalizeDevinFastContextToolCall(fastContextCall) as {
      params: { update: { title: string } };
    };
    expect(result.params.update.title).toBe("Fast Context: Searched for spawn arguments");
  });

  it("leaves ordinary grep tool calls untouched", () => {
    const plain = JSON.parse(JSON.stringify(fastContextCall));
    plain.params.update._meta["cognition.ai/inferenceToolName"] = "grep";
    expect(normalizeDevinFastContextToolCall(plain)).toEqual(plain);
  });

  it("leaves tool calls without meta or non-tool updates untouched", () => {
    const noMeta = JSON.parse(JSON.stringify(fastContextCall));
    delete noMeta.params.update._meta;
    expect(normalizeDevinFastContextToolCall(noMeta)).toEqual(noMeta);
    expect(
      normalizeDevinFastContextToolCall({
        method: "session/update",
        params: { update: { sessionUpdate: "agent_message_chunk" } },
      }),
    ).toEqual({
      method: "session/update",
      params: { update: { sessionUpdate: "agent_message_chunk" } },
    });
  });

  it("prefixes fast-context tool_call_update titles so updates keep the label", () => {
    const update = JSON.parse(JSON.stringify(fastContextCall));
    update.params.update.sessionUpdate = "tool_call_update";
    const result = normalizeDevinFastContextToolCall(update) as {
      params: { update: { title: string } };
    };
    expect(result.params.update.title).toBe("Fast Context: Searched for spawn arguments");
  });

  it("stays idempotent for tool_call_update titles already prefixed", () => {
    const update = JSON.parse(JSON.stringify(fastContextCall));
    update.params.update.sessionUpdate = "tool_call_update";
    update.params.update.title = "Fast Context: Searched for x";
    const result = normalizeDevinFastContextToolCall(update) as {
      params: { update: { title: string } };
    };
    expect(result.params.update.title).toBe("Fast Context: Searched for x");
  });

  it("does not double-prefix an already labeled title", () => {
    const labeled = JSON.parse(JSON.stringify(fastContextCall));
    labeled.params.update.title = "Fast Context: Searched for x";
    const result = normalizeDevinFastContextToolCall(labeled) as {
      params: { update: { title: string } };
    };
    expect(result.params.update.title).toBe("Fast Context: Searched for x");
  });

  it("composed normalizer still strips get_output block arguments", () => {
    const request = {
      method: "get_output",
      params: { arguments: { block: true, shellId: "1" } },
    };
    const result = normalizeDevinAcpMessage(request) as {
      params: { arguments: Record<string, unknown> };
    };
    expect(result.params.arguments).toEqual({ shellId: "1" });
  });
});
