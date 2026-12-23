import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import {
  buildProviderChildEnvironment,
  registerProviderCredentialKey,
  stripSynaraControlPlaneEnvironment,
  withoutProviderCredentialEnvironment,
} from "./providerChildEnvironment";

it("removes registered ambient provider credentials from account-scoped environments", () => {
  registerProviderCredentialKey("ACME_PROVIDER_TOKEN");
  expect(
    withoutProviderCredentialEnvironment({
      PATH: "/usr/bin",
      OPENAI_API_KEY: "ambient-openai",
      ACME_PROVIDER_TOKEN: "ambient-custom",
    }),
  ).toEqual({ PATH: "/usr/bin" });
});

it("gives launched programs no control-plane authority, injection hooks, or provider credentials", () => {
  const parent = {
    PATH: "/usr/bin",
    APP_ENV: "development",
    SYNARA_AUTH_TOKEN: "server-only",
    Synara_Auth_Token: "windows-case-variant",
    NODE_OPTIONS: "--require=/unrelated/preload.cjs",
    node_path: "/unrelated/modules",
    BUN_OPTIONS: "--preload=/unrelated/preload.ts",
    ELECTRON_RUN_AS_NODE: "1",
    OPENAI_API_KEY: "ambient-openai",
  };
  expect(withoutProviderCredentialEnvironment(stripSynaraControlPlaneEnvironment(parent))).toEqual({
    PATH: "/usr/bin",
    APP_ENV: "development",
  });
  expect(parent.SYNARA_AUTH_TOKEN).toBe("server-only");
});

describe("buildProviderChildEnvironment", () => {
  it("strips Synara control-plane and inherited native capabilities", () => {
    const env = buildProviderChildEnvironment({
      provider: "antigravity",
      baseEnv: {
        PATH: "/usr/bin",
        HOME: "/home/test",
        GEMINI_API_KEY: "provider-key",
        SYNARA_AUTH_TOKEN: "control-plane-secret",
        SYNARA_BROWSER_USE_PIPE_PATH: "/tmp/browser.sock",
        SYNARA_BROWSER_HOST_CAPABILITY: "private-desktop-capability",
        SYNARA_BROWSER_HOST_CAPABILITY_FD: "3",
        NODE_OPTIONS: "--require=/tmp/inject.js",
        NODE_REPL_SANDBOX_ALLOWED_UNIX_SOCKETS: "/tmp/other.sock",
      },
    });

    expect(env).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/test",
      GEMINI_API_KEY: "provider-key",
    });
  });

  it("strips control-plane and injection-hook keys in any casing", () => {
    const env = buildProviderChildEnvironment({
      provider: "claude",
      baseEnv: {
        PATH: "/usr/bin",
        Synara_Auth_Token: "windows-case-variant",
        synara_browser_host_capability: "private-desktop-capability",
        node_options: "--require=/tmp/inject.js",
        Node_Path: "/tmp/modules",
        bun_options: "--preload=/tmp/inject.ts",
        electron_run_as_node: "1",
      },
    });

    expect(env).toEqual({ PATH: "/usr/bin" });
  });

  it("admits only explicitly granted capability keys", () => {
    const env = buildProviderChildEnvironment({
      provider: "codex",
      baseEnv: {
        SYNARA_AUTH_TOKEN: "control-plane-secret",
        SYNARA_BROWSER_USE_PIPE_PATH: "/tmp/browser.sock",
        NODE_REPL_SANDBOX_ALLOWED_UNIX_SOCKETS: "/tmp/browser.sock",
      },
      inheritedSynaraKeys: ["SYNARA_BROWSER_USE_PIPE_PATH"],
      inheritedNativeCapabilityKeys: ["NODE_REPL_SANDBOX_ALLOWED_UNIX_SOCKETS"],
    });

    expect(env).toEqual({
      SYNARA_BROWSER_USE_PIPE_PATH: "/tmp/browser.sock",
      NODE_REPL_SANDBOX_ALLOWED_UNIX_SOCKETS: "/tmp/browser.sock",
    });
  });

  it("does not let overlays bypass the capability policy", () => {
    const env = buildProviderChildEnvironment({
      provider: "opencode",
      baseEnv: { PATH: "/usr/bin" },
      overrides: {
        OPENCODE_EXPERIMENTAL_WEBSOCKETS: "true",
        SYNARA_AUTH_TOKEN: "overlaid-control-plane-secret",
        NODE_OPTIONS: "--require=/tmp/inject.js",
      },
    });

    expect(env).toEqual({
      PATH: "/usr/bin",
      OPENCODE_EXPERIMENTAL_WEBSOCKETS: "true",
    });
  });

  it.each([
    ["claude", "ANTHROPIC_API_KEY", "GEMINI_API_KEY"],
    ["cursor", "CURSOR_API_KEY", "FACTORY_API_KEY"],
    ["droid", "FACTORY_API_KEY", "XAI_API_KEY"],
    ["antigravity", "GEMINI_API_KEY", "ANTHROPIC_API_KEY"],
    ["grok", "XAI_API_KEY", "GOOGLE_API_KEY"],
    ["mistralVibe", "MISTRAL_API_KEY", "XAI_API_KEY"],
  ] as const)(
    "grants %s only its declared provider credential group",
    (provider, grantedKey, unrelatedKey) => {
      const env = buildProviderChildEnvironment({
        provider,
        baseEnv: {
          PATH: "/usr/bin",
          [grantedKey]: "native-provider-secret",
          [unrelatedKey]: "unrelated-provider-secret",
        },
      });

      expect(env[grantedKey]).toBe("native-provider-secret");
      expect(env[unrelatedKey]).toBeUndefined();
    },
  );

  it.each(["claude", "cursor", "droid", "antigravity", "grok", "mistralVibe"] as const)(
    "does not leak OpenAI credentials into restricted %s children",
    (provider) => {
      const env = buildProviderChildEnvironment({
        provider,
        baseEnv: {
          PATH: "/usr/bin",
          OPENAI_API_KEY: "unrelated-openai-secret",
        },
      });

      expect(env.OPENAI_API_KEY).toBeUndefined();
    },
  );

  it("scrubs Mistral credentials from restricted non-Vibe children", () => {
    const env = buildProviderChildEnvironment({
      provider: "claude",
      baseEnv: { MISTRAL_API_KEY: "mistral-secret" },
    });
    expect(env.MISTRAL_API_KEY).toBeUndefined();
  });

  it.each(["codex", "opencode", "pi"] as const)(
    "preserves upstream credential discovery for multi-provider %s",
    (provider) => {
      const env = buildProviderChildEnvironment({
        provider,
        baseEnv: {
          ANTHROPIC_API_KEY: "anthropic-secret",
          GEMINI_API_KEY: "gemini-secret",
          OPENAI_API_KEY: "openai-secret",
          MISTRAL_API_KEY: "mistral-secret",
        },
      });

      expect(env.ANTHROPIC_API_KEY).toBe("anthropic-secret");
      expect(env.GEMINI_API_KEY).toBe("gemini-secret");
      expect(env.OPENAI_API_KEY).toBe("openai-secret");
      expect(env.MISTRAL_API_KEY).toBe("mistral-secret");
    },
  );

  it("keeps stripped authority absent in descendants", () => {
    const env = buildProviderChildEnvironment({
      provider: "grok",
      baseEnv: {
        XAI_API_KEY: "grok-secret",
        ANTHROPIC_API_KEY: "unrelated-secret",
        SYNARA_AUTH_TOKEN: "control-plane-secret",
      },
    });
    const descendantScript =
      "process.stdout.write(JSON.stringify({ xai: process.env.XAI_API_KEY, anthropic: process.env.ANTHROPIC_API_KEY, synara: process.env.SYNARA_AUTH_TOKEN }))";
    const parentScript = `const { spawnSync } = require("node:child_process"); const result = spawnSync(process.execPath, ["-e", ${JSON.stringify(descendantScript)}], { env: process.env, encoding: "utf8" }); process.stdout.write(result.stdout); process.stderr.write(result.stderr); process.exit(result.status ?? 1);`;
    const result = spawnSync(process.execPath, ["-e", parentScript], {
      env,
      encoding: "utf8",
    });

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ xai: "grok-secret" });
  });

  it("matches declared provider credential grants case-insensitively", () => {
    const env = buildProviderChildEnvironment({
      provider: "claude",
      baseEnv: {
        anthropic_api_key: "native-provider-secret",
        gemini_api_key: "unrelated-provider-secret",
      },
    });

    expect(env.anthropic_api_key).toBe("native-provider-secret");
    expect(env.gemini_api_key).toBeUndefined();
  });
});
