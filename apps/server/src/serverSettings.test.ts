import * as NodeServices from "@effect/platform-node/NodeServices";
import { dirname } from "node:path";
import {
  DEFAULT_DROID_GIT_TEXT_GENERATION_MODEL,
  DEFAULT_GIT_TEXT_GENERATION_MODEL,
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
} from "@synara/contracts";
import {
  deriveProviderInstances,
  providerStartOptionsFromInstance,
} from "@synara/shared/providerInstances";
import { Effect, FileSystem, Layer, Path, Schema, Stream } from "effect";
import { isBetaFeatureEnabled } from "@synara/shared/betaFeatures";
import { describe, expect, it, vi } from "vitest";
import { providerDisabledSettingsMessage } from "./provider/enabledProviderAdapter";
import { ServerConfig } from "./config";
import * as privatePathPermissions from "./privatePathPermissions";
import { ProviderCredentials, ProviderCredentialsLive } from "./providerCredentials";
import {
  gateBetaOnlyProviders,
  resolveTextGenerationProvider,
  redactServerSettingsForClient,
  ServerSettingsLive,
  ServerSettingsService,
  withoutNewThreadDefaultsOnlyChanges,
} from "./serverSettings";
import {
  ServerSettings as ServerSettingsSchema,
  ServerSettingsPatch as ServerSettingsPatchSchema,
  ServerUpdateSettingsInput,
} from "@synara/contracts";

const serverConfigLayer = ServerConfig.layerTest(process.cwd(), {
  prefix: "synara-settings-test-",
}).pipe(Layer.provide(NodeServices.layer));
const makeTestLayer = Layer.merge(NodeServices.layer, serverConfigLayer);
const testLayer = Layer.merge(makeTestLayer, ServerSettingsLive.pipe(Layer.provide(makeTestLayer)));

const runWithSettings = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    ServerSettingsService | ServerConfig | FileSystem.FileSystem | Path.Path
  >,
) => Effect.runPromise(effect.pipe(Effect.provide(testLayer)) as Effect.Effect<A, E, never>);

const syntheticProviderAccount = (value: string) => ({
  driver: "grok" as const,
  environment: [{ name: "SYNTHETIC_TOKEN", value, sensitive: true }],
});

describe("ServerSettingsService", () => {
  it("defaults usage-limit recovery off and persists policy invalidation across restart", async () => {
    expect(Schema.decodeSync(ServerSettingsSchema)({})).toMatchObject({
      autoResumeAfterUsageLimits: false,
      usageLimitRecoveryEpoch: 0,
    });
    const result = await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const config = yield* ServerConfig;
        yield* service.start;
        yield* service.updateSettings({ autoResumeAfterUsageLimits: true });
        yield* service.updateSettings({ autoResumeAfterUsageLimits: false });
        yield* service.updateSettings({ autoResumeAfterUsageLimits: false });
        yield* service.updateSettings({ autoResumeAfterUsageLimits: true });
        // Public settings patches cannot restore an earlier server-owned epoch.
        const spoofed = Schema.decodeUnknownSync(ServerSettingsPatchSchema)({
          usageLimitRecoveryEpoch: 0,
        });
        yield* service.updateSettings(spoofed);
        return yield* Effect.gen(function* () {
          const restarted = yield* ServerSettingsService;
          yield* restarted.start;
          return yield* restarted.getSettings;
        }).pipe(
          Effect.provide(
            ServerSettingsLive.pipe(
              Layer.provide(Layer.merge(NodeServices.layer, Layer.succeed(ServerConfig, config))),
            ),
          ),
        );
      }),
    );
    expect(result).toMatchObject({ autoResumeAfterUsageLimits: true, usageLimitRecoveryEpoch: 1 });
  });

  it.each(["startup", "update"] as const)(
    "preserves a settings envelope from a newer build during %s",
    async (operation) => {
      await runWithSettings(
        Effect.gen(function* () {
          const service = yield* ServerSettingsService;
          const { settingsPath } = yield* ServerConfig;
          const fs = yield* FileSystem.FileSystem;
          if (operation === "update") yield* service.start;
          yield* fs.makeDirectory(dirname(settingsPath), { recursive: true });
          const saved = JSON.stringify({
            revision: 12,
            migrationVersion: 10,
            settings: { futurePreference: "preserved", keepAwakeMode: "off" },
          });
          yield* fs.writeFileString(settingsPath, saved);
          const attempt = operation === "startup" ? service.start : service.updateSettings({});
          const outcome = yield* Effect.exit(attempt.pipe(Effect.asVoid));
          expect(yield* fs.readFileString(settingsPath)).toBe(saved);
          expect(outcome._tag).toBe("Failure");
        }),
      );
    },
  );

  it("defaults provider priority on and persists an opt-out across restart", async () => {
    expect(Schema.decodeSync(ServerSettingsSchema)({}).lowerProviderProcessPriority).toBe(true);
    const settings = await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const config = yield* ServerConfig;
        yield* service.start;
        yield* service.updateSettings({ lowerProviderProcessPriority: false });
        return yield* Effect.gen(function* () {
          const restarted = yield* ServerSettingsService;
          yield* restarted.start;
          return yield* restarted.getSettingsView;
        }).pipe(
          Effect.provide(
            ServerSettingsLive.pipe(
              Layer.provide(Layer.merge(NodeServices.layer, Layer.succeed(ServerConfig, config))),
            ),
          ),
        );
      }),
    );
    expect(settings.lowerProviderProcessPriority).toBe(false);
  });
  it("persists writing style and custom instructions across a service restart", async () => {
    const result = await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const config = yield* ServerConfig;
        yield* service.start;
        yield* service.updateSettings({
          sourceControlWritingStyle: "custom",
          sourceControlCustomInstructions: "Use short bullets.\nKeep titles concise.",
        });
        // A fresh service over the same isolated settings path proves reload, not just cached state.
        return yield* Effect.gen(function* () {
          const restarted = yield* ServerSettingsService;
          yield* restarted.start;
          return yield* restarted.getSettings;
        }).pipe(
          Effect.provide(
            ServerSettingsLive.pipe(
              Layer.provide(Layer.merge(NodeServices.layer, Layer.succeed(ServerConfig, config))),
            ),
          ),
        );
      }),
    );
    expect(result).toMatchObject({
      sourceControlWritingStyle: "custom",
      sourceControlCustomInstructions: "Use short bullets.\nKeep titles concise.",
    });
  });

  it("persists updates and reloads them", async () => {
    const result = await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const { settingsPath } = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        yield* service.start;

        const updated = yield* service.updateSettings({
          enableAssistantStreaming: true,
          enableProviderUpdateChecks: false,
          providers: {
            codex: {
              enabled: false,
              binaryPath: "/usr/local/bin/codex",
              customModels: ["gpt-custom"],
            },
          },
        });
        const raw = yield* fs.readFileString(settingsPath);
        return { updated, parsed: JSON.parse(raw) as unknown };
      }),
    );

    expect(result.updated.enableAssistantStreaming).toBe(true);
    expect(result.updated.enableProviderUpdateChecks).toBe(false);
    expect(result.updated.providers.codex.enabled).toBe(false);
    expect(result.updated.providers.codex.binaryPath).toBe("/usr/local/bin/codex");
    expect(result.parsed).toMatchObject({
      revision: 1,
      migrationVersion: 3,
      settings: {
        enableAssistantStreaming: true,
        enableProviderUpdateChecks: false,
        providers: {
          codex: {
            enabled: false,
            binaryPath: "/usr/local/bin/codex",
            customModels: ["gpt-custom"],
          },
        },
      },
    });
  });

  it.each([
    [1, "gpt-5.4-mini", DEFAULT_GIT_TEXT_GENERATION_MODEL],
    [2, "gpt-5.6-luna", DEFAULT_GIT_TEXT_GENERATION_MODEL],
    [2, "gpt-5.5", "gpt-5.5"],
  ])("updates saved Git writing selection %s/%s", async (migrationVersion, model, expected) => {
    const result = await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const { settingsPath } = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        yield* fs.makeDirectory(dirname(settingsPath), { recursive: true });
        yield* fs.writeFileString(
          settingsPath,
          JSON.stringify({
            revision: 7,
            migrationVersion,
            settings: {
              textGenerationModelSelection: {
                provider: "codex",
                model,
              },
            },
          }),
        );

        yield* service.start;
        const settings = yield* service.getSettings;
        const persisted = JSON.parse(yield* fs.readFileString(settingsPath)) as {
          migrationVersion: number;
          settings: { textGenerationModelSelection: { model: string } };
        };
        return { settings, persisted };
      }),
    );

    expect(result.settings.textGenerationModelSelection.model).toBe(expected);
    expect(result.persisted.migrationVersion).toBe(3);
    expect(result.persisted.settings.textGenerationModelSelection.model).toBe(expected);
  });

  it("migrates a removed Kilo text-generation selection to OpenCode", async () => {
    const result = await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const { settingsPath } = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        yield* fs.makeDirectory(dirname(settingsPath), { recursive: true });
        yield* fs.writeFileString(
          settingsPath,
          JSON.stringify({
            revision: 3,
            migrationVersion: 2,
            settings: {
              enableProviderUpdateChecks: false,
              textGenerationModelSelection: {
                provider: "kilo",
                model: "kilo/kilo-auto/free",
              },
              providers: {
                kilo: {
                  enabled: true,
                  binaryPath: "/opt/kilo",
                  serverUrl: "http://127.0.0.1:4096",
                  customModels: ["provider/shared-model"],
                },
                opencode: {
                  enabled: false,
                  binaryPath: "/opt/opencode",
                  customModels: ["provider/opencode-model"],
                },
              },
            },
          }),
        );

        yield* service.start;
        const settings = yield* service.getSettings;
        const settingsFileExists = yield* fs.exists(settingsPath);
        return { settings, settingsFileExists };
      }),
    );

    // The rest of the settings and the OpenCode-compatible model survive.
    expect(result.settingsFileExists).toBe(true);
    expect(result.settings.enableProviderUpdateChecks).toBe(false);
    expect(result.settings.textGenerationModelSelection).toMatchObject({
      provider: "opencode",
      model: "kilo/kilo-auto/free",
    });
    expect(result.settings.providers.opencode).toMatchObject({
      enabled: true,
      binaryPath: "/opt/opencode",
      customModels: ["provider/opencode-model", "provider/shared-model"],
    });
    expect(result.settings.providers.opencode.serverUrl).toBe("");
  });

  it("keeps provider passwords server-only and returns configured flags to clients", async () => {
    const result = await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const { settingsPath } = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        yield* service.start;
        const view = yield* service.updateSettingsView({
          providers: {
            opencode: { serverPassword: "opencode-secret" },
          },
        });
        const internal = yield* service.getSettings;
        const persisted = yield* fs.readFileString(settingsPath);
        return { view, internal, persisted };
      }),
    );

    expect(result.internal.providers.opencode.serverPasswordConfigured).toBe(true);
    expect(result.view.providers.opencode).toMatchObject({ serverPasswordConfigured: true });
    expect(JSON.stringify(result.internal)).not.toContain("opencode-secret");
    expect(JSON.stringify(result.view)).not.toContain("opencode-secret");
    expect(JSON.stringify(result.view)).not.toContain('"serverPassword"');
    expect(result.persisted).not.toContain("opencode-secret");
  });

  it.each([
    {
      name: "resolves text generation selection away from disabled providers",
      overrides: {
        textGenerationModelSelection: {
          provider: "antigravity" as const,
          model: DEFAULT_MODEL_BY_PROVIDER.antigravity,
        },
        providers: { antigravity: { enabled: false } },
      },
      expectedProvider: "codex" as const,
    },
    {
      name: "falls back only to providers with dedicated Git text generation",
      overrides: {
        textGenerationModelSelection: {
          provider: "codex" as const,
          model: DEFAULT_MODEL_BY_PROVIDER.codex,
        },
        providers: {
          codex: { enabled: false },
          claudeAgent: { enabled: true },
          cursor: { enabled: false },
          opencode: { enabled: true },
        },
      },
      expectedProvider: "claudeAgent" as const,
    },
    {
      name: "normalizes enabled but unsupported Git text generation selections",
      overrides: {
        textGenerationModelSelection: {
          provider: "antigravity" as const,
          model: DEFAULT_MODEL_BY_PROVIDER.antigravity,
        },
      },
      expectedProvider: "codex" as const,
    },
    {
      name: "falls back to droid when all ordered providers are disabled",
      overrides: {
        textGenerationModelSelection: {
          provider: "opencode" as const,
          model: DEFAULT_MODEL_BY_PROVIDER.opencode,
        },
        providers: {
          codex: { enabled: false },
          claudeAgent: { enabled: false },
          cursor: { enabled: false },
          opencode: { enabled: false },
          droid: { enabled: true },
        },
      },
      expectedProvider: "droid" as const,
    },
  ])("$name", async ({ overrides, expectedProvider }) => {
    const settings = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        return yield* service.getSettings;
      }).pipe(Effect.provide(ServerSettingsService.layerTest(overrides))),
    );

    expect(settings.textGenerationModelSelection.provider).toBe(expectedProvider);
    expect(settings.textGenerationModelSelection.model).toBe(
      expectedProvider === "droid"
        ? DEFAULT_DROID_GIT_TEXT_GENERATION_MODEL
        : DEFAULT_MODEL_BY_PROVIDER[expectedProvider],
    );
  });

  it("keeps enabled text generation provider instances even when the legacy provider is disabled", async () => {
    const settings = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        return yield* service.getSettings;
      }).pipe(
        Effect.provide(
          ServerSettingsService.layerTest({
            textGenerationModelSelection: {
              provider: "claudeAgent",
              instanceId: "claude_work",
              model: DEFAULT_MODEL_BY_PROVIDER.claudeAgent,
            },
            providers: {
              claudeAgent: { enabled: false },
            },
            providerInstances: {
              claude_work: {
                driver: "claudeAgent",
                enabled: true,
                config: { homePath: "/tmp/claude-work" },
              },
            },
          }),
        ),
      ),
    );

    expect(settings.textGenerationModelSelection).toMatchObject({
      provider: "claudeAgent",
      instanceId: "claude_work",
      model: DEFAULT_MODEL_BY_PROVIDER.claudeAgent,
    });
  });

  it("resolves text generation patches through the selected provider instance", async () => {
    const settings = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        return yield* service.updateSettings({
          providerInstances: {
            work: {
              driver: "claudeAgent",
              enabled: true,
              config: { homePath: "/tmp/claude-work" },
            },
          },
          textGenerationModelSelection: {
            provider: "codex",
            instanceId: "work",
            model: "custom-model",
          },
        });
      }).pipe(Effect.provide(ServerSettingsService.layerTest())),
    );

    expect(settings.textGenerationModelSelection).toMatchObject({
      provider: "claudeAgent",
      instanceId: "work",
      model: "custom-model",
    });
  });

  it("maps legacy provider-only text generation patches to the provider default instance", async () => {
    const settings = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        yield* service.updateSettings({
          providerInstances: {
            codex_work: {
              driver: "codex",
              enabled: true,
              config: { homePath: "/tmp/codex-work" },
            },
          },
          textGenerationModelSelection: {
            instanceId: "codex_work",
            model: "custom-work-model",
          },
        });
        return yield* service.updateSettings({
          textGenerationModelSelection: {
            provider: "codex",
            model: "gpt-5.4",
          },
        });
      }).pipe(Effect.provide(ServerSettingsService.layerTest())),
    );

    expect(settings.textGenerationModelSelection).toMatchObject({
      instanceId: "codex",
      model: "gpt-5.4",
    });
  });

  it("falls back from disabled text generation instances to a supported enabled instance", async () => {
    const settings = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        return yield* service.getSettings;
      }).pipe(
        Effect.provide(
          ServerSettingsService.layerTest({
            textGenerationModelSelection: {
              provider: "claudeAgent",
              instanceId: "claude_work",
              model: DEFAULT_MODEL_BY_PROVIDER.claudeAgent,
            },
            providers: {
              codex: { enabled: false },
              claudeAgent: { enabled: false },
              cursor: { enabled: false },
            },
            providerInstances: {
              claude_work: {
                driver: "claudeAgent",
                enabled: false,
                config: { homePath: "/tmp/claude-work" },
              },
              // Enabled, but Gemini has no text-generation implementation, so
              // fallback must continue to the next supported driver.
              gemini_work: {
                driver: "gemini",
                enabled: true,
                config: { binaryPath: "gemini" },
              },
              cursor_work: {
                driver: "cursor",
                enabled: true,
                config: { binaryPath: "cursor-agent" },
              },
            },
          }),
        ),
      ),
    );

    expect(settings.textGenerationModelSelection).toMatchObject({
      provider: "cursor",
      instanceId: "cursor_work",
      model: DEFAULT_MODEL_BY_PROVIDER.cursor,
    });
  });

  it("imports missing legacy provider instances without replacing current settings or credentials", async () => {
    const result = await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const { settingsPath } = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        yield* service.start;
        const current = yield* service.updateSettingsView({
          providerInstances: {
            claudeAgent: {
              driver: "claudeAgent",
              displayName: "Default account",
              enabled: true,
              config: { binaryPath: "/configured/claude" },
              environment: [
                { name: "ANTHROPIC_API_KEY", value: "fixture-current", sensitive: true },
              ],
            },
            claude_server_only: { driver: "claudeAgent", enabled: true },
          },
        });
        const legacy = Schema.decodeUnknownSync(ServerUpdateSettingsInput)({
          legacyProviderInstances: {
            claudeAgent: {
              driver: "claudeAgent",
              enabled: false,
              config: { binaryPath: "/legacy/claude" },
              environment: [{ name: "ANTHROPIC_API_KEY", value: "fixture-stale", sensitive: true }],
            },
            claude_legacy_only: {
              driver: "claudeAgent",
              displayName: "Legacy profile",
              enabled: true,
              environment: [
                { name: "ANTHROPIC_API_KEY", value: "fixture-imported", sensitive: false },
              ],
            },
          },
        });
        const first = yield* service.updateSettingsView(legacy);
        expect(first.providerInstances).toMatchObject({
          claudeAgent: current.providerInstances.claudeAgent,
          claude_server_only: current.providerInstances.claude_server_only,
        });
        expect(first.providerInstances.claude_legacy_only).toMatchObject({
          displayName: "Legacy profile",
          enabled: true,
          environment: [
            { name: "ANTHROPIC_API_KEY", value: "", sensitive: true, valueRedacted: true },
          ],
        });
        const replayed = yield* service.updateSettingsView(legacy);
        expect(replayed.providerInstances).toEqual(first.providerInstances);
        const settings = yield* service.getSettings;
        const raw = yield* fs.readFileString(settingsPath);
        return { settings, raw };
      }),
    );

    expect(result.settings.providerInstances.claudeAgent?.environment?.[0]?.value).toBe(
      "fixture-current",
    );
    expect(result.settings.providerInstances.claude_legacy_only?.environment?.[0]?.value).toBe(
      "fixture-imported",
    );
    expect(result.raw).not.toContain("fixture-");
    expect(JSON.parse(result.raw).settings).not.toHaveProperty("legacyProviderInstances");
  });

  it.each([true, false])(
    "preserves an existing OpenCode endpoint and vault password during legacy import (%s)",
    async (configured) => {
      await runWithSettings(
        Effect.gen(function* () {
          const service = yield* ServerSettingsService;
          yield* service.start;
          if (configured) {
            yield* service.updateSettingsView({
              providers: {
                opencode: {
                  serverUrl: "https://current.example",
                  serverPassword: "current-fixture",
                },
              },
            });
          }
          const migrated = yield* service.updateSettingsView({
            legacyProviders: {
              opencode: { serverUrl: "https://legacy.example", serverPassword: "legacy-fixture" },
              claudeAgent: { binaryPath: "/legacy/claude" },
            },
          });
          expect(migrated.legacyProviderImportAcknowledged).toBe(true);
          expect(migrated.providers.opencode.serverUrl).toBe(
            configured ? "https://current.example" : "https://legacy.example",
          );
          expect(migrated.providers.claudeAgent.binaryPath).toBe("/legacy/claude");
          const password = yield* Effect.gen(function* () {
            const credentials = yield* ProviderCredentials;
            return yield* credentials.getServerPassword("opencode");
          }).pipe(Effect.provide(ProviderCredentialsLive.pipe(Layer.provide(NodeServices.layer))));
          expect(password).toBe(configured ? "current-fixture" : "legacy-fixture");
        }),
      );
    },
  );

  it("does not recreate a deleted provider instance when legacy import is retried after restart", async () => {
    await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const config = yield* ServerConfig;
        yield* service.start;
        const legacy = Schema.decodeUnknownSync(ServerUpdateSettingsInput)({
          legacyProviderInstances: { claude_legacy: { driver: "claudeAgent" } },
        });
        const first = yield* service.updateSettingsView(legacy);
        expect(first.providerInstances).toHaveProperty("claude_legacy");
        yield* service.updateSettingsView({ providerInstances: {} });
        const replayed = yield* Effect.gen(function* () {
          const restarted = yield* ServerSettingsService;
          yield* restarted.start;
          return yield* restarted.updateSettingsView(legacy);
        }).pipe(
          Effect.provide(
            ServerSettingsLive.pipe(
              Layer.provide(Layer.merge(NodeServices.layer, Layer.succeed(ServerConfig, config))),
            ),
          ),
        );
        expect(replayed.providerInstances).not.toHaveProperty("claude_legacy");
        expect(replayed.legacyProviderImportAcknowledged).toBe(true);
      }),
    );
  });

  it("replaces the providerInstances map on settings updates", async () => {
    const settings = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        yield* service.updateSettings({
          providerInstances: {
            claude_work: {
              driver: "claudeAgent",
              enabled: true,
              config: { homePath: "/tmp/claude-work" },
            },
            codex_work: {
              driver: "codex",
              enabled: true,
              config: { homePath: "/tmp/codex-work" },
            },
          },
        });
        return yield* service.updateSettings({
          providerInstances: {
            claude_work: {
              driver: "claudeAgent",
              enabled: true,
              config: { homePath: "/tmp/claude-work-2" },
            },
          },
        });
      }).pipe(Effect.provide(ServerSettingsService.layerTest())),
    );

    expect(settings.providerInstances.claude_work?.config).toMatchObject({
      homePath: "/tmp/claude-work-2",
    });
    expect(settings.providerInstances.codex_work).toBeUndefined();
  });

  it("commits account edits and explicit deletion without dropping accounts added by another client", async () => {
    await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        yield* service.start;
        const mockEnvironment = [{ name: "EXAMPLE_TOKEN", value: "fixture", sensitive: true }];
        const firstView = yield* service.updateSettingsView({
          providerInstances: {
            codex_team: { driver: "codex", displayName: "Team", environment: mockEnvironment },
            claude_obsolete: { driver: "claudeAgent" },
          },
        });
        expect(firstView.supportsProviderInstanceChanges).toBe(true);
        const original = firstView.providerInstances.codex_team!;
        expect(original.environment).toEqual([
          { name: "EXAMPLE_TOKEN", value: "", sensitive: true, valueRedacted: true },
        ]);
        yield* service.updateSettingsView({
          providerInstanceChanges: {
            claude_new: { before: null, after: { driver: "claudeAgent", displayName: "New" } },
          },
        });
        const rename = { ...original, displayName: "Renamed" };
        const update = Schema.decodeUnknownSync(ServerUpdateSettingsInput)(
          Schema.encodeSync(ServerUpdateSettingsInput)({
            providerInstanceChanges: {
              codex_team: { before: original, after: rename },
              claude_obsolete: {
                before: firstView.providerInstances.claude_obsolete!,
                after: null,
              },
            },
          }),
        );
        yield* service.updateSettingsView(update);
        const current = yield* service.getSettingsView;
        expect(current.providerInstances).toEqual({
          codex_team: rename,
          claude_new: { driver: "claudeAgent", displayName: "New" },
        });
        const runtime = yield* service.getSettings;
        expect(runtime.providerInstances.codex_team?.environment).toEqual(mockEnvironment);
      }),
    );
  });

  it("rejects stale account changes before applying any of the request", async () => {
    await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        yield* service.start;
        const original = { driver: "codex", displayName: "Original" };
        yield* service.updateSettingsView({
          providerInstances: { codex_team: original },
        });
        yield* service.updateSettingsView({
          providerInstanceChanges: {
            codex_team: { before: original, after: null },
          },
        });

        const error = yield* Effect.flip(
          service.updateSettingsView({
            providerInstanceChanges: {
              claude_new: { before: null, after: { driver: "claudeAgent" } },
              codex_team: { before: original, after: { ...original, displayName: "Stale edit" } },
            },
          }),
        );
        expect(error.detail).toContain("codex_team");
        const current = yield* service.getSettingsView;
        expect(current.providerInstances).toEqual({});
      }),
    );
  });

  it("keeps a new legacy Codex account when an older view renames a different account", async () => {
    await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const work = { id: "work", label: "Work", homePath: "", shadowHomePath: "" };
        const side = { id: "side", label: "Side", homePath: "", shadowHomePath: "" };
        yield* service.start;
        const rendered = yield* service.updateSettingsView({
          providers: { codex: { accounts: [work], selectedAccountId: work.id } },
        });
        yield* service.updateSettingsView({
          providers: { codex: { accounts: [work, side], selectedAccountId: side.id } },
        });
        const renamed = { ...rendered.providers.codex.accounts[0]!, label: "Renamed Work" };
        expect(rendered.supportsCodexAccountChanges).toBe(true);
        expect(
          Schema.decodeUnknownSync(ServerSettingsSchema)(rendered).providers.codex.accounts,
        ).toEqual([work]);
        const update = yield* service.updateSettingsView(
          Schema.decodeSync(ServerUpdateSettingsInput)({
            codexAccountChanges: [{ accountId: work.id, before: work, after: renamed }],
          }),
        );
        expect(update.providers.codex.accounts).toEqual([renamed, side]);
        expect(update.providers.codex.selectedAccountId).toBe(side.id);
        const oldClientReset = yield* service.updateSettingsView({
          providers: { codex: { accounts: [], selectedAccountId: "default" } },
        });
        expect(oldClientReset.providers.codex.accounts).toEqual([]);
        expect(oldClientReset.providers.codex.selectedAccountId).toBe("default");
      }),
    );
  });

  it("resets a removed Codex selection only while that account is still selected", async () => {
    await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const work = { id: "work", label: "Work", homePath: "", shadowHomePath: "" };
        const side = { id: "side", label: "Side", homePath: "", shadowHomePath: "" };
        yield* service.start;
        yield* service.updateSettingsView({
          providers: { codex: { accounts: [work, side], selectedAccountId: side.id } },
        });
        const removal = yield* service.updateSettingsView({
          codexAccountChanges: [{ accountId: work.id, before: work, after: null }],
        });
        expect(removal.providers.codex.accounts).toEqual([side]);
        expect(removal.providers.codex.selectedAccountId).toBe(side.id);
        const reset = yield* service.updateSettingsView({
          codexAccountChanges: [{ accountId: side.id, before: side, after: null }],
        });
        expect(reset.providers.codex.accounts).toEqual([]);
        expect(reset.providers.codex.selectedAccountId).toBe("default");
      }),
    );
  });

  it("rejects a stale Codex account change along with other edits in the request", async () => {
    await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const work = { id: "work", label: "Work", homePath: "", shadowHomePath: "" };
        const updated = { ...work, label: "Newer Work" };
        yield* service.start;
        yield* service.updateSettingsView({ providers: { codex: { accounts: [updated] } } });
        const error = yield* Effect.flip(
          service.updateSettingsView({
            codexAccountChanges: [{ accountId: work.id, before: work, after: null }],
            providerInstanceChanges: {
              claude_new: { before: null, after: { driver: "claudeAgent" } },
            },
          }),
        );
        expect(error.detail).toBe("The Codex account changed.");
        const current = yield* service.getSettingsView;
        expect(current.providers.codex.accounts).toEqual([updated]);
        expect(current.providerInstances).toEqual({});
      }),
    );
  });

  it("redacts sensitive provider-instance environment and config values for clients", () => {
    const settings = redactServerSettingsForClient({
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        grok_work: {
          driver: "grok",
          enabled: true,
          environment: [{ name: "XAI_API_KEY", value: "secret-token", sensitive: true }],
          config: { binaryPath: "/opt/grok" },
        },
        opencode_work: {
          driver: "opencode",
          enabled: true,
          config: {
            serverUrl: "http://127.0.0.1:4096",
            serverPassword: "opencode-secret",
          },
        },
      },
    });

    expect(settings.providerInstances.grok_work?.environment).toEqual([
      { name: "XAI_API_KEY", value: "", sensitive: true, valueRedacted: true },
    ]);
    expect(settings.providerInstances.opencode_work?.config).toEqual({
      serverUrl: "http://127.0.0.1:4096",
      serverPassword: "",
      serverPasswordRedacted: true,
    });
  });

  it("preserves redacted provider-instance environment values on writeback", async () => {
    const settings = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        yield* service.updateSettings({
          providerInstances: {
            grok_work: {
              driver: "grok",
              enabled: true,
              environment: [{ name: "XAI_API_KEY", value: "secret-token", sensitive: true }],
              config: { binaryPath: "/opt/grok" },
            },
          },
        });
        return yield* service.updateSettings({
          providerInstances: {
            grok_work: {
              driver: "grok",
              displayName: "Grok Work",
              enabled: true,
              environment: [
                { name: "XAI_API_KEY", value: "", sensitive: true, valueRedacted: true },
              ],
              config: { binaryPath: "/opt/grok" },
            },
          },
        });
      }).pipe(Effect.provide(ServerSettingsService.layerTest())),
    );

    expect(settings.providerInstances.grok_work?.environment).toEqual([
      { name: "XAI_API_KEY", value: "secret-token", sensitive: true },
    ]);
    const grokWork = deriveProviderInstances(settings).find(
      (instance) => instance.instanceId === "grok_work",
    );
    expect(grokWork).toBeDefined();
    expect(grokWork ? providerStartOptionsFromInstance(grokWork) : undefined).toMatchObject({
      grok: { environment: { XAI_API_KEY: "secret-token" } },
    });
    expect(
      redactServerSettingsForClient(settings).providerInstances.grok_work?.environment,
    ).toEqual([{ name: "XAI_API_KEY", value: "", sensitive: true, valueRedacted: true }]);
  });

  it("persists sensitive provider-instance environment values outside settings.json", async () => {
    const result = await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const { settingsPath } = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        yield* service.start;
        const updated = yield* service.updateSettings({
          providerInstances: {
            grok_work: {
              driver: "grok",
              enabled: true,
              environment: [{ name: "XAI_API_KEY", value: "secret-token", sensitive: true }],
            },
          },
        });
        const raw = yield* fs.readFileString(settingsPath);
        return { updated, persisted: JSON.parse(raw) as unknown, raw };
      }),
    );

    expect(result.raw).not.toContain("secret-token");
    expect(result.updated.providerInstances.grok_work?.environment).toEqual([
      { name: "XAI_API_KEY", value: "secret-token", sensitive: true },
    ]);
    expect(result.persisted).toMatchObject({
      settings: {
        providerInstances: {
          grok_work: {
            environment: [{ name: "XAI_API_KEY", value: "", sensitive: true, valueRedacted: true }],
          },
        },
      },
    });
  });

  it("keeps published account credentials when syncing the settings directory fails", async () => {
    const syncDirectory = privatePathPermissions.syncDirectoryEntry;
    const injectedFailure = new Error("synthetic settings directory sync failure");
    const directorySync = vi.spyOn(privatePathPermissions, "syncDirectoryEntry");
    const originalAccount = syntheticProviderAccount("old-fixture");
    const newAccount = syntheticProviderAccount("new-fixture");
    try {
      await runWithSettings(
        Effect.gen(function* () {
          const service = yield* ServerSettingsService;
          const { settingsPath, secretsDir } = yield* ServerConfig;
          const fs = yield* FileSystem.FileSystem;
          yield* service.start;
          yield* service.updateSettings({
            providerInstances: { old_account: originalAccount },
          });
          const oldSecretFiles = yield* fs.readDirectory(secretsDir);
          expect(oldSecretFiles).toHaveLength(1);
          const original = yield* fs.readFileString(settingsPath);
          const patch = { providerInstances: { new_account: newAccount } };

          // A staging failure occurs before settings publication and still rolls back.
          directorySync.mockImplementation(async (directory) => {
            if (directory === secretsDir)
              throw new Error("synthetic staging directory sync failure");
            await syncDirectory(directory);
          });
          yield* Effect.flip(service.updateSettings(patch));
          expect(yield* fs.readFileString(settingsPath)).toBe(original);
          expect(yield* fs.readDirectory(secretsDir)).toEqual(oldSecretFiles);

          directorySync.mockImplementation(async (directory) => {
            if (directory === dirname(settingsPath)) throw injectedFailure;
            await syncDirectory(directory);
          });

          const update = yield* Effect.flip(service.updateSettings(patch));
          directorySync.mockRestore();
          expect(update).toMatchObject({
            detail: "failed to write settings file",
            cause: injectedFailure,
          });

          const published = yield* fs.readFileString(settingsPath);
          expect(JSON.parse(published)).toMatchObject({
            revision: 2,
            settings: {
              providerInstances: {
                new_account: { environment: [{ value: "", sensitive: true, valueRedacted: true }] },
              },
            },
          });
          expect(published).not.toContain("new-fixture");
          const uncertainSecretFiles = yield* fs.readDirectory(secretsDir);
          expect(uncertainSecretFiles).toHaveLength(2);
          expect(uncertainSecretFiles).toEqual(expect.arrayContaining(oldSecretFiles));
          const reopened = yield* Effect.gen(function* () {
            const reopenedService = yield* ServerSettingsService;
            yield* reopenedService.start;
            return yield* reopenedService.getSettings;
          }).pipe(Effect.provide(Layer.fresh(ServerSettingsLive)));
          expect(reopened.providerInstances.new_account).toMatchObject(newAccount);
          const current = yield* service.getSnapshot;
          expect(current.revision).toBe(2);
          expect(current.settings.providerInstances.new_account).toMatchObject(newAccount);

          yield* service.updateSettings({ enableAssistantStreaming: false });
          const durableSecretFiles = yield* fs.readDirectory(secretsDir);
          expect(durableSecretFiles).toHaveLength(1);
          expect(durableSecretFiles).not.toEqual(oldSecretFiles);
        }),
      );
    } finally {
      directorySync.mockRestore();
    }
  });

  it("keeps credentials selected by a migration that published before directory sync failed", async () => {
    const syncDirectory = privatePathPermissions.syncDirectoryEntry;
    const injectedFailure = new Error("synthetic migration directory sync failure");
    const directorySync = vi.spyOn(privatePathPermissions, "syncDirectoryEntry");
    const account = syntheticProviderAccount("migration-fixture");
    try {
      await runWithSettings(
        Effect.gen(function* () {
          const service = yield* ServerSettingsService;
          const { settingsPath } = yield* ServerConfig;
          const fs = yield* FileSystem.FileSystem;
          yield* fs.makeDirectory(dirname(settingsPath), { recursive: true });
          yield* fs.writeFileString(
            settingsPath,
            JSON.stringify({
              ...DEFAULT_SERVER_SETTINGS,
              providerInstances: { grok_work: account },
            }),
          );
          directorySync.mockImplementation(async (directory) => {
            if (directory === dirname(settingsPath)) throw injectedFailure;
            await syncDirectory(directory);
          });
          const failedStartup = yield* Effect.flip(service.start);
          directorySync.mockRestore();
          expect(failedStartup).toMatchObject({
            detail: "failed to write settings file",
            cause: injectedFailure,
          });

          const published = yield* fs.readFileString(settingsPath);
          expect(published).not.toContain("migration-fixture");
          expect(JSON.parse(published)).toMatchObject({
            settings: {
              providerInstances: {
                grok_work: { environment: [{ value: "", sensitive: true, valueRedacted: true }] },
              },
            },
          });
          const reopened = yield* Effect.gen(function* () {
            const reopenedService = yield* ServerSettingsService;
            yield* reopenedService.start;
            return yield* reopenedService.getSettings;
          }).pipe(Effect.provide(Layer.fresh(ServerSettingsLive)));
          expect(reopened.providerInstances.grok_work?.environment).toEqual(account.environment);
        }),
      );
    } finally {
      directorySync.mockRestore();
    }
  });

  it("forces known provider credential environment variables into secret storage", async () => {
    const result = await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const { settingsPath } = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        yield* service.start;
        const updated = yield* service.updateSettings({
          providerInstances: {
            grok_work: {
              driver: "grok",
              enabled: true,
              environment: [{ name: "XAI_API_KEY", value: "secret-token", sensitive: false }],
            },
          },
        });
        const raw = yield* fs.readFileString(settingsPath);
        return { updated, raw };
      }),
    );

    expect(result.raw).not.toContain("secret-token");
    expect(result.updated.providerInstances.grok_work?.environment).toEqual([
      { name: "XAI_API_KEY", value: "secret-token", sensitive: true },
    ]);
  });

  it("preserves redacted provider-instance config secrets on writeback", async () => {
    const settings = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        yield* service.updateSettings({
          providerInstances: {
            opencode_work: {
              driver: "opencode",
              enabled: true,
              config: {
                serverUrl: "http://127.0.0.1:4096",
                serverPassword: "opencode-secret",
              },
            },
          },
        });
        return yield* service.updateSettings({
          providerInstances: {
            opencode_work: {
              driver: "opencode",
              displayName: "OpenCode Work",
              enabled: true,
              config: {
                serverUrl: "http://127.0.0.1:4096",
                serverPassword: "",
                serverPasswordRedacted: true,
              },
            },
          },
        });
      }).pipe(Effect.provide(ServerSettingsService.layerTest())),
    );

    expect(settings.providerInstances.opencode_work?.config).toEqual({
      serverUrl: "http://127.0.0.1:4096",
      serverPassword: "opencode-secret",
    });
    expect(redactServerSettingsForClient(settings).providerInstances.opencode_work?.config).toEqual(
      {
        serverUrl: "http://127.0.0.1:4096",
        serverPassword: "",
        serverPasswordRedacted: true,
      },
    );
  });

  it("persists sensitive provider-instance config values in the secret store", async () => {
    const result = await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const { settingsPath } = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        yield* service.start;

        const updated = yield* service.updateSettings({
          providerInstances: {
            opencode_work: {
              driver: "opencode",
              enabled: true,
              config: {
                serverUrl: "http://127.0.0.1:4096",
                serverPassword: "opencode-secret",
              },
            },
          },
        });
        const raw = yield* fs.readFileString(settingsPath);
        return { updated, parsed: JSON.parse(raw) as any, raw };
      }),
    );

    expect(result.raw).not.toContain("opencode-secret");
    expect(result.updated.providerInstances.opencode_work?.config).toEqual({
      serverUrl: "http://127.0.0.1:4096",
      serverPassword: "opencode-secret",
    });
    expect(result.parsed.settings.providerInstances.opencode_work.config).toEqual({
      serverUrl: "http://127.0.0.1:4096",
      serverPassword: "",
      serverPasswordRedacted: true,
    });
  });

  it("migrates plaintext provider-instance secrets from disk into redacted settings", async () => {
    const result = await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const { settingsPath } = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        yield* fs.makeDirectory(settingsPath.slice(0, settingsPath.lastIndexOf("/")), {
          recursive: true,
        });
        yield* fs.writeFileString(
          settingsPath,
          JSON.stringify({
            ...DEFAULT_SERVER_SETTINGS,
            providerInstances: {
              grok_work: {
                driver: "grok",
                enabled: true,
                environment: [{ name: "XAI_API_KEY", value: "secret-token", sensitive: true }],
              },
              opencode_work: {
                driver: "opencode",
                enabled: true,
                config: {
                  serverUrl: "http://127.0.0.1:4096",
                  serverPassword: "opencode-secret",
                },
              },
            },
          }),
        );

        yield* service.start;
        const settings = yield* service.getSettings;
        const raw = yield* fs.readFileString(settingsPath);
        return { settings, parsed: JSON.parse(raw) as any, raw };
      }),
    );

    expect(result.settings.providerInstances.grok_work?.environment).toEqual([
      { name: "XAI_API_KEY", value: "secret-token", sensitive: true },
    ]);
    expect(result.settings.providerInstances.opencode_work?.config).toEqual({
      serverUrl: "http://127.0.0.1:4096",
      serverPassword: "opencode-secret",
    });
    expect(result.raw).not.toContain("secret-token");
    expect(result.raw).not.toContain("opencode-secret");
    expect(result.parsed.settings.providerInstances.grok_work.environment).toEqual([
      { name: "XAI_API_KEY", value: "", sensitive: true, valueRedacted: true },
    ]);
    expect(result.parsed.settings.providerInstances.opencode_work.config).toEqual({
      serverUrl: "http://127.0.0.1:4096",
      serverPassword: "",
      serverPasswordRedacted: true,
    });
  });
});

const ompGatedOff = (feature: string) => feature !== "omp";
const stableFeatureEnabled = (feature: string) => isBetaFeatureEnabled(feature, "production");

describe("withoutNewThreadDefaultsOnlyChanges", () => {
  it("drops changes that only touched the shared new-chat defaults", async () => {
    const picked: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      newThreadDefaults: { ...DEFAULT_SERVER_SETTINGS.newThreadDefaults, runtimeMode: "auto" },
    };
    const keepAwake: ServerSettings = { ...picked, keepAwakeMode: "always" };
    const passed = await Effect.runPromise(
      withoutNewThreadDefaultsOnlyChanges(
        Stream.fromIterable([picked, keepAwake]),
        DEFAULT_SERVER_SETTINGS,
      ).pipe(Stream.runCollect),
    );
    expect(Array.from(passed)).toEqual([keepAwake]);
  });

  it("persists the shared new-chat defaults through an update", async () => {
    const settings = await runWithSettings(
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        yield* service.start;
        yield* service.updateSettings({
          newThreadDefaults: {
            modelSelectionByProvider: {
              codex: { provider: "codex", model: "gpt-5.5", options: { fastMode: true } },
            },
            activeProvider: "codex",
          },
        });
        return yield* service.updateSettings({
          newThreadDefaults: {
            modelSelectionByProvider: { codex: { provider: "codex", model: "gpt-5.5" } },
            runtimeMode: "approval-required",
          },
        });
      }),
    );

    expect(settings.newThreadDefaults).toEqual({
      modelSelectionByProvider: {
        codex: { provider: "codex", instanceId: "codex", model: "gpt-5.5" },
      },
      activeProvider: "codex",
      runtimeMode: "approval-required",
    });
  });
});

describe("gateBetaOnlyProviders", () => {
  const withOmpEnabled: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    providers: {
      ...DEFAULT_SERVER_SETTINGS.providers,
      omp: { ...DEFAULT_SERVER_SETTINGS.providers.omp, enabled: true },
    },
  };

  it("reads a gated-off provider as disabled without touching the others", () => {
    const gated = gateBetaOnlyProviders(withOmpEnabled, ompGatedOff);
    expect(gated.providers.omp.enabled).toBe(false);
    expect(gated.providers.codex.enabled).toBe(true);
    // The input object is untouched — the persisted value survives.
    expect(withOmpEnabled.providers.omp.enabled).toBe(true);
  });

  it("preserves enabled Oh My Pi accounts in Stable", () => {
    const settings: ServerSettings = {
      ...withOmpEnabled,
      providerInstances: {
        omp_work: { driver: "omp", enabled: true, config: {} },
      },
    };
    const gated = gateBetaOnlyProviders(settings, stableFeatureEnabled);
    expect(gated).toBe(settings);
    expect(gated.providers.omp.enabled).toBe(true);
    expect(gated.providerInstances.omp_work?.enabled).toBe(true);
    expect(providerDisabledSettingsMessage("omp", stableFeatureEnabled)).toBe(
      "Oh My Pi is disabled in Settings > Providers.",
    );
  });

  it("gates custom instances of a Beta-only driver", () => {
    const settings: ServerSettings = {
      ...withOmpEnabled,
      providerInstances: {
        omp_work: { driver: "omp", enabled: true, config: {} },
        codex_work: { driver: "codex", enabled: true, config: {} },
      },
    };
    const gated = gateBetaOnlyProviders(settings, ompGatedOff);
    expect(gated.providerInstances.omp_work?.enabled).toBe(false);
    expect(gated.providerInstances.codex_work?.enabled).toBe(true);
    expect(settings.providerInstances.omp_work?.enabled).toBe(true);
  });

  it("leaves an already-disabled provider unchanged", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providers: {
        ...DEFAULT_SERVER_SETTINGS.providers,
        omp: { ...DEFAULT_SERVER_SETTINGS.providers.omp, enabled: false },
      },
    };
    expect(gateBetaOnlyProviders(settings, ompGatedOff)).toBe(settings);
  });

  it("falls back to a non-gated provider for text generation", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      textGenerationModelSelection: { provider: "omp", model: "omp-auto" },
      providers: {
        ...DEFAULT_SERVER_SETTINGS.providers,
        omp: { ...DEFAULT_SERVER_SETTINGS.providers.omp, enabled: true },
      },
    };
    const projected = resolveTextGenerationProvider(gateBetaOnlyProviders(settings, ompGatedOff));
    expect(projected.textGenerationModelSelection.provider).not.toBe("omp");
  });
});
