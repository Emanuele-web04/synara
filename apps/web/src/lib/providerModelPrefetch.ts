import type {
  ProviderInstanceId,
  ProviderKind,
  ServerProviderStatus,
  ServerSettings,
} from "@synara/contracts";
import type { Query, QueryClient } from "@tanstack/react-query";

import {
  getProviderInstanceOptions,
  getProviderStartOptions,
  newChatDefaultInstanceIdFor,
  resolveSelectableProviderInstanceId,
  type AppSettings,
  type NewChatDefault,
} from "../appSettings";
import { isProviderKind } from "../providerOrdering";
import type { DraftThreadEnvMode } from "../composerDraftDomain";
import {
  findUsableProviderStatus,
  providerStatusInstanceKey,
  resolveAvailableProviderPreference,
} from "./providerAvailability";
import { resolveProviderDiscoveryCwd } from "./providerDiscovery";
import {
  hasForegroundProviderModelDiscovery,
  prioritizeProviderModelDiscovery,
  providerAgentsQueryOptions,
  providerComposerCapabilitiesQueryOptions,
  providerDiscoveryQueryKeys,
  providerModelsQueryOptions,
} from "./providerDiscoveryReactQuery";

export type ProviderModelPrefetchSettings = Pick<
  AppSettings,
  | "claudeBinaryPath"
  | "cursorBinaryPath"
  | "cursorApiEndpoint"
  | "devinBinaryPath"
  | "antigravityBinaryPath"
  | "grokBinaryPath"
  | "droidBinaryPath"
  | "mistralVibeBinaryPath"
  | "openCodeBinaryPath"
  | "piBinaryPath"
  | "piAgentDir"
  | "ompBinaryPath"
  | "ompAgentDir"
> &
  Partial<
    Pick<
      AppSettings,
      | "claudeHomePath"
      | "codexAccounts"
      | "codexBinaryPath"
      | "codexHomePath"
      | "selectedCodexAccountId"
      | "openCodeExperimentalWebSockets"
      | "openCodeServerUrl"
      | "providerInstances"
      | "disabledProviders"
    >
  >;

/** Droid and Mistral Vibe discovery spin disposable ACP sessions, so they stay out of automatic warming. */
export const NEW_THREAD_MODEL_PREFETCH_PROVIDERS: ReadonlyArray<
  Exclude<ProviderKind, "droid" | "mistralVibe">
> = ["codex", "claudeAgent", "cursor", "antigravity", "grok", "opencode", "pi", "devin", "omp"];

export const NEW_THREAD_MODEL_PREFETCH_STALE_TIME_MS = 30 * 60_000;

export const NEW_THREAD_MODEL_PREFETCH_GC_TIME_MS = 24 * 60 * 60_000;

const EMPTY_PROVIDER_STATUSES: readonly ServerProviderStatus[] = [];

const passiveModelPrefetches = new WeakMap<Query, Promise<void>>();

function providerStartOptionsForInstance(
  settings: ProviderModelPrefetchSettings,
  instanceId: ProviderInstanceId,
) {
  return getProviderStartOptions(
    {
      ...settings,
      claudeHomePath: settings.claudeHomePath ?? "",
      codexAccounts: settings.codexAccounts ?? [],
      codexBinaryPath: settings.codexBinaryPath ?? "",
      codexHomePath: settings.codexHomePath ?? "",
      selectedCodexAccountId: settings.selectedCodexAccountId ?? "default",
      openCodeExperimentalWebSockets: settings.openCodeExperimentalWebSockets ?? false,
      openCodeServerUrl: settings.openCodeServerUrl ?? "",
      providerInstances: settings.providerInstances ?? {},
    },
    instanceId,
  );
}

function readProviderOptionString(options: unknown, key: string): string | null {
  if (!options || typeof options !== "object") return null;
  const value = (options as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() ? value : null;
}

export function resolveNewThreadModelPrefetchProvider(input: {
  providerOverride?: ProviderKind | null | undefined;
  draftActiveProvider?: ProviderInstanceId | null | undefined;
  stickyActiveProvider?: ProviderInstanceId | null | undefined;
  projectDefaultProvider?: ProviderKind | null | undefined;
  defaultProvider: ProviderKind;
  resolveProviderForInstanceId?: (
    instanceId: ProviderInstanceId,
  ) => ProviderKind | null | undefined;
}): ProviderKind {
  const resolveInstance = (instanceId: ProviderInstanceId | null | undefined) =>
    instanceId
      ? (input.resolveProviderForInstanceId?.(instanceId) ??
        (isProviderKind(instanceId) ? instanceId : null))
      : null;
  return (
    input.providerOverride ??
    resolveInstance(input.draftActiveProvider) ??
    resolveInstance(input.stickyActiveProvider) ??
    input.projectDefaultProvider ??
    input.defaultProvider
  );
}

export function resolveNewThreadModelPrefetchCwd(input: {
  worktreePath?: string | null | undefined;
  hasExplicitWorktreePath?: boolean;
  fresh?: boolean;
  envMode?: DraftThreadEnvMode | null;
  draftWorktreePath?: string | null | undefined;
  projectCwd?: string | null | undefined;
  serverCwd?: string | null | undefined;
}): string | null {
  let worktreePath: string | null;
  if (input.hasExplicitWorktreePath === true) {
    worktreePath = input.worktreePath ?? null;
  } else if (input.fresh === true) {
    worktreePath = null;
  } else if (input.envMode === "local") {
    worktreePath = null;
  } else {
    worktreePath = input.draftWorktreePath ?? null;
  }
  return resolveProviderDiscoveryCwd({
    activeThreadWorktreePath: worktreePath,
    activeProjectCwd: input.projectCwd ?? null,
    serverCwd: input.serverCwd ?? null,
  });
}

export function providerModelsPrefetchQueryOptions(input: {
  provider: ProviderKind;
  instanceId?: ProviderInstanceId;
  settings: ProviderModelPrefetchSettings;
  cwd?: string | null;
  priority?: "background" | "prefetch" | undefined;
}) {
  const { priority, provider, settings } = input;
  const cwd = input.cwd ?? null;
  const instanceId = input.instanceId ?? provider;
  const providerOptions = providerStartOptionsForInstance(settings, instanceId)?.[provider];
  const optionString = (key: string) => readProviderOptionString(providerOptions, key);

  switch (provider) {
    case "claudeAgent":
      return providerModelsQueryOptions({
        provider: "claudeAgent",
        instanceId,
        binaryPath: optionString("binaryPath"),
        homePath: optionString("homePath"),
        priority,
      });
    case "codex":
      return providerModelsQueryOptions({
        provider: "codex",
        instanceId,
        binaryPath: optionString("binaryPath"),
        homePath: optionString("homePath"),
        shadowHomePath: optionString("shadowHomePath"),
        accountId: optionString("accountId"),
        priority,
      });
    case "cursor":
      return providerModelsQueryOptions({
        provider: "cursor",
        instanceId,
        binaryPath: optionString("binaryPath"),
        apiEndpoint: optionString("apiEndpoint"),
        priority,
      });
    case "devin":
      return providerModelsQueryOptions({
        provider: "devin",
        instanceId,
        binaryPath: optionString("binaryPath"),
        cwd,
        priority,
      });
    case "antigravity":
      return providerModelsQueryOptions({
        provider: "antigravity",
        instanceId,
        binaryPath: optionString("binaryPath"),
        cwd,
        priority,
      });
    case "grok":
      return providerModelsQueryOptions({
        provider: "grok",
        instanceId,
        binaryPath: optionString("binaryPath"),
        priority,
      });
    case "droid":
      return providerModelsQueryOptions({
        provider: "droid",
        instanceId,
        binaryPath: optionString("binaryPath"),
        cwd,
        priority,
      });
    case "mistralVibe":
      return providerModelsQueryOptions({
        provider: "mistralVibe",
        instanceId,
        binaryPath: optionString("binaryPath"),
        cwd,
        priority,
      });
    case "opencode":
      return providerModelsQueryOptions({
        provider: "opencode",
        instanceId,
        binaryPath: optionString("binaryPath"),
        cwd,
        priority,
      });
    case "pi":
      return providerModelsQueryOptions({
        provider: "pi",
        instanceId,
        binaryPath: optionString("binaryPath"),
        agentDir: optionString("agentDir"),
        cwd,
        priority,
      });
    case "omp":
      // OMP's catalog is global, so the prefetch lands on the cwd-agnostic key the startup warmer writes.
      return providerModelsQueryOptions({
        provider: "omp",
        instanceId,
        binaryPath: optionString("binaryPath"),
        agentDir: optionString("agentDir"),
        priority,
      });
  }
}

function providerAgentsPrefetchQueryOptions(input: {
  provider: ProviderKind;
  instanceId?: ProviderInstanceId;
  settings: ProviderModelPrefetchSettings;
  cwd?: string | null;
}) {
  const { provider, settings } = input;
  const cwd = input.cwd ?? null;
  const instanceId = input.instanceId ?? provider;
  const providerOptions = providerStartOptionsForInstance(settings, instanceId)?.[provider];

  switch (provider) {
    case "claudeAgent":
      return providerAgentsQueryOptions({ provider: "claudeAgent", instanceId });
    case "codex":
      return providerAgentsQueryOptions({ provider: "codex", instanceId });
    case "opencode":
      return providerAgentsQueryOptions({
        provider: "opencode",
        instanceId,
        binaryPath: readProviderOptionString(providerOptions, "binaryPath"),
        cwd,
      });
    default:
      return null;
  }
}

export function prefetchProviderModelsForNewThread(
  queryClient: QueryClient,
  input: {
    settings: ProviderModelPrefetchSettings;
    cwd?: string | null;
    providers?: ReadonlyArray<ProviderKind>;
    foregroundProvider?: ProviderKind;
    foregroundInstanceId?: ProviderInstanceId;
    passive?: boolean;
  },
): void {
  const cwd = input.cwd ?? null;
  const providers = (input.providers ?? NEW_THREAD_MODEL_PREFETCH_PROVIDERS).filter(
    (provider) => provider !== "droid" && provider !== "mistralVibe",
  );

  for (const provider of providers) {
    const instanceId =
      provider === (input.foregroundProvider ?? providers[0])
        ? (input.foregroundInstanceId ?? provider)
        : provider;
    const modelsOptions = providerModelsPrefetchQueryOptions({
      provider,
      instanceId,
      settings: input.settings,
      cwd,
      priority: provider === (input.foregroundProvider ?? providers[0]) ? "prefetch" : "background",
    });
    const query = queryClient
      .getQueryCache()
      .find({ queryKey: modelsOptions.queryKey, exact: true });
    const wasPending = query !== undefined && query.state.fetchStatus !== "idle";
    const prefetch = queryClient.prefetchQuery({
      ...modelsOptions,
      ...(provider === "codex" || provider === "claudeAgent" ? { retry: 0 } : {}),
      staleTime:
        provider === "devin"
          ? (query) => (query.state.data?.error ? 0 : NEW_THREAD_MODEL_PREFETCH_STALE_TIME_MS)
          : NEW_THREAD_MODEL_PREFETCH_STALE_TIME_MS,
      gcTime: NEW_THREAD_MODEL_PREFETCH_GC_TIME_MS,
    });

    if (input.passive && !wasPending) {
      const started = queryClient.getQueryCache().find({
        queryKey: modelsOptions.queryKey,
        exact: true,
      });
      if (started && started.state.fetchStatus !== "idle") {
        passiveModelPrefetches.set(started, prefetch);
        void prefetch.then(() => {
          if (passiveModelPrefetches.get(started) === prefetch) {
            passiveModelPrefetches.delete(started);
          }
        });
      }
    }

    const agentsOptions = providerAgentsPrefetchQueryOptions({
      provider,
      instanceId,
      settings: input.settings,
      cwd,
    });
    if (agentsOptions) {
      void queryClient.prefetchQuery({
        ...agentsOptions,
        retry: 0,
        staleTime: NEW_THREAD_MODEL_PREFETCH_STALE_TIME_MS,
        gcTime: NEW_THREAD_MODEL_PREFETCH_GC_TIME_MS,
      });
    }

    // retry: 0 keeps a failing capabilities probe from multiplying per hover; ChatView's own mount query still retries.
    void queryClient.prefetchQuery({
      ...providerComposerCapabilitiesQueryOptions(provider, instanceId),
      retry: 0,
      gcTime: NEW_THREAD_MODEL_PREFETCH_GC_TIME_MS,
    });
  }
}

export function prefetchDroidModelsForNewThread(
  queryClient: QueryClient,
  input: {
    settings: ProviderModelPrefetchSettings;
    cwd?: string | null;
    instanceId?: ProviderInstanceId;
  },
): void {
  const cwd = input.cwd ?? null;
  void queryClient.prefetchQuery({
    ...providerModelsPrefetchQueryOptions({
      provider: "droid",
      instanceId: input.instanceId ?? "droid",
      settings: input.settings,
      cwd,
      priority: "prefetch",
    }),
    staleTime: NEW_THREAD_MODEL_PREFETCH_STALE_TIME_MS,
    gcTime: NEW_THREAD_MODEL_PREFETCH_GC_TIME_MS,
  });
  void queryClient.prefetchQuery({
    ...providerComposerCapabilitiesQueryOptions("droid", input.instanceId ?? "droid"),
    retry: 0,
    gcTime: NEW_THREAD_MODEL_PREFETCH_GC_TIME_MS,
  });
}

/** Warming every installed provider started their CLIs and one opencode serve per folder for a thread that uses one (#652). */
export function prefetchModelsForNewThread(
  queryClient: QueryClient,
  input: {
    settings: ProviderModelPrefetchSettings;
    newChatDefault: NewChatDefault;
    serverSettings?: ServerSettings | null;
    hiddenProviders?: ReadonlyArray<ProviderKind>;
    providerStatuses?: readonly ServerProviderStatus[] | null;
    statusesReconciled?: boolean;
    providerOrder?: readonly ProviderKind[];
    providerOverride?: ProviderKind | null;
    draftActiveProvider?: ProviderInstanceId | null;
    stickyActiveProvider?: ProviderInstanceId | null;
    projectDefaultProvider?: ProviderKind | null;
    projectCwd?: string | null;
    draftWorktreePath?: string | null;
    serverCwd?: string | null;
    worktreePath?: string | null;
    hasExplicitWorktreePath?: boolean;
    fresh?: boolean;
    envMode?: DraftThreadEnvMode | null;
    includeDroid?: boolean;
    passive?: boolean;
  },
): void {
  const instanceSettings = {
    codexAccounts: input.settings.codexAccounts ?? [],
    codexHomePath: input.settings.codexHomePath ?? "",
    selectedCodexAccountId: input.settings.selectedCodexAccountId ?? "default",
    providerInstances: input.settings.providerInstances ?? {},
    ...(input.settings.disabledProviders
      ? { disabledProviders: input.settings.disabledProviders }
      : {}),
  };
  const configuredProviderInstances = getProviderInstanceOptions(instanceSettings);
  const resolveProviderForInstanceId = (instanceId: ProviderInstanceId): ProviderKind | null =>
    configuredProviderInstances.find((instance) => instance.instanceId === instanceId)?.provider ??
    null;
  const resolvedProvider = resolveNewThreadModelPrefetchProvider({
    providerOverride: input.providerOverride,
    draftActiveProvider: input.draftActiveProvider,
    stickyActiveProvider: input.stickyActiveProvider,
    projectDefaultProvider: input.projectDefaultProvider,
    defaultProvider: input.newChatDefault.defaultProvider,
    resolveProviderForInstanceId,
  });
  const preferredInstanceId = input.providerOverride
    ? undefined
    : ([input.draftActiveProvider, input.stickyActiveProvider].find(
        (instanceId) => instanceId && resolveProviderForInstanceId(instanceId) === resolvedProvider,
      ) ??
      newChatDefaultInstanceIdFor(
        input.newChatDefault,
        resolvedProvider,
        input.projectDefaultProvider,
      ) ??
      undefined);
  // ChatView resolves the provider with the same availability preference once statuses reconcile, so the warmed one is what shows.
  const selectedProvider =
    input.providerOverride ??
    (input.statusesReconciled === true
      ? resolveAvailableProviderPreference({
          preferredProvider: resolvedProvider,
          statuses: input.providerStatuses ?? EMPTY_PROVIDER_STATUSES,
          providerOrder: input.providerOrder ?? [],
          hiddenProviders: input.hiddenProviders ?? [],
        })
      : resolvedProvider);
  const requestedInstanceId =
    selectedProvider === resolvedProvider ? preferredInstanceId : undefined;
  const configuredInstanceId = resolveSelectableProviderInstanceId(
    instanceSettings,
    selectedProvider,
    requestedInstanceId,
  );
  const fallback =
    input.statusesReconciled && requestedInstanceId !== configuredInstanceId
      ? findUsableProviderStatus(
          input.providerStatuses ?? EMPTY_PROVIDER_STATUSES,
          selectedProvider,
          configuredInstanceId,
          configuredProviderInstances,
        )
      : null;
  const selectedProviderInstanceId = fallback
    ? providerStatusInstanceKey(fallback)
    : configuredInstanceId;
  const cwd = resolveNewThreadModelPrefetchCwd({
    worktreePath: input.worktreePath ?? null,
    hasExplicitWorktreePath: input.hasExplicitWorktreePath === true,
    fresh: input.fresh === true,
    envMode: input.envMode ?? null,
    draftWorktreePath: input.draftWorktreePath,
    projectCwd: input.projectCwd,
    serverCwd: input.serverCwd,
  });
  // useProviderModelCatalog always discovers the selected provider, hidden or unavailable, so the warm must too or mount shows loading again.
  const selectedProviderWarmable =
    input.serverSettings?.providers[selectedProvider]?.enabled !== false;
  const providers = NEW_THREAD_MODEL_PREFETCH_PROVIDERS.filter(
    (provider) => provider === selectedProvider && selectedProviderWarmable,
  );
  const shouldWarmSelectedDroid =
    input.includeDroid === true && selectedProvider === "droid" && selectedProviderWarmable;
  // Vibe discovery spins ACP; protect an existing selected-provider query without starting a new one.
  const shouldProtectSelectedMistralVibe =
    selectedProvider === "mistralVibe" && selectedProviderWarmable;
  const desiredModelQueryKeys = [
    ...providers,
    ...(shouldWarmSelectedDroid ? (["droid"] as const) : []),
    ...(shouldProtectSelectedMistralVibe ? (["mistralVibe"] as const) : []),
  ].map(
    (provider) =>
      providerModelsPrefetchQueryOptions({
        provider,
        instanceId: selectedProviderInstanceId,
        settings: input.settings,
        cwd,
      }).queryKey,
  );
  const selectedModelQueryKey = desiredModelQueryKeys.find(
    (queryKey) => queryKey[2] === selectedProvider,
  );
  if (selectedModelQueryKey) {
    prioritizeProviderModelDiscovery(selectedModelQueryKey, "prefetch");
  }

  const passive = input.passive === true;
  const isDesired = (queryKey: readonly unknown[]) =>
    desiredModelQueryKeys.some(
      (desired) =>
        queryKey.length === desired.length &&
        queryKey.every((value, index) => Object.is(value, desired[index])),
    );
  if (!passive) {
    for (const queryKey of desiredModelQueryKeys) {
      const query = queryClient.getQueryCache().find({ queryKey, exact: true });
      if (query) passiveModelPrefetches.delete(query);
    }
  }
  void queryClient.cancelQueries({
    queryKey: providerDiscoveryQueryKeys.modelsAll,
    type: "inactive",
    predicate: (query) =>
      (!passive || passiveModelPrefetches.has(query)) &&
      !hasForegroundProviderModelDiscovery(query.queryKey) &&
      !isDesired(query.queryKey),
  });

  if (shouldWarmSelectedDroid) {
    prefetchDroidModelsForNewThread(queryClient, {
      settings: input.settings,
      cwd,
      instanceId: selectedProviderInstanceId,
    });
  }
  prefetchProviderModelsForNewThread(queryClient, {
    settings: input.settings,
    cwd,
    providers,
    foregroundProvider: selectedProvider,
    foregroundInstanceId: selectedProviderInstanceId,
    passive,
  });
}
