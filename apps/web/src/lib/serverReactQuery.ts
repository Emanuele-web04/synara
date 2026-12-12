import type {
  ComputerProvisionResult,
  ProviderKind,
  ServerConfig,
  ServerConsumeCodexResetCreditInput,
  ServerListProviderUsageInput,
  ServerProviderUsageSnapshot,
  ServerProviderStatus,
  ServerStopLocalServerInput,
  StatsGetRecapInput,
  StatsGetUsageAnalyticsInput,
  ThreadId,
} from "@synara/contracts";
import { mutationOptions, queryOptions, useQuery, type QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { ensureNativeApi } from "~/nativeApi";
import {
  readLatestServerConfigSnapshot,
  readLatestServerSettingsSnapshot,
  waitForInitialServerConfigSnapshot,
  waitForInitialServerSettingsSnapshot,
} from "~/wsNativeApi";
import {
  EXPENSIVE_READ_RETRY_OPTIONS,
  expensiveReadErrorRefetchInterval,
  expensiveReadRetryDelay,
  shouldRetryExpensiveRead,
} from "./expensiveReadRetry";
import { withWorkspaceKeybindings } from "./hosts/workspaceKeybindings";

export const LOCAL_SERVERS_VISIBLE_REFETCH_INTERVAL_MS = 10_000;
const LOCAL_SERVERS_DEFAULT_STALE_TIME_MS = 3_000;

type ProviderUsageScope = "antigravity" | "other";

export const serverQueryKeys = {
  all: ["server"] as const,
  config: () => ["server", "config"] as const,
  authSession: () => ["server", "auth", "session"] as const,
  environment: () => ["server", "environment"] as const,
  settings: () => ["server", "settings"] as const,
  worktrees: () => ["server", "worktrees"] as const,
  localServers: () => ["server", "localServers"] as const,
  providerUsage: (provider: ProviderKind | null | undefined, homePath?: string | null) =>
    ["server", "providerUsage", provider ?? null, homePath ?? null] as const,
  providerUsageRoot: () => ["server", "providerUsage"] as const,
  allProviderUsage: () => ["server", "allProviderUsage"] as const,
  scopedProviderUsage: (scope: ProviderUsageScope) =>
    ["server", "allProviderUsage", scope] as const,
  profileStats: (utcOffsetMinutes: number) =>
    ["server", "profileStats", "peak-hour-v2", utcOffsetMinutes] as const,
  profileTokenStats: (utcOffsetMinutes: number) =>
    ["server", "profileTokenStats", utcOffsetMinutes] as const,
  recap: (input: StatsGetRecapInput) =>
    ["server", "recap", input.from, input.to, input.slotBoundaries.join(",")] as const,
  usageAnalytics: (input: StatsGetUsageAnalyticsInput) =>
    ["server", "usageAnalytics", input.from, input.to, input.scope ?? "synara"] as const,
  studioThreadOutputs: (threadId: ThreadId | null) =>
    ["server", "studioThreadOutputs", threadId] as const,
  computerStatus: () => ["server", "computerStatus"] as const,
  computerAuditHistory: () => ["server", "computerAuditHistory"] as const,
};

export const serverMutationKeys = {
  stopLocalServer: () => ["server", "mutation", "stopLocalServer"] as const,
};

type NativeApiInstance = ReturnType<typeof ensureNativeApi>;

let sharedInitialServerConfigRequest: {
  readonly api: NativeApiInstance;
  readonly request: Promise<ServerConfig>;
} | null = null;

/**
 * Loads the config for a cache that holds none yet. The config subscription
 * opens with a full snapshot, so boot reuses it (or briefly waits for it)
 * instead of issuing a second `server.getConfig`. Only for that first load:
 * the snapshot is the server's state at subscribe time, so a refetch must ask
 * the server.
 */
function fetchInitialServerConfigShared(): Promise<ServerConfig> {
  // Bound before anything is awaited. Resolving the API again after the wait
  // would open a new connection on behalf of a query whose transport was
  // disposed or replaced in the meantime; the bound one just rejects.
  const api = ensureNativeApi();
  const streamSnapshot = readLatestServerConfigSnapshot();
  if (streamSnapshot !== null) {
    return Promise.resolve(streamSnapshot);
  }
  if (sharedInitialServerConfigRequest?.api === api) {
    return sharedInitialServerConfigRequest.request;
  }
  const pendingStreamSnapshot = waitForInitialServerConfigSnapshot();
  const request = (
    pendingStreamSnapshot !== null
      ? pendingStreamSnapshot.then((awaitedSnapshot) => awaitedSnapshot ?? api.server.getConfig())
      : api.server.getConfig()
  ).finally(() => {
    if (sharedInitialServerConfigRequest?.request === request) {
      sharedInitialServerConfigRequest = null;
    }
  });
  sharedInitialServerConfigRequest = { api, request };
  return request;
}

export function serverConfigQueryOptions() {
  return queryOptions({
    queryKey: serverQueryKeys.config(),
    queryFn: async ({ client, queryKey }) => {
      // An invalidation or refetch means the caller believes the config changed.
      if (client.getQueryData(queryKey) !== undefined) {
        return withWorkspaceKeybindings(await ensureNativeApi().server.getConfig());
      }
      const config = await fetchInitialServerConfigShared();
      const latest = latestProviderStatusSnapshotByQueryClient.get(client);
      return withWorkspaceKeybindings(
        latest?.reconciled
          ? {
              ...config,
              providers: mergeProviderStatusSnapshots(config.providers, latest.providers),
            }
          : config,
      );
    },
    staleTime: Infinity,
  });
}

/** Polled while the Computer use settings panel is visible, so keep it refetchable. */
export const COMPUTER_STATUS_VISIBLE_REFETCH_INTERVAL_MS = 10_000;

export function computerStatusQueryOptions() {
  return queryOptions({
    queryKey: serverQueryKeys.computerStatus(),
    queryFn: async () => {
      const api = ensureNativeApi();
      // Desktop-bridge NativeApi implementations update out of band and may
      // predate the computer namespace.
      if (!api.computer) {
        throw new Error("This app build cannot read computer status.");
      }
      return api.computer.getStatus({});
    },
    staleTime: LOCAL_SERVERS_DEFAULT_STALE_TIME_MS,
  });
}

/** Share one setup request across the settings panel and transcript cards. */
let computerProvisionInFlight: Promise<ComputerProvisionResult> | undefined;
export function provisionComputer(): Promise<ComputerProvisionResult> {
  if (computerProvisionInFlight) return computerProvisionInFlight;
  const api = ensureNativeApi();
  if (!api.computer?.provision)
    return Promise.reject(new Error("This app build cannot set up computer control."));
  computerProvisionInFlight = api.computer.provision({}).finally(() => {
    computerProvisionInFlight = undefined;
  });
  return computerProvisionInFlight;
}

interface ProviderStatusSnapshot {
  readonly revision: number;
  readonly providers: readonly ServerProviderStatus[];
  readonly reconciled: boolean;
}

const latestProviderStatusSnapshotByQueryClient = new WeakMap<
  QueryClient,
  ProviderStatusSnapshot
>();

const configRefreshRevisionByQueryClient = new WeakMap<QueryClient, number>();
const providerConfigHydrationByQueryClient = new WeakMap<QueryClient, Promise<ServerConfig>>();

export function hasReconciledServerProviderStatuses(queryClient: QueryClient): boolean {
  return latestProviderStatusSnapshotByQueryClient.get(queryClient)?.reconciled === true;
}

function providerStatusIdentity(
  status: Pick<ServerProviderStatus, "provider" | "driver" | "instanceId">,
): string {
  const driver = status.driver ?? status.provider;
  return `${driver}:${status.instanceId ?? status.provider}`;
}

function mergeProviderStatusSnapshots(
  previous: readonly ServerProviderStatus[] | undefined,
  next: readonly ServerProviderStatus[],
): readonly ServerProviderStatus[] {
  if (!previous || previous.length === 0) {
    return next;
  }

  const previousByIdentity = new Map(
    previous.map((status) => [providerStatusIdentity(status), status]),
  );
  return next.map((status) => {
    const prior = previousByIdentity.get(providerStatusIdentity(status));
    if (!prior) {
      return status;
    }

    // Provider refreshes can overlap: a slow initial Pi probe may publish its
    // warning after the fast recovery probe has already published ready.
    // checkedAt is stamped when each probe begins, so never let an older
    // snapshot resurrect a stale banner/toast in the web cache.
    const priorCheckedAt = Date.parse(prior.checkedAt);
    const nextCheckedAt = Date.parse(status.checkedAt);
    return Number.isFinite(priorCheckedAt) &&
      Number.isFinite(nextCheckedAt) &&
      nextCheckedAt < priorCheckedAt
      ? prior
      : status;
  });
}

function recordProviderStatusSnapshot(
  queryClient: QueryClient,
  providers: readonly ServerProviderStatus[],
): ProviderStatusSnapshot {
  const previous = latestProviderStatusSnapshotByQueryClient.get(queryClient);
  const snapshot = {
    revision: (previous?.revision ?? 0) + 1,
    providers: mergeProviderStatusSnapshots(previous?.providers, providers),
    reconciled: true,
  };
  latestProviderStatusSnapshotByQueryClient.set(queryClient, snapshot);
  return snapshot;
}

/**
 * Folds an authoritative provider snapshot into server.config. Provider streams
 * can win the race against the initial config query, so retain the latest
 * snapshot and apply it after config hydration instead of dropping it.
 */
export async function reconcileServerProviderStatuses(
  queryClient: QueryClient,
  providers: readonly ServerProviderStatus[],
  options?: {
    readonly loadConfig?: () => Promise<ServerConfig>;
  },
): Promise<void> {
  const currentConfig = queryClient.getQueryData<ServerConfig>(serverQueryKeys.config());
  const snapshot = recordProviderStatusSnapshot(queryClient, providers);
  const effectiveProviders = mergeProviderStatusSnapshots(
    currentConfig?.providers,
    snapshot.providers,
  );
  if (effectiveProviders !== snapshot.providers) {
    latestProviderStatusSnapshotByQueryClient.set(queryClient, {
      ...snapshot,
      providers: effectiveProviders,
    });
  }

  let applied = false;
  queryClient.setQueryData<ServerConfig>(serverQueryKeys.config(), (current) => {
    if (!current) return current;
    applied = true;
    return {
      ...current,
      providers: mergeProviderStatusSnapshots(current.providers, effectiveProviders),
    };
  });
  if (applied) return;

  const loadConfig =
    options?.loadConfig ??
    (async () => {
      const inFlight = providerConfigHydrationByQueryClient.get(queryClient);
      if (inFlight) return inFlight;
      // Coalesce initial stream hydration without fetchQuery's automatic cache
      // write, which would erase a newer cache writer before reconciliation.
      // Only reached while the cache holds no config, so the boot snapshot applies.
      const request = fetchInitialServerConfigShared();
      providerConfigHydrationByQueryClient.set(queryClient, request);
      try {
        return await request;
      } finally {
        providerConfigHydrationByQueryClient.delete(queryClient);
      }
    });
  const hydratedConfig = await loadConfig();
  const latestSnapshot = latestProviderStatusSnapshotByQueryClient.get(queryClient) ?? snapshot;
  queryClient.setQueryData<ServerConfig>(serverQueryKeys.config(), (current) => {
    // Hydration and another cache writer may both know about a newer probe.
    // Keep stream membership, but choose the freshest status for each instance.
    const reconciledProviders = mergeProviderStatusSnapshots(
      current?.providers,
      mergeProviderStatusSnapshots(hydratedConfig.providers, latestSnapshot.providers),
    );
    latestProviderStatusSnapshotByQueryClient.set(queryClient, {
      ...latestSnapshot,
      providers: reconciledProviders,
    });
    return { ...(current ?? hydratedConfig), providers: reconciledProviders };
  });
}

/**
 * Refreshes the config projection when the WebSocket reopens without letting
 * the response overwrite a provider snapshot that arrived while it was in flight.
 */
export async function refreshServerConfigAfterTransportOpen(
  queryClient: QueryClient,
  options?: {
    readonly loadConfig?: () => Promise<ServerConfig>;
  },
): Promise<void> {
  const configRefreshRevision = (configRefreshRevisionByQueryClient.get(queryClient) ?? 0) + 1;
  configRefreshRevisionByQueryClient.set(queryClient, configRefreshRevision);
  const providerSnapshotAtStart = latestProviderStatusSnapshotByQueryClient.get(queryClient);
  const configSnapshotAtStart = queryClient.getQueryData<ServerConfig>(serverQueryKeys.config());
  const providerRevisionAtStart = providerSnapshotAtStart?.revision ?? 0;
  latestProviderStatusSnapshotByQueryClient.set(queryClient, {
    revision: providerRevisionAtStart,
    providers: providerSnapshotAtStart?.providers ?? [],
    reconciled: false,
  });
  // A reconnect must issue a fresh projection read. fetchQuery can share an
  // older in-flight request and write its stale membership before we reconcile.
  const loadConfig = options?.loadConfig ?? (() => ensureNativeApi().server.getConfig());
  const config = await loadConfig();
  if (configRefreshRevisionByQueryClient.get(queryClient) !== configRefreshRevision) return;
  const latestProviderSnapshot = latestProviderStatusSnapshotByQueryClient.get(queryClient);
  const streamArrivedDuringRefresh =
    latestProviderSnapshot?.reconciled === true &&
    latestProviderSnapshot.revision > providerRevisionAtStart;
  const currentConfig = queryClient.getQueryData<ServerConfig>(serverQueryKeys.config());
  const providers = mergeProviderStatusSnapshots(
    configSnapshotAtStart?.providers,
    mergeProviderStatusSnapshots(
      currentConfig?.providers,
      streamArrivedDuringRefresh
        ? mergeProviderStatusSnapshots(config.providers, latestProviderSnapshot.providers)
        : mergeProviderStatusSnapshots(providerSnapshotAtStart?.providers, config.providers),
    ),
  );
  // A configuration refresh can be newer than the last stream event. Retain
  // its statuses too, without pretending a fresh stream snapshot has arrived.
  latestProviderStatusSnapshotByQueryClient.set(queryClient, {
    revision: latestProviderSnapshot?.revision ?? providerRevisionAtStart,
    providers,
    reconciled: streamArrivedDuringRefresh,
  });
  queryClient.setQueryData<ServerConfig>(serverQueryKeys.config(), {
    ...config,
    providers,
  });
}

export function serverAuthSessionQueryOptions() {
  return queryOptions({
    queryKey: serverQueryKeys.authSession(),
    queryFn: async () => {
      const api = ensureNativeApi();
      return api.server.getAuthSession();
    },
    staleTime: 15_000,
  });
}

/**
 * The execution environment (OS, arch, server version) is fixed for the life of
 * a server process, so it caches indefinitely; a restart drops the socket and
 * remounts the app, which refetches.
 */
export function serverEnvironmentQueryOptions() {
  return queryOptions({
    queryKey: serverQueryKeys.environment(),
    queryFn: async () => {
      const api = ensureNativeApi();
      return api.server.getEnvironment();
    },
    staleTime: Infinity,
  });
}

export function serverSettingsQueryOptions() {
  return queryOptions({
    queryKey: serverQueryKeys.settings(),
    queryFn: async ({ client, queryKey }) => {
      // Bound before the wait below, for the reason given in
      // fetchInitialServerConfigShared.
      const api = ensureNativeApi();
      // The settings stream may seed an empty cache at boot. A refetch always
      // asks the server: it can run before the push for the change that caused it.
      if (client.getQueryData(queryKey) === undefined) {
        const immediateSnapshot = readLatestServerSettingsSnapshot();
        if (immediateSnapshot !== null) {
          return immediateSnapshot;
        }
        const pendingStreamSnapshot = waitForInitialServerSettingsSnapshot();
        if (pendingStreamSnapshot !== null) {
          const awaitedSnapshot = await pendingStreamSnapshot;
          if (awaitedSnapshot !== null) {
            return awaitedSnapshot;
          }
        }
      }
      return api.server.getSettings();
    },
    staleTime: Infinity,
  });
}

export function serverWorktreesQueryOptions() {
  return queryOptions({
    queryKey: serverQueryKeys.worktrees(),
    queryFn: async () => {
      const api = ensureNativeApi();
      return api.server.listWorktrees();
    },
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
}

export function serverLocalServersQueryOptions(
  input:
    | boolean
    | {
        enabled?: boolean;
        refetchInterval?: number | false;
        staleTime?: number;
      } = true,
) {
  const options = typeof input === "boolean" ? { enabled: input } : input;
  const enabled = options.enabled ?? true;
  return queryOptions({
    queryKey: serverQueryKeys.localServers(),
    queryFn: async () => {
      const api = ensureNativeApi();
      return api.server.listLocalServers();
    },
    enabled,
    staleTime: options.staleTime ?? LOCAL_SERVERS_DEFAULT_STALE_TIME_MS,
    refetchInterval: enabled
      ? (options.refetchInterval ?? LOCAL_SERVERS_VISIBLE_REFETCH_INTERVAL_MS)
      : false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
}

// Sidebar project badges need a snapshot, but idle Home should not keep shelling out
// through lsof/ps; active Synara-owned runs still poll for responsive status.
export function sidebarLocalServersQueryOptions(input: {
  hasActiveProjectRun: boolean;
  hasProjects: boolean;
}) {
  const enabled = input.hasProjects || input.hasActiveProjectRun;
  return serverLocalServersQueryOptions({
    enabled,
    refetchInterval: input.hasActiveProjectRun ? LOCAL_SERVERS_VISIBLE_REFETCH_INTERVAL_MS : false,
  });
}

const STUDIO_THREAD_OUTPUTS_STALE_TIME_MS = 10_000;

/**
 * Outbox files attributed server-side to one Studio chat. Domain events invalidate this
 * query after checkpoint and non-Git file-change updates.
 */
export function studioThreadOutputsQueryOptions(input: {
  threadId: ThreadId | null;
  enabled?: boolean;
}) {
  const threadId = input.threadId;
  return queryOptions({
    queryKey: serverQueryKeys.studioThreadOutputs(threadId),
    queryFn: async () => {
      const api = ensureNativeApi();
      if (!threadId) {
        return { entries: [] };
      }
      return api.studio.listThreadOutputs({ threadId });
    },
    enabled: (input.enabled ?? true) && threadId !== null,
    staleTime: STUDIO_THREAD_OUTPUTS_STALE_TIME_MS,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    ...EXPENSIVE_READ_RETRY_OPTIONS,
  });
}

export function serverStopLocalServerMutationOptions(input: { queryClient: QueryClient }) {
  return mutationOptions({
    mutationKey: serverMutationKeys.stopLocalServer(),
    mutationFn: async (server: ServerStopLocalServerInput) => {
      const api = ensureNativeApi();
      return api.server.stopLocalServer(server);
    },
    onSettled: () => {
      void input.queryClient.invalidateQueries({ queryKey: serverQueryKeys.localServers() });
    },
  });
}

export function serverProviderUsageSnapshotQueryOptions(input: {
  provider: ProviderKind | null | undefined;
  homePath?: string | null;
  enabled?: boolean;
}) {
  return queryOptions({
    queryKey: serverQueryKeys.providerUsage(input.provider, input.homePath),
    enabled: (input.enabled ?? true) && input.provider !== null && input.provider !== undefined,
    staleTime: 30_000,
    refetchInterval: 30_000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async () => {
      if (!input.provider) return null;
      const api = ensureNativeApi();
      return api.server.getProviderUsageSnapshot({
        provider: input.provider,
        ...(input.homePath ? { homePath: input.homePath } : {}),
      });
    },
  });
}

export async function fetchAllProviderUsage(input: ServerListProviderUsageInput = {}) {
  const api = ensureNativeApi();
  return api.server.listProviderUsage(input);
}

function filterProviderUsageScope(
  data: readonly ServerProviderUsageSnapshot[],
  scope: ProviderUsageScope,
) {
  return data.filter(
    (snapshot) => (snapshot.provider === "antigravity") === (scope === "antigravity"),
  );
}

function providerUsageQueryStates(queryClient: QueryClient) {
  return (["antigravity", "other"] as const).map((scope) => {
    const queryKey = serverQueryKeys.scopedProviderUsage(scope);
    return { scope, queryKey, state: queryClient.getQueryState(queryKey) };
  });
}

export async function refreshProviderUsage(queryClient: QueryClient) {
  const queries = providerUsageQueryStates(queryClient);
  const data = await fetchAllProviderUsage({ forceRefresh: true });
  setProviderUsageQueryData(queryClient, data, queries);
}

export function setProviderUsageQueryData(
  queryClient: QueryClient,
  data: readonly ServerProviderUsageSnapshot[],
  queries = providerUsageQueryStates(queryClient),
) {
  for (const { scope, queryKey, state } of queries) {
    // A sign-in or reset can start a newer read while the full batch is pending.
    // Only replace scopes that stayed unchanged, including newly empty ones.
    if (queryClient.getQueryState(queryKey) !== state) continue;
    void queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData(queryKey, filterProviderUsageScope(data, scope));
  }
}

export async function consumeCodexResetCredit(input: ServerConsumeCodexResetCreditInput) {
  const api = ensureNativeApi();
  return api.server.consumeCodexResetCredit(input);
}

/** Provider enablement changes alter the membership of the batch and invalidate any
 * provider-scoped result that may otherwise survive after a provider is disabled. */
export async function invalidateProviderUsageQueries(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: serverQueryKeys.allProviderUsage() }),
    queryClient.invalidateQueries({ queryKey: serverQueryKeys.providerUsageRoot() }),
  ]);
}

// Local profile + shareable-card core statistics. The client passes its own fixed
// UTC offset; all metrics are computed from Synara's local DB projections.
export function serverProfileStatsQueryOptions(input: { enabled?: boolean } = {}) {
  const utcOffsetMinutes = -new Date().getTimezoneOffset();
  return queryOptions({
    queryKey: serverQueryKeys.profileStats(utcOffsetMinutes),
    enabled: input.enabled ?? true,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async () => {
      const api = ensureNativeApi();
      return api.stats.getProfileStats({
        utcOffsetMinutes,
      });
    },
  });
}

// DB-backed token totals and token heatmap, split from core stats so the Profile
// page can paint first and upgrade token-only surfaces later.
export function serverProfileTokenStatsQueryOptions(input: { enabled?: boolean } = {}) {
  const utcOffsetMinutes = -new Date().getTimezoneOffset();
  return queryOptions({
    queryKey: serverQueryKeys.profileTokenStats(utcOffsetMinutes),
    enabled: input.enabled ?? true,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async () => {
      const api = ensureNativeApi();
      return api.stats.getProfileTokenStats({
        utcOffsetMinutes,
      });
    },
  });
}

// Inbox recap of one window (a working day and its slots), from Synara's local DB. A recap
// generated after its window ended is final and stays fresh. Anything earlier is refetched,
// including yesterday's entry when it is the one "today" left behind after the day rolled
// over (same window, same key). The current window refreshes while the Inbox is open.
export function serverRecapQueryOptions(
  input: StatsGetRecapInput,
  options: { enabled?: boolean; live?: boolean } = {},
) {
  const live = options.live ?? true;
  const windowEndMs = Date.parse(input.to);
  return queryOptions({
    queryKey: serverQueryKeys.recap(input),
    enabled: options.enabled ?? true,
    staleTime: (query) => {
      const generatedAtMs = Date.parse(query.state.data?.generatedAt ?? "");
      if (generatedAtMs >= windowEndMs) return Number.POSITIVE_INFINITY;
      return live ? 60_000 : 0;
    },
    // Opening the Inbox always shows today's latest numbers.
    refetchOnMount: live ? "always" : true,
    // Recover from exhausted transport capacity while the Inbox is still open.
    refetchInterval: (query) =>
      expensiveReadErrorRefetchInterval(query) || (live ? 5 * 60_000 : false),
    refetchOnWindowFocus: false,
    // A transient read failure must not strand the recap until its next five-minute poll.
    // Capacity is retried by the transport; permanent host verdicts stay actionable.
    retry: (failureCount, error) => {
      const failure = error as { code?: unknown; retryable?: unknown } | null;
      return (
        failure?.code !== "FEATURE_UNAVAILABLE" &&
        failure?.retryable !== false &&
        shouldRetryExpensiveRead(failureCount, error)
      );
    },
    retryDelay: expensiveReadRetryDelay,
    queryFn: async () => ensureNativeApi().stats.getRecap(input),
  });
}

// Usage analytics for Settings → Usage → Analytics. A window that ends in the past
// never changes; the current one refreshes while the tab is open.
export function serverUsageAnalyticsQueryOptions(
  input: StatsGetUsageAnalyticsInput,
  options: { enabled?: boolean } = {},
) {
  return queryOptions({
    queryKey: serverQueryKeys.usageAnalytics(input),
    enabled: options.enabled ?? true,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: false,
    placeholderData: (previous) => previous,
    retry: shouldRetryExpensiveRead,
    retryDelay: expensiveReadRetryDelay,
    queryFn: async () => ensureNativeApi().stats.getUsageAnalytics(input),
  });
}

// All surfaces share these two queries so Antigravity's CLI cannot delay other quotas.
export function serverAllProviderUsageQueryOptions({
  enabled = true,
  scope,
}: {
  enabled?: boolean;
  scope: ProviderUsageScope;
}) {
  return queryOptions({
    queryKey: serverQueryKeys.scopedProviderUsage(scope),
    enabled,
    staleTime: 60_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async () => {
      const data = await fetchAllProviderUsage(
        scope === "antigravity" ? { provider: "antigravity" } : { excludeProvider: "antigravity" },
      );
      // Older remote hosts can ignore excludeProvider. Keep each cache scoped.
      return filterProviderUsageScope(data, scope);
    },
  });
}

export function useAllProviderUsage(enabled = true) {
  const other = useQuery(serverAllProviderUsageQueryOptions({ enabled, scope: "other" }));
  const antigravity = useQuery(
    serverAllProviderUsageQueryOptions({ enabled, scope: "antigravity" }),
  );
  const data = useMemo(() => {
    if (!other.data && !antigravity.data) return undefined;
    return [...(other.data ?? []), ...(antigravity.data ?? [])].map((snapshot) => {
      const failed = snapshot.provider === "antigravity" ? antigravity.isError : other.isError;
      return failed ? { ...snapshot, stale: true } : snapshot;
    });
  }, [other.data, other.isError, antigravity.data, antigravity.isError]);
  return {
    data,
    isPending: other.isPending || antigravity.isPending,
    isFetching: other.isFetching || antigravity.isFetching,
  };
}
