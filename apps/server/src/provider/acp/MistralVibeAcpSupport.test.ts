import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type * as Acp from "@agentclientprotocol/sdk";
import { Effect, Layer } from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";
import { describe, expect, it, vi } from "vitest";

import { AcpSessionRuntime, buildAcpSpawnProcessEnv } from "./AcpSessionRuntime.ts";
import type { AcpSessionRuntimeOptions, AcpSessionRuntimeShape } from "./AcpSessionRuntime.ts";
import {
  applyMistralVibeAcpModelSelection,
  buildMistralVibeAcpSpawnInput,
  discoverMistralVibeAcpModels,
  makeMistralVibeAcpRuntime,
  normalizeMistralVibeAcpIncomingMessage,
  readMistralVibeAcpCurrentModel,
  readMistralVibeResumeSessionId,
  resolveMistralVibeAcpAuthMethodId,
  resolveMistralVibeCliBinaryPath,
} from "./MistralVibeAcpSupport.ts";

function initializeWithAuthMethods(ids: ReadonlyArray<string>): Acp.InitializeResponse {
  return {
    protocolVersion: 1,
    authMethods: ids.map((id) => ({ id, name: id })),
  };
}

const modelConfig = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: "mistral-small-latest",
  options: [
    { value: "mistral-small-latest", name: "Mistral Small" },
    { value: "mistral-large-latest", name: "Mistral Large" },
  ],
} satisfies Acp.SessionConfigOption;

const thinkingConfig = {
  id: "thinking",
  name: "Thinking",
  category: "thought_level",
  type: "select",
  currentValue: "high",
  options: [
    { value: "low", name: "Low" },
    { value: "high", name: "High" },
  ],
} satisfies Acp.SessionConfigOption;

function makeConfigRuntime(initialOptions: ReadonlyArray<Acp.SessionConfigOption>) {
  let options = initialOptions;
  const calls: Array<{ readonly id: string; readonly value: string | boolean }> = [];
  let reads = 0;
  return {
    calls,
    reads: () => reads,
    runtime: {
      getConfigOptions: Effect.sync(() => {
        reads += 1;
        return options;
      }),
      setConfigOption: (id: string, value: string | boolean) =>
        Effect.sync(() => {
          calls.push({ id, value });
          options = options.map((option) =>
            option.id === id && option.type === "select" && typeof value === "string"
              ? { ...option, currentValue: value }
              : option,
          );
          return { configOptions: options } as Acp.SetSessionConfigOptionResponse;
        }),
    },
  };
}

describe("buildMistralVibeAcpSpawnInput", () => {
  it("runs vibe-acp with no arguments and declares the account boundary", () => {
    const spawn = buildMistralVibeAcpSpawnInput({ instanceId: "mistralVibe" }, "/tmp/project", {
      env: { PATH: "" },
      platform: "linux",
      pathExists: () => false,
    });
    expect(spawn).toMatchObject({
      command: "vibe-acp",
      args: [],
      cwd: "/tmp/project",
      providerEnvironment: { driver: "mistralVibe", instanceId: "mistralVibe" },
      credentialProvider: "mistralVibe",
    });
    expect(spawn.env).toBeUndefined();
  });

  it("honors custom binary/account settings without mutating settings or process env", () => {
    const key = "VIBE_ADAPTER_TEST_VALUE";
    const previous = process.env[key];
    const root = mkdtempSync(path.join(tmpdir(), "mistral-vibe-spawn-"));
    try {
      const settings = {
        binaryPath: "  /opt/mistral/bin/vibe-acp  ",
        environment: { [key]: "from-settings" },
        instanceId: "account-two",
        homeDir: root,
        isolationRootDir: root,
      };
      const spawn = buildMistralVibeAcpSpawnInput(settings, "/tmp/project", {
        env: { PATH: "" },
        platform: "linux",
        pathExists: () => false,
      });
      const finalEnv = buildAcpSpawnProcessEnv(spawn, { ...process.env, [key]: "ambient" });
      expect(spawn.command).toBe("/opt/mistral/bin/vibe-acp");
      expect(spawn.args).toEqual([]);
      expect(spawn.env).toBeUndefined();
      expect(finalEnv[key]).toBe("from-settings");
      expect(finalEnv.HOME).toContain(root);
      expect(finalEnv.HOME).not.toBe(process.env.HOME);
      expect(settings).toEqual({
        binaryPath: "  /opt/mistral/bin/vibe-acp  ",
        environment: { [key]: "from-settings" },
        instanceId: "account-two",
        homeDir: root,
        isolationRootDir: root,
      });
      expect(process.env[key]).toBe(previous);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("resolveMistralVibeCliBinaryPath", () => {
  it("uses a configured executable without searching PATH", () => {
    expect(
      resolveMistralVibeCliBinaryPath("  /opt/mistral/bin/vibe-acp  ", {
        env: { PATH: "" },
        platform: "linux",
        pathExists: () => false,
      }),
    ).toBe("/opt/mistral/bin/vibe-acp");
  });

  it("falls back to the user-local installer location", () => {
    const homeDir = path.join(tmpdir(), "mistral-vibe-home");
    const localBin = path.join(homeDir, ".local", "bin", "vibe-acp");
    expect(
      resolveMistralVibeCliBinaryPath(undefined, {
        env: { PATH: "" },
        platform: "linux",
        homeDir,
        pathExists: (candidate) => candidate === localBin,
      }),
    ).toBe(localBin);
  });

  it("keeps the command name when no executable is found", () => {
    expect(
      resolveMistralVibeCliBinaryPath(undefined, {
        env: { PATH: "" },
        platform: "linux",
        homeDir: path.join(tmpdir(), "missing-mistral-vibe-home"),
        pathExists: () => false,
      }),
    ).toBe("vibe-acp");
  });
});

describe("normalizeMistralVibeAcpIncomingMessage", () => {
  it("leaves non-authentication -32000 errors unchanged", () => {
    const message = {
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32000, message: "Rate limit exceeded" },
    };
    expect(normalizeMistralVibeAcpIncomingMessage(message)).toBe(message);
  });

  it("does not classify a credential-store I/O failure as an auth challenge", () => {
    const message = {
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32000, message: "Failed to write credential store: EACCES" },
    };
    expect(normalizeMistralVibeAcpIncomingMessage(message)).toBe(message);
  });

  it("does not rewrite an unrelated error containing log in", () => {
    const message = {
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32000, message: "Failed to log in to the credential store" },
    };
    expect(normalizeMistralVibeAcpIncomingMessage(message)).toBe(message);
  });
});

describe("makeMistralVibeAcpRuntime", () => {
  it("keeps auth on-demand and recognizes Vibe's -32000 sign-in challenges", async () => {
    const fakeRuntime = {} as AcpSessionRuntimeShape;
    let capturedOptions: AcpSessionRuntimeOptions | undefined;
    const layerSpy = vi.spyOn(AcpSessionRuntime, "layer").mockImplementation((options) => {
      capturedOptions = options;
      return Layer.succeed(AcpSessionRuntime, fakeRuntime);
    });

    try {
      const runtime = await Effect.runPromise(
        makeMistralVibeAcpRuntime({
          childProcessSpawner: {} as ChildProcessSpawner.ChildProcessSpawner["Service"],
          mistralVibeSettings: { binaryPath: "vibe-acp" },
          cwd: "/tmp/project",
          clientInfo: { name: "Synara", version: "0.0.0" },
        }).pipe(Effect.scoped),
      );
      expect(runtime).toBe(fakeRuntime);
      expect(capturedOptions?.authPolicy).toBe("on-demand");
      expect(capturedOptions?.spawn).toMatchObject({ command: "vibe-acp", args: [] });
      expect(
        capturedOptions?.normalizeIncomingMessage?.({
          jsonrpc: "2.0",
          id: 1,
          error: { code: -32000, message: "Sign in to Mistral to continue." },
        }),
      ).toMatchObject({
        error: { message: expect.stringContaining("Authentication required") },
      });
    } finally {
      layerSpy.mockRestore();
    }
  });

  it("disables interactive authentication for discovery-only runtimes", async () => {
    const fakeRuntime = {} as AcpSessionRuntimeShape;
    let capturedOptions: AcpSessionRuntimeOptions | undefined;
    const layerSpy = vi.spyOn(AcpSessionRuntime, "layer").mockImplementation((options) => {
      capturedOptions = options;
      return Layer.succeed(AcpSessionRuntime, fakeRuntime);
    });

    try {
      await Effect.runPromise(
        makeMistralVibeAcpRuntime({
          childProcessSpawner: {} as ChildProcessSpawner.ChildProcessSpawner["Service"],
          mistralVibeSettings: undefined,
          allowInteractiveAuth: false,
          cwd: "/tmp/project",
          clientInfo: { name: "Synara Model Discovery", version: "0.0.0" },
        }).pipe(Effect.scoped),
      );
      expect(capturedOptions?.authPolicy).toBe("on-demand");
      expect(capturedOptions?.authMethodId).toBeUndefined();
      const error = await Effect.runPromise(
        Effect.flip(
          capturedOptions!.resolveAuthMethodId!(initializeWithAuthMethods(["browser-auth"])),
        ),
      );
      expect(error.message).toContain("model discovery requires authentication");
      expect(error.message).toContain("MISTRAL_API_KEY");
    } finally {
      layerSpy.mockRestore();
    }
  });
});

describe("resolveMistralVibeAcpAuthMethodId", () => {
  it("uses only an advertised Vibe browser auth method", async () => {
    await expect(
      Effect.runPromise(
        resolveMistralVibeAcpAuthMethodId(
          initializeWithAuthMethods(["browser-auth-delegated", "browser-auth"]),
        ),
      ),
    ).resolves.toBe("browser-auth");
    await expect(
      Effect.runPromise(
        resolveMistralVibeAcpAuthMethodId(initializeWithAuthMethods(["browser-auth-delegated"])),
      ),
    ).resolves.toBe("browser-auth-delegated");
  });

  it("fails with setup guidance when Vibe advertises no supported method", async () => {
    const error = await Effect.runPromise(
      Effect.flip(resolveMistralVibeAcpAuthMethodId(initializeWithAuthMethods(["vibe-setup"]))),
    );
    expect(error.message).toContain("authentication is unavailable");
    expect(error.message).toContain("MISTRAL_API_KEY");
    expect(error).toMatchObject({
      data: { detail: expect.stringContaining("MISTRAL_API_KEY") },
    });
  });
});

describe("applyMistralVibeAcpModelSelection", () => {
  it("sets model before thinking and refreshes capabilities between them", async () => {
    const fake = makeConfigRuntime([modelConfig, thinkingConfig]);
    await Effect.runPromise(
      applyMistralVibeAcpModelSelection({
        runtime: fake.runtime,
        model: "mistral-large-latest",
        thinkingLevel: "low",
        mapError: ({ cause }) => cause,
      }),
    );
    expect(fake.calls).toEqual([
      { id: "model", value: "mistral-large-latest" },
      { id: "thinking", value: "low" },
    ]);
    expect(fake.reads()).toBe(2);
  });

  it("never sends the native auto sentinel to ACP", async () => {
    const fake = makeConfigRuntime([modelConfig, thinkingConfig]);
    await Effect.runPromise(
      applyMistralVibeAcpModelSelection({
        runtime: fake.runtime,
        model: "auto",
        mapError: ({ cause }) => cause,
      }),
    );
    expect(fake.calls).toEqual([]);
  });

  it("refuses thinking selection when Vibe does not expose that config id", async () => {
    const fake = makeConfigRuntime([modelConfig]);
    const error = await Effect.runPromise(
      Effect.flip(
        applyMistralVibeAcpModelSelection({
          runtime: fake.runtime,
          thinkingLevel: "high",
          mapError: ({ cause }) => cause,
        }),
      ),
    );
    expect(error.message).toContain("'thinking'");
    expect(fake.calls).toEqual([]);
  });
});

describe("readMistralVibeAcpCurrentModel", () => {
  it("reads the model currently selected by Vibe", async () => {
    const current = await Effect.runPromise(
      readMistralVibeAcpCurrentModel({
        getConfigOptions: Effect.succeed([
          { ...modelConfig, currentValue: "mistral-large-latest" },
        ]),
      }),
    );
    expect(current).toBe("mistral-large-latest");
  });
});

describe("discoverMistralVibeAcpModels", () => {
  it("reads model slugs and thinking levels dynamically from ACP config", async () => {
    const models = await Effect.runPromise(
      discoverMistralVibeAcpModels({
        getConfigOptions: Effect.succeed([
          {
            ...modelConfig,
            options: [
              modelConfig.options[0]!,
              {
                value: "mistral-large-latest",
                name: "Mistral Large",
                _meta: { thinking_levels: ["medium", "x-custom"] },
              },
              { value: "vendor/custom-alias", name: "Custom alias" },
            ],
          },
          thinkingConfig,
        ]),
      }),
    );

    expect(models.source).toBe("mistral-vibe-acp");
    expect(models.models.map((model) => model.slug)).toEqual([
      "mistral-small-latest",
      "mistral-large-latest",
      "vendor/custom-alias",
    ]);
    expect(models.models[0]?.supportedReasoningEfforts).toEqual([
      { value: "low", label: "Low" },
      { value: "high", label: "High" },
    ]);
    expect(models.models[1]?.supportedReasoningEfforts).toEqual([
      { value: "medium", label: "Medium" },
      { value: "x-custom", label: "X-custom" },
    ]);
    expect(models.models[1]?.optionDescriptors?.[0]).toMatchObject({
      id: "thinkingLevel",
      type: "select",
    });
    expect(models.models[2]?.supportedReasoningEfforts).toEqual([]);
  });

  it("puts Vibe's current model first for an undiscovered composer selection", async () => {
    const models = await Effect.runPromise(
      discoverMistralVibeAcpModels({
        getConfigOptions: Effect.succeed([
          { ...modelConfig, currentValue: "mistral-large-latest" },
        ]),
      }),
    );
    expect(models.models.map((model) => model.slug)).toEqual([
      "mistral-large-latest",
      "mistral-small-latest",
    ]);
  });
});

describe("readMistralVibeResumeSessionId", () => {
  it("accepts only the current versioned cursor shape", () => {
    expect(
      readMistralVibeResumeSessionId({ schemaVersion: 1, sessionId: "  native-session  " }),
    ).toBe("native-session");
    expect(
      readMistralVibeResumeSessionId({ schemaVersion: 2, sessionId: "native" }),
    ).toBeUndefined();
    expect(readMistralVibeResumeSessionId("native")).toBeUndefined();
    expect(readMistralVibeResumeSessionId({ schemaVersion: 1, sessionId: " " })).toBeUndefined();
  });
});
