// FILE: runtimeModelCapabilities.ts
// Purpose: Bridges runtime-discovered model metadata into composer capabilities without replacing static defaults wholesale.
// Layer: Chat composer helpers
// Exports: runtime model lookup and capability overrides derived from provider discovery.

import {
  CLAUDE_CODE_EFFORT_OPTIONS,
  GROK_REASONING_EFFORT_OPTIONS,
  OMP_THINKING_LEVEL_OPTIONS,
  PI_THINKING_LEVEL_OPTIONS,
  type EffortOption,
  type ModelCapabilities,
  type ProviderKind,
  type ProviderModelDescriptor,
} from "@synara/contracts";
import {
  completeProviderOptionDescriptors,
  getClaudeContextWindowSuffix,
  getDefaultEffort,
  getEffectiveClaudeCodeEffort,
  getModelCapabilities,
  isClaudeFloatingModelAlias,
  normalizeModelSlug,
  resolveSelectableModel,
  reasoningChoiceFromEffort,
  reasoningDescriptorId,
  type SelectableModelOption,
  trimOrNull,
} from "@synara/shared/model";
import { normalizeCursorModelVariantBaseId } from "../../cursorModelVariants";
import { normalizeClaudeModelOptionSlug } from "../../providerModelOptions";

// These providers use literal unions on the wire. Other adapters accept
// arbitrary discovered keys (including model-specific presets).
const fixedEfforts: Partial<Record<ProviderKind, readonly string[]>> = {
  claudeAgent: CLAUDE_CODE_EFFORT_OPTIONS,
  grok: GROK_REASONING_EFFORT_OPTIONS,
  pi: PI_THINKING_LEVEL_OPTIONS,
  omp: OMP_THINKING_LEVEL_OPTIONS,
};

function runtimeEffortLabel(value: string): string {
  if (value === "xhigh") return "Extra High";
  return (
    value
      .split(/[-_\s]+/u)
      .filter(Boolean)
      .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
      .join(" ") || value
  );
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

  const requested = trimOrNull(model);
  const normalizedModel = normalizeModelSlug(requested, provider) ?? requested;
  if (!normalizedModel) {
    return undefined;
  }

  // A sibling variant or floating alias must never mask an exact catalog entry.
  const exactMatch =
    runtimeModels.find((candidate) => candidate.slug === requested) ??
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

// Older OpenCode catalogs saved the inner effort. An exact variant key wins,
// followed by the default among aliases sharing that effort.
export function resolveOpenCodeVariantKey(
  variant: string | null | undefined,
  options: ModelCapabilities["variantOptions"],
): string | undefined {
  const saved = trimOrNull(variant);
  if (!saved) return undefined;
  if (!options?.length || options.some((option) => option.value === saved)) return saved;
  const matches = options.filter((option) => option.apiEffortValue === saved);
  return (matches.find((option) => option.isDefault) ?? matches[0])?.value ?? saved;
}

// Normalize the two discovery formats once so dispatch sees the same choices
// as the picker, including hosts that publish only an option descriptor.
export function getRuntimeAwareModelCapabilities({
  provider,
  model,
  runtimeModel,
}: {
  provider: ProviderKind;
  model: string | null | undefined;
  runtimeModel?: ProviderModelDescriptor | undefined;
}): ModelCapabilities {
  const base = getModelCapabilities(provider, model);
  if (!runtimeModel) return base;
  const { supportedReasoningEfforts: reported } = runtimeModel;
  const optionDescriptors = runtimeModel.optionDescriptors?.filter(
    (d) =>
      !(d.id === "fastMode" && runtimeModel.supportsFastMode === false) &&
      !(d.id === "thinking" && runtimeModel.supportsThinkingToggle === false),
  );
  const hasToggle = (id: string) =>
    optionDescriptors?.some((d) => d.type === "boolean" && d.id === id);

  const caps: ModelCapabilities = {
    ...base,
    ...(optionDescriptors ? { optionDescriptors } : {}),
    // These three adapters advertise Fast only when they discover a fast tier.
    supportsFastMode:
      provider === "codex" || provider === "cursor" || provider === "devin"
        ? (runtimeModel.supportsFastMode ?? hasToggle("fastMode") ?? false)
        : provider === "claudeAgent"
          ? (runtimeModel.supportsFastMode ?? (hasToggle("fastMode") || base.supportsFastMode))
          : base.supportsFastMode,
    supportsThinkingToggle:
      runtimeModel.supportsThinkingToggle ?? (hasToggle("thinking") || base.supportsThinkingToggle),
    contextWindowOptions: runtimeModel.contextWindowOptions ?? base.contextWindowOptions,
  };
  const id = reasoningDescriptorId(provider);
  const selects = optionDescriptors?.filter((d) => d.type === "select");
  const descriptor =
    selects?.find((d) => d.role === "reasoning") ?? selects?.find((d) => !d.role && d.id === id);
  // Only Claude uses an explicitly empty discovery list to disable effort.
  const catalog = reported?.length || provider === "claudeAgent" ? reported : undefined;
  if (!catalog && !descriptor) return completeProviderOptionDescriptors(provider, caps);

  const allowed = fixedEfforts[provider];
  const unique = new Map<string, EffortOption>();
  const choices = descriptor?.options.map(({ id: value, ...choice }) => ({ value, ...choice }));
  for (const effort of catalog ?? choices ?? []) {
    const { value } = effort;
    if (unique.has(value) || (allowed && !allowed.includes(value))) continue;
    const choice = choices?.find((option) => option.value === value);
    // Older Claude hosts listed mode names without their control source.
    unique.set(value, {
      ...(provider === "claudeAgent" && value === "ultracode"
        ? {
            controlSource: "provider-setting",
            apiEffortValue: getEffectiveClaudeCodeEffort(value) ?? undefined,
          }
        : {}),
      ...effort,
      ...choice,
      label: choice?.label ?? trimOrNull(effort.label) ?? runtimeEffortLabel(value),
    });
  }
  const options = Array.from(unique.values());
  const defaultValue = [
    provider === "opencode"
      ? resolveOpenCodeVariantKey(runtimeModel.defaultReasoningEffort, options)
      : runtimeModel.defaultReasoningEffort,
    choices?.find((choice) => choice.isDefault && unique.has(choice.value))?.value,
    getDefaultEffort(base),
  ].find((value) => value && unique.has(value));
  for (const [index, option] of options.entries()) {
    if (option.value === defaultValue) options[index] = { ...option, isDefault: true };
    else if (option.isDefault) {
      const { isDefault: _, ...rest } = option;
      options[index] = rest;
    }
  }
  const promptInjectedEffortLevels =
    provider === "claudeAgent"
      ? options
          .filter(
            (option) =>
              option.controlSource === "prompt-prefix" ||
              descriptor?.promptInjectedValues?.includes(option.value) ||
              option.value === "ultrathink",
          )
          .map((option) => option.value)
      : [];
  const resolved = {
    ...caps,
    ...(provider === "opencode" ? { variantOptions: options } : { reasoningEffortLevels: options }),
    promptInjectedEffortLevels,
  };
  if (!optionDescriptors) return resolved;
  // Some hosts supply descriptors for context or speed alone. Keep those
  // controls and include the independently advertised effort list.
  const reasoning = {
    label: provider === "opencode" ? "Variant" : "Reasoning",
    ...descriptor,
    ...(provider === "opencode" && descriptor?.currentValue
      ? { currentValue: resolveOpenCodeVariantKey(descriptor.currentValue, options) }
      : {}),
    id,
    type: "select" as const,
    role: "reasoning" as const,
    options: options.map(reasoningChoiceFromEffort),
  };
  return completeProviderOptionDescriptors(provider, {
    ...resolved,
    optionDescriptors: descriptor
      ? optionDescriptors.map((d) => (d === descriptor ? reasoning : d))
      : [...optionDescriptors, reasoning],
  });
}
