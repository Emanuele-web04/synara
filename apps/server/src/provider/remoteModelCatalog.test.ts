import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  makeRemoteModelCatalog,
  parseRemoteModelCatalog,
  withRemoteCatalogModels,
} from "./remoteModelCatalog";

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "remote-model-catalog-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("parseRemoteModelCatalog", () => {
  it("accepts the catalog published in the repository", () => {
    const published = JSON.parse(
      readFileSync(path.join(import.meta.dirname, "../../../../catalog/models.json"), "utf8"),
    ) as unknown;
    expect(parseRemoteModelCatalog(published)).not.toBeNull();
  });

  it("rejects documents that are not plain additive Claude entries", () => {
    const entry = { slug: "claude-opus-5-7", name: "Claude Opus 5.7" };
    expect(parseRemoteModelCatalog({ version: 1, claudeAgent: [entry] })).not.toBeNull();
    expect(parseRemoteModelCatalog({ version: 2, claudeAgent: [entry] })).toBeNull();
    expect(
      parseRemoteModelCatalog({ version: 1, claudeAgent: [{ ...entry, slug: "gpt-6" }] }),
    ).toBeNull();
    expect(
      parseRemoteModelCatalog({ version: 1, claudeAgent: [{ ...entry, slug: "opus" }] }),
    ).toBeNull();
    expect(
      parseRemoteModelCatalog({
        version: 1,
        claudeAgent: Array.from({ length: 51 }, () => entry),
      }),
    ).toBeNull();
  });
});

describe("withRemoteCatalogModels", () => {
  it("adds only models discovery did not report, keeping discovery flags", () => {
    const result = withRemoteCatalogModels(
      {
        models: [
          { slug: "opus[1m]", resolvedModel: "claude-opus-5-6[1m]", name: "Opus" },
          { slug: "claude-sonnet-5-5", name: "Sonnet 5.5" },
        ],
        source: "sdk",
        degraded: true,
      },
      [
        { slug: "claude-opus-5-6", name: "Claude Opus 5.6" },
        { slug: "claude-sonnet-5-6", name: "Claude Sonnet 5.6" },
      ],
    );
    expect(result.models.map((model) => model.slug)).toEqual([
      "opus[1m]",
      "claude-sonnet-5-5",
      "claude-sonnet-5-6",
    ]);
    expect(result).toMatchObject({ source: "sdk", degraded: true });
  });
});

describe("makeRemoteModelCatalog", () => {
  it("serves Claude entries only and refetches on an explicit refresh", async () => {
    let fetches = 0;
    let nowMs = 1_000_000;
    const catalog = makeRemoteModelCatalog({
      stateDir: root,
      now: () => nowMs,
      fetchDocument: async () => ({
        version: 1,
        claudeAgent: [{ slug: `claude-opus-5-${6 + fetches++}`, name: "Claude Opus" }],
      }),
    });
    // Joins the startup fetch and waits for its disk write, so the next refresh starts a new one.
    await Effect.runPromise(catalog.modelsFor("claudeAgent", { refresh: true }));
    expect(await Effect.runPromise(catalog.modelsFor("claudeAgent", { refresh: false }))).toEqual([
      { slug: "claude-opus-5-6", name: "Claude Opus" },
    ]);
    expect(await Effect.runPromise(catalog.modelsFor("cursor", { refresh: false }))).toEqual([]);

    nowMs += 60_000;
    expect(await Effect.runPromise(catalog.modelsFor("claudeAgent", { refresh: true }))).toEqual([
      { slug: "claude-opus-5-7", name: "Claude Opus" },
    ]);
  });
});
