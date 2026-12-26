import type { ProviderListModelsInput, ProviderListModelsResult } from "@synara/contracts";
import { Cause, Deferred, Effect, Exit, Option, type Scope } from "effect";

import { ProviderAdapterRequestError } from "./Errors.ts";
import { fingerprintProviderProcessEnvironment } from "./providerProcessEnv.ts";

export const PROVIDER_MODEL_DISCOVERY_FRESH_TTL_MS = 30 * 60_000;
const MANUAL_REFRESH_MIN_INTERVAL_MS = 60_000;
export const PROVIDER_MODEL_DISCOVERY_STALE_TTL_MS = 24 * 60 * 60_000;
export const PROVIDER_MODEL_DISCOVERY_FAILURE_TTL_MS = 30_000;
/** Some adapters (Pi, OpenCode CLI) have no timeout; stay under the 60s WebSocket RPC timeout so the client sees a real error. */
export const PROVIDER_MODEL_DISCOVERY_TIMEOUT_MS = 45_000;
export const PROVIDER_MODEL_DISCOVERY_CACHE_MAX_ENTRIES = 64;

export interface ProviderModelDiscoveryCacheKey {
  readonly provider: ProviderListModelsInput["provider"];
  readonly instanceId: string | null;
  readonly binaryPath: string | null;
  readonly homePath: string | null;
  readonly shadowHomePath: string | null;
  readonly accountId: string | null;
  readonly apiEndpoint: string | null;
  readonly agentDir: string | null;
  readonly serverUrl: string | null;
  readonly serverPasswordKey: string | null;
  readonly experimentalWebSockets: boolean;
  readonly environmentKey: string | null;
  readonly cwd: string | null;
  readonly runtimeVersion?: string | null;
  readonly configFingerprint?: string | null;
}

function hashCacheComponent(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function environmentFingerprint(
  provider: ProviderListModelsInput["provider"],
  environment: Readonly<Record<string, string>> | undefined,
): string | null {
  if (!environment || Object.keys(environment).length === 0) {
    return null;
  }
  if (provider === "devin") {
    // Legacy Devin keys can alias different profile environments. Let them miss
    // and refresh instead of reusing a catalog under the old fingerprint.
    return fingerprintProviderProcessEnvironment(environment);
  }
  return JSON.stringify(
    Object.entries(environment)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([name, value]) => [name, hashCacheComponent(value)]),
  );
}

export interface ProviderModelDiscoveryCache<E> {
  readonly lookup: (
    key: ProviderModelDiscoveryCacheKey,
    discover: Effect.Effect<ProviderListModelsResult, E>,
    refresh?: ProviderListModelsInput["refresh"],
  ) => Effect.Effect<ProviderListModelsResult, E | ProviderAdapterRequestError>;
  readonly clear: () => void;
  readonly size: () => number;
}

interface CatalogEntry {
  readonly result: ProviderListModelsResult;
  readonly storedAt: number;
}

interface FailureEntry {
  readonly exit: Exit.Exit<ProviderListModelsResult, unknown>;
  readonly storedAt: number;
}

type DiscoveryExit<E> = Exit.Exit<ProviderListModelsResult, E | ProviderAdapterRequestError>;

export function providerModelDiscoveryCacheKey(
  input: ProviderListModelsInput,
): ProviderModelDiscoveryCacheKey {
  return {
    provider: input.provider,
    instanceId: input.instanceId ?? null,
    binaryPath: input.binaryPath ?? null,
    homePath: input.homePath ?? null,
    shadowHomePath: input.shadowHomePath ?? null,
    accountId: input.accountId ?? null,
    apiEndpoint: input.apiEndpoint ?? null,
    agentDir: input.agentDir ?? null,
    serverUrl: input.serverUrl ?? null,
    serverPasswordKey: input.serverPassword ? hashCacheComponent(input.serverPassword) : null,
    experimentalWebSockets: input.experimentalWebSockets === true,
    environmentKey: environmentFingerprint(input.provider, input.environment),
    cwd: input.cwd ?? null,
  };
}

/** Field order is the on-disk format of the persisted catalog; older snapshots simply miss and rediscover. */
export const serializeProviderModelDiscoveryCacheKey = (
  key: ProviderModelDiscoveryCacheKey,
): string =>
  JSON.stringify([
    key.provider,
    key.instanceId,
    key.binaryPath,
    key.homePath,
    key.shadowHomePath,
    key.accountId,
    key.apiEndpoint,
    key.agentDir,
    key.serverUrl,
    key.serverPasswordKey,
    key.experimentalWebSockets,
    key.environmentKey,
    key.cwd,
    ...(key.runtimeVersion !== undefined ? [key.runtimeVersion] : []),
    ...(key.configFingerprint !== undefined ? [key.configFingerprint] : []),
  ]);

const isUsableCatalog = (result: ProviderListModelsResult): boolean =>
  result.models.length > 0 && result.error === undefined && result.degraded !== true;

export interface PersistedModelCatalogEntryInput {
  readonly key: string;
  readonly result: ProviderListModelsResult;
  readonly storedAt: number;
}

export function makeProviderModelDiscoveryCache<E>(options?: {
  readonly scope?: Scope.Scope;
  readonly now?: () => number;
  readonly freshTtlMs?: number;
  readonly staleTtlMs?: number;
  readonly failureTtlMs?: number;
  readonly timeoutMs?: number;
  readonly maxEntries?: number;
  readonly persistedCatalogs?: ReadonlyArray<PersistedModelCatalogEntryInput>;
  readonly onCatalogsChanged?: (entries: ReadonlyArray<PersistedModelCatalogEntryInput>) => void;
}): ProviderModelDiscoveryCache<E> {
  const now = options?.now ?? (() => Date.now());
  const freshTtlMs = options?.freshTtlMs ?? PROVIDER_MODEL_DISCOVERY_FRESH_TTL_MS;
  const staleTtlMs = options?.staleTtlMs ?? PROVIDER_MODEL_DISCOVERY_STALE_TTL_MS;
  const failureTtlMs = options?.failureTtlMs ?? PROVIDER_MODEL_DISCOVERY_FAILURE_TTL_MS;
  const timeoutMs = options?.timeoutMs ?? PROVIDER_MODEL_DISCOVERY_TIMEOUT_MS;
  const maxEntries = options?.maxEntries ?? PROVIDER_MODEL_DISCOVERY_CACHE_MAX_ENTRIES;

  const catalogs = new Map<string, CatalogEntry>();
  const failures = new Map<string, FailureEntry>();
  const inflight = new Map<string, Deferred.Deferred<ProviderListModelsResult, unknown>>();

  const emitCatalogsChanged = () => {
    try {
      options?.onCatalogsChanged?.(
        [...catalogs.entries()].map(([key, entry]) => ({
          key,
          result: entry.result,
          storedAt: entry.storedAt,
        })),
      );
    } catch {
      // A throwing listener must not strand the deferred waiters that applyExit resolves right after this call.
    }
  };

  const bootedAt = now();
  let droppedPersisted = false;
  for (const entry of options?.persistedCatalogs ?? []) {
    if (!isUsableCatalog(entry.result) || bootedAt - entry.storedAt > staleTtlMs) {
      droppedPersisted = true;
      continue;
    }
    catalogs.set(entry.key, { result: entry.result, storedAt: entry.storedAt });
    while (catalogs.size > maxEntries) {
      const oldest = catalogs.keys().next().value;
      if (oldest === undefined) break;
      catalogs.delete(oldest);
      droppedPersisted = true;
    }
  }
  if (droppedPersisted) emitCatalogsChanged();

  const readCatalog = (serialized: string, at: number): CatalogEntry | undefined => {
    const entry = catalogs.get(serialized);
    if (entry === undefined) return undefined;
    if (at - entry.storedAt > staleTtlMs) {
      catalogs.delete(serialized);
      emitCatalogsChanged();
      return undefined;
    }
    return entry;
  };

  const readFailure = (serialized: string, at: number): FailureEntry | undefined => {
    const entry = failures.get(serialized);
    if (entry === undefined) return undefined;
    if (at - entry.storedAt > failureTtlMs) {
      failures.delete(serialized);
      return undefined;
    }
    return entry;
  };

  const storeCatalog = (serialized: string, result: ProviderListModelsResult, at: number) => {
    failures.delete(serialized);
    catalogs.delete(serialized);
    catalogs.set(serialized, { result: { ...result, cached: false }, storedAt: at });
    while (catalogs.size > maxEntries) {
      const oldest = catalogs.keys().next().value;
      if (oldest === undefined) break;
      catalogs.delete(oldest);
    }
    emitCatalogsChanged();
  };

  const storeFailure = (
    serialized: string,
    exit: Exit.Exit<ProviderListModelsResult, unknown>,
    at: number,
  ) => {
    failures.set(serialized, { exit, storedAt: at });
    while (failures.size > maxEntries) {
      const oldest = failures.keys().next().value;
      if (oldest === undefined) break;
      failures.delete(oldest);
    }
  };

  const applyExit = (serialized: string, exit: DiscoveryExit<E>) => {
    const at = now();
    if (Exit.isSuccess(exit) && isUsableCatalog(exit.value)) {
      storeCatalog(serialized, exit.value, at);
      return;
    }
    if (
      Exit.isSuccess(exit) &&
      exit.value.error === undefined &&
      exit.value.degraded !== true &&
      catalogs.delete(serialized)
    ) {
      emitCatalogsChanged();
    }
    storeFailure(serialized, exit, at);
  };

  const startDiscovery = (
    key: ProviderModelDiscoveryCacheKey,
    serialized: string,
    discover: Effect.Effect<ProviderListModelsResult, E>,
  ): Effect.Effect<Deferred.Deferred<ProviderListModelsResult, unknown>> =>
    Effect.gen(function* () {
      const existing = inflight.get(serialized);
      if (existing !== undefined) return existing;
      const deferred = yield* Deferred.make<ProviderListModelsResult, unknown>();
      inflight.set(serialized, deferred);
      const run = discover.pipe(
        Effect.timeoutOption(timeoutMs),
        Effect.flatMap((result) =>
          Option.isSome(result)
            ? Effect.succeed(result.value)
            : Effect.fail(
                new ProviderAdapterRequestError({
                  provider: key.provider,
                  method: "models/list",
                  detail: `Model discovery timed out after ${Math.round(timeoutMs / 1000)}s.`,
                }),
              ),
        ),
      );
      const fiber = yield* options?.scope
        ? Effect.forkIn(run, options.scope)
        : Effect.forkDetach(run);
      // A closing scope can interrupt the child before it starts, so observe the fiber itself to settle every waiter.
      fiber.addObserver((exit) => {
        inflight.delete(serialized);
        if (Exit.isSuccess(exit) || !Cause.hasInterruptsOnly(exit.cause)) {
          applyExit(serialized, exit);
        }
        Deferred.doneUnsafe(deferred, exit);
      });
      return deferred;
    }).pipe(Effect.uninterruptible);

  const retainLastGoodCatalog = (serialized: string, result: ProviderListModelsResult) => {
    if (result.degraded !== true) return result;
    const entry = readCatalog(serialized, now());
    return entry === undefined ? result : { ...entry.result, cached: true };
  };

  const awaitDiscovery = (
    serialized: string,
    deferred: Deferred.Deferred<ProviderListModelsResult, unknown>,
  ): Effect.Effect<ProviderListModelsResult, E | ProviderAdapterRequestError> =>
    Deferred.await(deferred).pipe(
      Effect.map((result) => retainLastGoodCatalog(serialized, result)),
    ) as Effect.Effect<ProviderListModelsResult, E | ProviderAdapterRequestError>;

  const lookup: ProviderModelDiscoveryCache<E>["lookup"] = (key, discover, refresh) =>
    Effect.gen(function* () {
      const serialized = serializeProviderModelDiscoveryCacheKey(key);
      const at = now();
      const entry = readCatalog(serialized, at);
      const failure = readFailure(serialized, at);
      if (refresh !== undefined) {
        const pending = inflight.get(serialized);
        if (pending !== undefined) return yield* awaitDiscovery(serialized, pending);
        if (failure !== undefined) {
          return retainLastGoodCatalog(serialized, yield* failure.exit as DiscoveryExit<E>);
        }
        const freshWindow = refresh === "now" ? MANUAL_REFRESH_MIN_INTERVAL_MS : freshTtlMs;
        if (entry !== undefined && at - entry.storedAt <= freshWindow) {
          return { ...entry.result, cached: true };
        }
        return yield* awaitDiscovery(serialized, yield* startDiscovery(key, serialized, discover));
      }
      if (entry !== undefined) {
        if (at - entry.storedAt <= freshTtlMs) {
          return { ...entry.result, cached: true };
        }
        if (failure === undefined) {
          yield* startDiscovery(key, serialized, discover);
        }
        return { ...entry.result, cached: true };
      }
      const pending = inflight.get(serialized);
      if (pending !== undefined) {
        return yield* awaitDiscovery(serialized, pending);
      }
      if (failure !== undefined) {
        return retainLastGoodCatalog(serialized, yield* failure.exit as DiscoveryExit<E>);
      }
      const deferred = yield* startDiscovery(key, serialized, discover);
      return yield* awaitDiscovery(serialized, deferred);
    });

  return {
    lookup,
    clear: () => {
      const hadCatalogs = catalogs.size > 0;
      catalogs.clear();
      failures.clear();
      if (hadCatalogs) emitCatalogsChanged();
    },
    size: () => catalogs.size,
  };
}
