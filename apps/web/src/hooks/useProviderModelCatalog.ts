import type {
  ProviderAgentDescriptor,
  ProviderInstanceId,
  ProviderKind,
  ProviderListModelsResult,
  ProviderModelDescriptor,
} from "@synara/contracts";
import {
  hashKey,
  type QueryClient,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useEffectEvent, useMemo } from "react";

import {
  getAppModelOptions,
  getCustomModelsForProviderInstance,
  getCustomModelsByProvider,
  getProviderInstanceOptions,
  getProviderStartOptions,
  useAppSettings,
} from "../appSettings";
import { resolveRuntimeModelDescriptor } from "../components/chat/runtimeModelCapabilities";
import { isBetaFeatureOn } from "../betaFeatures";
import { collapseCursorModelVariants } from "../cursorModelVariants";
import {
  isInitialModelDiscoveryPending,
  prioritizeProviderModelDiscovery,
  providerAgentsQueryOptions,
  providerDiscoveryQueryKeys,
  providerModelsQueryOptions,
} from "../lib/providerDiscoveryReactQuery";
import {
  getOmpModelSelectionIssue,
  mergeDynamicModelOptions,
  type ProviderModelOption,
} from "../providerModelOptions";
import type { ProviderModelOptionsByProviderInstance } from "../components/chat/ProviderModelPicker";
import { settleAfter } from "~/lib/settle";

export interface ProviderModelCatalog {
  refreshModels: (
    provider: ProviderKind,
    instanceId: ProviderInstanceId,
    refresh: "if-stale" | "now",
  ) => Promise<void>;
  customModelsByProvider: ReturnType<typeof getCustomModelsByProvider>;
  modelOptionsByProvider: Record<
    ProviderKind,
    ReadonlyArray<ProviderModelOption & { isCustom?: boolean }>
  >;
  modelOptionsByProviderInstance: ProviderModelOptionsByProviderInstance;
  loadingModelProviders: Partial<Record<ProviderKind, boolean>>;
  runtimeModelsByProvider: Record<ProviderKind, ReadonlyArray<ProviderModelDescriptor>>;
  runtimeModelsByProviderInstance: Partial<
    Record<ProviderInstanceId, ReadonlyArray<ProviderModelDescriptor>>
  >;
  selectedRuntimeModel: ProviderModelDescriptor | undefined;
  selectedRuntimeAgents: ReadonlyArray<ProviderAgentDescriptor>;
  selectedProviderModelsLoading: boolean;
  selectedProviderRuntimeModelDiscoveryPending: boolean;
  discoveryErrorsByProvider: Partial<Record<ProviderKind, string | undefined>>;
}

const EMPTY_PROVIDER_AGENTS: ReadonlyArray<ProviderAgentDescriptor> = [];

function selectQueryData<Data>(
  results: ReadonlyArray<{ data: Data | undefined }>,
): Array<Data | undefined> {
  return results.map((result) => result.data);
}

const CWD_SCOPED_MODEL_DISCOVERY_PROVIDERS: ReadonlySet<ProviderKind> = new Set([
  "droid",
  "mistralVibe",
  "opencode",
  "pi",
  "devin",
]);

function readProviderOptionString(options: unknown, key: string): string | null {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    return null;
  }
  const value = (options as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

export function modelQueryOptionsForProviderInstance(input: {
  readonly settings: Parameters<typeof getProviderStartOptions>[0];
  readonly provider: ProviderKind;
  readonly instanceId: ProviderInstanceId;
  readonly cwd: string | null;
  readonly enabled: boolean;
  readonly refresh?: "if-stale" | "now";
}) {
  const providerOptions = getProviderStartOptions(input.settings, input.instanceId)?.[
    input.provider
  ];
  return providerModelsQueryOptions({
    provider: input.provider,
    instanceId: input.instanceId,
    binaryPath: readProviderOptionString(providerOptions, "binaryPath"),
    homePath: readProviderOptionString(providerOptions, "homePath"),
    shadowHomePath: readProviderOptionString(providerOptions, "shadowHomePath"),
    accountId: readProviderOptionString(providerOptions, "accountId"),
    apiEndpoint: readProviderOptionString(providerOptions, "apiEndpoint"),
    agentDir: readProviderOptionString(providerOptions, "agentDir"),
    cwd: CWD_SCOPED_MODEL_DISCOVERY_PROVIDERS.has(input.provider) ? input.cwd : null,
    enabled: input.enabled,
    ...(input.refresh ? { refresh: input.refresh, priority: "foreground" } : {}),
  });
}

export async function refreshProviderInstanceModels(input: {
  readonly queryClient: QueryClient;
  readonly settings: Parameters<typeof getProviderStartOptions>[0];
  readonly provider: ProviderKind;
  readonly instanceId: ProviderInstanceId;
  readonly cwd: string | null;
  readonly refresh: "if-stale" | "now";
}): Promise<void> {
  const { queryClient } = input;
  const options = modelQueryOptionsForProviderInstance({ ...input, enabled: true });
  const releasePriority = prioritizeProviderModelDiscovery(options.queryKey);
  await settleAfter(
    async () => {
      const wasFetching = queryClient.getQueryState(options.queryKey)?.fetchStatus === "fetching";
      if (wasFetching) {
        await queryClient.fetchQuery({ ...options, retry: false }).catch(() => undefined);
      }
      const result = await queryClient.fetchQuery({
        ...options,
        // A recent client snapshot may be stale on the server; explicit reads must reach its freshness/single-flight gate.
        staleTime: 0,
        retry: false,
      });
      if (result.error) throw new Error(result.error);
    },
    () => {
      releasePriority?.();
    },
  );
}

function modelDiscoveryError(
  resultError: string | undefined,
  queryError: unknown,
): string | undefined {
  if (resultError) {
    return resultError;
  }
  if (queryError instanceof Error) {
    return queryError.message;
  }
  return typeof queryError === "string" ? queryError : undefined;
}

export function useProviderModelCatalog(input: {
  selectedProvider: ProviderKind;
  selectedProviderInstanceId?: ProviderInstanceId | null;
  discoveryEnabled: boolean;
  cwd?: string | null;
  modelHintByProvider?: Partial<Record<ProviderKind, string | null>>;
  prefetchProviders?: ReadonlyArray<ProviderKind> | undefined;
  agentDiscoveryPolicy?: "selected" | "eager-core";
}): ProviderModelCatalog {
  const { selectedProvider, selectedProviderInstanceId, discoveryEnabled, modelHintByProvider } =
    input;
  const agentDiscoveryPolicy = input.agentDiscoveryPolicy ?? "selected";
  const discoveryCwd = input.cwd ?? null;
  const { settings, serverSettings } = useAppSettings();
  const queryClient = useQueryClient();
  const refreshModels = useCallback<ProviderModelCatalog["refreshModels"]>(
    (provider, instanceId, refresh) =>
      refreshProviderInstanceModels({
        queryClient,
        settings,
        provider,
        instanceId,
        cwd: discoveryCwd,
        refresh,
      }),
    [queryClient, settings, discoveryCwd],
  );
  const customModelsByProvider = useMemo(() => getCustomModelsByProvider(settings), [settings]);
  const providerInstances = useMemo(
    () =>
      getProviderInstanceOptions(settings).filter((instance) => isBetaFeatureOn(instance.provider)),
    [settings],
  );
  const effectiveSelectedInstanceId = (selectedProviderInstanceId?.trim() ||
    selectedProvider) as ProviderInstanceId;
  const instanceModelData = useQueries({
    queries: providerInstances.map((instance) =>
      modelQueryOptionsForProviderInstance({
        settings,
        provider: instance.provider,
        instanceId: instance.instanceId,
        cwd: discoveryCwd,
        // Keep the closed picker scoped to the active account; enabling every instance would fan discovery out across all accounts.
        enabled: discoveryEnabled || effectiveSelectedInstanceId === instance.instanceId,
      }),
    ),
    // useQueries returns a new array every render, rebuilding model options per keystroke; combine keeps identity while data is unchanged.
    combine: selectQueryData,
  });
  const dynamicModelsByProviderInstance = useMemo(() => {
    const byInstance: Partial<Record<ProviderInstanceId, ProviderListModelsResult>> = {};
    providerInstances.forEach((instance, index) => {
      const data = instanceModelData[index];
      if (data) {
        byInstance[instance.instanceId] =
          instance.provider === "cursor"
            ? { ...data, models: collapseCursorModelVariants(data.models) }
            : data;
      }
    });
    return byInstance;
  }, [instanceModelData, providerInstances]);
  const hiddenProviderSet = useMemo(
    () => new Set<ProviderKind>(settings.hiddenProviders),
    [settings.hiddenProviders],
  );
  const selectedInstanceQueryOption = (
    provider: ProviderKind,
  ): { readonly instanceId: ProviderInstanceId } => {
    const instanceId =
      selectedProvider === provider ? selectedProviderInstanceId?.trim() : undefined;
    return { instanceId: instanceId || provider };
  };
  const prefetchProviderSet = useMemo(
    () =>
      input.prefetchProviders === undefined ? null : new Set<ProviderKind>(input.prefetchProviders),
    [input.prefetchProviders],
  );
  const shouldDiscoverProvider = (
    provider: ProviderKind,
    prefetchRequested = discoveryEnabled,
  ): boolean => {
    // serverSettings is undefined while loading and forever if it fails, so treating that as disabled would silence discovery for every provider.
    if (serverSettings?.providers[provider]?.enabled === false) {
      return false;
    }
    if (provider === selectedProvider) {
      return true;
    }
    if (!prefetchRequested) {
      return false;
    }
    return prefetchProviderSet?.has(provider) ?? !hiddenProviderSet.has(provider);
  };

  const claudeModelDiscoveryEnabled = shouldDiscoverProvider("claudeAgent");
  const codexModelDiscoveryEnabled = shouldDiscoverProvider("codex");
  const cursorModelDiscoveryEnabled = shouldDiscoverProvider("cursor");
  const antigravityModelDiscoveryEnabled = shouldDiscoverProvider("antigravity");
  const grokModelDiscoveryEnabled = shouldDiscoverProvider("grok");
  const droidPrefetchRequested = discoveryEnabled && (prefetchProviderSet?.has("droid") ?? false);
  const droidModelDiscoveryEnabled = shouldDiscoverProvider("droid", droidPrefetchRequested);
  const mistralVibePrefetchRequested =
    discoveryEnabled && (prefetchProviderSet?.has("mistralVibe") ?? false);
  const mistralVibeModelDiscoveryEnabled = shouldDiscoverProvider(
    "mistralVibe",
    mistralVibePrefetchRequested,
  );
  const openCodeModelDiscoveryEnabled = shouldDiscoverProvider("opencode");
  const piModelDiscoveryEnabled = shouldDiscoverProvider("pi");
  const devinModelDiscoveryEnabled = shouldDiscoverProvider("devin");
  const ompModelDiscoveryEnabled = shouldDiscoverProvider("omp");

  const queryOptionsForProvider = (provider: ProviderKind, enabled: boolean) => {
    const selectedInstanceId =
      selectedProvider === provider ? selectedProviderInstanceId?.trim() : undefined;
    const instance =
      providerInstances.find(
        (candidate) =>
          candidate.provider === provider && candidate.instanceId === selectedInstanceId,
      ) ??
      providerInstances.find(
        (candidate) => candidate.provider === provider && candidate.instanceId === provider,
      ) ??
      providerInstances.find((candidate) => candidate.provider === provider);
    return modelQueryOptionsForProviderInstance({
      settings,
      provider,
      instanceId: instance?.instanceId ?? provider,
      cwd: discoveryCwd,
      enabled,
    });
  };

  const modelQueryOptionsByProvider = {
    claudeAgent: queryOptionsForProvider("claudeAgent", claudeModelDiscoveryEnabled),
    codex: queryOptionsForProvider("codex", codexModelDiscoveryEnabled),
    cursor: queryOptionsForProvider("cursor", cursorModelDiscoveryEnabled),
    antigravity: queryOptionsForProvider("antigravity", antigravityModelDiscoveryEnabled),
    grok: queryOptionsForProvider("grok", grokModelDiscoveryEnabled),
    droid: queryOptionsForProvider("droid", droidModelDiscoveryEnabled),
    mistralVibe: queryOptionsForProvider("mistralVibe", mistralVibeModelDiscoveryEnabled),
    opencode: queryOptionsForProvider("opencode", openCodeModelDiscoveryEnabled),
    pi: queryOptionsForProvider("pi", piModelDiscoveryEnabled),
    devin: queryOptionsForProvider("devin", devinModelDiscoveryEnabled),
    omp: queryOptionsForProvider("omp", ompModelDiscoveryEnabled),
  } as const;

  const claudeDynamicModelsQuery = useQuery(modelQueryOptionsByProvider.claudeAgent);
  const codexDynamicModelsQuery = useQuery(modelQueryOptionsByProvider.codex);
  const cursorDynamicModelsQuery = useQuery(modelQueryOptionsByProvider.cursor);
  const antigravityModelsQuery = useQuery(modelQueryOptionsByProvider.antigravity);
  const grokDynamicModelsQuery = useQuery(modelQueryOptionsByProvider.grok);
  const droidDynamicModelsQuery = useQuery(modelQueryOptionsByProvider.droid);
  const mistralVibeDynamicModelsQuery = useQuery(modelQueryOptionsByProvider.mistralVibe);
  const openCodeDynamicModelsQuery = useQuery(modelQueryOptionsByProvider.opencode);
  const piDynamicModelsQuery = useQuery(modelQueryOptionsByProvider.pi);
  const devinDynamicModelsQuery = useQuery(modelQueryOptionsByProvider.devin);

  const [
    ,
    ,
    modelProvider,
    modelInstanceId,
    modelBinaryPath,
    modelApiEndpoint,
    modelAgentDir,
    modelCwd,
    modelHomePath,
    modelShadowHomePath,
    modelAccountId,
  ] = modelQueryOptionsByProvider[selectedProvider].queryKey;
  const selectedProviderModelsQueryKey = providerDiscoveryQueryKeys.models(
    modelProvider,
    modelBinaryPath,
    modelApiEndpoint,
    modelAgentDir,
    modelCwd,
    modelHomePath,
    modelShadowHomePath,
    modelAccountId,
    modelInstanceId,
  );
  // Key on the query hash, not the array: an equal-but-new key must not release and reacquire foreground ownership.
  const selectedProviderModelsQueryHash = hashKey(selectedProviderModelsQueryKey);
  const prioritizeSelectedProviderModels = useEffectEvent(() =>
    prioritizeProviderModelDiscovery(selectedProviderModelsQueryKey),
  );
  const ompDynamicModelsQuery = useQuery(modelQueryOptionsByProvider.omp);

  const selectedProviderModelsEnabled = modelQueryOptionsByProvider[selectedProvider].enabled;

  // Keep foreground ownership out of queryFn options: retries can outlive the selection that started them.
  useEffect(() => {
    if (!selectedProviderModelsEnabled) return;
    return prioritizeSelectedProviderModels();
  }, [selectedProviderModelsQueryHash, selectedProviderModelsEnabled]);

  const claudeDynamicAgentsQuery = useQuery(
    providerAgentsQueryOptions({
      provider: "claudeAgent",
      ...selectedInstanceQueryOption("claudeAgent"),
      enabled: shouldDiscoverProvider("claudeAgent", agentDiscoveryPolicy === "eager-core"),
    }),
  );
  const codexDynamicAgentsQuery = useQuery(
    providerAgentsQueryOptions({
      provider: "codex",
      ...selectedInstanceQueryOption("codex"),
      enabled: shouldDiscoverProvider("codex", agentDiscoveryPolicy === "eager-core"),
    }),
  );
  const openCodeDynamicAgentsQuery = useQuery(
    providerAgentsQueryOptions({
      provider: "opencode",
      ...selectedInstanceQueryOption("opencode"),
      binaryPath: readProviderOptionString(
        getProviderStartOptions(settings, selectedInstanceQueryOption("opencode").instanceId)
          ?.opencode,
        "binaryPath",
      ),
      cwd: discoveryCwd,
      enabled: openCodeModelDiscoveryEnabled,
    }),
  );

  const cursorRuntimeModels = useMemo(
    () => collapseCursorModelVariants(cursorDynamicModelsQuery.data?.models ?? []),
    [cursorDynamicModelsQuery.data?.models],
  );

  const hasResolvedCursorModelDiscovery =
    (cursorDynamicModelsQuery.data?.source === "cursor.cli" ||
      cursorDynamicModelsQuery.data?.source === "cursor.acp") &&
    (cursorDynamicModelsQuery.data.models.length ?? 0) > 0;
  const cursorModelDiscoveryPending =
    cursorModelDiscoveryEnabled &&
    !hasResolvedCursorModelDiscovery &&
    isInitialModelDiscoveryPending(cursorDynamicModelsQuery);
  const hasResolvedDroidModelDiscovery =
    droidDynamicModelsQuery.data?.source === "droid-acp" &&
    (droidDynamicModelsQuery.data.models.length ?? 0) > 0;
  const droidModelDiscoveryPending =
    droidModelDiscoveryEnabled &&
    !hasResolvedDroidModelDiscovery &&
    isInitialModelDiscoveryPending(droidDynamicModelsQuery);
  const hasResolvedMistralVibeModelDiscovery =
    mistralVibeDynamicModelsQuery.data?.source === "mistral-vibe-acp" &&
    (mistralVibeDynamicModelsQuery.data.models.length ?? 0) > 0;
  const mistralVibeModelDiscoveryPending =
    mistralVibeModelDiscoveryEnabled &&
    !hasResolvedMistralVibeModelDiscovery &&
    isInitialModelDiscoveryPending(mistralVibeDynamicModelsQuery);
  const hasResolvedOpenCodeModelDiscovery =
    (openCodeDynamicModelsQuery.data?.source === "opencode-cli" ||
      openCodeDynamicModelsQuery.data?.source === "opencode") &&
    (openCodeDynamicModelsQuery.data.models.length ?? 0) > 0;
  const openCodeModelDiscoveryPending =
    openCodeModelDiscoveryEnabled &&
    !hasResolvedOpenCodeModelDiscovery &&
    isInitialModelDiscoveryPending(openCodeDynamicModelsQuery);
  const hasResolvedPiModelDiscovery =
    piDynamicModelsQuery.data?.source?.startsWith("pi.sdk") === true &&
    (piDynamicModelsQuery.data.models.length ?? 0) > 0;
  const piModelDiscoveryPending =
    piModelDiscoveryEnabled &&
    !hasResolvedPiModelDiscovery &&
    isInitialModelDiscoveryPending(piDynamicModelsQuery);
  const hasResolvedDevinModelDiscovery =
    (devinDynamicModelsQuery.data?.source === "devin-cli" ||
      // The adapter serves its built-in matrix when CLI discovery is unavailable, so the picker must render static descriptors instead of spinning.
      devinDynamicModelsQuery.data?.source === "devin.static") &&
    (devinDynamicModelsQuery.data.models.length ?? 0) > 0;
  const devinModelDiscoveryPending =
    devinModelDiscoveryEnabled &&
    !hasResolvedDevinModelDiscovery &&
    isInitialModelDiscoveryPending(devinDynamicModelsQuery);
  const hasResolvedOmpModelDiscovery =
    ompDynamicModelsQuery.data?.source === "omp-cli" &&
    (ompDynamicModelsQuery.data.models.length ?? 0) > 0;
  // A terminal OMP failure must not park the picker on the skeleton; clear its options so a load-failure message shows, not the hint-only list.
  const ompDiscoveryFailed =
    ompModelDiscoveryEnabled &&
    !hasResolvedOmpModelDiscovery &&
    !isInitialModelDiscoveryPending(ompDynamicModelsQuery);
  const ompModelDiscoveryPending =
    ompModelDiscoveryEnabled && !hasResolvedOmpModelDiscovery && !ompDiscoveryFailed;
  const antigravityModelDiscoveryPending =
    antigravityModelDiscoveryEnabled &&
    !(
      antigravityModelsQuery.data?.source === "antigravity.cli" &&
      (antigravityModelsQuery.data.models.length ?? 0) > 0
    ) &&
    isInitialModelDiscoveryPending(antigravityModelsQuery);

  const modelOptionsByProvider = useMemo(() => {
    const staticOptions: Record<ProviderKind, ReturnType<typeof getAppModelOptions>> = {
      codex: getAppModelOptions("codex", customModelsByProvider.codex, modelHintByProvider?.codex),
      claudeAgent: getAppModelOptions(
        "claudeAgent",
        customModelsByProvider.claudeAgent,
        modelHintByProvider?.claudeAgent,
      ),
      cursor: getAppModelOptions(
        "cursor",
        customModelsByProvider.cursor,
        modelHintByProvider?.cursor,
      ),
      antigravity: getAppModelOptions(
        "antigravity",
        customModelsByProvider.antigravity,
        modelHintByProvider?.antigravity,
      ),
      grok: getAppModelOptions("grok", customModelsByProvider.grok, modelHintByProvider?.grok),
      droid: getAppModelOptions("droid", customModelsByProvider.droid, modelHintByProvider?.droid),
      mistralVibe: getAppModelOptions(
        "mistralVibe",
        customModelsByProvider.mistralVibe,
        modelHintByProvider?.mistralVibe,
      ),
      opencode: getAppModelOptions(
        "opencode",
        customModelsByProvider.opencode,
        modelHintByProvider?.opencode,
      ),
      pi: getAppModelOptions("pi", customModelsByProvider.pi, modelHintByProvider?.pi),
      devin: getAppModelOptions("devin", customModelsByProvider.devin, modelHintByProvider?.devin),
      // Old role picker slugs are internal routing, not custom models; never promote a persisted role into a selectable placeholder.
      omp: getAppModelOptions(
        "omp",
        customModelsByProvider.omp,
        modelHintByProvider?.omp?.trim().startsWith("role:") ? null : modelHintByProvider?.omp,
      ),
    };
    const result: Record<
      ProviderKind,
      ReadonlyArray<ProviderModelOption & { isCustom?: boolean }>
    > = { ...staticOptions };
    const dynamicSources: Record<ProviderKind, typeof claudeDynamicModelsQuery.data> = {
      claudeAgent: claudeDynamicModelsQuery.data,
      codex: codexDynamicModelsQuery.data,
      cursor:
        cursorDynamicModelsQuery.data === undefined
          ? undefined
          : { ...cursorDynamicModelsQuery.data, models: cursorRuntimeModels },
      antigravity: antigravityModelsQuery.data,
      grok: grokDynamicModelsQuery.data,
      droid: droidDynamicModelsQuery.data,
      mistralVibe: mistralVibeDynamicModelsQuery.data,
      opencode: openCodeDynamicModelsQuery.data,
      pi: piDynamicModelsQuery.data,
      devin: devinDynamicModelsQuery.data,
      omp: ompDynamicModelsQuery.data,
    };
    for (const provider of [
      "claudeAgent",
      "codex",
      "cursor",
      "antigravity",
      "grok",
      "droid",
      "mistralVibe",
      "opencode",
      "pi",
      "devin",
      "omp",
    ] as const) {
      const discovery = dynamicSources[provider];
      const dynamicModels = discovery?.models;
      const hasCodexCatalog =
        provider === "codex" &&
        discovery?.source === "codex-app-server" &&
        discovery.error === undefined;
      if (dynamicModels && (dynamicModels.length > 0 || hasCodexCatalog)) {
        result[provider] = mergeDynamicModelOptions({
          provider,
          staticOptions: staticOptions[provider],
          dynamicModels,
        });
      }
    }
    if (ompDiscoveryFailed) {
      result.omp = staticOptions.omp.filter((option) => option.isCustom === true);
    }
    result.omp = result.omp.filter((option) => !getOmpModelSelectionIssue(option.slug, result.omp));
    return result;
  }, [
    antigravityModelsQuery.data,
    claudeDynamicModelsQuery.data,
    codexDynamicModelsQuery.data,
    cursorDynamicModelsQuery.data,
    cursorRuntimeModels,
    customModelsByProvider,
    droidDynamicModelsQuery.data,
    mistralVibeDynamicModelsQuery.data,
    grokDynamicModelsQuery.data,
    modelHintByProvider,
    openCodeDynamicModelsQuery.data,
    piDynamicModelsQuery.data,
    devinDynamicModelsQuery.data,
    ompDynamicModelsQuery.data,
    ompDiscoveryFailed,
  ]);

  const modelOptionsByProviderInstance = useMemo<ProviderModelOptionsByProviderInstance>(() => {
    const selectedInstanceId = (selectedProviderInstanceId?.trim() ||
      selectedProvider) as ProviderInstanceId;
    const byInstance: ProviderModelOptionsByProviderInstance = {};
    for (const instance of providerInstances) {
      const customModels = getCustomModelsForProviderInstance(settings, instance);
      const selectedModelHint =
        instance.provider === selectedProvider && instance.instanceId === selectedInstanceId
          ? modelHintByProvider?.[instance.provider]
          : null;
      const staticOptions = getAppModelOptions(
        instance.provider,
        customModels,
        instance.provider === "omp" && selectedModelHint?.trim().startsWith("role:")
          ? null
          : selectedModelHint,
      );
      const discovery = dynamicModelsByProviderInstance[instance.instanceId];
      const dynamicModels = discovery?.models;
      const hasCodexCatalog =
        instance.provider === "codex" &&
        discovery?.source === "codex-app-server" &&
        discovery.error === undefined;
      byInstance[instance.instanceId] =
        dynamicModels && (dynamicModels.length > 0 || hasCodexCatalog)
          ? mergeDynamicModelOptions({
              provider: instance.provider,
              staticOptions,
              dynamicModels,
            })
          : staticOptions;
      if (instance.provider === "omp") {
        const options = byInstance[instance.instanceId]!;
        byInstance[instance.instanceId] = options.filter(
          (option) => !getOmpModelSelectionIssue(option.slug, options),
        );
      }
    }
    return byInstance;
  }, [
    dynamicModelsByProviderInstance,
    modelHintByProvider,
    providerInstances,
    selectedProvider,
    selectedProviderInstanceId,
    settings,
  ]);

  const loadingModelProviders = useMemo<Partial<Record<ProviderKind, boolean>>>(
    () => ({
      antigravity: antigravityModelDiscoveryPending,
      cursor: cursorModelDiscoveryPending,
      droid: droidModelDiscoveryPending,
      mistralVibe: mistralVibeModelDiscoveryPending,
      opencode: openCodeModelDiscoveryPending,
      pi: piModelDiscoveryPending,
      devin: devinModelDiscoveryPending,
      omp: ompModelDiscoveryPending,
    }),
    [
      antigravityModelDiscoveryPending,
      cursorModelDiscoveryPending,
      droidModelDiscoveryPending,
      mistralVibeModelDiscoveryPending,
      openCodeModelDiscoveryPending,
      piModelDiscoveryPending,
      devinModelDiscoveryPending,
      ompModelDiscoveryPending,
    ],
  );

  const runtimeModelsByProvider = useMemo<
    Record<ProviderKind, ReadonlyArray<ProviderModelDescriptor>>
  >(
    () => ({
      claudeAgent: claudeDynamicModelsQuery.data?.models ?? [],
      codex: codexDynamicModelsQuery.data?.models ?? [],
      cursor: cursorRuntimeModels,
      antigravity: antigravityModelsQuery.data?.models ?? [],
      grok: grokDynamicModelsQuery.data?.models ?? [],
      droid: droidDynamicModelsQuery.data?.models ?? [],
      mistralVibe: mistralVibeDynamicModelsQuery.data?.models ?? [],
      opencode: openCodeDynamicModelsQuery.data?.models ?? [],
      pi: piDynamicModelsQuery.data?.models ?? [],
      devin: devinDynamicModelsQuery.data?.models ?? [],
      omp: ompDynamicModelsQuery.data?.models ?? [],
    }),
    [
      antigravityModelsQuery.data?.models,
      claudeDynamicModelsQuery.data?.models,
      codexDynamicModelsQuery.data?.models,
      cursorRuntimeModels,
      droidDynamicModelsQuery.data?.models,
      mistralVibeDynamicModelsQuery.data?.models,
      grokDynamicModelsQuery.data?.models,
      openCodeDynamicModelsQuery.data?.models,
      piDynamicModelsQuery.data?.models,
      devinDynamicModelsQuery.data?.models,
      ompDynamicModelsQuery.data?.models,
    ],
  );

  const runtimeModelsByProviderInstance = useMemo(() => {
    const byInstance: Partial<Record<ProviderInstanceId, ReadonlyArray<ProviderModelDescriptor>>> =
      {};
    for (const instance of providerInstances) {
      // A configured account without discovery must not fall back to a sibling's
      // runtime metadata. Its static/custom model options remain available above.
      byInstance[instance.instanceId] =
        dynamicModelsByProviderInstance[instance.instanceId]?.models ?? [];
    }
    return byInstance;
  }, [dynamicModelsByProviderInstance, providerInstances]);

  const selectedRuntimeModel = useMemo(
    () =>
      resolveRuntimeModelDescriptor({
        provider: selectedProvider,
        model: modelHintByProvider?.[selectedProvider] ?? null,
        runtimeModels: runtimeModelsByProvider[selectedProvider],
      }),
    [modelHintByProvider, runtimeModelsByProvider, selectedProvider],
  );

  const selectedDynamicAgents =
    selectedProvider === "claudeAgent"
      ? (claudeDynamicAgentsQuery.data?.agents ?? EMPTY_PROVIDER_AGENTS)
      : selectedProvider === "opencode"
        ? (openCodeDynamicAgentsQuery.data?.agents ?? EMPTY_PROVIDER_AGENTS)
        : (codexDynamicAgentsQuery.data?.agents ?? EMPTY_PROVIDER_AGENTS);
  const selectedRuntimeAgents = useMemo<ReadonlyArray<ProviderAgentDescriptor>>(
    () =>
      selectedDynamicAgents.map((agent) =>
        agent.description
          ? { name: agent.name, displayName: agent.displayName, description: agent.description }
          : { name: agent.name, displayName: agent.displayName },
      ),
    [selectedDynamicAgents],
  );

  const discoveryErrorsByProvider = useMemo(
    () => ({
      claudeAgent: claudeDynamicModelsQuery.data?.error,
      codex: codexDynamicModelsQuery.data?.error,
      cursor: modelDiscoveryError(
        cursorDynamicModelsQuery.data?.error,
        cursorDynamicModelsQuery.error,
      ),
      devin: modelDiscoveryError(
        devinDynamicModelsQuery.data?.error,
        devinDynamicModelsQuery.error,
      ),
      antigravity: modelDiscoveryError(
        antigravityModelsQuery.data?.error,
        antigravityModelsQuery.error,
      ),
      grok: modelDiscoveryError(grokDynamicModelsQuery.data?.error, grokDynamicModelsQuery.error),
      droid: modelDiscoveryError(
        droidDynamicModelsQuery.data?.error,
        droidDynamicModelsQuery.error,
      ),
      mistralVibe: modelDiscoveryError(
        mistralVibeDynamicModelsQuery.data?.error,
        mistralVibeDynamicModelsQuery.error,
      ),
      opencode: modelDiscoveryError(
        openCodeDynamicModelsQuery.data?.error,
        openCodeDynamicModelsQuery.error,
      ),
      pi: modelDiscoveryError(piDynamicModelsQuery.data?.error, piDynamicModelsQuery.error),
      omp: modelDiscoveryError(ompDynamicModelsQuery.data?.error, ompDynamicModelsQuery.error),
    }),
    [
      antigravityModelsQuery.data?.error,
      antigravityModelsQuery.error,
      claudeDynamicModelsQuery.data?.error,
      codexDynamicModelsQuery.data?.error,
      cursorDynamicModelsQuery.data?.error,
      cursorDynamicModelsQuery.error,
      devinDynamicModelsQuery.data?.error,
      devinDynamicModelsQuery.error,
      droidDynamicModelsQuery.data?.error,
      droidDynamicModelsQuery.error,
      mistralVibeDynamicModelsQuery.data?.error,
      mistralVibeDynamicModelsQuery.error,
      grokDynamicModelsQuery.data?.error,
      grokDynamicModelsQuery.error,
      openCodeDynamicModelsQuery.data?.error,
      openCodeDynamicModelsQuery.error,
      piDynamicModelsQuery.data?.error,
      piDynamicModelsQuery.error,
      ompDynamicModelsQuery.data?.error,
      ompDynamicModelsQuery.error,
    ],
  );

  const selectedProviderRuntimeModelDiscoveryPending =
    loadingModelProviders[selectedProvider] ?? false;
  const selectedProviderModelsQuery =
    selectedProvider === "claudeAgent"
      ? claudeDynamicModelsQuery
      : selectedProvider === "codex"
        ? codexDynamicModelsQuery
        : selectedProvider === "cursor"
          ? cursorDynamicModelsQuery
          : selectedProvider === "antigravity"
            ? antigravityModelsQuery
            : selectedProvider === "grok"
              ? grokDynamicModelsQuery
              : selectedProvider === "droid"
                ? droidDynamicModelsQuery
                : selectedProvider === "mistralVibe"
                  ? mistralVibeDynamicModelsQuery
                  : selectedProvider === "opencode"
                    ? openCodeDynamicModelsQuery
                    : selectedProvider === "pi"
                      ? piDynamicModelsQuery
                      : selectedProvider === "omp"
                        ? ompDynamicModelsQuery
                        : devinDynamicModelsQuery;
  const selectedProviderModelsLoading =
    selectedProviderRuntimeModelDiscoveryPending ||
    (loadingModelProviders[selectedProvider] === undefined &&
      (selectedProviderModelsQuery.isLoading ||
        (selectedProviderModelsQuery.isFetching &&
          selectedProviderModelsQuery.data === undefined)));

  return useMemo(
    () => ({
      refreshModels,
      customModelsByProvider,
      modelOptionsByProvider,
      modelOptionsByProviderInstance,
      loadingModelProviders,
      runtimeModelsByProvider,
      runtimeModelsByProviderInstance,
      selectedRuntimeModel,
      selectedRuntimeAgents,
      selectedProviderModelsLoading,
      selectedProviderRuntimeModelDiscoveryPending,
      discoveryErrorsByProvider,
    }),
    [
      refreshModels,
      customModelsByProvider,
      discoveryErrorsByProvider,
      loadingModelProviders,
      modelOptionsByProvider,
      modelOptionsByProviderInstance,
      runtimeModelsByProvider,
      runtimeModelsByProviderInstance,
      selectedProviderModelsLoading,
      selectedProviderRuntimeModelDiscoveryPending,
      selectedRuntimeAgents,
      selectedRuntimeModel,
    ],
  );
}
