import { ProviderListModelsResult } from "@synara/contracts";
import { Cause, Effect, FileSystem, Schema } from "effect";
import * as path from "node:path";

import { writeFileStringAtomically } from "../atomicWrite";

export interface PersistedModelCatalogEntry {
  readonly key: string;
  readonly result: ProviderListModelsResult;
  readonly storedAt: number;
}

const PersistedModelCatalogs = Schema.Struct({
  version: Schema.Literals([1, 2, 3]),
  entries: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      result: ProviderListModelsResult,
      storedAt: Schema.Number,
    }),
  ),
});

const decodePersistedModelCatalogs = Schema.decodeUnknownEffect(
  Schema.fromJsonString(PersistedModelCatalogs),
);

function isPiCatalogKey(key: string): boolean {
  try {
    const decoded: unknown = JSON.parse(key);
    return Array.isArray(decoded) && decoded[0] === "pi";
  } catch {
    return false;
  }
}

export function resolveProviderModelCatalogCachePath(input: { readonly stateDir: string }): string {
  return path.join(input.stateDir, "provider-models", "catalogs.json");
}

export const readProviderModelCatalogCache = (filePath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const exists = yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return [];
    }

    const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return [];
    }

    return yield* decodePersistedModelCatalogs(trimmed).pipe(
      // V1 snapshots did not mark fallbacks and V2 could keep Pi catalogs from before extension auth settled; retire them once.
      Effect.map((persisted) => {
        if (persisted.version === 3) return persisted.entries;
        if (persisted.version === 2) {
          return persisted.entries.filter((entry) => !isPiCatalogKey(entry.key));
        }
        return [];
      }),
      Effect.matchCauseEffect({
        onFailure: (cause) =>
          Effect.logWarning("failed to parse provider model catalog cache, ignoring", {
            path: filePath,
            issues: Cause.pretty(cause),
          }).pipe(Effect.as([])),
        onSuccess: Effect.succeed,
      }),
    );
  });

export const writeProviderModelCatalogCache = (input: {
  readonly filePath: string;
  readonly entries: ReadonlyArray<PersistedModelCatalogEntry>;
}) =>
  writeFileStringAtomically({
    filePath: input.filePath,
    contents: `${JSON.stringify({ version: 3, entries: input.entries }, null, 2)}\n`,
  });
