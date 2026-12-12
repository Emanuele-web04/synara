// FILE: runtimeModelCapabilities.ts
// Purpose: Bridges runtime-discovered model metadata into composer capabilities without replacing static defaults wholesale.
// Layer: Chat composer helpers
// Exports: runtime model lookup and Codex capability overrides derived from provider discovery responses.

import type {
  EffortOption,
  ModelCapabilities,
  ProviderKind,
  ProviderModelDescriptor,
  ProviderOptionDescriptor,
} from "@synara/contracts";
import {
  getClaudeContextWindowSuffix,
  getDefaultEffort,
  getModelCapabilities,
  isClaudeFloatingModelAlias,
  normalizeModelSlug,
  resolveSelectableModel,
  type SelectableModelOption,
  trimOrNull,
} from "@synara/shared/model";
import { normalizeCursorModelVariantBaseId } from "../../cursorModelVariants";
import { normalizeClaudeModelOptionSlug } from "../../providerModelOptions";

function runtimeEffortLabel(value: string): string {
  switch (value) {
    case "none":
      return "None";
    case "minimal":
      return "Minimal";
    case "low":
      return "Low";
    case "medium":
      return "Medium";
    case "high":
      return "High";
    case "xhigh":
      return "Extra High";
    case "max":
      return "Max";
    default:
      return value
        .split(/[-_\s]+/u)
        .filter((segment) => segment.length > 0)
        .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
        .join(" ");
  }
}

// Matches persisted support metadata to the model that will actually be sent.
export function matchesPersistedClaudeModel(
  storedModel: string,
  selectedModel: string,
  modelOptions: ReadonlyArray<SelectableModelOption>,
): boolean {
  if (storedModel === selectedModel) return true;
  if (!isClaudeFloatingModelAlias(storedModel)) return false;
  const resolved =
    resolveSelectableModel("claudeAgent", storedModel, modelOptions) ??
    normalizeModelSlug(storedModel, "claudeAgent");
  return resolved === selectedModel;
}

// Matches the selected model to its runtime descriptor after provider-specific normalization.
export function resolveRuntimeModelDescriptor(input: {
  provider: ProviderKind;
  model: string | null | undefined;
  runtimeModels: ReadonlyArray<ProviderModelDescriptor> | null | undefined;
}): ProviderModelDescriptor | undefined {
  const { provider, model, runtimeModels } = input;
  if (!runtimeModels?.length) {
    return undefined;
  }

  const normalizedModel = normalizeModelSlug(model, provider) ?? trimOrNull(model);
  if (!normalizedModel) {
    return undefined;
  }

  // A sibling variant or floating alias must never mask an exact catalog entry.
  const exactMatch =
    runtimeModels.find((candidate) => candidate.slug === model?.trim()) ??
    runtimeModels.find(
      (candidate) => normalizeModelSlug(candidate.slug, provider) === normalizedModel,
    ) ??
    runtimeModels.find(
      (candidate) => normalizeModelSlug(candidate.resolvedModel, provider) === normalizedModel,
    );
  if (!exactMatch && provider === "cursor") {
    const base = normalizeCursorModelVariantBaseId(normalizedModel);
    return runtimeModels.find(
      (candidate) => normalizeCursorModelVariantBaseId(candidate.slug) === base,
    );
  }
  if (exactMatch || provider !== "claudeAgent" || getClaudeContextWindowSuffix(model)) {
    return exactMatch;
  }

  // The Claude picker hides context qualifiers and may replace an alias with
  // a newer resolved id. Use the same projection to recover its metadata,
  // while preserving exact matches and explicitly qualified selections above.
  return runtimeModels.find(
    (candidate) => normalizeClaudeModelOptionSlug(candidate) === normalizedModel,
  );
}

/**
 * A persisted OpenCode `variant` may predate dispatching the variant key: older
 * catalogs listed the inner effort as the option value. Keep the saved key when
 * it is still a real variant; otherwise map its effort back to the owning
 * variant instead of dropping the selection. Unchanged input is returned as-is.
 */
export function resolveOpenCodeVariantKey(
  variant: string | null | undefined,
  runtimeModel: ProviderModelDescriptor | undefined,
): string | undefined {
  const saved = variant?.trim();
  if (!saved) return undefined;
  const efforts = runtimeModel?.supportedReasoningEfforts;
  if (!efforts || efforts.length === 0) return saved;
  // A real variant key always wins, even when another variant shares its name.
  if (efforts.some((effort) => effort.value === saved)) return saved;
  const matches = efforts.filter((effort) => effort.apiEffortValue === saved);
  const match =
    matches.find((effort) => effort.value === runtimeModel?.defaultReasoningEffort) ?? matches[0];
  return match?.value ?? saved;
}

// Older hosts publish Claude effort descriptors without a default. Composer normalization
// drops the default level, so without it an unset effort reads as the first level.
function withClaudeEffortDefault(
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
  defaultEffort: string | null,
): ReadonlyArray<ProviderOptionDescriptor> {
  if (!defaultEffort) return descriptors;
  return descriptors.map((descriptor) =>
    descriptor.type === "select" &&
    descriptor.id === "effort" &&
    !descriptor.options.some((option) => option.isDefault) &&
    descriptor.options.some((option) => option.id === defaultEffort)
      ? {
          ...descriptor,
          options: descriptor.options.map((option) =>
            option.id === defaultEffort ? { ...option, isDefault: true as const } : option,
          ),
        }
      : descriptor,
  );
}

function runtimeEffortOption(
  effort: NonNullable<ProviderModelDescriptor["supportedReasoningEfforts"]>[number],
  defaultEffort: string | null,
): EffortOption {
  const description = trimOrNull(effort.description);
  return {
    value: effort.value,
    label: trimOrNull(effort.label) ?? runtimeEffortLabel(effort.value),
    ...(description ? { description } : {}),
    ...(effort.value === defaultEffort ? { isDefault: true as const } : {}),
    ...(effort.kind ? { kind: effort.kind } : {}),
    ...(effort.rank !== undefined ? { rank: effort.rank } : {}),
    ...(effort.controlSource ? { controlSource: effort.controlSource } : {}),
    ...(effort.apiEffortValue ? { apiEffortValue: effort.apiEffortValue } : {}),
  };
}

// Reuses static capability flags but lets runtime-discovered models override exposed effort menus.
export function getRuntimeAwareModelCapabilities(input: {
  provider: ProviderKind;
  model: string | null | undefined;
  runtimeModel?: ProviderModelDescriptor | undefined;
}): ModelCapabilities {
  const staticCapabilities = getModelCapabilities(input.provider, input.model);
  // Runtime discovery is authoritative when available; the static table is only a startup fallback.
  //
  // Two rules, deliberately. Claude's static table owns the fact, so an omission defers to it.
  // Codex, Cursor and Devin emit `supportsFastMode: true` only when their own discovery found a
  // fast tier (apps/server/src/provider/codexDiscoveryCatalog.ts:399-411 and :421,
  // apps/server/src/provider/acp/CursorAcpSupport.ts:418 and :561,
  // apps/server/src/provider/Layers/DevinAdapter.ts:1375), so for them an omission means "no".
  // Collapsing this to `?? static` would turn that silence into the static `true` and dispatch
  // fast mode to a CLI that never offered it.
  const supportsFastMode =
    input.provider === "claudeAgent"
      ? (input.runtimeModel?.supportsFastMode ?? staticCapabilities.supportsFastMode)
      : (input.provider === "codex" || input.provider === "cursor" || input.provider === "devin") &&
          input.runtimeModel
        ? input.runtimeModel.supportsFastMode === true
        : staticCapabilities.supportsFastMode;
  const supportsThinkingToggle =
    input.runtimeModel?.supportsThinkingToggle ?? staticCapabilities.supportsThinkingToggle;
  const contextWindowOptions =
    input.runtimeModel?.contextWindowOptions?.map((option) => ({
      value: option.value,
      label: option.label,
      ...(option.isDefault === true ? { isDefault: true as const } : {}),
    })) ?? staticCapabilities.contextWindowOptions;
  const optionDescriptors =
    input.runtimeModel?.optionDescriptors ?? staticCapabilities.optionDescriptors;
  // Ignore the synthetic choice left in catalogs from the previous adapter.
  const runtimeEfforts =
    input.provider === "claudeAgent"
      ? input.runtimeModel?.supportedReasoningEfforts?.filter(
          (effort) => effort.value !== "default",
        )
      : input.runtimeModel?.supportedReasoningEfforts;
  const caps = {
    ...staticCapabilities,
    ...(optionDescriptors ? { optionDescriptors } : {}),
    supportsFastMode,
    supportsThinkingToggle,
    contextWindowOptions,
  };
  // Claude publishes an empty list to disable effort. Other catalogs can
  // be incomplete during discovery and use the known defaults until ready.
  if (!runtimeEfforts || (!runtimeEfforts.length && input.provider !== "claudeAgent")) return caps;
  const unique = new Map<string, (typeof runtimeEfforts)[number]>();
  for (const effort of runtimeEfforts) {
    if (!unique.has(effort.value)) unique.set(effort.value, effort);
  }

  const staticDefaultEffort = getDefaultEffort(staticCapabilities);
  const reportedDefaultEffort = trimOrNull(input.runtimeModel?.defaultReasoningEffort);
  const runtimeDefaultEffort =
    reportedDefaultEffort && unique.has(reportedDefaultEffort)
      ? reportedDefaultEffort
      : staticDefaultEffort && unique.has(staticDefaultEffort)
        ? staticDefaultEffort
        : null;
  const runtimeOptions = Array.from(unique.values(), (effort) =>
    runtimeEffortOption(effort, runtimeDefaultEffort),
  );
  if (input.provider === "opencode") return { ...caps, variantOptions: runtimeOptions };
  return {
    ...caps,
    ...(input.provider === "claudeAgent" && optionDescriptors
      ? { optionDescriptors: withClaudeEffortDefault(optionDescriptors, runtimeDefaultEffort) }
      : {}),
    reasoningEffortLevels: runtimeOptions,
    ...(input.provider === "claudeAgent"
      ? {
          promptInjectedEffortLevels: staticCapabilities.promptInjectedEffortLevels.filter(
            (value) => runtimeOptions.some((option) => option.value === value),
          ),
        }
      : {}),
  };
}
