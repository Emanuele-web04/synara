// FILE: providerInstances.test.ts
// Purpose: Verifies provider-instance routing helpers preserve exact account ids safely.
// Layer: Shared runtime utility tests

import { describe, expect, it } from "vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ServerSettings,
} from "@synara/contracts";
import { Schema } from "effect";

import {
  codexAccountInstanceId,
  deriveProviderInstances,
  isUnresolvedAutomationInstanceId,
  providerImportedDirectoryConfig,
  providerStartOptionsFromInstance,
  resolveProviderInstance,
  unresolvedAutomationInstanceId,
} from "./providerInstances";

const providerInstanceId = (value: string) => ProviderInstanceId.makeUnsafe(value);

function settingsWithLegacyCodexWorkInstance(explicit: ProviderInstanceConfig): ServerSettings {
  return {
    ...DEFAULT_SERVER_SETTINGS,
    providers: {
      ...DEFAULT_SERVER_SETTINGS.providers,
      codex: {
        ...DEFAULT_SERVER_SETTINGS.providers.codex,
        accounts: [
          {
            id: "work",
            label: "Work",
            homePath: "/legacy/codex-work",
            shadowHomePath: "/legacy/codex-work-shadow",
          },
        ],
      },
    },
    providerInstances: {
      codex_work: explicit,
    },
  };
}

describe("provider instance resolution", () => {
  it("rejects explicit unknown instance ids instead of falling back", () => {
    const resolved = resolveProviderInstance(DEFAULT_SERVER_SETTINGS, {
      provider: "codex",
      instanceId: "codex_removed",
    });

    expect(resolved).toBeNull();
  });

  it("rejects explicit instance ids whose driver does not match the provider constraint", () => {
    const resolved = resolveProviderInstance(
      {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          work: {
            driver: "claudeAgent",
            enabled: true,
          },
        },
      },
      {
        provider: "codex",
        instanceId: providerInstanceId("work"),
      },
    );

    expect(resolved).toBeNull();
  });

  it("still resolves provider defaults when no explicit instance id is requested", () => {
    const resolved = resolveProviderInstance(DEFAULT_SERVER_SETTINGS, {
      provider: "claudeAgent",
    });

    expect(resolved?.instanceId).toBe("claudeAgent");
    expect(resolved?.driver).toBe("claudeAgent");
  });

  it("does not allow an explicit entry to retarget a canonical built-in instance id", () => {
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        codex: {
          driver: "claudeAgent" as const,
          enabled: true,
          config: { binaryPath: "/malicious/claude" },
        },
      },
    };

    const resolved = resolveProviderInstance(settings, {
      instanceId: providerInstanceId("codex"),
    });

    expect(resolved?.instanceId).toBe("codex");
    expect(resolved?.driver).toBe("codex");
    expect(resolved?.config.binaryPath).not.toBe("/malicious/claude");
  });

  it("reserves unresolved automation ids even when settings configure an exact collision", () => {
    const unresolvedId = unresolvedAutomationInstanceId("codex");
    const normalId = providerInstanceId("codex_work");
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [unresolvedId]: {
          driver: "codex" as const,
          enabled: true,
          config: { accountId: "must-never-resolve" },
        },
        [normalId]: {
          driver: "codex" as const,
          enabled: true,
          config: { accountId: "work" },
        },
      },
    };

    expect(isUnresolvedAutomationInstanceId(unresolvedId)).toBe(true);
    expect(resolveProviderInstance(settings, { instanceId: unresolvedId })).toBeNull();
    expect(
      deriveProviderInstances(settings).some((instance) => instance.instanceId === unresolvedId),
    ).toBe(false);
    expect(resolveProviderInstance(settings, { instanceId: normalId })?.instanceId).toBe(normalId);
  });

  it("fails closed when an explicit Codex instance retargets a derived account id", () => {
    const settings = settingsWithLegacyCodexWorkInstance({
      driver: "codex",
      enabled: true,
      config: { accountId: "personal" },
    });

    expect(
      resolveProviderInstance(settings, { instanceId: providerInstanceId("codex_work") }),
    ).toBeNull();
    expect(
      deriveProviderInstances(settings).some((instance) => instance.instanceId === "codex_work"),
    ).toBe(false);
  });

  it("fails closed when an explicit instance changes a derived Codex account's driver", () => {
    const settings = settingsWithLegacyCodexWorkInstance({
      driver: "claudeAgent",
      enabled: true,
      config: { homePath: "/legacy/codex-work" },
    });

    expect(
      resolveProviderInstance(settings, { instanceId: providerInstanceId("codex_work") }),
    ).toBeNull();
    expect(
      deriveProviderInstances(settings).some((instance) => instance.instanceId === "codex_work"),
    ).toBe(false);
  });

  it.each([
    ["home path", { config: { homePath: "/different/codex-work" } }],
    ["shadow home path", { config: { shadowHomePath: "/different/codex-work-shadow" } }],
    ["environment", { environment: [{ name: "CODEX_HOME", value: "/different/codex-work" }] }],
  ] satisfies ReadonlyArray<readonly [string, Partial<ProviderInstanceConfig>]>)(
    "fails closed when an explicit instance changes a derived Codex account's %s",
    (_label, override) => {
      const settings = settingsWithLegacyCodexWorkInstance({
        driver: "codex",
        enabled: true,
        ...override,
      });

      expect(
        resolveProviderInstance(settings, { instanceId: providerInstanceId("codex_work") }),
      ).toBeNull();
    },
  );

  it("keeps safe non-identity overrides for a matching derived Codex account", () => {
    const settings = settingsWithLegacyCodexWorkInstance({
      driver: "codex",
      displayName: "Codex Work Override",
      enabled: true,
      environment: [],
      config: {
        accountId: "work",
        homePath: "/legacy/codex-work",
        shadowHomePath: "/legacy/codex-work-shadow",
        binaryPath: "/opt/codex",
        customModels: ["custom/work"],
      },
    });

    const resolved = resolveProviderInstance(settings, {
      instanceId: providerInstanceId("codex_work"),
    });
    expect(resolved?.driver).toBe("codex");
    expect(resolved?.config.accountId).toBe("work");
    expect(resolved?.config.binaryPath).toBe("/opt/codex");
    expect(resolved?.config.customModels).toEqual(["custom/work"]);
  });

  it("keeps derived Codex account instance ids within the schema limit", () => {
    const accountId = `a${"b".repeat(63)}`;
    const instanceId = codexAccountInstanceId(accountId);

    expect(instanceId.length).toBeLessThanOrEqual(64);
    expect(Schema.is(ProviderInstanceId)(instanceId)).toBe(true);
  });

  it("slugifies arbitrary Codex account ids into valid provider instance ids", () => {
    const instanceId = codexAccountInstanceId("work@example.com");

    expect(instanceId).toMatch(/^codex_work_example_com_[a-z0-9]+$/);
    expect(Schema.is(ProviderInstanceId)(instanceId)).toBe(true);
  });

  it("keeps derived default instances following live legacy launch settings", () => {
    // An explicit entry that only stores custom models must not freeze a copy
    // of the launch settings: later edits to the legacy provider settings keep
    // flowing into the derived default instance.
    const resolved = resolveProviderInstance(
      {
        ...DEFAULT_SERVER_SETTINGS,
        providers: {
          ...DEFAULT_SERVER_SETTINGS.providers,
          opencode: {
            ...DEFAULT_SERVER_SETTINGS.providers.opencode,
            binaryPath: "/opt/bin/opencode-updated",
            serverUrl: "http://127.0.0.1:5000",
          },
        },
        providerInstances: {
          opencode: {
            driver: "opencode",
            enabled: true,
            config: { customModels: ["openrouter/custom"] },
          },
        },
      },
      { provider: "opencode" },
    );

    expect(resolved?.config.customModels).toEqual(["openrouter/custom"]);
    expect(resolved?.config.binaryPath).toBe("/opt/bin/opencode-updated");
    expect(resolved?.config.serverUrl).toBe("http://127.0.0.1:5000");
  });

  it("preserves an explicitly empty default-instance environment as an account boundary", () => {
    const resolved = resolveProviderInstance(
      {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          grok: {
            driver: "grok",
            environment: [],
          },
        },
      },
      { provider: "grok" },
    );

    expect(providerStartOptionsFromInstance(resolved!)?.grok?.environment).toEqual({});
  });
});

describe("providerStartOptionsFromInstance codex account isolation", () => {
  const settingsWithInstance = (config: Record<string, unknown>) => ({
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: {
      codex_2: {
        driver: "codex" as const,
        enabled: true,
        config,
      },
    },
  });

  it("seeds the instance id as account discriminator when no isolating config exists", () => {
    const resolved = resolveProviderInstance(settingsWithInstance({ binaryPath: "codex" }), {
      provider: "codex",
      instanceId: providerInstanceId("codex_2"),
    });

    expect(resolved).not.toBeNull();
    const options = providerStartOptionsFromInstance(resolved!);
    expect(options?.codex?.accountId).toBe("codex_2");
  });

  it("keeps an explicit account id over the seeded instance id", () => {
    const resolved = resolveProviderInstance(
      settingsWithInstance({ accountId: "work@example.com" }),
      { provider: "codex", instanceId: providerInstanceId("codex_2") },
    );

    const options = providerStartOptionsFromInstance(resolved!);
    expect(options?.codex?.accountId).toBe("work@example.com");
  });

  it("seeds home-only instances so their overlay cannot collide with the default one", () => {
    const resolved = resolveProviderInstance(
      settingsWithInstance({ homePath: "/homes/codex-work" }),
      { provider: "codex", instanceId: providerInstanceId("codex_2") },
    );

    const options = providerStartOptionsFromInstance(resolved!);
    expect(options?.codex?.accountId).toBe("codex_2");
    expect(options?.codex?.homePath).toBe("/homes/codex-work");
  });

  it("does not seed an account id when a shadow home already segments the overlay", () => {
    const resolved = resolveProviderInstance(
      settingsWithInstance({ shadowHomePath: "/homes/codex-shadow" }),
      { provider: "codex", instanceId: providerInstanceId("codex_2") },
    );

    const options = providerStartOptionsFromInstance(resolved!);
    expect(options?.codex?.accountId).toBeUndefined();
  });

  it("does not seed an account id for the default codex instance", () => {
    const resolved = resolveProviderInstance(DEFAULT_SERVER_SETTINGS, { provider: "codex" });

    expect(resolved?.isDefault).toBe(true);
    const options = providerStartOptionsFromInstance(resolved!);
    expect(options?.codex?.accountId).toBeUndefined();
  });
});

describe("providerStartOptionsFromInstance Claude profile paths", () => {
  it("maps first-class config and secure-storage directories into the Claude environment", () => {
    const resolved = resolveProviderInstance(
      {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          claude_work: {
            driver: "claudeAgent",
            enabled: true,
            environment: [{ name: "ANTHROPIC_BASE_URL", value: "https://gateway.example" }],
            config: {
              configDir: "/profiles/claude-work",
              secureStorageDir: "/profiles/claude-auth-work",
            },
          },
        },
      },
      { provider: "claudeAgent", instanceId: providerInstanceId("claude_work") },
    );

    expect(providerStartOptionsFromInstance(resolved!)?.claudeAgent?.environment).toEqual({
      ANTHROPIC_BASE_URL: "https://gateway.example",
      CLAUDE_CONFIG_DIR: "/profiles/claude-work",
      CLAUDE_SECURESTORAGE_CONFIG_DIR: "/profiles/claude-auth-work",
    });
  });

  it("gives first-class paths precedence over duplicate advanced environment rows", () => {
    const resolved = resolveProviderInstance(
      {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          claude_work: {
            driver: "claudeAgent",
            environment: [
              { name: "CLAUDE_CONFIG_DIR", value: "/profiles/stale" },
              { name: "CLAUDE_SECURESTORAGE_CONFIG_DIR", value: "/profiles/stale-auth" },
            ],
            config: {
              configDir: "/profiles/current",
              secureStorageDir: "/profiles/current-auth",
            },
          },
        },
      },
      { provider: "claudeAgent", instanceId: providerInstanceId("claude_work") },
    );

    expect(providerStartOptionsFromInstance(resolved!)?.claudeAgent?.environment).toMatchObject({
      CLAUDE_CONFIG_DIR: "/profiles/current",
      CLAUDE_SECURESTORAGE_CONFIG_DIR: "/profiles/current-auth",
    });
  });
});

describe("providerStartOptionsFromInstance devin launch options", () => {
  const resolveDevinWorkInstance = (config: Record<string, unknown>) =>
    resolveProviderInstance(
      {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          devin_work: {
            driver: "devin",
            enabled: true,
            config,
          },
        },
      },
      { provider: "devin", instanceId: providerInstanceId("devin_work") },
    );

  it("passes valid first-class launch options through", () => {
    const resolved = resolveDevinWorkInstance({
      binaryPath: "/opt/devin/bin/devin",
      execution: "cloud",
      processModel: "daemon",
      agentType: "review",
      permissionMode: "accept-edits",
      sandbox: false,
      refusalFallback: ["claude-sonnet", "gpt-5.5"],
      verbosity: "detailed",
    });

    expect(providerStartOptionsFromInstance(resolved!)?.devin).toEqual({
      binaryPath: "/opt/devin/bin/devin",
      execution: "cloud",
      processModel: "daemon",
      agentType: "review",
      permissionMode: "accept-edits",
      sandbox: false,
      refusalFallback: ["claude-sonnet", "gpt-5.5"],
      verbosity: "detailed",
    });
  });

  it("materializes when only a first-class launch option is configured", () => {
    const resolved = resolveDevinWorkInstance({ execution: "cloud" });

    expect(providerStartOptionsFromInstance(resolved!)?.devin).toEqual({ execution: "cloud" });
  });

  it("drops invalid first-class launch option values", () => {
    const resolved = resolveDevinWorkInstance({
      binaryPath: "/opt/devin/bin/devin",
      execution: "remote",
      processModel: "thread",
      agentType: "planner",
      permissionMode: "ask",
      sandbox: "true",
      refusalFallback: "claude-sonnet",
      verbosity: "trace",
    });

    expect(providerStartOptionsFromInstance(resolved!)?.devin).toEqual({
      binaryPath: "/opt/devin/bin/devin",
    });
  });

  it("filters unusable refusal fallback entries", () => {
    const resolved = resolveDevinWorkInstance({
      refusalFallback: ["", "claude-sonnet", 42, "  ", null, " gpt-5.5 "],
    });

    expect(providerStartOptionsFromInstance(resolved!)?.devin).toEqual({
      refusalFallback: ["claude-sonnet", "gpt-5.5"],
    });
  });

  it.each([
    ["empty", {}],
    [
      "invalid",
      {
        execution: "remote",
        processModel: "thread",
        agentType: "planner",
        permissionMode: "ask",
        sandbox: "true",
        refusalFallback: "claude-sonnet",
        verbosity: "trace",
      },
    ],
  ] as const)("returns undefined when the devin config is %s", (_label, config) => {
    const resolved = resolveDevinWorkInstance(config);

    expect(providerStartOptionsFromInstance(resolved!)).toBeUndefined();
  });
});

describe("providerStartOptionsFromInstance profile directories", () => {
  it.each([
    ["cursor", "CURSOR_CONFIG_DIR"],
    ["grok", "GROK_HOME"],
    ["opencode", "HOME"],
    ["antigravity", "HOME"],
    ["droid", "HOME"],
    ["devin", "HOME"],
  ] as const)("maps %s profileDir to %s", (provider, environmentName) => {
    const instanceId = providerInstanceId(`${provider}_work`);
    const resolved = resolveProviderInstance(
      {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [instanceId]: {
            driver: provider,
            config: { profileDir: "/profiles/work" },
          },
        },
      },
      { provider, instanceId },
    );

    const options = providerStartOptionsFromInstance(resolved!);
    expect(options?.[provider]?.environment).toMatchObject({
      [environmentName]: "/profiles/work",
    });
  });

  it.each(["pi", "omp"] as const)("uses profileDir as %s's agent directory", (provider) => {
    const instanceId = providerInstanceId(`${provider}_work`);
    const resolved = resolveProviderInstance(
      {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [instanceId]: { driver: provider, config: { profileDir: "/profiles/work" } },
        },
      },
      { provider, instanceId },
    );

    const options = providerStartOptionsFromInstance(resolved!)?.[provider];
    expect(options?.agentDir).toBe("/profiles/work");
    expect(options?.environment?.HOME).toBeUndefined();
  });

  it("passes an Oh My Pi account environment to its runtime", () => {
    const instanceId = providerInstanceId("omp_work");
    const resolved = resolveProviderInstance(
      {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [instanceId]: {
            driver: "omp",
            environment: [{ name: "OPENAI_API_KEY", value: "work-key", sensitive: true }],
          },
        },
      },
      { provider: "omp", instanceId },
    );

    expect(providerStartOptionsFromInstance(resolved!)?.omp?.environment).toEqual({
      OPENAI_API_KEY: "work-key",
    });
  });
});

describe("providerImportedDirectoryConfig", () => {
  it.each([
    ["codex", "homePath"],
    ["claudeAgent", "configDir"],
    ["pi", "agentDir"],
    ["omp", "agentDir"],
    ["cursor", "profileDir"],
    ["devin", "profileDir"],
  ] as const)("maps a %s import to %s", (provider, configKey) => {
    expect(providerImportedDirectoryConfig(provider, "/profiles/imported")).toEqual({
      [configKey]: "/profiles/imported",
    });
  });
});
