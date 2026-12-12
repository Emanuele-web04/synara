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

// Each visible picker row resolves against the same immutable catalog. Index it
// once, preserving the first matching row even when aliases and slugs overlap.
const runtimeModelIndexes = new WeakMap<
  ReadonlyArray<ProviderModelDescriptor>,
  {
    provider: ProviderKind;
    exact: Map<string, number>;
    cursorBase: Map<string, number>;
  }
>();

function indexRuntimeModels(
  provider: ProviderKind,
  models: ReadonlyArray<ProviderModelDescriptor>,
) {
  const cached = runtimeModelIndexes.get(models);
  if (cached?.provider === provider) return cached;
  const exact = new Map<string, number>();
  const cursorBase = new Map<string, number>();
  for (let index = models.length - 1; index >= 0; index--) {
    const candidate = models[index];
    if (!candidate) continue;
    const slug = normalizeModelSlug(candidate.slug, provider) ?? candidate.slug;
    const resolved =
      normalizeModelSlug(candidate.resolvedModel, provider) ?? candidate.resolvedModel;
    exact.set(slug, index);
    if (resolved) exact.set(resolved, index);
    if (provider === "cursor") {
      const base = normalizeCursorModelVariantBaseId(slug);
      if (base) cursorBase.set(base, index);
    }
  }
  const result = { provider, exact, cursorBase };
  runtimeModelIndexes.set(models, result);
  return result;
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

  const { exact, cursorBase } = indexRuntimeModels(provider, runtimeModels);
  let index = exact.get(normalizedModel) ?? runtimeModels.length;
  if (provider === "cursor") {
    const base = normalizeCursorModelVariantBaseId(normalizedModel);
    if (base) index = Math.min(index, cursorBase.get(base) ?? runtimeModels.length);
  }
  const exactMatch = runtimeModels[index];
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

// Reuses static capability flags but lets runtime-discovered models override exposed effort menus.
export function getRuntimeAwareModelCapabilities(input: {
  provider: ProviderKind;
  model: string | null | undefined;
  runtimeModel?: ProviderModelDescriptor | undefined;
}): ModelCapabilities {
  const staticCapabilities = getModelCapabilities(input.provider, input.model);
  // Runtime discovery is authoritative when available; the static table is only a startup fallback.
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
  // Providers with dynamic catalogs, including Droid, expose model-specific effort ladders here.
  if (
    (input.provider !== "claudeAgent" &&
      input.provider !== "codex" &&
      input.provider !== "cursor" &&
      input.provider !== "antigravity" &&
      input.provider !== "grok" &&
      input.provider !== "droid" &&
      input.provider !== "opencode" &&
      input.provider !== "pi" &&
      input.provider !== "devin" &&
      input.provider !== "omp") ||
    !runtimeEfforts ||
    (runtimeEfforts.length === 0 && input.provider !== "claudeAgent")
  ) {
    return {
      ...staticCapabilities,
      ...(optionDescriptors ? { optionDescriptors } : {}),
      supportsFastMode,
      supportsThinkingToggle,
      contextWindowOptions,
    };
  }

  const staticDefaultEffort = getDefaultEffort(staticCapabilities);
  const reportedDefaultEffort = trimOrNull(input.runtimeModel?.defaultReasoningEffort);
  const runtimeDefaultEffort =
    (input.provider === "claudeAgent" && reportedDefaultEffort === "default"
      ? null
      : reportedDefaultEffort) ??
    (staticDefaultEffort && runtimeEfforts.some((effort) => effort.value === staticDefaultEffort)
      ? staticDefaultEffort
      : null);

  const runtimeOptions: EffortOption[] = runtimeEfforts.map((effort) => {
    const description = trimOrNull(effort.description);
    return {
      value: effort.value,
      label: trimOrNull(effort.label) ?? runtimeEffortLabel(effort.value),
      ...(description ? { description } : {}),
      ...(effort.value === runtimeDefaultEffort ? { isDefault: true as const } : {}),
    };
  });

  if (input.provider === "opencode") {
    return {
      ...staticCapabilities,
      ...(optionDescriptors ? { optionDescriptors } : {}),
      variantOptions: runtimeOptions,
      supportsThinkingToggle,
      contextWindowOptions,
    };
  }

  return {
    ...staticCapabilities,
    ...(optionDescriptors
      ? {
          optionDescriptors:
            input.provider === "claudeAgent"
              ? withClaudeEffortDefault(optionDescriptors, runtimeDefaultEffort)
              : optionDescriptors,
        }
      : {}),
    supportsFastMode,
    supportsThinkingToggle,
    contextWindowOptions,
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
