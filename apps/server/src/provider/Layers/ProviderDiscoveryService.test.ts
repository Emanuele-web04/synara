import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import type {
  ProviderComposerCapabilities,
  ProviderKind,
  ProviderListAgentsResult,
  ProviderListCommandsResult,
  ProviderListModelsResult,
  ProviderListPluginsResult,
  ProviderListSkillsResult,
  ServerProviderStatus,
  ServerSettings,
} from "@synara/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, Stream } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  deriveServerPaths,
  resolveDefaultChatWorkspaceRoot,
  resolveDefaultGroupsWorkspaceRoot,
  resolveDefaultStudioWorkspaceRoot,
  ServerConfig,
  type ServerConfigShape,
} from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import type { ProviderAdapterError } from "../Errors.ts";
import { ProviderAdapterRequestError } from "../Errors.ts";
import type { ProviderAdapterShape } from "../Services/ProviderAdapter.ts";
import { ProviderAdapterRegistry } from "../Services/ProviderAdapterRegistry.ts";
import { ProviderDiscoveryService } from "../Services/ProviderDiscoveryService.ts";
import { ProviderHealth } from "../Services/ProviderHealth.ts";
import { RemoteModelCatalog, type RemoteModelCatalogShape } from "../remoteModelCatalog.ts";
import { clearSkillsCatalogCacheForTests } from "../skillsCatalog.ts";
import { ProviderDiscoveryServiceLive } from "./ProviderDiscoveryService.ts";

let root: string;
let homeDir: string;
let baseDir: string;
let cwd: string;

async function writeSkill(skillDir: string, name: string): Promise<void> {
  await mkdir(skillDir, { recursive: true });
  await writeFile(
    path.join(skillDir, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${name} description\n---\n\n# ${name}\n`,
  );
}

const makeConfigLayer = (getStatuses: () => readonly ServerProviderStatus[] = () => []) =>
  Layer.effect(
    ServerConfig,
    Effect.gen(function* () {
      const derived = yield* deriveServerPaths(baseDir, undefined);
      return {
        mode: "web",
        port: 0,
        host: undefined,
        cwd,
        homeDir,
        chatWorkspaceRoot: resolveDefaultChatWorkspaceRoot({ homeDir }),
        studioWorkspaceRoot: resolveDefaultStudioWorkspaceRoot({ homeDir }),
        groupsWorkspaceRoot: resolveDefaultGroupsWorkspaceRoot({ homeDir }),
        baseDir,
        ...derived,
        staticDir: undefined,
        devUrl: undefined,
        publicUrl: undefined,
        allowInsecureRemote: false,
        noBrowser: true,
        authToken: undefined,
        autoBootstrapProjectFromCwd: false,
        logProviderEvents: false,
        logWebSocketEvents: false,
      } satisfies ServerConfigShape;
    }),
  ).pipe(
    Layer.provideMerge(
      Layer.succeed(ProviderHealth, {
        getStatuses: Effect.sync(getStatuses),
        refresh: Effect.sync(getStatuses),
        updateProvider: () => Effect.die("Provider updates are not used by discovery tests."),
        streamChanges: Stream.empty,
      }),
    ),
  );

const makeRegistryLayer = (adapter: Partial<ProviderAdapterShape<ProviderAdapterError>>) =>
  Layer.succeed(ProviderAdapterRegistry, {
    getByProvider: () => Effect.succeed(adapter as ProviderAdapterShape<ProviderAdapterError>),
    listProviders: () => Effect.succeed([]),
  });

const runListSkills = (input: {
  adapter: Partial<ProviderAdapterShape<ProviderAdapterError>>;
  disabled?: string[];
  provider: ProviderKind;
}) => {
  const baseLayer = Layer.mergeAll(
    makeConfigLayer(),
    ServerSettingsService.layerTest({ skills: { disabled: input.disabled ?? [] } }),
    makeRegistryLayer(input.adapter),
  ).pipe(Layer.provideMerge(NodeServices.layer));
  const testLayer = ProviderDiscoveryServiceLive.pipe(Layer.provideMerge(baseLayer));
  const program = Effect.gen(function* () {
    const discovery = yield* ProviderDiscoveryService;
    return yield* discovery.listSkills({ provider: input.provider, cwd });
  }).pipe(Effect.provide(testLayer));
  return Effect.runPromise(
    program as unknown as Effect.Effect<ProviderListSkillsResult, never, never>,
  );
};

const runListModels = (input: {
  adapter: Partial<ProviderAdapterShape<ProviderAdapterError>>;
  enabled: boolean;
}) => {
  const baseLayer = Layer.mergeAll(
    makeConfigLayer(),
    ServerSettingsService.layerTest({
      providers: {
        cursor: {
          enabled: input.enabled,
        },
      },
    }),
    makeRegistryLayer(input.adapter),
  ).pipe(Layer.provideMerge(NodeServices.layer));
  const testLayer = ProviderDiscoveryServiceLive.pipe(Layer.provideMerge(baseLayer));
  const program = Effect.gen(function* () {
    const discovery = yield* ProviderDiscoveryService;
    return yield* discovery.listModels({ provider: "cursor" });
  }).pipe(Effect.provide(testLayer));
  return Effect.runPromise(
    program as unknown as Effect.Effect<ProviderListModelsResult, never, never>,
  );
};

const runDiscovery = <A>(input: {
  adapter: Partial<ProviderAdapterShape<ProviderAdapterError>>;
  settings?: Partial<ServerSettings>;
  remoteModelCatalog?: RemoteModelCatalogShape;
  effect: Effect.Effect<A, unknown, ProviderDiscoveryService>;
}) => {
  const baseLayer = Layer.mergeAll(
    makeConfigLayer(),
    ServerSettingsService.layerTest(input.settings),
    makeRegistryLayer(input.adapter),
    input.remoteModelCatalog
      ? Layer.succeed(RemoteModelCatalog, input.remoteModelCatalog)
      : Layer.empty,
  ).pipe(Layer.provideMerge(NodeServices.layer));
  const testLayer = ProviderDiscoveryServiceLive.pipe(Layer.provideMerge(baseLayer));
  return Effect.runPromise(input.effect.pipe(Effect.provide(testLayer)) as Effect.Effect<A, never>);
};

beforeEach(async () => {
  clearSkillsCatalogCacheForTests();
  root = mkdtempSync(path.join(os.tmpdir(), "discovery-service-"));
  homeDir = path.join(root, "home");
  baseDir = path.join(homeDir, ".synara");
  cwd = path.join(root, "repo");
  await mkdir(cwd, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("ProviderDiscoveryService.listSkills", () => {
  it("serves the unified catalog for providers without native skill discovery", async () => {
    await writeSkill(path.join(baseDir, "skills", "portable"), "portable");

    const result = await runListSkills({ adapter: {}, provider: "antigravity" });

    expect(result.skills.map((skill) => skill.name)).toEqual(["portable"]);
  });

  it("prefers provider-native entries and appends catalog-only skills", async () => {
    await writeSkill(path.join(baseDir, "skills", "shared"), "shared");
    await writeSkill(path.join(baseDir, "skills", "portable"), "portable");

    const nativeShared = {
      name: "shared",
      path: path.join(homeDir, ".codex", "skills", "shared", "SKILL.md"),
      enabled: true,
      scope: "user",
    };
    const result = await runListSkills({
      adapter: {
        listSkills: () =>
          Effect.succeed({ skills: [nativeShared], source: "codex-app-server", cached: false }),
      },
      provider: "codex",
    });

    const shared = result.skills.find((skill) => skill.name === "shared");
    expect(shared?.path).toBe(nativeShared.path);
    expect(result.skills.some((skill) => skill.name === "portable")).toBe(true);
  });

  it("filters user-disabled skills from merged results", async () => {
    await writeSkill(path.join(baseDir, "skills", "portable"), "portable");
    await writeSkill(path.join(baseDir, "skills", "muted"), "muted");

    const result = await runListSkills({
      adapter: {},
      disabled: ["Muted"],
      provider: "opencode",
    });

    expect(result.skills.map((skill) => skill.name)).toEqual(["portable"]);
  });

  it("falls back to the catalog when native discovery fails", async () => {
    await writeSkill(path.join(baseDir, "skills", "portable"), "portable");

    const result = await runListSkills({
      adapter: {
        listSkills: () =>
          Effect.fail(
            new ProviderAdapterRequestError({
              provider: "codex",
              method: "skills/list",
              detail: "codex binary missing",
            }),
          ),
      },
      provider: "codex",
    });

    expect(result.skills.map((skill) => skill.name)).toEqual(["portable"]);
  });
});

describe("ProviderDiscoveryService remote model catalog", () => {
  it("adds remote Claude entries discovery missed and refreshes the catalog on demand", async () => {
    const refreshes: boolean[] = [];
    const result = await runDiscovery({
      adapter: {
        listModels: () =>
          Effect.succeed({
            models: [{ slug: "opus", resolvedModel: "claude-opus-5-5", name: "Opus 5.5" }],
            source: "sdk",
          } satisfies ProviderListModelsResult),
      },
      remoteModelCatalog: {
        modelsFor: (provider, { refresh }) =>
          Effect.sync(() => {
            refreshes.push(refresh);
            return provider === "claudeAgent"
              ? [
                  { slug: "claude-opus-5-5", name: "Claude Opus 5.5" },
                  { slug: "claude-opus-5-6", name: "Claude Opus 5.6" },
                ]
              : [];
          }),
      },
      effect: Effect.gen(function* () {
        const discovery = yield* ProviderDiscoveryService;
        return yield* discovery.listModels({ provider: "claudeAgent", refresh: "now" });
      }),
    });

    expect(result.models.map((model) => model.slug)).toEqual(["opus", "claude-opus-5-6"]);
    expect(refreshes).toEqual([true]);
  });
});

describe("ProviderDiscoveryService provider instances", () => {
  it("uses the server-owned Devin execution target for command discovery", async () => {
    const observed = vi.fn();
    await runDiscovery({
      adapter: {
        listCommands: (input) =>
          Effect.sync(() => {
            observed(input);
            return { commands: [] };
          }),
      },
      settings: {
        providerInstances: {
          devin_cloud: { driver: "devin", enabled: true, config: { execution: "cloud" } },
          devin_local: { driver: "devin", enabled: true },
        },
      },
      effect: Effect.gen(function* () {
        const discovery = yield* ProviderDiscoveryService;
        const request = { provider: "devin" as const, cwd, threadId: "devin-work" };
        const cloud = { ...request, instanceId: "devin_cloud", execution: "local" };
        const local = { ...request, instanceId: "devin_local", execution: "cloud" };
        yield* discovery.listCommands(cloud);
        yield* discovery.listCommands(local);
      }),
    });

    expect(observed.mock.calls[0]?.[0]).toMatchObject({
      instanceId: "devin_cloud",
      execution: "cloud",
    });
    expect(observed.mock.calls[1]?.[0]).toMatchObject({ instanceId: "devin_local" });
    expect(observed.mock.calls[1]?.[0]).not.toHaveProperty("execution");
  });

  it("clears stale Codex account fields when resolving the explicit default instance", async () => {
    let captured: Record<string, unknown> | undefined;

    const result = await runDiscovery({
      adapter: {
        listModels: (input) =>
          Effect.sync(() => {
            captured = input as unknown as Record<string, unknown>;
            return {
              models: [],
              source: "stub",
              cached: false,
            } satisfies ProviderListModelsResult;
          }),
      },
      settings: {
        providerInstances: {
          codex_work: {
            driver: "codex",
            config: {
              homePath: "/work-codex",
              shadowHomePath: "/work-auth",
              accountId: "work",
            },
          },
        },
      },
      effect: Effect.gen(function* () {
        const discovery = yield* ProviderDiscoveryService;
        return yield* discovery.listModels({
          provider: "codex",
          instanceId: "codex",
          homePath: "/stale-home",
          shadowHomePath: "/stale-shadow",
          accountId: "stale",
        });
      }),
    });

    expect(result.source).toBe("stub");
    expect(captured).toMatchObject({ provider: "codex", instanceId: "codex" });
    expect(captured).not.toHaveProperty("homePath");
    expect(captured).not.toHaveProperty("shadowHomePath");
    expect(captured).not.toHaveProperty("accountId");
  });

  it("uses host Pi configuration for a legacy discovery request without an instance id", async () => {
    const observed = vi.fn();
    await runDiscovery({
      adapter: {
        listModels: (input) =>
          Effect.sync(() => {
            observed(input);
            return { models: [] };
          }),
      },
      settings: { providerInstances: { pi: { driver: "pi", enabled: true } } },
      effect: Effect.gen(function* () {
        const discovery = yield* ProviderDiscoveryService;
        yield* discovery.listModels({
          provider: "pi",
          binaryPath: "/client/bin/pi",
          agentDir: "/client/pi-profile",
          environment: { PATH: "/client/bin" },
        });
      }),
    });

    expect(observed).toHaveBeenCalledOnce();
    const input = observed.mock.calls[0]?.[0];
    expect(input).toMatchObject({ provider: "pi", instanceId: "pi" });
    expect(input).not.toHaveProperty("binaryPath");
    expect(input).not.toHaveProperty("agentDir");
    expect(input).not.toHaveProperty("environment");
  });

  it("passes resolved Codex instance options into plugin discovery", async () => {
    let captured: Record<string, unknown> | undefined;

    await runDiscovery({
      adapter: {
        listPlugins: (input) =>
          Effect.sync(() => {
            captured = input as unknown as Record<string, unknown>;
            return {
              marketplaces: [],
              marketplaceLoadErrors: [],
              remoteSyncError: null,
              featuredPluginIds: [],
              source: "stub",
              cached: false,
            } satisfies ProviderListPluginsResult;
          }),
      },
      settings: {
        providerInstances: {
          codex_work: {
            driver: "codex",
            config: {
              homePath: "/work-codex",
              shadowHomePath: "/work-auth",
              accountId: "work",
            },
          },
        },
      },
      effect: Effect.gen(function* () {
        const discovery = yield* ProviderDiscoveryService;
        return yield* discovery.listPlugins({
          provider: "codex",
          instanceId: "codex_work",
        });
      }),
    });

    expect(captured).toMatchObject({
      provider: "codex",
      instanceId: "codex_work",
      homePath: "/work-codex",
      shadowHomePath: "/work-auth",
      accountId: "work",
    });
  });

  it("rejects explicit unknown provider instance ids", async () => {
    await expect(
      runDiscovery({
        adapter: {
          listModels: () =>
            Effect.succeed({
              models: [],
              source: "stub",
              cached: false,
            } satisfies ProviderListModelsResult),
        },
        effect: Effect.gen(function* () {
          const discovery = yield* ProviderDiscoveryService;
          return yield* discovery.listModels({
            provider: "codex",
            instanceId: "codex_removed",
          });
        }),
      }),
    ).rejects.toThrow("Unknown provider instance 'codex_removed'");
  });

  it("returns an empty disabled result without invoking the instance adapter", async () => {
    let adapterCalls = 0;
    await expect(
      runDiscovery({
        adapter: {
          listModels: () => {
            adapterCalls += 1;
            return Effect.succeed({
              models: [],
              source: "stub",
              cached: false,
            } satisfies ProviderListModelsResult);
          },
        },
        settings: {
          providerInstances: {
            codex_disabled: {
              driver: "codex",
              enabled: false,
              config: {
                homePath: "/disabled-codex",
              },
            },
          },
        },
        effect: Effect.gen(function* () {
          const discovery = yield* ProviderDiscoveryService;
          return yield* discovery.listModels({
            provider: "codex",
            instanceId: "codex_disabled",
          });
        }),
      }),
    ).resolves.toEqual({ models: [], source: "disabled", cached: false });
    expect(adapterCalls).toBe(0);
  });
});

describe("ProviderDiscoveryService.getComposerCapabilities", () => {
  it("reports skill discovery as supported even when the adapter declines it", async () => {
    const baseLayer = Layer.mergeAll(
      makeConfigLayer(),
      ServerSettingsService.layerTest(),
      makeRegistryLayer({}),
    ).pipe(Layer.provideMerge(NodeServices.layer));
    const testLayer = ProviderDiscoveryServiceLive.pipe(Layer.provideMerge(baseLayer));

    const program = Effect.gen(function* () {
      const discovery = yield* ProviderDiscoveryService;
      return yield* discovery.getComposerCapabilities({ provider: "grok" });
    }).pipe(Effect.provide(testLayer));
    const capabilities = await Effect.runPromise(
      program as unknown as Effect.Effect<ProviderComposerCapabilities, never, never>,
    );

    expect(capabilities.supportsSkillDiscovery).toBe(true);
    expect(capabilities.supportsSkillMentions).toBe(true);
  });
});

describe("ProviderDiscoveryService.listModels", () => {
  it("keeps Devin catalogs separate after a profile environment changes", async () => {
    const fixtureValues = ["fixture-1pklqcv", "fixture-1hx5apc"];
    let calls = 0;
    const results = await runDiscovery({
      adapter: {
        listModels: (input) =>
          Effect.sync(() => {
            calls += 1;
            const slug =
              input.environment?.DEVIN_TEST_SCOPE === fixtureValues[0] ? "first" : "second";
            return { models: [{ slug, name: slug }], source: "devin-cli", cached: false };
          }),
      },
      effect: Effect.gen(function* () {
        const discovery = yield* ProviderDiscoveryService;
        return yield* Effect.forEach(fixtureValues, (value) =>
          discovery.listModels({
            provider: "devin",
            cwd,
            environment: { DEVIN_TEST_SCOPE: value },
          }),
        );
      }),
    });

    expect(results.map((result) => result.models[0]?.slug)).toEqual(["first", "second"]);
    expect(calls).toBe(2);
  });

  it("keeps OMP discovery on the adapter-owned cache cadence", async () => {
    let calls = 0;
    const results = await runDiscovery({
      adapter: {
        listModels: () =>
          Effect.sync(() => ({
            models: [{ slug: `upstream/model-${++calls}`, name: "Model" }],
            source: "omp-cli",
            cached: false,
          })),
      },
      effect: Effect.gen(function* () {
        const discovery = yield* ProviderDiscoveryService;
        const first = yield* discovery.listModels({ provider: "omp", cwd });
        const second = yield* discovery.listModels({ provider: "omp", cwd: homeDir });
        return { first, second };
      }),
    });

    expect(results.first.models[0]?.slug).toBe("upstream/model-1");
    expect(results.second.models[0]?.slug).toBe("upstream/model-2");
    expect(calls).toBe(2);
    expect(existsSync(path.join(baseDir, "userdata", "provider-models", "catalogs.json"))).toBe(
      false,
    );
  });

  it("shares one Antigravity catalog across projects", async () => {
    const discoveryCwds: Array<string | undefined> = [];
    const results = await runDiscovery({
      adapter: {
        listModels: (input) =>
          Effect.sync(() => {
            discoveryCwds.push(input.cwd);
            return {
              models: [{ slug: "gemini-3-pro", name: "Gemini 3 Pro" }],
              source: "antigravity.acp",
              cached: false,
            };
          }),
      },
      effect: Effect.gen(function* () {
        const discovery = yield* ProviderDiscoveryService;
        const first = yield* discovery.listModels({ provider: "antigravity", cwd });
        const otherProject = yield* discovery.listModels({ provider: "antigravity", cwd: homeDir });
        return { first, otherProject };
      }),
    });

    expect(results.first.cached).toBe(false);
    expect(results.otherProject).toEqual({ ...results.first, cached: true });
    expect(discoveryCwds).toEqual([undefined]);
  });

  it("honors an explicit refresh through the decoded discovery request", async () => {
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    let calls = 0;
    try {
      const refreshed = await runDiscovery({
        adapter: {
          listModels: () =>
            Effect.sync(() => ({
              models: [{ slug: `model-${++calls}`, name: "Model" }],
              source: "codex-app-server",
            })),
        },
        effect: Effect.gen(function* () {
          const discovery = yield* ProviderDiscoveryService;
          yield* discovery.listModels({ provider: "codex", cwd });
          now += 61_000;
          const cached = yield* discovery.listModels({
            provider: "codex",
            cwd,
            refresh: "if-stale",
          });
          expect(cached.models[0]?.slug).toBe("model-1");
          return yield* discovery.listModels({ provider: "codex", cwd, refresh: "now" });
        }),
      });
      expect(refreshed.models[0]?.slug).toBe("model-2");
      expect(calls).toBe(2);
    } finally {
      clock.mockRestore();
    }
  });

  it.each(["running service", "restart"])(
    "refreshes Claude models after a CLI update across a %s",
    async (mode) => {
      let version = "2.1.283";
      let resolvedModel = "claude-sonnet-5";
      let adapterCalls = 0;
      const makeLayer = () =>
        ProviderDiscoveryServiceLive.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              makeConfigLayer(() => [
                {
                  provider: "claudeAgent",
                  driver: "claudeAgent",
                  instanceId: "claudeAgent",
                  status: "ready",
                  available: true,
                  authStatus: "authenticated",
                  version,
                  checkedAt: "2026-09-30T00:00:00.000Z",
                },
              ]),
              ServerSettingsService.layerTest(),
              makeRegistryLayer({
                listModels: () =>
                  Effect.sync(() => {
                    adapterCalls += 1;
                    return {
                      models: [{ slug: "sonnet", resolvedModel, name: "Sonnet" }],
                      source: "sdk",
                      cached: false,
                    };
                  }),
              }),
            ).pipe(Layer.provideMerge(NodeServices.layer)),
          ),
        );
      const input = { provider: "claudeAgent" as const, cwd };
      const upgrade = () => {
        version = "2.1.284";
        resolvedModel = "claude-sonnet-5-5";
      };
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const discovery = yield* ProviderDiscoveryService;
          const first = yield* discovery.listModels(input);
          expect(first.models[0]?.resolvedModel).toBe("claude-sonnet-5");
          const cached = yield* discovery.listModels(input);
          expect(cached.cached).toBe(true);
          if (mode === "restart") return null;
          upgrade();
          return yield* discovery.listModels(input);
        }).pipe(Effect.provide(makeLayer())),
      );

      let refreshed = result;
      if (mode === "restart") {
        expect(existsSync(path.join(baseDir, "userdata", "provider-models", "catalogs.json"))).toBe(
          true,
        );
        upgrade();
        refreshed = await Effect.runPromise(
          Effect.gen(function* () {
            const discovery = yield* ProviderDiscoveryService;
            return yield* discovery.listModels(input);
          }).pipe(Effect.provide(makeLayer())),
        );
      }
      expect(refreshed?.models[0]?.resolvedModel).toBe("claude-sonnet-5-5");
      expect(refreshed?.cached).toBe(false);
      expect(adapterCalls).toBe(2);
    },
  );

  it("skips OpenCode agent and command discovery until re-enabled", async () => {
    const adapterCalls: string[] = [];
    const adapter: Partial<ProviderAdapterShape<ProviderAdapterError>> = {
      listAgents: () => {
        adapterCalls.push("agents");
        return Effect.succeed({ agents: [], source: "opencode", cached: false });
      },
      listCommands: () => {
        adapterCalls.push("commands");
        return Effect.succeed({ commands: [], source: "opencode", cached: false });
      },
    };
    const baseLayer = Layer.mergeAll(
      makeConfigLayer(),
      ServerSettingsService.layerTest({
        providers: { opencode: { enabled: false } },
      }),
      makeRegistryLayer(adapter),
    ).pipe(Layer.provideMerge(NodeServices.layer));
    const testLayer = ProviderDiscoveryServiceLive.pipe(Layer.provideMerge(baseLayer));

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const discovery = yield* ProviderDiscoveryService;
        const settings = yield* ServerSettingsService;
        const disabledAgents = yield* discovery.listAgents({ provider: "opencode", cwd });
        const disabledCommands = yield* discovery.listCommands({ provider: "opencode", cwd });

        yield* settings.updateSettings({ providers: { opencode: { enabled: true } } });
        const enabledAgents = yield* discovery.listAgents({ provider: "opencode", cwd });
        const enabledCommands = yield* discovery.listCommands({ provider: "opencode", cwd });

        return {
          disabledAgents,
          disabledCommands,
          enabledAgents,
          enabledCommands,
        };
      }).pipe(Effect.provide(testLayer)) as Effect.Effect<
        {
          disabledAgents: ProviderListAgentsResult;
          disabledCommands: ProviderListCommandsResult;
          enabledAgents: ProviderListAgentsResult;
          enabledCommands: ProviderListCommandsResult;
        },
        never,
        never
      >,
    );

    expect(result.disabledAgents).toMatchObject({ agents: [], source: "disabled" });
    expect(result.disabledCommands).toMatchObject({ commands: [], source: "disabled" });
    expect(result.enabledAgents.source).toBe("opencode");
    expect(result.enabledCommands.source).toBe("opencode");
    expect(adapterCalls).toEqual(["agents", "commands"]);
  });

  it("does not invoke the adapter for a disabled provider", async () => {
    let adapterCalls = 0;
    const result = await runListModels({
      adapter: {
        listModels: () => {
          adapterCalls += 1;
          return Effect.succeed({
            models: [{ slug: "cursor-model", name: "Cursor Model" }],
            source: "cursor.cli",
            cached: false,
          });
        },
      },
      enabled: false,
    });

    expect(result).toEqual({
      models: [],
      source: "disabled",
      cached: false,
    });
    expect(adapterCalls).toBe(0);
  });

  it("serves repeat model discovery from the shared cache without re-invoking the adapter", async () => {
    let adapterCalls = 0;
    const baseLayer = Layer.mergeAll(
      makeConfigLayer(),
      ServerSettingsService.layerTest(),
      makeRegistryLayer({
        listModels: (input) => {
          adapterCalls += 1;
          return Effect.succeed({
            models: [
              { slug: input.cwd === cwd ? "project-a" : "project-b", name: "Project Model" },
            ],
            source: "cursor.cli",
            cached: false,
          });
        },
      }),
    ).pipe(Layer.provideMerge(NodeServices.layer));
    const testLayer = ProviderDiscoveryServiceLive.pipe(Layer.provideMerge(baseLayer));

    const results = await Effect.runPromise(
      Effect.gen(function* () {
        const discovery = yield* ProviderDiscoveryService;
        const first = yield* discovery.listModels({ provider: "cursor", cwd });
        const second = yield* discovery.listModels({ provider: "cursor", cwd });
        const otherCwd = yield* discovery.listModels({ provider: "cursor", cwd: homeDir });
        return { first, second, otherCwd };
      }).pipe(Effect.provide(testLayer)) as Effect.Effect<
        Record<"first" | "second" | "otherCwd", ProviderListModelsResult>,
        never,
        never
      >,
    );

    expect(results.first.cached).toBe(false);
    expect(results.second).toEqual({ ...results.first, cached: true });
    expect(results.otherCwd.models).toEqual([{ slug: "project-b", name: "Project Model" }]);
    expect(results.first.models).toEqual([{ slug: "project-a", name: "Project Model" }]);
    expect(results.otherCwd.cached).toBe(false);
    expect(adapterCalls).toBe(2);
  });

  it("rediscovers only the OpenCode account whose explicit config file changed", async () => {
    const workConfig = path.join(root, "work.jsonc");
    const personalConfig = path.join(root, "personal.jsonc");
    await writeFile(workConfig, "{}");
    await writeFile(personalConfig, "{}");
    const listModels = vi.fn(() =>
      Effect.succeed({
        models: [{ slug: "model", name: "Model" }],
        source: "opencode",
        cached: false,
      }),
    );

    await runDiscovery({
      adapter: { listModels },
      settings: {
        providerInstances: {
          opencode_work: {
            driver: "opencode",
            environment: [{ name: "OPENCODE_CONFIG", value: workConfig, sensitive: false }],
          },
          opencode_personal: {
            driver: "opencode",
            environment: [{ name: "OPENCODE_CONFIG", value: personalConfig, sensitive: false }],
          },
        },
      },
      effect: Effect.gen(function* () {
        const discovery = yield* ProviderDiscoveryService;
        const work = { provider: "opencode", instanceId: "opencode_work", cwd } as const;
        const personal = { ...work, instanceId: "opencode_personal" } as const;
        yield* discovery.listModels(work);
        yield* discovery.listModels(personal);
        expect((yield* discovery.listModels(work)).cached).toBe(true);
        yield* Effect.promise(() => writeFile(workConfig, '{"model":"fixture/new"}'));
        expect((yield* discovery.listModels(work)).cached).toBe(false);
        expect((yield* discovery.listModels(personal)).cached).toBe(true);
      }),
    });
    expect(listModels).toHaveBeenCalledTimes(3);
  });

  it("omits malformed model descriptors while preserving valid entries", async () => {
    const result = await runListModels({
      adapter: {
        listModels: () =>
          Effect.succeed({
            models: [
              { slug: "valid-model", name: "Valid Model" },
              { slug: "invalid-model", name: " " },
            ],
            source: "cursor.cli",
            cached: false,
          } as ProviderListModelsResult),
      },
      enabled: true,
    });

    expect(result).toEqual({
      models: [{ slug: "valid-model", name: "Valid Model" }],
      source: "cursor.cli",
      cached: false,
    });
  });

  it("serves a persisted catalog on a fresh service without re-invoking the adapter", async () => {
    const catalogPath = path.join(baseDir, "userdata", "provider-models", "catalogs.json");
    let adapterCalls = 0;
    const makeAdapter = () => ({
      listModels: () => {
        adapterCalls += 1;
        return Effect.succeed({
          models: [{ slug: "cursor-model", name: "Cursor Model" }],
          source: "cursor.cli",
          cached: false,
        });
      },
    });
    const makeLayer = () =>
      ProviderDiscoveryServiceLive.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            makeConfigLayer(),
            ServerSettingsService.layerTest(),
            makeRegistryLayer(makeAdapter()),
          ).pipe(Layer.provideMerge(NodeServices.layer)),
        ),
      );

    const first = await Effect.runPromise(
      Effect.gen(function* () {
        const discovery = yield* ProviderDiscoveryService;
        return yield* discovery.listModels({ provider: "cursor", cwd });
      }).pipe(Effect.provide(makeLayer())) as Effect.Effect<ProviderListModelsResult, never, never>,
    );
    expect(first.cached).toBe(false);
    expect(adapterCalls).toBe(1);

    const deadline = Date.now() + 5_000;
    while (!existsSync(catalogPath) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(existsSync(catalogPath)).toBe(true);

    const second = await Effect.runPromise(
      Effect.gen(function* () {
        const discovery = yield* ProviderDiscoveryService;
        return yield* discovery.listModels({ provider: "cursor", cwd });
      }).pipe(Effect.provide(makeLayer())) as Effect.Effect<ProviderListModelsResult, never, never>,
    );

    expect(second).toEqual({ ...first, cached: true });
    expect(adapterCalls).toBe(1);
  });

  it("ignores a malformed persisted catalog and re-discovers", async () => {
    const catalogPath = path.join(baseDir, "userdata", "provider-models", "catalogs.json");
    await mkdir(path.dirname(catalogPath), { recursive: true, mode: 0o700 });
    await writeFile(catalogPath, "{not-json", "utf8");

    let adapterCalls = 0;
    const result = await runListModels({
      adapter: {
        listModels: () => {
          adapterCalls += 1;
          return Effect.succeed({
            models: [{ slug: "cursor-model", name: "Cursor Model" }],
            source: "cursor.cli",
            cached: false,
          });
        },
      },
      enabled: true,
    });

    expect(result.models).toHaveLength(1);
    expect(adapterCalls).toBe(1);
  });
});
