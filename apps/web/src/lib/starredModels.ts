import type { ProviderKind } from "@synara/contracts";
import { Schema } from "effect";

import { isProviderKind } from "../providerOrdering";
import { FAVORITE_MODEL_STORAGE_KEYS, readFavoriteModelSlugs } from "./modelFavorites";

export const STARRED_MODELS_STORAGE_KEY = "synara:starred-models:v1";

export const StarredModelSchema = Schema.Struct({
  provider: Schema.String,
  instanceId: Schema.optional(Schema.String),
  model: Schema.String,
  effort: Schema.NullOr(Schema.String),
  fastMode: Schema.NullOr(Schema.Boolean),
  serviceTier: Schema.optional(Schema.Literal("ultrafast")),
  thinking: Schema.NullOr(Schema.Boolean),
  modelVariant: Schema.optional(Schema.NullOr(Schema.String)),
  variantLabel: Schema.optional(Schema.NullOr(Schema.String)),
  thoughtLevel: Schema.optional(Schema.NullOr(Schema.String)),
  speed: Schema.optional(Schema.NullOr(Schema.String)),
});
export const StarredModelsSchema = Schema.Array(StarredModelSchema);

export interface StarredModel {
  readonly provider: ProviderKind;
  readonly instanceId?: string;
  readonly model: string;
  readonly effort: string | null;
  readonly fastMode: boolean | null;
  readonly serviceTier?: "ultrafast" | undefined;
  readonly thinking: boolean | null;
  readonly modelVariant?: string | null | undefined;
  readonly variantLabel?: string | null | undefined;
  readonly thoughtLevel?: string | null | undefined;
  readonly speed?: string | null | undefined;
}

export type StoredStarredModel = typeof StarredModelSchema.Type;

export function starredModelInstanceId(
  entry: Pick<StoredStarredModel, "provider" | "instanceId">,
): string {
  return entry.instanceId?.trim() || entry.provider;
}

export function starredModelKey(
  entry: Pick<
    StoredStarredModel,
    | "provider"
    | "instanceId"
    | "model"
    | "effort"
    | "fastMode"
    | "serviceTier"
    | "thinking"
    | "modelVariant"
    | "thoughtLevel"
    | "speed"
  >,
): string {
  return JSON.stringify([
    entry.provider,
    starredModelInstanceId(entry),
    entry.model,
    entry.effort ?? "",
    entry.serviceTier ?? (entry.fastMode === null ? "" : String(entry.fastMode)),
    entry.thinking === null ? "" : String(entry.thinking),
    entry.modelVariant ?? "",
    entry.thoughtLevel ?? "",
    entry.speed ?? "",
  ]);
}

export function starredModelSlotKey(
  entry: Pick<StoredStarredModel, "provider" | "instanceId" | "model">,
): string {
  return JSON.stringify([entry.provider, starredModelInstanceId(entry), entry.model]);
}

export function normalizeStarredModels(
  stored: ReadonlyArray<StoredStarredModel>,
): ReadonlyArray<StarredModel> {
  const seen = new Set<string>();
  const result: StarredModel[] = [];
  for (const entry of stored) {
    if (!isProviderKind(entry.provider) || entry.model.trim().length === 0) continue;
    const key = starredModelKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    const { instanceId: _instanceId, ...rest } = entry;
    const instanceId = starredModelInstanceId(entry);
    // Store the default account implicitly so older builds read the same preset.
    result.push({
      ...rest,
      provider: entry.provider,
      ...(instanceId !== entry.provider ? { instanceId } : {}),
    });
  }
  return result;
}

export function toggleStarredModel(
  current: ReadonlyArray<StoredStarredModel>,
  entry: StarredModel,
): StoredStarredModel[] {
  const key = starredModelKey(entry);
  const normalized = normalizeStarredModels(current);
  return normalized.some((candidate) => starredModelKey(candidate) === key)
    ? normalized.filter((candidate) => starredModelKey(candidate) !== key)
    : [...normalized, entry];
}

export function unstarModel(
  current: ReadonlyArray<StoredStarredModel>,
  entry: Pick<StoredStarredModel, "provider" | "instanceId" | "model">,
): StoredStarredModel[] {
  const slot = starredModelSlotKey(entry);
  return normalizeStarredModels(current).filter(
    (candidate) => starredModelSlotKey(candidate) !== slot,
  );
}

export function seedStarredModelsFromLegacyFavorites(): StoredStarredModel[] {
  const providers = Object.keys(FAVORITE_MODEL_STORAGE_KEYS) as Array<
    keyof typeof FAVORITE_MODEL_STORAGE_KEYS
  >;
  return providers.flatMap((provider) =>
    readFavoriteModelSlugs(provider).map((model) => ({
      provider,
      model,
      effort: null,
      fastMode: null,
      thinking: null,
    })),
  );
}

function readStoredStarredModels(): ReadonlyArray<StarredModel> {
  try {
    const raw = globalThis.localStorage?.getItem(STARRED_MODELS_STORAGE_KEY);
    if (!raw) return normalizeStarredModels(seedStarredModelsFromLegacyFavorites());
    return normalizeStarredModels(
      Schema.decodeUnknownSync(StarredModelsSchema)(JSON.parse(raw) as unknown),
    );
  } catch {
    return [];
  }
}

export function readStarredModelSlugs(provider: ProviderKind, instanceId?: string): string[] {
  const account = instanceId?.trim() || provider;
  const starred = readStoredStarredModels()
    .filter((entry) => entry.provider === provider && starredModelInstanceId(entry) === account)
    .map((entry) => entry.model);
  return Array.from(new Set([...starred, ...readFavoriteModelSlugs(provider)]));
}
