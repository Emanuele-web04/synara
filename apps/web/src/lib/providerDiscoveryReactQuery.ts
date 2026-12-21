import type {
  ProviderComposerCapabilities,
  ProviderInstanceId,
  ProviderKind,
  ProviderListAgentsResult,
  ProviderListCommandsResult,
  ProviderListModelsResult,
  ProviderListPluginsResult,
  ProviderListSkillsResult,
  ProviderSkillsCatalogResult,
} from "@synara/contracts";
import { queryOptions } from "@tanstack/react-query";
import { ensureNativeApi } from "~/nativeApi";
import {
  expensiveReadErrorRefetchInterval,
  isRpcCapacityExceededError,
} from "./expensiveReadRetry";

const EMPTY_SKILLS_RESULT: ProviderListSkillsResult = {
  skills: [],
  source: "empty",
  cached: false,
};

const EMPTY_COMMANDS_RESULT: ProviderListCommandsResult = {
  commands: [],
  source: "empty",
  cached: false,
};

const EMPTY_MODELS_RESULT: ProviderListModelsResult = {
  models: [],
  source: "empty",
  cached: false,
};

const EMPTY_AGENTS_RESULT: ProviderListAgentsResult = {
  agents: [],
  source: "empty",
  cached: false,
};

const EMPTY_PLUGINS_RESULT: ProviderListPluginsResult = {
  marketplaces: [],
  marketplaceLoadErrors: [],
  remoteSyncError: null,
  featuredPluginIds: [],
  source: "empty",
  cached: false,
};

// The server admits two expensive reads at once and agent discovery shares that budget; one model request at a time avoids rejections.
type ProviderModelDiscoveryPriority = "background" | "prefetch" | "foreground";

interface ProviderModelDiscoveryTask {
  readonly queryKey: readonly unknown[];
  priority: ProviderModelDiscoveryPriority;
  priorityOrder: number;
  readonly signal: AbortSignal;
  readonly discover: () => Promise<unknown>;
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
  readonly abort: () => void;
}

const providerModelDiscoveryQueue: ProviderModelDiscoveryTask[] = [];
const foregroundModelDiscoveryOwners = new Set<readonly unknown[]>();
let providerModelDiscoveryRunning = false;
let providerModelDiscoveryPriorityOrder = 0;

const PROVIDER_MODEL_DISCOVERY_PRIORITY_RANK: Record<ProviderModelDiscoveryPriority, number> = {
  background: 0,
  prefetch: 1,
  foreground: 2,
};

// The queue slot is single and CLI subprocesses can hang indefinitely; without a bound one stuck discovery starves every catalog.
const PROVIDER_MODEL_DISCOVERY_TIMEOUT_MS = 90_000;

function queryKeysMatch(left: readonly unknown[], right: readonly unknown[]): boolean {
  return (
    left.length === right.length && left.every((value, index) => Object.is(value, right[index]))
  );
}

function abortReason(signal: AbortSignal): unknown {
  try {
    signal.throwIfAborted();
  } catch (error) {
    return error;
  }
  return new Error("Provider model discovery was cancelled.");
}

function drainProviderModelDiscoveryQueue(): void {
  if (providerModelDiscoveryRunning) return;

  let nextIndex = 0;
  for (let index = 1; index < providerModelDiscoveryQueue.length; index += 1) {
    const candidate = providerModelDiscoveryQueue[index];
    const current = providerModelDiscoveryQueue[nextIndex];
    if (!candidate || !current) continue;
    const candidateRank = PROVIDER_MODEL_DISCOVERY_PRIORITY_RANK[candidate.priority];
    const currentRank = PROVIDER_MODEL_DISCOVERY_PRIORITY_RANK[current.priority];
    if (
      candidateRank > currentRank ||
      (candidateRank === currentRank &&
        candidate.priority !== "background" &&
        candidate.priorityOrder > current.priorityOrder)
    ) {
      nextIndex = index;
    }
  }
  const task = providerModelDiscoveryQueue.splice(nextIndex, 1)[0];
  if (!task) return;

  task.signal.removeEventListener("abort", task.abort);
  if (task.signal.aborted) {
    task.reject(abortReason(task.signal));
    drainProviderModelDiscoveryQueue();
    return;
  }

  providerModelDiscoveryRunning = true;
  let taskSettled = false;
  const finishTask = (settle: () => void) => {
    if (taskSettled) return;
    taskSettled = true;
    clearTimeout(timeoutId);
    task.signal.removeEventListener("abort", onTaskAbort);
    settle();
    const releaseSlot = () => {
      providerModelDiscoveryRunning = false;
      drainProviderModelDiscoveryQueue();
    };
    // Promise settlement is earlier than the refresh caller's continuation; let React Query enqueue a follow-up before the next prefetch.
    if (hasForegroundProviderModelDiscovery(task.queryKey)) {
      setTimeout(releaseSlot, 0);
    } else {
      releaseSlot();
    }
  };
  const onTaskAbort = () => finishTask(() => task.reject(abortReason(task.signal)));
  const timeoutId = setTimeout(
    () => finishTask(() => task.reject(new Error("Provider model discovery timed out."))),
    PROVIDER_MODEL_DISCOVERY_TIMEOUT_MS,
  );
  task.signal.addEventListener("abort", onTaskAbort, { once: true });
  void Promise.resolve()
    .then(task.discover)
    .then(
      (value) => finishTask(() => task.resolve(value)),
      (reason) => finishTask(() => task.reject(reason)),
    );
}

export function hasForegroundProviderModelDiscovery(queryKey: readonly unknown[]): boolean {
  return [...foregroundModelDiscoveryOwners].some((key) => queryKeysMatch(key, queryKey));
}

export function prioritizeProviderModelDiscovery(
  queryKey: readonly unknown[],
  priority: Exclude<ProviderModelDiscoveryPriority, "background"> = "foreground",
): (() => void) | undefined {
  const owner = priority === "foreground" ? [...queryKey] : undefined;
  if (owner) foregroundModelDiscoveryOwners.add(owner);
  for (const task of providerModelDiscoveryQueue) {
    const matches = queryKeysMatch(task.queryKey, queryKey);
    if (!matches && priority === "prefetch" && task.priority === "prefetch") {
      task.priority = "background";
    } else if (matches) {
      if (
        task.priority === "background" ||
        (task.priority === "prefetch" && priority === "foreground")
      ) {
        task.priority = priority;
      }
      task.priorityOrder = ++providerModelDiscoveryPriorityOrder;
    }
  }
  if (!owner) return;
  return () => {
    foregroundModelDiscoveryOwners.delete(owner);
    if (hasForegroundProviderModelDiscovery(queryKey)) return;
    for (const task of providerModelDiscoveryQueue) {
      if (queryKeysMatch(task.queryKey, queryKey) && task.priority === "foreground") {
        task.priority = "background";
        task.priorityOrder = 0;
      }
    }
  };
}

function serializeProviderModelDiscovery<T>(
  queryKey: readonly unknown[],
  signal: AbortSignal,
  priority: ProviderModelDiscoveryPriority,
  discover: () => Promise<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      const taskIndex = providerModelDiscoveryQueue.findIndex((task) => task.abort === abort);
      if (taskIndex < 0) return;
      providerModelDiscoveryQueue.splice(taskIndex, 1);
      reject(abortReason(signal));
    };
    const effectivePriority = hasForegroundProviderModelDiscovery(queryKey)
      ? "foreground"
      : priority;
    providerModelDiscoveryQueue.push({
      queryKey,
      priority: effectivePriority,
      priorityOrder: effectivePriority === "background" ? 0 : ++providerModelDiscoveryPriorityOrder,
      signal,
      discover,
      resolve: (value) => resolve(value as T),
      reject,
      abort,
    });
    signal.addEventListener("abort", abort, { once: true });
    drainProviderModelDiscoveryQueue();
  });
}

function requireDiscoveredModels(
  provider: ProviderKind,
  result: ProviderListModelsResult,
  previous: ProviderListModelsResult | undefined,
): ProviderListModelsResult {
  // Initial degraded discovery can expose a usable static fallback; during a background refresh keep the good dynamic catalog and retry.
  if (result.error && previous && !previous.error && previous.models.length > 0) {
    throw new Error(result.error);
  }
  const isAuthoritativeEmptyCatalog =
    result.source === "disabled" ||
    result.source === "unsupported" ||
    (provider === "opencode" &&
      (result.source === "opencode" || result.source === "opencode-cli")) ||
    (provider === "pi" && result.source?.startsWith("pi.sdk") === true);
  if (
    provider !== "codex" &&
    provider !== "claudeAgent" &&
    result.models.length === 0 &&
    !isAuthoritativeEmptyCatalog
  ) {
    throw new Error(`${provider} model discovery returned no models.`);
  }
  return result;
}

export const providerDiscoveryQueryKeys = {
  all: ["provider-discovery"] as const,
  modelsAll: ["provider-discovery", "models"] as const,
  composerCapabilities: (provider: ProviderKind, instanceId: ProviderInstanceId | null) =>
    ["provider-discovery", "composer-capabilities", provider, instanceId] as const,
  commands: (
    provider: ProviderKind,
    cwd: string | null,
    agentDir: string | null,
    connectionKey: string | null,
    instanceId: ProviderInstanceId | null = null,
  ) =>
    ["provider-discovery", "commands", provider, instanceId, cwd, agentDir, connectionKey] as const,
  // The skill list is query-independent (filtering is client-side), so the key excludes the typed filter to avoid a refetch per keystroke.
  skills: (
    provider: ProviderKind,
    cwd: string | null,
    agentDir: string | null,
    instanceId: ProviderInstanceId | null = null,
  ) => ["provider-discovery", "skills", provider, instanceId, cwd, agentDir] as const,
  skillsCatalog: (cwd: string | null) => ["provider-discovery", "skills-catalog", cwd] as const,
  plugins: (
    provider: ProviderKind,
    cwd: string | null,
    threadId: string | null,
    instanceId: ProviderInstanceId | null = null,
  ) => ["provider-discovery", "plugins", provider, instanceId, cwd, threadId] as const,
  plugin: (
    provider: ProviderKind,
    marketplacePath: string,
    pluginName: string,
    cwd: string | null,
    threadId: string | null,
    instanceId: ProviderInstanceId | null = null,
  ) =>
    [
      "provider-discovery",
      "plugin",
      provider,
      instanceId,
      marketplacePath,
      pluginName,
      cwd,
      threadId,
    ] as const,
  models: (
    provider: ProviderKind,
    binaryPath: string | null,
    apiEndpoint: string | null,
    agentDir: string | null,
    cwd: string | null,
    homePath: string | null = null,
    shadowHomePath: string | null = null,
    accountId: string | null = null,
    instanceId: ProviderInstanceId | null = null,
  ) =>
    [
      "provider-discovery",
      "models",
      provider,
      instanceId,
      binaryPath,
      apiEndpoint,
      agentDir,
      cwd,
      homePath,
      shadowHomePath,
      accountId,
    ] as const,
  agentsForProvider: (provider: ProviderKind, instanceId?: ProviderInstanceId | null) =>
    instanceId === undefined
      ? (["provider-discovery", "agents", provider] as const)
      : (["provider-discovery", "agents", provider, instanceId] as const),
  agents: (
    provider: ProviderKind,
    instanceId: ProviderInstanceId | null,
    binaryPath: string | null,
    cwd: string | null,
  ) =>
    [
      ...providerDiscoveryQueryKeys.agentsForProvider(provider, instanceId),
      binaryPath,
      cwd,
    ] as const,
};

export function providerModelDiscoveryRetry(provider: ProviderKind): number {
  return provider === "cursor" ? 0 : provider === "droid" || provider === "mistralVibe" ? 2 : 3;
}

export function providerComposerCapabilitiesQueryOptions(
  provider: ProviderKind,
  instanceId?: ProviderInstanceId | null,
) {
  // The default instance shares the provider-level key so new-thread prefetches serve the composer's first read.
  const keyInstanceId = instanceId && instanceId !== provider ? instanceId : null;
  return queryOptions({
    queryKey: providerDiscoveryQueryKeys.composerCapabilities(provider, keyInstanceId),
    queryFn: async () => {
      const api = ensureNativeApi();
      return api.provider.getComposerCapabilities({
        provider,
        ...(instanceId ? { instanceId } : {}),
      });
    },
    staleTime: Infinity,
  });
}

export function providerSkillsQueryOptions(input: {
  provider: ProviderKind;
  instanceId?: ProviderInstanceId | null;
  cwd: string | null;
  threadId?: string | null;
  agentDir?: string | null;
  enabled?: boolean;
}) {
  return queryOptions({
    queryKey: providerDiscoveryQueryKeys.skills(
      input.provider,
      input.cwd,
      input.agentDir ?? null,
      input.instanceId ?? null,
    ),
    queryFn: async () => {
      const api = ensureNativeApi();
      if (!input.cwd) {
        throw new Error("Skill discovery is unavailable.");
      }
      return api.provider.listSkills({
        provider: input.provider,
        ...(input.instanceId ? { instanceId: input.instanceId } : {}),
        cwd: input.cwd,
        ...(input.threadId ? { threadId: input.threadId } : {}),
        ...(input.agentDir ? { agentDir: input.agentDir } : {}),
      });
    },
    enabled: (input.enabled ?? true) && input.cwd !== null,
    staleTime: 30_000,
    placeholderData: (previous) => previous ?? EMPTY_SKILLS_RESULT,
  });
}

export function skillsCatalogQueryOptions(input?: { cwd?: string | null; enabled?: boolean }) {
  const cwd = input?.cwd ?? null;
  return queryOptions({
    queryKey: providerDiscoveryQueryKeys.skillsCatalog(cwd),
    queryFn: async (): Promise<ProviderSkillsCatalogResult> => {
      const api = ensureNativeApi();
      return api.provider.listSkillsCatalog(cwd ? { cwd } : {});
    },
    enabled: input?.enabled ?? true,
    staleTime: 30_000,
    placeholderData: (previous) => previous,
  });
}

export function providerCommandsQueryOptions(input: {
  provider: ProviderKind;
  instanceId?: ProviderInstanceId | null;
  cwd: string | null;
  threadId?: string | null;
  binaryPath?: string | null;
  serverUrl?: string | null;
  experimentalWebSockets?: boolean | undefined;
  agentDir?: string | null;
  enabled?: boolean;
}) {
  const connectionKey = JSON.stringify({
    binaryPath: input.binaryPath ?? null,
    serverUrl: input.serverUrl ?? null,
    experimentalWebSockets: input.experimentalWebSockets ?? null,
    // A Claude session fixes its Artifact opt-in at spawn, so two threads can report different commands and artifacts states.
    threadId: input.provider === "claudeAgent" ? (input.threadId ?? null) : null,
  });
  return queryOptions({
    queryKey: providerDiscoveryQueryKeys.commands(
      input.provider,
      input.cwd,
      input.agentDir ?? null,
      connectionKey,
      input.instanceId ?? null,
    ),
    queryFn: async () => {
      const api = ensureNativeApi();
      if (!input.cwd) {
        throw new Error("Command discovery is unavailable.");
      }
      return api.provider.listCommands({
        provider: input.provider,
        ...(input.instanceId ? { instanceId: input.instanceId } : {}),
        cwd: input.cwd,
        ...(input.threadId ? { threadId: input.threadId } : {}),
        ...(input.binaryPath ? { binaryPath: input.binaryPath } : {}),
        ...(input.serverUrl ? { serverUrl: input.serverUrl } : {}),
        ...(input.experimentalWebSockets !== undefined
          ? { experimentalWebSockets: input.experimentalWebSockets }
          : {}),
        ...(input.agentDir ? { agentDir: input.agentDir } : {}),
      });
    },
    enabled: (input.enabled ?? true) && input.cwd !== null,
    staleTime: 30_000,
    // artifacts is dropped because the previous entry can belong to another Claude thread with a different opt-in; wait for this thread.
    placeholderData: (previous) => {
      if (!previous) return EMPTY_COMMANDS_RESULT;
      const { artifacts: _previousArtifacts, ...rest } = previous;
      return rest;
    },
  });
}

export function isInitialModelDiscoveryPending(query: {
  readonly isLoading: boolean;
  readonly isFetching: boolean;
  readonly isPlaceholderData: boolean;
}): boolean {
  return query.isLoading || (query.isFetching && query.isPlaceholderData);
}

export function providerModelsQueryOptions(input: {
  provider: ProviderKind;
  refresh?: "if-stale" | "now";
  instanceId?: ProviderInstanceId | null;
  binaryPath?: string | null;
  homePath?: string | null;
  shadowHomePath?: string | null;
  accountId?: string | null;
  apiEndpoint?: string | null;
  agentDir?: string | null;
  cwd?: string | null;
  enabled?: boolean;
  priority?: ProviderModelDiscoveryPriority | undefined;
}) {
  // OMP and Antigravity catalogs are account-global, so share the query across projects while keeping binary, agent dir and account keys.
  const cwd =
    input.provider === "omp" || input.provider === "antigravity" ? null : (input.cwd ?? null);
  const queryKey = providerDiscoveryQueryKeys.models(
    input.provider,
    input.binaryPath ?? null,
    input.apiEndpoint ?? null,
    input.agentDir ?? null,
    cwd,
    input.homePath ?? null,
    input.shadowHomePath ?? null,
    input.accountId ?? null,
    input.instanceId ?? null,
  );
  return queryOptions<ProviderListModelsResult, Error, ProviderListModelsResult, typeof queryKey>({
    queryKey,
    queryFn: ({ client, signal }): Promise<ProviderListModelsResult> =>
      serializeProviderModelDiscovery(
        queryKey,
        signal,
        input.priority ?? "background",
        async () => {
          const api = ensureNativeApi();
          const result = await api.provider.listModels({
            provider: input.provider,
            ...(input.refresh ? { refresh: input.refresh } : {}),
            ...(input.instanceId ? { instanceId: input.instanceId } : {}),
            ...(input.binaryPath ? { binaryPath: input.binaryPath } : {}),
            ...(input.homePath ? { homePath: input.homePath } : {}),
            ...(input.shadowHomePath ? { shadowHomePath: input.shadowHomePath } : {}),
            ...(input.accountId ? { accountId: input.accountId } : {}),
            ...(input.apiEndpoint ? { apiEndpoint: input.apiEndpoint } : {}),
            ...(input.agentDir ? { agentDir: input.agentDir } : {}),
            ...(cwd ? { cwd } : {}),
          });
          const previous = client.getQueryData<ProviderListModelsResult>(queryKey);
          return requireDiscoveredModels(input.provider, result, previous);
        },
      ),
    enabled: input.enabled ?? true,
    // The transport already exhausted its in-place retries; repeating them here multiplies a saturated startup into 39-52 probes per catalog.
    retry: (failureCount, error) =>
      !isRpcCapacityExceededError(error) &&
      failureCount < providerModelDiscoveryRetry(input.provider),
    refetchInterval: (query) => {
      const capacityInterval = expensiveReadErrorRefetchInterval(query);
      if (capacityInterval !== false) return capacityInterval;
      if (input.provider === "devin" && (query.state.data?.error || query.state.error))
        return 30_000;
      return input.provider === "omp" ? 60_000 : false;
    },
    staleTime:
      input.provider === "devin"
        ? (query) => (query.state.data?.error ? 0 : 15 * 60_000)
        : input.provider === "droid" || input.provider === "mistralVibe"
          ? 30 * 60_000
          : input.provider === "omp"
            ? 30_000
            : 15 * 60_000,
    // Devin returns a static catalog when discovery fails, so retry while observed; ACP catalogs must not refetch on focus; OMP is cheap and may poll.
    ...(input.provider === "droid" || input.provider === "mistralVibe"
      ? { refetchOnWindowFocus: false }
      : {}),
    ...(input.provider === "omp"
      ? { refetchOnWindowFocus: true, refetchIntervalInBackground: true }
      : {}),
    gcTime: 24 * 60 * 60_000,
    ...(input.provider !== "omp"
      ? { placeholderData: (previous) => previous ?? EMPTY_MODELS_RESULT }
      : {}),
  });
}

export function providerAgentsQueryOptions(input: {
  provider: ProviderKind;
  instanceId?: ProviderInstanceId | null;
  binaryPath?: string | null;
  cwd?: string | null;
  enabled?: boolean;
}) {
  return queryOptions({
    queryKey: providerDiscoveryQueryKeys.agents(
      input.provider,
      input.instanceId ?? null,
      input.binaryPath ?? null,
      input.cwd ?? null,
    ),
    queryFn: async () => {
      const api = ensureNativeApi();
      return api.provider.listAgents({
        provider: input.provider,
        ...(input.instanceId ? { instanceId: input.instanceId } : {}),
        ...(input.binaryPath ? { binaryPath: input.binaryPath } : {}),
        ...(input.cwd ? { cwd: input.cwd } : {}),
      });
    },
    enabled: input.enabled ?? true,
    // Claude answers "pending" while its SDK fills the agent inventory in the background; retry only that result and keep completed ones fresh.
    staleTime: (query) => (query.state.data?.source === "pending" ? 0 : 15 * 60_000),
    refetchInterval: (query) => (query.state.data?.source === "pending" ? 30_000 : false),
    placeholderData: (previous) => previous ?? EMPTY_AGENTS_RESULT,
  });
}

export function providerPluginsQueryOptions(input: {
  provider: ProviderKind;
  instanceId?: ProviderInstanceId | null;
  cwd: string | null;
  threadId?: string | null;
  enabled?: boolean;
}) {
  return queryOptions({
    queryKey: providerDiscoveryQueryKeys.plugins(
      input.provider,
      input.cwd,
      input.threadId ?? null,
      input.instanceId ?? null,
    ),
    queryFn: async () => {
      const api = ensureNativeApi();
      return api.provider.listPlugins({
        provider: input.provider,
        ...(input.instanceId ? { instanceId: input.instanceId } : {}),
        ...(input.cwd ? { cwd: input.cwd } : {}),
        ...(input.threadId ? { threadId: input.threadId } : {}),
      });
    },
    enabled: input.enabled ?? true,
    staleTime: 30_000,
    placeholderData: (previous) => previous ?? EMPTY_PLUGINS_RESULT,
  });
}

export function supportsSkillDiscovery(
  capabilities: ProviderComposerCapabilities | undefined,
): boolean {
  return capabilities?.supportsSkillDiscovery === true;
}

export function supportsNativeSlashCommandDiscovery(
  capabilities: ProviderComposerCapabilities | undefined,
): boolean {
  return capabilities?.supportsNativeSlashCommandDiscovery === true;
}

export function supportsPluginDiscovery(
  capabilities: ProviderComposerCapabilities | undefined,
): boolean {
  return capabilities?.supportsPluginDiscovery === true;
}

export function supportsThreadCompaction(
  capabilities: ProviderComposerCapabilities | undefined,
): boolean {
  return capabilities?.supportsThreadCompaction === true;
}

export function supportsThreadImport(
  capabilities: ProviderComposerCapabilities | undefined,
): boolean {
  return capabilities?.supportsThreadImport === true;
}
