// FILE: providerModelDiscoveryCache.test.ts
// Purpose: Locks the shared model discovery cache semantics: fresh hits,
//          stale-while-revalidate, single-flight, project isolation, failure
//          replay, the timeout ceiling, and detachment from caller interrupts.
// Layer: Server provider tests

import type { ProviderListModelsResult } from "@synara/contracts";
import { Deferred, Effect, Exit, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import { ProviderAdapterRequestError } from "./Errors.ts";
import {
  makeProviderModelDiscoveryCache,
  type PersistedModelCatalogEntryInput,
  type ProviderModelDiscoveryCacheKey,
  providerModelDiscoveryCacheKey,
  serializeProviderModelDiscoveryCacheKey,
} from "./providerModelDiscoveryCache.ts";

const KEY: ProviderModelDiscoveryCacheKey = {
  provider: "opencode",
  instanceId: null,
  binaryPath: "/bin/opencode",
  homePath: null,
  shadowHomePath: null,
  accountId: null,
  apiEndpoint: null,
  agentDir: null,
  serverUrl: null,
  serverPasswordKey: null,
  experimentalWebSockets: false,
  environmentKey: null,
  cwd: "/repo/a",
};

const CATALOG: ProviderListModelsResult = {
  models: [{ slug: "gpt-5", name: "GPT-5" }],
  source: "opencode-cli",
  cached: false,
};

const failure = (detail: string) =>
  new ProviderAdapterRequestError({ provider: "opencode", method: "models/list", detail });

function makeClock(start = 1_000_000) {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("makeProviderModelDiscoveryCache", () => {
  it("serves a fresh catalog without re-running discovery", async () => {
    const clock = makeClock();
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>({
      now: clock.now,
    });
    let calls = 0;
    const discover = Effect.sync(() => {
      calls += 1;
      return CATALOG;
    });

    const first = await Effect.runPromise(cache.lookup(KEY, discover));
    clock.advance(60_000);
    const second = await Effect.runPromise(cache.lookup(KEY, discover));

    expect(first).toEqual({ ...CATALOG, cached: false });
    expect(second).toEqual({ ...CATALOG, cached: true });
    expect(calls).toBe(1);
  });

  it("serves a stale catalog immediately and revalidates in the background", async () => {
    const clock = makeClock();
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>({
      now: clock.now,
      freshTtlMs: 1_000,
    });
    const refreshed: ProviderListModelsResult = {
      models: [{ slug: "gpt-6", name: "GPT-6" }],
      source: "opencode-cli",
      cached: false,
    };
    const refreshGate = Deferred.makeUnsafe<void>();
    let calls = 0;
    const discover = Effect.gen(function* () {
      calls += 1;
      if (calls === 1) return CATALOG;
      yield* Deferred.await(refreshGate);
      return refreshed;
    });

    await Effect.runPromise(cache.lookup(KEY, discover));
    clock.advance(5_000);
    const stale = await Effect.runPromise(cache.lookup(KEY, discover));

    expect(stale.models).toEqual(CATALOG.models);
    expect(stale.cached).toBe(true);
    // The stale read must finish while discovery is still blocked. Wait for
    // its detached start, then join completion rather than assuming a timer
    // tick has also committed the refreshed catalog on a busy runner.
    await expect.poll(() => calls).toBe(2);
    Deferred.doneUnsafe(refreshGate, Effect.void);
    await Effect.runPromise(cache.lookup(KEY, discover, "if-stale"));
    const afterRefresh = await Effect.runPromise(cache.lookup(KEY, discover));
    expect(afterRefresh.models).toEqual(refreshed.models);
    expect(calls).toBe(2);
  });

  it("single-flights concurrent discovery for the same key", async () => {
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>();
    const gate = Deferred.makeUnsafe<void>();
    let calls = 0;
    const discover = Effect.gen(function* () {
      calls += 1;
      yield* Deferred.await(gate);
      return CATALOG;
    });

    const results = Effect.runPromise(
      Effect.all([cache.lookup(KEY, discover), cache.lookup(KEY, discover)], {
        concurrency: "unbounded",
      }),
    );
    await flush();
    Deferred.doneUnsafe(gate, Effect.void);
    const [first, second] = await results;

    expect(calls).toBe(1);
    expect(first.models).toEqual(CATALOG.models);
    expect(second.models).toEqual(CATALOG.models);
  });

  it("delivers the refreshed catalog to an interactive reader without a second read", async () => {
    const clock = makeClock();
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>({ now: clock.now });
    await Effect.runPromise(cache.lookup(KEY, Effect.succeed(CATALOG)));
    clock.advance(31 * 60_000);
    const updated = { ...CATALOG, models: [{ slug: "new-model", name: "New model" }] };

    expect(await Effect.runPromise(cache.lookup(KEY, Effect.succeed(updated), "if-stale"))).toEqual(
      updated,
    );
  });

  it("deduplicates manual refreshes and bounds repeated clicks without deleting the catalog", async () => {
    const clock = makeClock();
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>({ now: clock.now });
    await Effect.runPromise(cache.lookup(KEY, Effect.succeed(CATALOG)));
    clock.advance(61_000);
    const gate = Deferred.makeUnsafe<void>();
    const updated = { ...CATALOG, models: [{ slug: "new-model", name: "New model" }] };
    let calls = 0;
    const discover = Effect.gen(function* () {
      calls += 1;
      yield* Deferred.await(gate);
      return updated;
    });
    const requests = Effect.runPromise(
      Effect.all([cache.lookup(KEY, discover, "now"), cache.lookup(KEY, discover, "now")], {
        concurrency: "unbounded",
      }),
    );
    // Detached discovery may start after the next timer tick on a busy runner.
    await expect.poll(() => calls).toBe(1);
    expect((await Effect.runPromise(cache.lookup(KEY, discover))).models).toEqual(CATALOG.models);
    Deferred.doneUnsafe(gate, Effect.void);
    expect((await requests).map((result) => result.models)).toEqual([
      updated.models,
      updated.models,
    ]);
    await Effect.runPromise(cache.lookup(KEY, discover, "now"));
    expect(calls).toBe(1);
    clock.advance(61_000);
    await Effect.runPromise(cache.lookup(KEY, discover, "now"));
    expect(calls).toBe(2);
  });

  it("backs off failed manual refreshes and retains the last good catalog", async () => {
    const clock = makeClock();
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>({ now: clock.now });
    await Effect.runPromise(cache.lookup(KEY, Effect.succeed(CATALOG)));
    clock.advance(61_000);
    let calls = 0;
    const discover = Effect.suspend(() => {
      calls += 1;
      return Effect.fail(failure("temporarily unavailable"));
    });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(Exit.isFailure(await Effect.runPromiseExit(cache.lookup(KEY, discover, "now")))).toBe(
        true,
      );
    }
    expect(calls).toBe(1);
    expect((await Effect.runPromise(cache.lookup(KEY, discover))).models).toEqual(CATALOG.models);
  });

  it.each([false, true])("isolates a new cwd for concurrent callers (fails: %s)", async (fails) => {
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>();
    await Effect.runPromise(cache.lookup(KEY, Effect.succeed(CATALOG)));
    const gate = Deferred.makeUnsafe<void>();
    const otherCatalog = { ...CATALOG, models: [{ slug: "project-b", name: "Project B" }] };
    let calls = 0;
    let completed = 0;
    const discover = Effect.gen(function* () {
      calls += 1;
      yield* Deferred.await(gate);
      return yield* fails
        ? Effect.fail(failure("project B unavailable"))
        : Effect.succeed(otherCatalog);
    });
    const lookup = () =>
      Effect.runPromiseExit(cache.lookup({ ...KEY, cwd: "/repo/b" }, discover)).then((exit) => {
        completed += 1;
        return exit;
      });
    const first = lookup();
    await flush();
    const second = lookup();
    await flush();
    const completedBeforeDiscovery = completed;
    Deferred.doneUnsafe(gate, Effect.void);
    const results = await Promise.all([first, second]);

    expect(completedBeforeDiscovery).toBe(0);
    expect(calls).toBe(1);
    for (const result of results) {
      expect(Exit.isFailure(result)).toBe(fails);
      if (Exit.isSuccess(result)) expect(result.value).toEqual(otherCatalog);
    }
  });

  it("does not reuse a catalog from a different binary path", async () => {
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>();
    let calls = 0;
    const discover = Effect.sync(() => {
      calls += 1;
      return CATALOG;
    });

    await Effect.runPromise(cache.lookup(KEY, discover));
    const other = await Effect.runPromise(
      cache.lookup({ ...KEY, binaryPath: "/other/opencode" }, discover),
    );

    expect(other.cached).toBe(false);
    expect(calls).toBe(2);
  });

  it("does not reuse a catalog after the provider config file changes", async () => {
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>();
    const renamed = { ...CATALOG, models: [{ slug: "renamed-model", name: "Renamed model" }] };
    let calls = 0;
    const discover = Effect.sync(() => {
      calls += 1;
      return calls === 1 ? CATALOG : renamed;
    });

    // Same key, same fingerprint: the fresh window still serves the cache.
    await Effect.runPromise(cache.lookup({ ...KEY, configFingerprint: "config-v1" }, discover));
    const cachedRead = await Effect.runPromise(
      cache.lookup({ ...KEY, configFingerprint: "config-v1" }, discover),
    );
    expect(cachedRead.cached).toBe(true);
    expect(calls).toBe(1);

    // The config file changed, so a new fingerprint must miss and rediscover.
    const refreshed = await Effect.runPromise(
      cache.lookup({ ...KEY, configFingerprint: "config-v2" }, discover),
    );
    expect(refreshed.models).toEqual(renamed.models);
    expect(refreshed.cached).toBe(false);
    expect(calls).toBe(2);
  });

  it("replays a failure briefly instead of re-spawning discovery", async () => {
    const clock = makeClock();
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>({
      now: clock.now,
      failureTtlMs: 1_000,
    });
    let calls = 0;
    const discover = Effect.suspend(() => {
      calls += 1;
      return Effect.fail(failure("opencode missing"));
    });

    const first = await Effect.runPromiseExit(cache.lookup(KEY, discover));
    const replayed = await Effect.runPromiseExit(cache.lookup(KEY, discover));
    clock.advance(2_000);
    await Effect.runPromiseExit(cache.lookup(KEY, discover));

    expect(Exit.isFailure(first)).toBe(true);
    expect(Exit.isFailure(replayed)).toBe(true);
    expect(calls).toBe(2);
  });

  it("replays error-tagged catalogs briefly before retrying", async () => {
    const clock = makeClock();
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>({
      now: clock.now,
      failureTtlMs: 1_000,
    });
    const degraded: ProviderListModelsResult = {
      models: [{ slug: "static", name: "Static" }],
      source: "devin.static",
      cached: false,
      error: "Devin CLI failed",
    };
    let calls = 0;
    const discover = Effect.sync(() => {
      calls += 1;
      return calls === 1 ? degraded : CATALOG;
    });

    const first = await Effect.runPromise(cache.lookup(KEY, discover));
    const replayed = await Effect.runPromise(cache.lookup(KEY, discover));
    clock.advance(2_000);
    const recovered = await Effect.runPromise(cache.lookup(KEY, discover));

    expect(first.error).toBe("Devin CLI failed");
    expect(replayed.error).toBe("Devin CLI failed");
    expect(calls).toBe(2);
    expect(recovered.models).toEqual(CATALOG.models);
    expect(cache.size()).toBe(1);
  });

  it("retries a fallback catalog after the failure window without persisting it", async () => {
    const clock = makeClock();
    const snapshots: Array<ReadonlyArray<PersistedModelCatalogEntryInput>> = [];
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>({
      now: clock.now,
      failureTtlMs: 1_000,
      onCatalogsChanged: (entries) => snapshots.push(entries),
    });
    const fallback = {
      ...CATALOG,
      models: [{ slug: "fallback", name: "Fallback" }],
      degraded: true,
    };
    let calls = 0;
    const discover = Effect.sync(() => (++calls === 1 ? fallback : CATALOG));

    expect(await Effect.runPromise(cache.lookup(KEY, discover))).toEqual(fallback);
    expect(await Effect.runPromise(cache.lookup(KEY, discover))).toEqual(fallback);
    expect(snapshots).toEqual([]);
    expect(cache.size()).toBe(0);
    clock.advance(1_001);
    expect(await Effect.runPromise(cache.lookup(KEY, discover))).toEqual(CATALOG);
    expect(calls).toBe(2);
    expect(snapshots.at(-1)?.[0]?.result).toEqual(CATALOG);
  });

  it.each(["if-stale", "now"] as const)(
    "keeps the last good catalog through degraded %s refreshes and cooldown",
    async (refresh) => {
      const clock = makeClock();
      const snapshots: Array<ReadonlyArray<PersistedModelCatalogEntryInput>> = [];
      const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>({
        now: clock.now,
        freshTtlMs: 1_000,
        failureTtlMs: 10_000,
        onCatalogsChanged: (entries) => snapshots.push(entries),
      });
      await Effect.runPromise(cache.lookup(KEY, Effect.succeed(CATALOG)));
      clock.advance(61_000);
      let calls = 0;
      const discover = Effect.sync(() => {
        calls += 1;
        return { ...CATALOG, models: [], degraded: true };
      });

      const expected = { ...CATALOG, cached: true };
      expect(await Effect.runPromise(cache.lookup(KEY, discover, refresh))).toEqual(expected);
      expect(await Effect.runPromise(cache.lookup(KEY, discover, refresh))).toEqual(expected);
      expect(await Effect.runPromise(cache.lookup(KEY, discover))).toEqual(expected);
      expect(calls).toBe(1);
      expect(snapshots).toHaveLength(1);
      expect(cache.size()).toBe(1);
      clock.advance(10_001);
      expect(await Effect.runPromise(cache.lookup(KEY, Effect.succeed(CATALOG), refresh))).toEqual(
        CATALOG,
      );
    },
  );

  it.each(["rejected", "degraded"])(
    "honors cooldown after a %s refresh with a stale catalog",
    async (kind) => {
      const clock = makeClock();
      const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>({
        now: clock.now,
        freshTtlMs: 1_000,
        failureTtlMs: 10_000,
      });
      let calls = 0;
      const discover = Effect.suspend(() => {
        calls += 1;
        if (calls === 1) return Effect.succeed(CATALOG);
        return kind === "rejected"
          ? Effect.fail(failure("flaky"))
          : Effect.succeed({ ...CATALOG, models: [], error: "flaky" });
      });

      await Effect.runPromise(cache.lookup(KEY, discover));
      clock.advance(5_000);
      await Effect.runPromise(cache.lookup(KEY, discover));
      await flush();
      const results = await Effect.runPromise(
        Effect.all([cache.lookup(KEY, discover), cache.lookup(KEY, discover)], {
          concurrency: "unbounded",
        }),
      );
      await flush();
      expect(results).toEqual(Array(2).fill({ ...CATALOG, cached: true }));
      expect(calls).toBe(2);

      clock.advance(10_001);
      await Effect.runPromise(cache.lookup(KEY, discover));
      await flush();
      expect(calls).toBe(3);
    },
  );

  it("replaces a stale catalog with an authoritative empty response and replays it briefly", async () => {
    const clock = makeClock();
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>({
      now: clock.now,
      freshTtlMs: 1_000,
      failureTtlMs: 10_000,
    });
    const empty = { ...CATALOG, models: [] };
    let calls = 0;
    const discover = Effect.gen(function* () {
      calls += 1;
      if (calls !== 2) return CATALOG;
      yield* Effect.sleep(20);
      return empty;
    });
    await Effect.runPromise(cache.lookup(KEY, discover));
    clock.advance(5_000);
    await Effect.runPromise(cache.lookup(KEY, discover));
    // A timer turn does not prove detached revalidation has finished.
    await expect.poll(() => cache.size()).toBe(0);
    const results = await Effect.runPromise(
      Effect.all([cache.lookup(KEY, discover), cache.lookup(KEY, discover)], {
        concurrency: "unbounded",
      }),
    );
    expect(results).toEqual([empty, empty]);
    expect(calls).toBe(2);

    clock.advance(10_001);
    expect(await Effect.runPromise(cache.lookup(KEY, discover))).toEqual(CATALOG);
    expect(calls).toBe(3);
  });

  it("fails with a request error when discovery exceeds the timeout ceiling", async () => {
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>({
      timeoutMs: 10,
    });
    const discover = Effect.never as Effect.Effect<
      ProviderListModelsResult,
      ProviderAdapterRequestError
    >;

    const exit = await Effect.runPromiseExit(cache.lookup(KEY, discover));

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(String(exit.cause)).toContain("timed out");
    }
  });

  it("completes discovery for other waiters when the first caller is interrupted", async () => {
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>();
    const gate = Deferred.makeUnsafe<void>();
    let calls = 0;
    const discover = Effect.gen(function* () {
      calls += 1;
      yield* Deferred.await(gate);
      return CATALOG;
    });

    const firstFiber = Effect.runFork(cache.lookup(KEY, discover));
    await flush();
    const second = Effect.runPromise(cache.lookup(KEY, discover));
    await flush();
    await Effect.runPromise(Fiber.interrupt(firstFiber));
    Deferred.doneUnsafe(gate, Effect.void);

    await expect(second).resolves.toMatchObject({ models: CATALOG.models });
    expect(calls).toBe(1);
    expect(cache.size()).toBe(1);
  });

  it("evicts the least recently stored catalogs beyond maxEntries", async () => {
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>({ maxEntries: 2 });
    const discover = Effect.succeed(CATALOG);

    await Effect.runPromise(cache.lookup({ ...KEY, cwd: "/1" }, discover));
    await Effect.runPromise(cache.lookup({ ...KEY, cwd: "/2" }, discover));
    await Effect.runPromise(cache.lookup({ ...KEY, cwd: "/3" }, discover));
    await flush();

    expect(cache.size()).toBe(2);
  });

  it("serves a hydrated catalog without running discovery", async () => {
    const clock = makeClock();
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>({
      now: clock.now,
      persistedCatalogs: [
        {
          key: serializeProviderModelDiscoveryCacheKey(KEY),
          result: CATALOG,
          storedAt: clock.now() - 60_000,
        },
      ],
    });
    let calls = 0;
    const discover = Effect.sync(() => {
      calls += 1;
      return CATALOG;
    });

    const result = await Effect.runPromise(cache.lookup(KEY, discover));

    expect(result).toEqual({ ...CATALOG, cached: true });
    expect(calls).toBe(0);
  });

  it("keeps Devin profile keys stable across variable ordering and empty environments", () => {
    const input = { provider: "devin" as const };
    expect(providerModelDiscoveryCacheKey({ ...input, environment: {} })).toEqual(
      providerModelDiscoveryCacheKey(input),
    );
    expect(
      providerModelDiscoveryCacheKey({
        ...input,
        environment: { DEVIN_TEST: "first", PATH: "bin" },
      }),
    ).toEqual(
      providerModelDiscoveryCacheKey({
        ...input,
        environment: { PATH: "bin", DEVIN_TEST: "first" },
      }),
    );
  });

  it("ignores a legacy Devin environment key and reuses the replacement after hydration", async () => {
    const clock = makeClock();
    const input = {
      provider: "devin" as const,
      environment: { DEVIN_TEST_SCOPE: "fixture-1pklqcv" },
    };
    const key = providerModelDiscoveryCacheKey(input);
    const legacyKey = serializeProviderModelDiscoveryCacheKey({
      ...key,
      environmentKey: '[["DEVIN_TEST_SCOPE","1mrkmj7"]]',
    });
    const original = { key: legacyKey, result: CATALOG, storedAt: clock.now() };
    const discover = Effect.succeed({
      models: [{ slug: "current", name: "Current" }],
      source: "devin-cli",
      cached: false,
    } satisfies ProviderListModelsResult);
    let persistedCatalogs: ReadonlyArray<PersistedModelCatalogEntryInput> = [original];
    const cache = makeProviderModelDiscoveryCache({
      now: clock.now,
      persistedCatalogs,
      onCatalogsChanged: (entries) => {
        persistedCatalogs = entries;
      },
    });
    const fresh = await Effect.runPromise(cache.lookup(key, discover));
    expect(fresh).toMatchObject({ models: [{ slug: "current" }], cached: false });

    const reloaded = makeProviderModelDiscoveryCache({ now: clock.now, persistedCatalogs });
    const warm = await Effect.runPromise(reloaded.lookup(key, Effect.die("unexpected refresh")));
    expect(warm).toEqual({ ...fresh, cached: true });
  });

  it("drops hydrated entries already past the stale TTL and emits the cleanup", async () => {
    const clock = makeClock();
    const snapshots: Array<ReadonlyArray<PersistedModelCatalogEntryInput>> = [];
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>({
      now: clock.now,
      staleTtlMs: 1_000,
      persistedCatalogs: [
        {
          key: serializeProviderModelDiscoveryCacheKey(KEY),
          result: CATALOG,
          storedAt: clock.now() - 5_000,
        },
      ],
      onCatalogsChanged: (entries) => snapshots.push(entries),
    });

    // Dead entries are dropped at hydration and the file is rewritten empty.
    expect(snapshots).toEqual([[]]);
    let calls = 0;
    const discover = Effect.sync(() => {
      calls += 1;
      return CATALOG;
    });

    const result = await Effect.runPromise(cache.lookup(KEY, discover));

    expect(result.cached).toBe(false);
    expect(calls).toBe(1);
    expect(cache.size()).toBe(1);
  });

  it("emits the full snapshot on store, authoritative empty removal, and clear()", async () => {
    const clock = makeClock();
    const snapshots: Array<ReadonlyArray<PersistedModelCatalogEntryInput>> = [];
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>({
      now: clock.now,
      onCatalogsChanged: (entries) => snapshots.push(entries),
    });
    const discover = Effect.succeed(CATALOG);

    await Effect.runPromise(cache.lookup(KEY, discover));
    await flush();

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toEqual([
      {
        key: serializeProviderModelDiscoveryCacheKey(KEY),
        result: { ...CATALOG, cached: false },
        storedAt: clock.now(),
      },
    ]);

    // An authoritative empty result removes the stored catalog and emits.
    clock.advance(60 * 60_000);
    const empty = Effect.succeed({ ...CATALOG, models: [] });
    await Effect.runPromise(cache.lookup(KEY, empty));
    await flush();

    expect(cache.size()).toBe(0);
    expect(snapshots.at(-1)).toEqual([]);

    // The empty result replays as a short-lived failure entry; wait it out,
    // re-store, then clear() emits the emptied snapshot.
    clock.advance(31_000);
    await Effect.runPromise(cache.lookup(KEY, discover));
    await flush();
    cache.clear();
    expect(snapshots.at(-1)).toEqual([]);
  });

  it("does not persist failure or degraded-catalog mutations", async () => {
    const snapshots: Array<ReadonlyArray<PersistedModelCatalogEntryInput>> = [];
    const cache = makeProviderModelDiscoveryCache<ProviderAdapterRequestError>({
      onCatalogsChanged: (entries) => snapshots.push(entries),
    });
    const degraded: ProviderListModelsResult = {
      ...CATALOG,
      source: "devin.static",
      error: "live discovery failed; serving the static catalog",
    };

    const failureDiscover = Effect.fail(failure("boom"));
    await Effect.runPromiseExit(cache.lookup(KEY, failureDiscover));
    await flush();
    await Effect.runPromise(cache.lookup({ ...KEY, cwd: "/b" }, Effect.succeed(degraded)));
    await flush();

    expect(snapshots).toEqual([]);
  });
});
