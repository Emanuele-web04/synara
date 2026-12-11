// FILE: providerModelCatalogCache.test.ts
// Purpose: Locks the durable catalog snapshot contract: atomic round trips,
//          path resolution under stateDir, and resilience to missing or
//          malformed files so a corrupt cache can never block server boot.
// Layer: Server provider tests

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { ProviderListModelsResult } from "@synara/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, type FileSystem } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  readProviderModelCatalogCache,
  resolveProviderModelCatalogCachePath,
  writeProviderModelCatalogCache,
} from "./providerModelCatalogCache.ts";

const CATALOG: ProviderListModelsResult = {
  models: [{ slug: "gpt-5", name: "GPT-5" }],
  source: "opencode-cli",
  cached: false,
};

let stateDir: string;

const filePath = () => resolveProviderModelCatalogCachePath({ stateDir });

const run = <A>(effect: Effect.Effect<A, unknown, FileSystem.FileSystem>) =>
  Effect.runPromise(effect.pipe(Effect.provide(NodeServices.layer)));

beforeEach(() => {
  stateDir = mkdtempSync(path.join(os.tmpdir(), "model-catalog-cache-"));
});

afterEach(() => {
  rmSync(stateDir, { recursive: true, force: true });
});

describe("providerModelCatalogCache", () => {
  it("returns no entries when the file does not exist", async () => {
    expect(await run(readProviderModelCatalogCache(filePath()))).toEqual([]);
  });

  it("round-trips entries through an atomic write", async () => {
    const entries = [
      {
        key: '["opencode","/bin/opencode",null,null,"/repo/a"]',
        result: CATALOG,
        storedAt: 1_700_000_000_000,
      },
      {
        key: '["pi",null,null,null,null,null,null,null,null,null,false,null,"/repo/a"]',
        result: { ...CATALOG, source: "pi.sdk" },
        storedAt: 1_700_000_000_001,
      },
    ];
    await run(writeProviderModelCatalogCache({ filePath: filePath(), entries }));

    const readBack = await run(readProviderModelCatalogCache(filePath()));
    expect(readBack).toEqual(entries);
  });

  it("does not restore pre-provenance catalogs that could contain an unmarked fallback", async () => {
    mkdirSync(path.dirname(filePath()), { recursive: true });
    writeFileSync(
      filePath(),
      JSON.stringify({
        version: 1,
        entries: [{ key: "cursor-key", result: { ...CATALOG, source: "cursor.cli" }, storedAt: 1 }],
      }),
    );

    expect(await run(readProviderModelCatalogCache(filePath()))).toEqual([]);
  });

  it("drops v2 Pi catalogs while retaining other providers", async () => {
    const piEntry = {
      key: '["pi",null,null,null,null,null,null,null,null,null,false,null,"/repo/a"]',
      result: { ...CATALOG, source: "pi.sdk" },
      storedAt: 1,
    };
    const otherEntry = {
      key: '["opencode","/bin/opencode",null,null,null,null,null,null,null,null,false,null,"/repo/a"]',
      result: CATALOG,
      storedAt: 2,
    };
    mkdirSync(path.dirname(filePath()), { recursive: true });
    writeFileSync(filePath(), JSON.stringify({ version: 2, entries: [piEntry, otherEntry] }));

    expect(await run(readProviderModelCatalogCache(filePath()))).toEqual([otherEntry]);
  });

  it("creates missing parent directories on write", async () => {
    expect(existsSync(path.dirname(filePath()))).toBe(false);
    await run(writeProviderModelCatalogCache({ filePath: filePath(), entries: [] }));
    expect(existsSync(filePath())).toBe(true);
  });

  it("ignores a malformed file instead of failing", async () => {
    mkdirSync(path.dirname(filePath()), { recursive: true });
    writeFileSync(filePath(), "{not-json", { encoding: "utf8" });
    expect(await run(readProviderModelCatalogCache(filePath()))).toEqual([]);
  });

  it("ignores entries whose result fails schema decode", async () => {
    mkdirSync(path.dirname(filePath()), { recursive: true });
    writeFileSync(
      filePath(),
      JSON.stringify({
        version: 2,
        entries: [{ key: "k", result: { models: "not-an-array" }, storedAt: 1 }],
      }),
    );
    expect(await run(readProviderModelCatalogCache(filePath()))).toEqual([]);
  });

  it.each([
    { roles: [{ name: "smol", model: "upstream/model", thinkingLevel: "high" }] },
    { roles: [{ name: null, model: 42, thinkingLevel: "retired-level" }] },
  ])("strips legacy OMP roles while retaining every persisted catalog: %j", async ({ roles }) => {
    const ompCatalog: ProviderListModelsResult = {
      models: [
        {
          slug: "upstream/model",
          name: "Model",
          upstreamProviderId: "upstream",
          supportedReasoningEfforts: [{ value: "high", label: "High" }],
        },
      ],
      source: "omp-cli",
      cached: false,
    };
    const entries = [
      { key: "omp-key", result: ompCatalog, storedAt: 1 },
      { key: "other-provider-key", result: CATALOG, storedAt: 2 },
    ];
    mkdirSync(path.dirname(filePath()), { recursive: true });
    writeFileSync(
      filePath(),
      JSON.stringify({
        version: 2,
        entries: [{ ...entries[0], result: { ...ompCatalog, roles } }, entries[1]],
      }),
    );

    const decoded = await run(readProviderModelCatalogCache(filePath()));
    expect(decoded).toEqual(entries);
    await run(writeProviderModelCatalogCache({ filePath: filePath(), entries: decoded }));
    expect(JSON.parse(readFileSync(filePath(), "utf8"))).toEqual({ version: 3, entries });
  });
});
