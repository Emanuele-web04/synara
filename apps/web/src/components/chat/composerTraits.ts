// FILE: composerTraits.ts
// Purpose: Centralizes composer trait resolution so menu surfaces read the same model capability state.
// Layer: Chat composer state helpers
// Depends on: shared model capability helpers and provider model option types.

import {
  type CodexModelOptions,
  type OpenCodeModelOptions,
  type ProviderOptionDescriptor,
  type SelectProviderOptionDescriptor,
  type ProviderKind,
  type ProviderModelDescriptor,
} from "@synara/contracts";
import {
  applyClaudePromptEffortPrefix,
  getProviderOptionDescriptors,
  isClaudeUltrathinkPrompt,
  reasoningDescriptorId,
  resolveReasoningControl,
  trimOrNull,
} from "@synara/shared/model";

import { buildProviderOptionPatch, type ProviderOptions } from "../../providerModelOptions";
import {
  getRuntimeAwareModelCapabilities,
  resolveOpenCodeVariantKey,
} from "./runtimeModelCapabilities";
import { t } from "~/i18n";

const ULTRATHINK_PROMPT_PREFIX = "Ultrathink:\n";

function getCursorBooleanModelParameter(
  model: string | null | undefined,
  key: "fast" | "thinking",
): boolean | null {
  const slug = typeof model === "string" ? model.trim().toLowerCase() : "";
  const match = typeof model === "string" ? model.match(/\[([^\]]*)\]$/u) : null;
  if (!match?.[1]) {
    if (key === "fast" && slug.endsWith("-fast")) {
      return true;
    }
    if (key === "thinking" && slug.includes("-thinking")) {
      return true;
    }
    return null;
  }
  for (const part of match[1].split(",")) {
    const [rawKey, rawValue] = part.split("=");
    if (rawKey?.trim() !== key) {
      continue;
    }
    const value = rawValue?.trim().toLowerCase();
    if (value === "true") {
      return true;
    }
    if (value === "false") {
      return false;
    }
  }
  return null;
}

function selectOptions(descriptor: SelectProviderOptionDescriptor | null) {
  return descriptor?.options.map(({ id: value, ...choice }) => ({ value, ...choice })) ?? [];
}

const EFFORT_LABEL_KEYS: Readonly<Record<string, string>> = {
  none: "chat:none",
  off: "automation:traitsPicker_off",
  minimal: "chat:effortMinimal",
  low: "chat:effortLow",
  medium: "chat:effortMedium",
  high: "chat:effortHigh",
  xhigh: "chat:effortExtraHigh",
  max: "chat:effortMax",
  ultra: "chat:effortUltra",
};

const TRAIT_LABEL_KEYS: Readonly<Record<string, string>> = {
  reasoningEffort: "chat:sessionStatus_reasoning",
  thinkingLevel: "chat:sessionStatus_reasoning",
  effort: "chat:sessionStatus_reasoning",
  variant: "chat:traitsPicker_variant",
  contextWindow: "chat:contextWindow",
  autoCompactWindow: "chat:traitAutoCompact",
  thinking: "chat:timeline_thinking",
  fastMode: "chat:fastMode",
};

// These adapters construct canonical effort labels from IDs, rather than forwarding
// arbitrary provider labels: ClaudeAdapter, CursorAcpSupport, PiAdapter,
// OmpAcpSupport, DevinAdapter, GrokAdapter, and AntigravityAdapter.
const GENERATED_EFFORT_LABEL_PROVIDERS = new Set<ProviderKind>([
  "claudeAgent",
  "cursor",
  "pi",
  "omp",
  "devin",
  "grok",
  "antigravity",
]);
const SOURCE_EFFORT_LABELS: Readonly<Record<string, string>> = {
  none: "None",
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  ultra: "Ultra",
};
const SOURCE_TRAIT_LABELS: Readonly<Record<string, string>> = {
  reasoningEffort: "Reasoning",
  thinkingLevel: "Reasoning",
  effort: "Reasoning",
  variant: "Variant",
  contextWindow: "Context Window",
  autoCompactWindow: "Auto-compact",
  thinking: "Thinking",
  fastMode: "Fast Mode",
};

// Localize Synara's standard presentation, including canonical labels built by
// its adapters. Explicit labels from other providers and custom overrides stay data.
function presentTraitDescriptor(
  descriptor: ProviderOptionDescriptor,
  provider: ProviderKind,
  runtimeModel: ProviderModelDescriptor | undefined,
  translate: typeof t,
): ProviderOptionDescriptor {
  const generatedDescriptor =
    (provider === "claudeAgent" || provider === "devin") &&
    SOURCE_TRAIT_LABELS[descriptor.id] === descriptor.label;
  if (runtimeModel?.optionDescriptors && !generatedDescriptor) return descriptor;
  const labelKey = TRAIT_LABEL_KEYS[descriptor.id];
  const label = typeof labelKey === "string" ? translate(labelKey) : descriptor.label;
  if (descriptor.type !== "select") return { ...descriptor, label };
  const isContext = descriptor.role === "context";
  return {
    ...descriptor,
    label,
    options: descriptor.options.map((option) => {
      if (isContext) {
        if (descriptor.id === "contextWindow" && runtimeModel?.contextWindowOptions) return option;
        return option.id === "auto"
          ? { ...option, label: translate("chat:traitAutoClaudeCode") }
          : option;
      }
      const discovered = runtimeModel?.supportedReasoningEfforts?.find(
        (effort) => effort.value === option.id,
      );
      const explicitLabel =
        trimOrNull(discovered?.label) ?? (runtimeModel?.optionDescriptors ? option.label : null);
      const generatedLabel =
        GENERATED_EFFORT_LABEL_PROVIDERS.has(provider) &&
        (explicitLabel === SOURCE_EFFORT_LABELS[option.id] ||
          (option.id === "max" && explicitLabel === "Maximum"));
      const optionLabelKey =
        explicitLabel && !generatedLabel
          ? undefined
          : option.id === "max" && option.label === "Maximum"
            ? "chat:effortMaximum"
            : EFFORT_LABEL_KEYS[option.id];
      return {
        ...option,
        ...(typeof optionLabelKey === "string" ? { label: translate(optionLabelKey) } : {}),
        ...(option.id === "ultracode" && option.description && !discovered?.description
          ? { description: translate("chat:effortUltracodeDescription") }
          : {}),
      };
    }),
  };
}

// Resolve the currently selected composer traits from capabilities plus draft overrides.
export function getComposerTraitSelection(
  provider: ProviderKind,
  model: string | null | undefined,
  prompt: string,
  modelOptions: ProviderOptions | null | undefined,
  runtimeModel?: ProviderModelDescriptor,
  translate: typeof t = t,
) {
  const caps = getRuntimeAwareModelCapabilities({ provider, model, runtimeModel });
  const selections =
    provider === "opencode"
      ? {
          ...modelOptions,
          variant: resolveOpenCodeVariantKey(
            (modelOptions as OpenCodeModelOptions | undefined)?.variant,
            caps.variantOptions,
          ),
        }
      : modelOptions;
  const descriptors = getProviderOptionDescriptors({ provider, caps, selections }).map(
    (descriptor) => presentTraitDescriptor(descriptor, provider, runtimeModel, translate),
  );
  const selects = descriptors.filter((d) => d.type === "select");
  const reasoning = selects.find((d) => d.role === "reasoning");
  const primarySelectDescriptor = reasoning && reasoning.options.length > 1 ? reasoning : null;
  const contextWindowDescriptor =
    selects.find((d) => d.role === "context" && d.id === "autoCompactWindow") ??
    selects.find((d) => d.role === "context") ??
    null;
  const toggles = descriptors.filter((d) => d.type === "boolean");
  const fastModeDescriptor = toggles.find((d) => d.id === "fastMode") ?? null;
  const thinkingDescriptor = toggles.find((d) => d.id === "thinking") ?? null;
  const effortLevels = selectOptions(primarySelectDescriptor);
  const contextWindowOptions = selectOptions(contextWindowDescriptor);
  const defaultEffort =
    primarySelectDescriptor?.options.find((option) => option.isDefault)?.id ??
    primarySelectDescriptor?.options[0]?.id ??
    null;
  const defaultContextWindow =
    contextWindowDescriptor?.options.find((option) => option.isDefault)?.id ??
    contextWindowDescriptor?.options[0]?.id ??
    null;
  const resolvedEffort = primarySelectDescriptor?.currentValue;
  const resolvedContextWindow = contextWindowDescriptor?.currentValue;
  const promptInjectedValues = caps.promptInjectedEffortLevels;
  const isPromptInjected = resolvedEffort ? promptInjectedValues.includes(resolvedEffort) : false;
  const effort = resolvedEffort && !isPromptInjected ? resolvedEffort : defaultEffort;

  const thinkingEnabled = thinkingDescriptor
    ? provider === "cursor"
      ? (thinkingDescriptor.currentValue ??
        getCursorBooleanModelParameter(model, "thinking") ??
        true)
      : (thinkingDescriptor.currentValue ?? true)
    : null;

  const fastModeEnabled =
    Boolean(fastModeDescriptor) &&
    (fastModeDescriptor?.currentValue ??
      (provider === "cursor" ? getCursorBooleanModelParameter(model, "fast") : false)) === true;
  const supportsUltrafastMode =
    provider === "codex" && runtimeModel?.supportsUltrafastMode === true;
  const ultrafastModeEnabled =
    supportsUltrafastMode &&
    (modelOptions as CodexModelOptions | undefined)?.serviceTier === "ultrafast";

  const contextWindow = resolvedContextWindow ?? defaultContextWindow;

  const ultrathinkPromptControlled =
    provider === "claudeAgent" &&
    promptInjectedValues.length > 0 &&
    isClaudeUltrathinkPrompt(prompt);
  const reasoningControl = resolveReasoningControl({
    descriptor: primarySelectDescriptor,
    activeValue: ultrathinkPromptControlled ? (promptInjectedValues[0] ?? null) : effort,
    promptInjectedValues,
  });

  return {
    caps,
    descriptors,
    primarySelectDescriptor,
    fastModeDescriptor,
    thinkingDescriptor,
    contextWindowDescriptor,
    promptInjectedValues,
    defaultEffort,
    effort,
    effortLevels,
    thinkingEnabled,
    fastModeEnabled,
    supportsUltrafastMode,
    ultrafastModeEnabled,
    contextWindowOptions,
    contextWindow,
    defaultContextWindow,
    ultrathinkPromptControlled,
    reasoningControl,
  };
}

/** Resolved composer trait state; the single shape every trait surface reads. */
export type ComposerTraitSelection = ReturnType<typeof getComposerTraitSelection>;

// Human label for the currently selected reasoning/thinking trait, shared by the
// composer trigger and any surface that summarizes a thread's model selection.
export function resolveComposerTraitStatusLabel(
  selection: Pick<
    ReturnType<typeof getComposerTraitSelection>,
    "effort" | "effortLevels" | "thinkingEnabled" | "ultrathinkPromptControlled"
  >,
  translate: typeof t = t,
): string | null {
  if (selection.ultrathinkPromptControlled) {
    return "Ultrathink";
  }
  const effortLabel = selection.effort
    ? (selection.effortLevels.find((level) => level.value === selection.effort)?.label ??
      selection.effort)
    : null;
  if (effortLabel) {
    return effortLabel;
  }
  return selection.thinkingEnabled !== null
    ? translate(selection.thinkingEnabled ? "chat:thinkingEnabled" : "chat:thinkingDisabled")
    : null;
}

// A model exposes a speed control either through an explicit descriptor or the
// legacy capability flag; every surface must agree on that test.
export function supportsComposerFastModeControl(
  selection: Pick<ReturnType<typeof getComposerTraitSelection>, "caps" | "fastModeDescriptor">,
): boolean {
  return selection.fastModeDescriptor !== null || selection.caps.supportsFastMode;
}

// Fast mode is only worth surfacing when the model exposes the control and it is on.
export function showsComposerFastModeBadge(
  selection: Pick<
    ReturnType<typeof getComposerTraitSelection>,
    "caps" | "fastModeDescriptor" | "fastModeEnabled"
  >,
): boolean {
  return supportsComposerFastModeControl(selection) && selection.fastModeEnabled;
}

export function hasVisibleComposerTraitControls(
  selection: Pick<
    ReturnType<typeof getComposerTraitSelection>,
    "caps" | "effortLevels" | "thinkingEnabled" | "contextWindowOptions" | "fastModeDescriptor"
  >,
  options?: {
    includeFastMode?: boolean;
    // Off when another surface (the effort slider card) already owns the effort ladder.
    includeEffort?: boolean;
  },
): boolean {
  return (
    ((options?.includeEffort ?? true) && selection.effortLevels.length > 0) ||
    selection.thinkingEnabled !== null ||
    selection.contextWindowOptions.length > 1 ||
    ((options?.includeFastMode ?? true) && supportsComposerFastModeControl(selection))
  );
}

export type ComposerEffortChangePlan =
  // Prompt-injected levels (Claude Ultrathink) rewrite the prompt instead of the options.
  | { readonly kind: "prompt"; readonly prompt: string }
  | { readonly kind: "options"; readonly patch: Record<string, unknown> };

// Single decision point for "the user picked effort X": every effort surface
// (radio menu, slider) turns its choice into the same prompt rewrite or option
// patch here, so ultrathink handling and option ids can never drift apart.
// Returns null when the change must be ignored (locked by the prompt, unknown value).
export function planComposerEffortChange(input: {
  provider: ProviderKind;
  selection: Pick<
    ReturnType<typeof getComposerTraitSelection>,
    | "effortLevels"
    | "promptInjectedValues"
    | "primarySelectDescriptor"
    | "ultrathinkPromptControlled"
  >;
  prompt: string;
  value: string;
}): ComposerEffortChangePlan | null {
  const { provider, selection, prompt, value } = input;
  if (selection.ultrathinkPromptControlled) return null;
  if (!value) return null;
  const nextOption = selection.effortLevels.find((option) => option.value === value);
  if (!nextOption) return null;
  if (selection.promptInjectedValues.includes(nextOption.value)) {
    if (provider !== "claudeAgent") return null;
    return {
      kind: "prompt",
      prompt:
        prompt.trim().length === 0
          ? ULTRATHINK_PROMPT_PREFIX
          : applyClaudePromptEffortPrefix(prompt, "ultrathink"),
    };
  }
  const optionId = selection.primarySelectDescriptor?.id ?? reasoningDescriptorId(provider);
  return { kind: "options", patch: buildProviderOptionPatch(provider, optionId, nextOption.value) };
}

// Keyboard cycling changes persisted effort only. Prompt-injected levels belong
// to explicit prompt edits, and an existing Ultrathink prefix keeps its lock.
export function planComposerEffortCycle(input: {
  provider: ProviderKind;
  selection: ComposerTraitSelection;
  prompt: string;
}): ComposerEffortChangePlan | null {
  const { selection } = input;
  if (selection.ultrathinkPromptControlled) return null;
  // Cycle only through real levels. Modes and presets stay in the menu.
  const ladder = selection.reasoningControl.ladder;
  if (!ladder) return null;
  const nextLevel = ladder.levels[(ladder.index + 1) % ladder.levels.length];
  return nextLevel ? planComposerEffortChange({ ...input, value: nextLevel.value }) : null;
}

export type ComposerOrderedEffortLadder = NonNullable<
  ComposerTraitSelection["reasoningControl"]["ladder"]
>;

// Jump to one position of the ordered ladder (0 is the least effort). Returns null when
// the ladder is not ordered, the index is off the ladder, or it is already the current one.
export function planComposerEffortSetIndex(input: {
  provider: ProviderKind;
  selection: ComposerTraitSelection;
  prompt: string;
  index: number;
}): ComposerEffortChangePlan | null {
  const ladder = input.selection.reasoningControl.ladder;
  if (!ladder) return null;
  const nextLevel = ladder.levels[input.index];
  // Compare values, not indexes: a mode can fill the same bar as the level it
  // runs on (Ultracode at xhigh), and clicking that bar must still leave the mode.
  if (!nextLevel || nextLevel.value === input.selection.effort) return null;
  return planComposerEffortChange({ ...input, value: nextLevel.value });
}

// One step along the ordered ladder: +1 is more effort, -1 is less. Returns null at
// either end (the step clamps) or when the ladder is not ordered.
export function planComposerEffortStep(input: {
  provider: ProviderKind;
  selection: ComposerTraitSelection;
  prompt: string;
  direction: 1 | -1;
}): ComposerEffortChangePlan | null {
  const ladder = input.selection.reasoningControl.ladder;
  if (!ladder) return null;
  return planComposerEffortSetIndex({ ...input, index: ladder.index + input.direction });
}
