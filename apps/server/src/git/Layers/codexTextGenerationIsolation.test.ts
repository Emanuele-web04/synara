// FILE: codexTextGenerationIsolation.test.ts
// Purpose: Verifies config, environment, tool, credential, and resource isolation.
// Layer: Server text-generation isolation tests.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, FileSystem } from "effect";
import { parse as parseToml } from "smol-toml";
import { expect } from "vitest";

import { prepareCodexAuthTracking, type CodexPreparedAuthSource } from "../../codexProcessEnv.ts";

import {
  acquireSecureTempDirectory,
  acquireSecureTempFile,
  assertNoExternalCodexConfigLayers,
  buildCodexTextGenerationChildEnv,
  buildCodexTextGenerationCliConfigArgs,
  buildCodexTextGenerationConfig,
  buildCodexTextGenerationModelCatalog,
  buildCodexTextGenerationRuntimeConfig,
  CODEX_TEXT_GENERATION_DROPPABLE_CLI_CONFIG_KEYS,
  CodexTextGenerationAuthError,
  CodexTextGenerationConfigError,
  parseDroppableRejectedCodexConfigKey,
  prepareCodexTextGenerationAuthSnapshot,
} from "./codexTextGenerationIsolation.ts";

// The first Codex CLI whose `[agents]` table holds settings instead of roles.
const AGENTS_SETTINGS_CODEX_VERSION = "0.145.0";
const STRICT_CONFIG_CODEX_VERSION = "0.177.1";

function readDottedConfigValue(root: Record<string, unknown>, key: string): unknown {
  return key
    .split(".")
    .reduce<unknown>(
      (table, segment) =>
        table !== null && typeof table === "object"
          ? (table as Record<string, unknown>)[segment]
          : undefined,
      root,
    );
}

function refusal(key: string): string {
  return `Error: unknown configuration field \`${key}\` for -c/--config. Use a dedicated flag or set the key in config.toml.`;
}

function privateMode(path: string): number {
  return statSync(path).mode & 0o777;
}

function bindAuthSource(authFilePath: string): CodexPreparedAuthSource {
  const canonicalHomePath = realpathSync(dirname(authFilePath));
  const stat = lstatSync(canonicalHomePath, { bigint: true });
  return {
    kind: "bound",
    canonicalHomePath,
    device: stat.dev,
    inode: stat.ino,
  };
}

function jwt(expirySeconds: number, extra: Record<string, unknown> = {}): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode({ exp: expirySeconds, ...extra })}.signature`;
}

it.layer(NodeServices.layer)("Codex text-generation isolation", (it) => {
  it.effect("rebuilds only 0.105-compatible provider routing and credential env names", () =>
    Effect.sync(() => {
      const result = buildCodexTextGenerationConfig(
        [
          'profile = "work profile"',
          'model = "root-model"',
          'model_provider = "unused"',
          'cli_auth_credentials_store = "ephemeral"',
          'sqlite_home = "/private/shared.sqlite"',
          'notify = ["/bin/sh", "-c", "unsafe"]',
          'instructions = "unsafe"',
          '"profiles"."work profile"."model" = "profile-model"',
          '"profiles"."work profile"."model_provider" = "azure.prod"',
          "",
          '[model_providers."azure.prod"]',
          'base_url = "https://azure.example.test/openai"',
          'env_key = "AZURE_OPENAI_API_KEY"',
          'env_http_headers = { "api-key" = "AZURE_HEADER_KEY" }',
          'wire_api = "responses"',
          "websocket_connect_timeout_ms = 999",
          'unknown_future_command = ["sh", "-c", "unsafe"]',
          "",
          "[mcp_servers.unsafe]",
          'command = "unsafe-mcp"',
          "",
          "[features]",
          "shell_tool = true",
        ].join("\n"),
      );
      const parsed = parseToml(result.content) as Record<string, unknown>;
      const providers = parsed.model_providers as Record<string, Record<string, unknown>>;
      const selected = providers["azure.prod"]!;

      expect(result.selectedProviderId).toBe("azure.prod");
      expect(result.providerEnvKeys).toEqual(["AZURE_HEADER_KEY", "AZURE_OPENAI_API_KEY"]);
      expect(result.usesAwsCredentials).toBe(false);
      expect(parsed.model).toBe("profile-model");
      expect(parsed.cli_auth_credentials_store).toBe("file");
      expect(selected).toMatchObject({
        name: "azure.prod",
        base_url: "https://azure.example.test/openai",
        env_key: "AZURE_OPENAI_API_KEY",
        env_http_headers: { "api-key": "AZURE_HEADER_KEY" },
        wire_api: "responses",
      });
      expect(selected).not.toHaveProperty("websocket_connect_timeout_ms");
      expect(selected).not.toHaveProperty("unknown_future_command");
      for (const forbidden of [
        "profile",
        "profiles",
        "sqlite_home",
        "notify",
        "instructions",
        "mcp_servers",
        "features",
      ]) {
        expect(parsed).not.toHaveProperty(forbidden);
      }
    }),
  );

  it.effect("rejects malformed, command-backed, profile-backed, and invalid header config", () =>
    Effect.sync(() => {
      expect(() => buildCodexTextGenerationConfig('model = "unterminated')).toThrowError(
        CodexTextGenerationConfigError,
      );
      expect(() =>
        buildCodexTextGenerationConfig(
          'model_provider="x"\n[model_providers.x]\nname="x"\n[model_providers.x.auth]\ncommand="helper"',
        ),
      ).toThrowError(/command-backed/);
      expect(() =>
        buildCodexTextGenerationConfig(
          'model_provider="x"\n[model_providers.x]\nname="x"\n[model_providers.x.aws]\nprofile="unsafe"',
        ),
      ).toThrowError(/built-in amazon-bedrock/);
      expect(() =>
        buildCodexTextGenerationConfig(
          'model_provider="amazon-bedrock"\n[model_providers.amazon-bedrock.aws]\nprofile="unsafe"',
        ),
      ).toThrowError(/credential_process/);
      expect(() =>
        buildCodexTextGenerationConfig(
          'model_provider="x"\n[model_providers.x]\nname="x"\nenv_http_headers={ Authorization="bad-name!" }',
        ),
      ).toThrowError(/provider credential environment variable/);
      expect(() =>
        buildCodexTextGenerationConfig(
          'model_provider="x"\n[model_providers.x]\nname="x"\nenv_http_headers={ Authorization="SSH_AUTH_SOCK" }',
        ),
      ).toThrowError(/process-control or application secret/);
      for (const envName of ["PATH", "LD_AUDIT", "DYLD_PRINT_TO_FILE", "OPENSSL_CONF"]) {
        expect(() =>
          buildCodexTextGenerationConfig(
            `model_provider="x"\n[model_providers.x]\nname="x"\nenv_key="${envName}"`,
          ),
        ).toThrowError(/process-control or application secret/);
      }
    }),
  );

  it.effect("fails closed when a higher or additive external config layer exists", () =>
    Effect.sync(() => {
      expect(() =>
        assertNoExternalCodexConfigLayers({
          platform: "linux",
          systemConfigPaths: ["/etc/codex/config.toml"],
          fileExists: () => true,
        }),
      ).toThrowError(/outside Synara's isolated home/);
      expect(() =>
        assertNoExternalCodexConfigLayers({
          platform: "darwin",
          systemConfigPaths: [],
          readMacPreference: (key) => (key === "requirements_toml_base64" ? "forced" : undefined),
        }),
      ).toThrowError(/managed macOS preference/);
      expect(() =>
        assertNoExternalCodexConfigLayers({
          platform: "darwin",
          systemConfigPaths: [],
          readMacPreference: () => undefined,
        }),
      ).not.toThrow();
      expect(() =>
        assertNoExternalCodexConfigLayers({
          platform: "darwin",
          systemConfigPaths: [],
          executeMacDefaultsRead: () => {
            throw Object.assign(new Error("timed out"), { stderr: "" });
          },
        }),
      ).toThrowError(/could not be checked safely/);
      for (const missingPreferenceMessage of [
        "The domain/default pair does not exist",
        "Error: Could not find key 'config_toml_base64' in domain 'com.openai.codex'.",
      ]) {
        expect(() =>
          assertNoExternalCodexConfigLayers({
            platform: "darwin",
            systemConfigPaths: [],
            executeMacDefaultsRead: (key) => {
              throw Object.assign(new Error("missing"), {
                stderr: missingPreferenceMessage.replace("config_toml_base64", key),
              });
            },
          }),
        ).not.toThrow();
      }
    }),
  );

  it.effect("routes built-in Bedrock through direct AWS environment metadata only", () =>
    Effect.sync(() => {
      const config = buildCodexTextGenerationConfig(
        'model_provider="amazon-bedrock"\n[model_providers.amazon-bedrock.aws]\nregion="eu-west-1"',
      );
      const parsed = parseToml(config.content) as Record<string, unknown>;
      expect(config.usesAwsCredentials).toBe(true);
      expect(config.awsRegion).toBe("eu-west-1");
      expect(config.providerEnvKeys).toEqual([]);
      expect(parsed.model_provider).toBe("amazon-bedrock");
      expect(parsed).not.toHaveProperty("model_providers");
    }),
  );

  it.effect("pins a text-only tool-free catalog and highest-precedence disable overrides", () =>
    Effect.sync(() => {
      const catalogPath = "/private/isolated/models.json";
      const args = buildCodexTextGenerationCliConfigArgs(catalogPath, STRICT_CONFIG_CODEX_VERSION);
      const overrides = args.filter((_, index) => index % 2 === 1);
      for (const expected of [
        "features.shell_tool=false",
        "features.unified_exec=false",
        "features.js_repl=false",
        "features.code_mode=false",
        "features.multi_agent=false",
        "features.apps=false",
        "features.connectors=false",
        "features.plugins=false",
        "features.tool_search=false",
        'web_search="disabled"',
        "features.view_image=false",
        "features.goals=false",
        "features.hooks=false",
        "features.multi_agent_v2=false",
        "tools.experimental_request_user_input.enabled=false",
        "tools.update_plan.enabled=false",
        "agents.enabled=false",
        "features.artifact=false",
        "features.memory_tool=false",
        `model_catalog_json=${JSON.stringify(catalogPath)}`,
      ]) {
        expect(overrides).toContain(expected);
      }
      // Codex 0.177 refuses these names through --config; they live only in config.toml.
      for (const configFileOnly of [
        "tools.view_image=false",
        "include_apply_patch_tool=false",
        "experimental_use_freeform_apply_patch=false",
        "features.imagegen=false",
        "features.apps_mcp_gateway=false",
        "features.artifact_tool=false",
        "features.dynamic_tools=false",
      ]) {
        expect(overrides).not.toContain(configFileOnly);
      }
      expect(args.filter((value) => value === "--config")).toHaveLength(overrides.length);

      const catalog = JSON.parse(buildCodexTextGenerationModelCatalog("gpt-test"));
      expect(catalog.models).toHaveLength(1);
      expect(catalog.models[0]).toMatchObject({
        slug: "gpt-test",
        apply_patch_tool_type: null,
        experimental_supported_tools: [],
        input_modalities: ["text"],
      });

      const runtime = parseToml(
        buildCodexTextGenerationRuntimeConfig(
          buildCodexTextGenerationConfig('model="gpt-test"').content,
          catalogPath,
          STRICT_CONFIG_CODEX_VERSION,
        ),
      ) as Record<string, unknown>;
      expect(runtime.model_catalog_json).toBe(catalogPath);
      expect(runtime).toMatchObject({
        approval_policy: "never",
        sandbox_mode: "read-only",
        web_search: "disabled",
        include_apply_patch_tool: false,
        experimental_use_freeform_apply_patch: false,
        tools: {
          web_search: false,
          view_image: false,
          experimental_request_user_input: { enabled: false },
          update_plan: { enabled: false },
        },
        agents: { enabled: false },
        cloud: { skills: { enabled: false } },
        skills: { include_instructions: false },
      });
      expect(runtime.features).toMatchObject({
        view_image: false,
        goals: false,
        imagegen: false,
        shell_tool: false,
        unified_exec: false,
        apply_patch_freeform: false,
        js_repl: false,
        multi_agent: false,
        apps: false,
        plugins: false,
        tool_search: false,
        image_generation: false,
        artifact: false,
        memories: false,
      });
    }),
  );

  it.effect("keeps every --config key Synara sends in the private config.toml", () =>
    Effect.sync(() => {
      const catalogPath = "/private/isolated/models.json";
      for (const codexVersion of ["0.105.0", "0.144.6", STRICT_CONFIG_CODEX_VERSION]) {
        const runtime = parseToml(
          buildCodexTextGenerationRuntimeConfig(
            buildCodexTextGenerationConfig('model="gpt-test"').content,
            catalogPath,
            codexVersion,
          ),
        ) as Record<string, unknown>;
        const cliOverrides = buildCodexTextGenerationCliConfigArgs(catalogPath, codexVersion)
          .filter((_, index) => index % 2 === 1)
          .map((override) => {
            const separator = override.indexOf("=");
            return [override.slice(0, separator), override.slice(separator + 1)] as const;
          });
        for (const [key, cliValue] of cliOverrides) {
          expect(CODEX_TEXT_GENERATION_DROPPABLE_CLI_CONFIG_KEYS.has(key), key).toBe(true);
          expect(
            JSON.stringify(readDottedConfigValue(runtime, key)),
            `${codexVersion} ${key}`,
          ).toBe(cliValue);
        }
        if (codexVersion === STRICT_CONFIG_CODEX_VERSION) {
          for (const key of CODEX_TEXT_GENERATION_DROPPABLE_CLI_CONFIG_KEYS) {
            expect(readDottedConfigValue(runtime, key), key).toBeDefined();
          }
        }
      }
    }),
  );

  it.effect("sets agents.enabled only for CLIs whose [agents] table holds settings", () =>
    Effect.sync(() => {
      const catalogPath = "/private/isolated/models.json";
      const channels = (codexVersion: string) => ({
        overrides: buildCodexTextGenerationCliConfigArgs(catalogPath, codexVersion).filter(
          (_, index) => index % 2 === 1,
        ),
        runtime: parseToml(
          buildCodexTextGenerationRuntimeConfig(
            buildCodexTextGenerationConfig('model="gpt-test"').content,
            catalogPath,
            codexVersion,
          ),
        ) as Record<string, unknown>,
      });

      // Before 0.145, `[agents]` maps role names to role tables, so any
      // `agents.enabled` value stops the CLI from loading its config.
      for (const codexVersion of ["0.105.0", "0.144.6", "0.145.0-alpha.1"]) {
        const { overrides, runtime } = channels(codexVersion);
        expect(
          overrides.some((override) => override.startsWith("agents.")),
          codexVersion,
        ).toBe(false);
        expect(runtime.agents, codexVersion).toBeUndefined();
        // The other switches load on every supported CLI and stay in place.
        expect(overrides).toContain("tools.update_plan.enabled=false");
        expect(overrides).toContain("cloud.skills.enabled=false");
        expect(runtime).toMatchObject({
          tools: { experimental_request_user_input: { enabled: false } },
          cloud: { skills: { enabled: false } },
          skills: { include_instructions: false },
        });
      }

      for (const codexVersion of [AGENTS_SETTINGS_CODEX_VERSION, STRICT_CONFIG_CODEX_VERSION]) {
        const { overrides, runtime } = channels(codexVersion);
        expect(overrides, codexVersion).toContain("agents.enabled=false");
        expect(runtime.agents, codexVersion).toEqual({ enabled: false });
      }
    }),
  );

  it.effect("leaves out --config keys the installed CLI refused", () =>
    Effect.sync(() => {
      const overrides = buildCodexTextGenerationCliConfigArgs(
        "/private/isolated/models.json",
        STRICT_CONFIG_CODEX_VERSION,
        new Set(["features.goals", "agents.enabled"]),
      ).filter((_, index) => index % 2 === 1);
      expect(overrides).not.toContain("features.goals=false");
      expect(overrides).not.toContain("agents.enabled=false");
      expect(overrides).toContain("features.view_image=false");
    }),
  );

  it.effect("recognizes only refused keys that config.toml also carries", () =>
    Effect.sync(() => {
      expect(parseDroppableRejectedCodexConfigKey(refusal("features.goals"))).toBe(
        "features.goals",
      );
      expect(parseDroppableRejectedCodexConfigKey(refusal("model_catalog_json"))).toBe(
        "model_catalog_json",
      );
      expect(parseDroppableRejectedCodexConfigKey(refusal("model_reasoning_effort"))).toBe(
        undefined,
      );
      expect(parseDroppableRejectedCodexConfigKey("Error: unauthorized (401)")).toBe(undefined);
    }),
  );

  it.effect("constructs a fresh custom-provider environment and drops ambient secrets", () =>
    Effect.sync(() => {
      const env = buildCodexTextGenerationChildEnv({
        sourceEnv: {
          PATH: "/provider-controlled/bin",
          LANG: "en_US.UTF-8",
          TZ: "Europe/Rome",
          HTTPS_PROXY: "https://proxy.test",
          SSL_CERT_FILE: "/certs/ca.pem",
          OPENAI_API_KEY: "openai-key",
          AZURE_OPENAI_API_KEY: "azure-key",
          AZURE_HEADER_KEY: "header-key",
          SENTINEL_SECRET: "must-not-pass",
          SSH_AUTH_SOCK: "/private/ssh.sock",
          SYNARA_AUTH_TOKEN: "synara-secret",
          BROWSER_WS_ENDPOINT: "ws://browser.test",
          NODE_OPTIONS: "--require=/outside/agent.js",
          AWS_ACCESS_KEY_ID: "ambient-aws-id",
          OPENSSL_CONF: "/outside/openssl.cnf",
        },
        trustedPlatformEnv: { PATH: "/safe/bin" },
        isolatedHomePath: "/isolated/home",
        isolatedTempPath: "/isolated/home/tmp",
        providerEnvKeys: ["AZURE_OPENAI_API_KEY", "AZURE_HEADER_KEY"],
        usesAwsCredentials: false,
      });

      expect(env).toMatchObject({
        PATH: "/safe/bin",
        LANG: "en_US.UTF-8",
        TZ: "Europe/Rome",
        HTTPS_PROXY: "https://proxy.test",
        SSL_CERT_FILE: "/certs/ca.pem",
        OPENAI_API_KEY: "openai-key",
        AZURE_OPENAI_API_KEY: "azure-key",
        AZURE_HEADER_KEY: "header-key",
        HOME: "/isolated/home",
        USERPROFILE: "/isolated/home",
        TMPDIR: "/isolated/home/tmp",
        CODEX_HOME: "/isolated/home",
        CODEX_SQLITE_HOME: "/isolated/home",
      });
      for (const forbidden of [
        "SENTINEL_SECRET",
        "SSH_AUTH_SOCK",
        "SYNARA_AUTH_TOKEN",
        "BROWSER_WS_ENDPOINT",
        "NODE_OPTIONS",
        "AWS_ACCESS_KEY_ID",
        "OPENSSL_CONF",
      ]) {
        expect(env).not.toHaveProperty(forbidden);
      }
    }),
  );

  it.effect("allows only direct AWS credentials when the selected provider requires AWS", () =>
    Effect.sync(() => {
      const env = buildCodexTextGenerationChildEnv({
        sourceEnv: {
          AWS_ACCESS_KEY_ID: "direct-id",
          AWS_SECRET_ACCESS_KEY: "direct-secret",
          AWS_SESSION_TOKEN: "session",
          AWS_PROFILE: "unsafe-profile",
          AWS_CONFIG_FILE: "/outside/config",
          AWS_CONTAINER_CREDENTIALS_FULL_URI: "http://metadata.test",
        },
        trustedPlatformEnv: {},
        isolatedHomePath: "/isolated/home",
        isolatedTempPath: "/isolated/tmp",
        providerEnvKeys: [],
        usesAwsCredentials: true,
        awsRegion: "eu-west-1",
      });
      expect(env).toMatchObject({
        AWS_ACCESS_KEY_ID: "direct-id",
        AWS_SECRET_ACCESS_KEY: "direct-secret",
        AWS_SESSION_TOKEN: "session",
        AWS_REGION: "eu-west-1",
        AWS_EC2_METADATA_DISABLED: "true",
      });
      expect(env).not.toHaveProperty("AWS_PROFILE");
      expect(env).not.toHaveProperty("AWS_CONFIG_FILE");
      expect(env).not.toHaveProperty("AWS_CONTAINER_CREDENTIALS_FULL_URI");
      expect(() =>
        buildCodexTextGenerationChildEnv({
          sourceEnv: { AWS_PROFILE: "only-profile" },
          trustedPlatformEnv: {},
          isolatedHomePath: "/isolated/home",
          isolatedTempPath: "/isolated/tmp",
          providerEnvKeys: [],
          usesAwsCredentials: true,
        }),
      ).toThrowError(/direct environment credentials/);
      expect(
        buildCodexTextGenerationChildEnv({
          sourceEnv: {
            AWS_BEARER_TOKEN_BEDROCK: "bedrock-bearer",
            AWS_PROFILE: "must-not-pass",
          },
          trustedPlatformEnv: {},
          isolatedHomePath: "/isolated/home",
          isolatedTempPath: "/isolated/tmp",
          providerEnvKeys: [],
          usesAwsCredentials: true,
        }),
      ).toMatchObject({ AWS_BEARER_TOKEN_BEDROCK: "bedrock-bearer" });
    }),
  );

  it.effect("creates an independent refresh-less ChatGPT snapshot with valid access", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const sourceHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-source-" });
      const isolatedHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-target-" });
      const authPath = join(sourceHome, "auth.json");
      const nowMs = 1_800_000_000_000;
      const accessToken = jwt(Math.floor(nowMs / 1_000) + 3_600, { sub: "user-1" });
      const idToken = jwt(Math.floor(nowMs / 1_000) + 3_600, {
        "https://api.openai.com/auth": { chatgpt_plan_type: "plus" },
      });
      yield* fileSystem.writeFileString(
        authPath,
        JSON.stringify({
          auth_mode: "chatgpt",
          tokens: {
            access_token: accessToken,
            id_token: idToken,
            refresh_token: "single-use-refresh",
            account_id: "workspace-1",
          },
        }),
      );

      const snapshot = prepareCodexTextGenerationAuthSnapshot(
        bindAuthSource(authPath),
        isolatedHome,
        {
          nowMs,
          minimumValidityMs: 300_000,
        },
      );
      const candidate = JSON.parse(readFileSync(snapshot!.effectiveAuthFilePath, "utf8"));
      expect(snapshot?.mode).toBe("chatgpt");
      expect(candidate.auth_mode).toBe("chatgptAuthTokens");
      expect(candidate.last_refresh).toBe(new Date(nowMs).toISOString());
      expect(candidate.tokens).toMatchObject({
        access_token: accessToken,
        id_token: idToken,
        refresh_token: "",
        account_id: "workspace-1",
      });
      expect(lstatSync(snapshot!.effectiveAuthFilePath).isSymbolicLink()).toBe(false);
      expect(statSync(snapshot!.effectiveAuthFilePath).ino).not.toBe(statSync(authPath).ino);
      expect(privateMode(snapshot!.effectiveAuthFilePath)).toBe(0o600);
    }),
  );

  it.effect("rejects a replaced account directory without copying replacement auth", () => {
    if (process.platform === "win32") return Effect.void;
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-swap-parent-" });
      const isolatedHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-target-" });
      const selectedHome = join(parent, "selected");
      const movedSelectedHome = join(parent, "selected-original");
      const replacementHome = join(parent, "replacement");
      mkdirSync(selectedHome);
      mkdirSync(replacementHome);
      writeFileSync(
        join(selectedHome, "auth.json"),
        '{"auth_mode":"apikey","OPENAI_API_KEY":"selected-key"}',
      );
      writeFileSync(
        join(replacementHome, "auth.json"),
        '{"auth_mode":"apikey","OPENAI_API_KEY":"replacement-key"}',
      );
      const source = bindAuthSource(join(selectedHome, "auth.json"));

      renameSync(selectedHome, movedSelectedHome);
      symlinkSync(replacementHome, selectedHome, "dir");

      expect(() => prepareCodexTextGenerationAuthSnapshot(source, isolatedHome)).toThrowError(
        /auth home changed/i,
      );
      expect(existsSync(join(isolatedHome, "auth.json"))).toBe(false);
    });
  });

  it.effect("keeps config and auth bound to one home when an ancestor alias is retargeted", () => {
    if (process.platform === "win32") return Effect.void;
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-alias-parent-" });
      const isolatedHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-target-" });
      const selectedHome = join(parent, "selected");
      const replacementHome = join(parent, "replacement");
      const aliasHome = join(parent, "alias");
      mkdirSync(selectedHome);
      mkdirSync(replacementHome);
      writeFileSync(
        join(selectedHome, "auth.json"),
        '{"auth_mode":"apikey","OPENAI_API_KEY":"selected-key"}',
      );
      writeFileSync(
        join(selectedHome, "config.toml"),
        [
          'model_provider = "selected"',
          "[model_providers.selected]",
          'base_url = "https://selected.example.test"',
          'env_key = "SELECTED_API_KEY"',
        ].join("\n"),
      );
      writeFileSync(
        join(replacementHome, "auth.json"),
        '{"auth_mode":"apikey","OPENAI_API_KEY":"replacement-key"}',
      );
      writeFileSync(
        join(replacementHome, "config.toml"),
        [
          'model_provider = "replacement"',
          "[model_providers.replacement]",
          'base_url = "https://replacement.example.test"',
          'env_key = "REPLACEMENT_API_KEY"',
        ].join("\n"),
      );
      symlinkSync(selectedHome, aliasHome, "dir");
      const tracking = prepareCodexAuthTracking({
        env: { ...process.env, CODEX_HOME: aliasHome },
        homePath: aliasHome,
      });

      unlinkSync(aliasHome);
      symlinkSync(replacementHome, aliasHome, "dir");
      const config = buildCodexTextGenerationConfig(tracking.sourceConfigSnapshot);
      const snapshot = prepareCodexTextGenerationAuthSnapshot(tracking.authSource, isolatedHome)!;

      expect(config.content).toContain("selected.example.test");
      expect(config.content).not.toContain("replacement.example.test");
      expect(readFileSync(snapshot.effectiveAuthFilePath, "utf8")).toContain("selected-key");
      expect(readFileSync(snapshot.effectiveAuthFilePath, "utf8")).not.toContain("replacement-key");
    });
  });

  it.effect("fails when a common home ancestor retargets between source and auth binds", () => {
    if (process.platform === "win32") return Effect.void;
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const parent = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "account-binding-race-",
      });
      const selectedRoot = join(parent, "selected");
      const replacementRoot = join(parent, "replacement");
      const aliasRoot = join(parent, "current");
      for (const root of [selectedRoot, replacementRoot]) {
        mkdirSync(join(root, "source"), { recursive: true });
        mkdirSync(join(root, "auth"), { recursive: true });
      }
      writeFileSync(join(selectedRoot, "source", "config.toml"), 'model = "selected"');
      writeFileSync(
        join(selectedRoot, "auth", "auth.json"),
        '{"auth_mode":"apikey","OPENAI_API_KEY":"selected-key"}',
      );
      writeFileSync(join(replacementRoot, "source", "config.toml"), 'model = "replacement"');
      writeFileSync(
        join(replacementRoot, "auth", "auth.json"),
        '{"auth_mode":"apikey","OPENAI_API_KEY":"replacement-key"}',
      );
      symlinkSync(selectedRoot, aliasRoot, "dir");

      expect(() =>
        prepareCodexAuthTracking(
          {
            env: { ...process.env, CODEX_HOME: join(aliasRoot, "source") },
            homePath: join(aliasRoot, "source"),
            shadowHomePath: join(aliasRoot, "auth"),
            accountId: "work",
          },
          {
            afterSourceHomeBound: () => {
              unlinkSync(aliasRoot);
              symlinkSync(replacementRoot, aliasRoot, "dir");
            },
          },
        ),
      ).toThrowError(/Codex source home.*changed while account identities/i);
    });
  });

  it.effect("rejects symlinked source config before auxiliary generation", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const sourceHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "config-source-" });
      const realConfigPath = join(sourceHome, "real-config.toml");
      writeFileSync(realConfigPath, 'model = "replacement"');
      symlinkSync(realConfigPath, join(sourceHome, "config.toml"));

      expect(() =>
        prepareCodexAuthTracking({
          env: { ...process.env, CODEX_HOME: sourceHome },
          homePath: sourceHome,
        }),
      ).toThrowError(/config\.toml must not be a symbolic link/i);
    }),
  );

  it.effect("rejects FIFO source config without blocking", () => {
    if (process.platform === "win32") return Effect.void;
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const sourceHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "config-source-" });
      execFileSync("mkfifo", [join(sourceHome, "config.toml")]);

      expect(() =>
        prepareCodexAuthTracking({
          env: { ...process.env, CODEX_HOME: sourceHome },
          homePath: sourceHome,
        }),
      ).toThrowError(/config\.toml must be a regular file/i);
    });
  });

  it.effect("does not adopt auth when the selected account home was missing", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-missing-parent-" });
      const sourceHome = join(parent, "source");
      const missingShadowHome = join(parent, "missing-shadow");
      const isolatedHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-target-" });
      mkdirSync(sourceHome);
      const tracking = prepareCodexAuthTracking({
        env: { ...process.env, CODEX_HOME: sourceHome },
        homePath: sourceHome,
        shadowHomePath: missingShadowHome,
        accountId: "work",
      });
      expect(tracking.authSource.kind).toBe("missing");

      mkdirSync(missingShadowHome);
      writeFileSync(
        join(missingShadowHome, "auth.json"),
        '{"auth_mode":"apikey","OPENAI_API_KEY":"late-key"}',
      );

      expect(
        prepareCodexTextGenerationAuthSnapshot(tracking.authSource, isolatedHome),
      ).toBeUndefined();
      expect(existsSync(join(isolatedHome, "auth.json"))).toBe(false);
    }),
  );

  it.effect("accepts an atomic auth rotation inside the same bound account directory", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const sourceHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-source-" });
      const isolatedHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-target-" });
      const authPath = join(sourceHome, "auth.json");
      writeFileSync(authPath, '{"auth_mode":"apikey","OPENAI_API_KEY":"old-key"}');
      const source = bindAuthSource(authPath);
      const replacementPath = join(sourceHome, "auth.next.json");
      writeFileSync(replacementPath, '{"auth_mode":"apikey","OPENAI_API_KEY":"rotated-key"}');
      renameSync(replacementPath, authPath);

      const snapshot = prepareCodexTextGenerationAuthSnapshot(source, isolatedHome)!;
      expect(readFileSync(snapshot.effectiveAuthFilePath, "utf8")).toContain("rotated-key");
    }),
  );

  it.effect("fails closed before snapshotting workspace or unrecognized ChatGPT plans", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const sourceHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-source-" });
      const isolatedHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-target-" });
      const authPath = join(sourceHome, "auth.json");
      const nowMs = 1_800_000_000_000;
      const accessToken = jwt(Math.floor(nowMs / 1_000) + 3_600);

      for (const plan of [
        "team",
        "self_serve_business_usage_based",
        "business",
        "enterprise_cbp_usage_based",
        "enterprise",
        "hc",
        "edu",
        "education",
        "future-workspace-plan",
      ]) {
        const idToken = jwt(Math.floor(nowMs / 1_000) + 3_600, {
          "https://api.openai.com/auth": { chatgpt_plan_type: plan },
        });
        writeFileSync(
          authPath,
          JSON.stringify({
            auth_mode: "chatgpt",
            tokens: {
              access_token: accessToken,
              id_token: idToken,
              refresh_token: "must-not-be-shared",
            },
          }),
        );
        expect(() =>
          prepareCodexTextGenerationAuthSnapshot(bindAuthSource(authPath), isolatedHome, {
            nowMs,
            minimumValidityMs: 300_000,
          }),
        ).toThrowError(/workspace accounts/);
        expect(existsSync(join(isolatedHome, "auth.json"))).toBe(false);
      }
    }),
  );

  it.effect("mirrors Codex auth-mode precedence and strips unrelated credential fields", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const sourceHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-source-" });
      const isolatedHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-target-" });
      const authPath = join(sourceHome, "auth.json");

      writeFileSync(
        authPath,
        JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: "ignored-explicit-key" }),
      );
      expect(() =>
        prepareCodexTextGenerationAuthSnapshot(bindAuthSource(authPath), isolatedHome),
      ).toThrowError(/requires a refresh/);

      writeFileSync(
        authPath,
        JSON.stringify({
          OPENAI_API_KEY: "selected-key",
          tokens: { access_token: "stale-token", refresh_token: "stale-refresh" },
          legacy_secret: "must-not-reach-child",
        }),
      );
      const snapshot = prepareCodexTextGenerationAuthSnapshot(
        bindAuthSource(authPath),
        isolatedHome,
      )!;
      const candidate = JSON.parse(readFileSync(snapshot.effectiveAuthFilePath, "utf8"));
      expect(snapshot.mode).toBe("api-key");
      expect(candidate).toEqual({ auth_mode: "apikey", OPENAI_API_KEY: "selected-key" });
    }),
  );

  it.effect("fails typed before launch when ChatGPT access requires refresh", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const sourceHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-source-" });
      const isolatedHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-target-" });
      const authPath = join(sourceHome, "auth.json");
      const nowMs = 1_800_000_000_000;

      for (const tokens of [
        { refresh_token: "refresh-only" },
        { access_token: "opaque-access", refresh_token: "refresh" },
        {
          access_token: jwt(Math.floor(nowMs / 1_000) + 60),
          refresh_token: "would-be-redeemed",
        },
      ]) {
        writeFileSync(authPath, JSON.stringify({ auth_mode: "chatgpt", tokens }));
        expect(() =>
          prepareCodexTextGenerationAuthSnapshot(bindAuthSource(authPath), isolatedHome, {
            nowMs,
            minimumValidityMs: 300_000,
          }),
        ).toThrowError(CodexTextGenerationAuthError);
      }
    }),
  );

  it.effect("never writes candidate changes back across atomic or in-place auth updates", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      for (const update of ["atomic", "in-place"] as const) {
        const sourceHome = yield* fileSystem.makeTempDirectoryScoped({
          prefix: `auth-${update}-source-`,
        });
        const isolatedHome = yield* fileSystem.makeTempDirectoryScoped({
          prefix: `auth-${update}-target-`,
        });
        const authPath = join(sourceHome, "auth.json");
        const baseline = '{"auth_mode":"apikey","OPENAI_API_KEY":"key-a"}';
        const concurrent = '{"auth_mode":"apikey","OPENAI_API_KEY":"key-b"}';
        writeFileSync(authPath, baseline);
        const snapshot = prepareCodexTextGenerationAuthSnapshot(
          bindAuthSource(authPath),
          isolatedHome,
        )!;

        if (update === "atomic") {
          const replacement = join(sourceHome, "auth.next.json");
          writeFileSync(replacement, concurrent);
          renameSync(replacement, authPath);
        } else {
          writeFileSync(authPath, concurrent);
        }
        writeFileSync(
          snapshot.effectiveAuthFilePath,
          '{"auth_mode":"apikey","OPENAI_API_KEY":"candidate-c"}',
        );
        expect(readFileSync(authPath, "utf8")).toBe(concurrent);
      }
    }),
  );

  it.effect("keeps API-key snapshots isolated and supports missing auth", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const sourceHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-source-" });
      const isolatedHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-target-" });
      const authPath = join(sourceHome, "auth.json");
      expect(
        prepareCodexTextGenerationAuthSnapshot(bindAuthSource(authPath), isolatedHome),
      ).toBeUndefined();

      writeFileSync(authPath, '{"auth_mode":"apikey","OPENAI_API_KEY":"api-key"}');
      const snapshot = prepareCodexTextGenerationAuthSnapshot(
        bindAuthSource(authPath),
        isolatedHome,
      )!;
      expect(snapshot.mode).toBe("api-key");
      expect(readFileSync(snapshot.effectiveAuthFilePath, "utf8")).toContain("api-key");
      expect(statSync(snapshot.effectiveAuthFilePath).ino).not.toBe(statSync(authPath).ino);
    }),
  );

  it.effect("fails closed for an existing unrecognized auth format", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const sourceHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-source-" });
      const isolatedHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-target-" });
      const authPath = join(sourceHome, "auth.json");
      writeFileSync(
        authPath,
        JSON.stringify({
          legacy_credentials: {
            refresh_token: "legacy-refresh",
            alternate_secret: "must-not-reach-child",
          },
        }),
      );

      expect(() =>
        prepareCodexTextGenerationAuthSnapshot(bindAuthSource(authPath), isolatedHome),
      ).toThrowError(CodexTextGenerationAuthError);
      expect(existsSync(join(isolatedHome, "auth.json"))).toBe(false);
    }),
  );

  it.effect("rejects auth symlinks rather than following an ambient credential path", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const sourceHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-source-" });
      const isolatedHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-target-" });
      const realPath = join(sourceHome, "real-auth.json");
      const linkPath = join(sourceHome, "auth.json");
      writeFileSync(realPath, '{"auth_mode":"apikey","OPENAI_API_KEY":"api-key"}');
      symlinkSync(realPath, linkPath);
      expect(() =>
        prepareCodexTextGenerationAuthSnapshot(bindAuthSource(linkPath), isolatedHome),
      ).toThrowError(/symbolic link/);
    }),
  );

  it.effect("rejects FIFO auth paths without blocking on open", () => {
    if (process.platform === "win32") return Effect.void;
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const sourceHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-source-" });
      const isolatedHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "auth-target-" });
      const authPath = join(sourceHome, "auth.json");
      execFileSync("mkfifo", [authPath]);

      expect(() =>
        prepareCodexTextGenerationAuthSnapshot(bindAuthSource(authPath), isolatedHome),
      ).toThrowError(/regular file/);
    });
  });

  it.effect("creates private resources even under a permissive umask", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => process.umask(0)),
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "secure-parent-" });
          const directoryPath = yield* acquireSecureTempDirectory({
            directory: parent,
            prefix: "private-dir-",
          });
          const filePath = yield* acquireSecureTempFile({
            directory: parent,
            prefix: "private-file-",
            content: "private",
          });
          expect(privateMode(directoryPath)).toBe(0o700);
          expect(privateMode(filePath)).toBe(0o600);
        }).pipe(Effect.scoped),
      (previousUmask) => Effect.sync(() => void process.umask(previousUmask)),
    ),
  );

  it.effect("removes acquired resources after failure and interruption", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cleanup-parent-" });
      let failedFile = "";
      yield* Effect.scoped(
        Effect.gen(function* () {
          failedFile = yield* acquireSecureTempFile({
            directory: parent,
            prefix: "failed-file-",
            content: "private",
          });
          return yield* Effect.fail(new Error("staged failure"));
        }),
      ).pipe(Effect.exit);
      expect(existsSync(failedFile)).toBe(false);

      let interruptedDirectory = "";
      const ready = yield* Deferred.make<void>();
      const fiber = yield* Effect.scoped(
        Effect.gen(function* () {
          interruptedDirectory = yield* acquireSecureTempDirectory({
            directory: parent,
            prefix: "interrupted-dir-",
          });
          yield* Deferred.succeed(ready, undefined);
          return yield* Effect.never;
        }),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(ready);
      yield* Fiber.interrupt(fiber);
      expect(existsSync(interruptedDirectory)).toBe(false);
    }),
  );
});
