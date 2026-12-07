// FILE: composerTraits.ts
// Purpose: Centralizes composer trait resolution so menu surfaces read the same model capability state.
// Layer: Chat composer state helpers
// Depends on: shared model capability helpers and provider model option types.

import {
  CLAUDE_CODE_MODE_OPTIONS,
  type CodexModelOptions,
  type ProviderOptionDescriptor,
  type ProviderKind,
  type ProviderModelDescriptor,
} from "@synara/contracts";
import {
  currentDevinPairing,
  DEVIN_SPEED_VALUES,
  DEVIN_THOUGHT_LEVEL_VALUES,
  devinPairingDisplayLabel,
  devinPairingLegacySpeed,
  getDevinPairingModel,
  isDevinSpeed,
  isDevinThoughtLevel,
  resolveDevinPairingModelValue,
  type DevinPairingModel,
} from "@synara/shared/devinFusionPairing";
import {
  applyClaudePromptEffortPrefix,
  getProviderOptionCurrentValue,
  getProviderOptionDescriptors,
  isClaudeUltrathinkPrompt,
  trimOrNull,
} from "@synara/shared/model";

import { buildProviderOptionPatch, type ProviderOptions } from "../../providerModelOptions";
import { getRuntimeAwareModelCapabilities } from "./runtimeModelCapabilities";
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

function asSelectDescriptor(
  descriptor: ProviderOptionDescriptor | undefined,
): Extract<ProviderOptionDescriptor, { type: "select" }> | null {
  return descriptor?.type === "select" ? descriptor : null;
}

function asBooleanDescriptor(
  descriptor: ProviderOptionDescriptor | undefined,
): Extract<ProviderOptionDescriptor, { type: "boolean" }> | null {
  return descriptor?.type === "boolean" ? descriptor : null;
}

function primaryTraitSelectDescriptor(
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
): Extract<ProviderOptionDescriptor, { type: "select" }> | null {
  const descriptor = descriptors.find(
    (candidate): candidate is Extract<ProviderOptionDescriptor, { type: "select" }> =>
      candidate.type === "select" &&
      candidate.id !== "contextWindow" &&
      candidate.id !== "autoCompactWindow",
  );
  return descriptor && descriptor.options.length > 1 ? descriptor : null;
}

function selectOptions(descriptor: Extract<ProviderOptionDescriptor, { type: "select" }> | null) {
  return (
    descriptor?.options.map((option) => ({
      value: option.id,
      label: option.label,
      ...(option.description ? { description: option.description } : {}),
      ...(option.isDefault ? { isDefault: true as const } : {}),
    })) ?? []
  );
}

// Merges legacy capability flags with descriptor-specific prompt injection hints.
function promptInjectedValuesForDescriptor(
  capsPromptInjectedValues: ReadonlyArray<string>,
  descriptor: Extract<ProviderOptionDescriptor, { type: "select" }> | null,
) {
  return Array.from(
    new Set([...capsPromptInjectedValues, ...(descriptor?.promptInjectedValues ?? [])]),
  );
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
  const label = labelKey ? translate(labelKey) : descriptor.label;
  if (descriptor.type !== "select") return { ...descriptor, label };
  const isContext = descriptor.id === "contextWindow" || descriptor.id === "autoCompactWindow";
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
        ...(optionLabelKey ? { label: translate(optionLabelKey) } : {}),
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
  const descriptors = getProviderOptionDescriptors({
    provider,
    caps,
    selections: modelOptions as Record<string, unknown> | undefined,
  }).map((descriptor) => presentTraitDescriptor(descriptor, provider, runtimeModel, translate));
  const primarySelectDescriptor = primaryTraitSelectDescriptor(descriptors);
  const contextWindowDescriptor = asSelectDescriptor(
    descriptors.find((descriptor) => descriptor.id === "autoCompactWindow") ??
      descriptors.find((descriptor) => descriptor.id === "contextWindow"),
  );
  const fastModeDescriptor = asBooleanDescriptor(
    descriptors.find((descriptor) => descriptor.id === "fastMode"),
  );
  const thinkingDescriptor = asBooleanDescriptor(
    descriptors.find((descriptor) => descriptor.id === "thinking"),
  );
  const discoveredEffortLevels = selectOptions(primarySelectDescriptor);
  const contextWindowOptions = selectOptions(contextWindowDescriptor);
  const defaultEffort =
    primarySelectDescriptor?.options.find((option) => option.isDefault)?.id ??
    primarySelectDescriptor?.options[0]?.id ??
    null;
  const defaultContextWindow =
    contextWindowDescriptor?.options.find((option) => option.isDefault)?.id ??
    contextWindowDescriptor?.options[0]?.id ??
    null;
  const resolvedEffort = trimOrNull(
    getProviderOptionCurrentValue(primarySelectDescriptor) as string | undefined,
  );
  const resolvedContextWindow = trimOrNull(
    getProviderOptionCurrentValue(contextWindowDescriptor) as string | undefined,
  );
  const promptInjectedValues = promptInjectedValuesForDescriptor(
    caps.promptInjectedEffortLevels,
    primarySelectDescriptor,
  );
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

  const pairing = provider === "devin" ? getDevinPairingModel(runtimeModel) : null;
  const pairingSelection = pairing ? currentDevinPairing(pairing, modelOptions as never) : null;
  const legacyPairingVariant =
    pairing && pairingSelection?.legacyUid
      ? pairing.variants.find((variant) => variant.uid === pairingSelection.legacyUid)
      : undefined;
  const speedDescriptor = asSelectDescriptor(
    descriptors.find((descriptor) => descriptor.id === "speed"),
  );
  const persistedThoughtLevelRaw = (modelOptions as Record<string, unknown> | null | undefined)
    ?.thought_level;
  const persistedThoughtLevel =
    typeof persistedThoughtLevelRaw === "string" ? trimOrNull(persistedThoughtLevelRaw) : null;
  const persistedLegacyEffortRaw = (modelOptions as Record<string, unknown> | null | undefined)
    ?.reasoningEffort;
  const persistedLegacyEffort =
    typeof persistedLegacyEffortRaw === "string" ? trimOrNull(persistedLegacyEffortRaw) : null;
  const legacyPairingEffort = legacyPairingVariant?.parts.effort;
  const pairingLead = pairingSelection?.parts.lead;
  const pairingSupportedThoughtLevels = new Set(
    pairing && pairingLead
      ? pairing.variants
          .filter(
            (variant) =>
              variant.parts.lead === pairingLead && isDevinThoughtLevel(variant.parts.effort),
          )
          .map((variant) => variant.parts.effort)
      : [],
  );
  const pairingThoughtLevels = pairing
    ? DEVIN_THOUGHT_LEVEL_VALUES.filter((value) => pairingSupportedThoughtLevels.has(value)).map(
        (value) =>
          discoveredEffortLevels.find((option) => option.value === value) ?? {
            value,
            label:
              value === "xhigh"
                ? translate("chat:effortExtraHigh")
                : value === "none"
                  ? translate("chat:none")
                  : value === "minimal"
                    ? translate("chat:effortMinimal")
                    : `${value.charAt(0).toUpperCase()}${value.slice(1)}`,
          },
      )
    : [];
  const canonicalPairingEffort = pairingSelection?.parts.effort;
  const pairingThoughtLevel = pairing
    ? persistedThoughtLevel && isDevinThoughtLevel(persistedThoughtLevel)
      ? persistedThoughtLevel
      : persistedLegacyEffort && isDevinThoughtLevel(persistedLegacyEffort)
        ? persistedLegacyEffort
        : legacyPairingEffort && isDevinThoughtLevel(legacyPairingEffort)
          ? legacyPairingEffort
          : canonicalPairingEffort && isDevinThoughtLevel(canonicalPairingEffort)
            ? canonicalPairingEffort
            : effort
    : null;
  const persistedSpeedRaw = (modelOptions as Record<string, unknown> | null | undefined)?.speed;
  const persistedSpeed =
    typeof persistedSpeedRaw === "string" ? trimOrNull(persistedSpeedRaw) : null;
  const descriptorSpeed = trimOrNull(
    getProviderOptionCurrentValue(speedDescriptor) as string | undefined,
  );
  const pairingSpeed = pairing
    ? persistedSpeed && isDevinSpeed(persistedSpeed)
      ? persistedSpeed
      : (modelOptions as Record<string, unknown> | null | undefined)?.fastMode === true
        ? "ultrafast"
        : legacyPairingVariant
          ? devinPairingLegacySpeed(legacyPairingVariant.parts)
          : (descriptorSpeed ?? "standard")
    : null;
  const pairingSpeedLevels = pairing
    ? speedDescriptor
      ? selectOptions(speedDescriptor)
      : DEVIN_SPEED_VALUES.map((value) => ({
          value,
          label:
            value === "ultrafast"
              ? translate("chat:traitsPicker_ultrafast")
              : translate("chat:standard"),
          ...(value === "standard" ? { isDefault: true as const } : {}),
        }))
    : [];
  const pairingLabel =
    pairing && pairingSelection?.explicit
      ? devinPairingDisplayLabel(pairing, pairingSelection.parts)
      : null;

  const ultrathinkPromptControlled =
    promptInjectedValues.length > 0 && isClaudeUltrathinkPrompt(prompt);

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
    effortLevels: pairing ? pairingThoughtLevels : discoveredEffortLevels,
    pairingThoughtLevels,
    thinkingEnabled,
    fastModeEnabled,
    supportsUltrafastMode,
    ultrafastModeEnabled,
    contextWindowOptions,
    contextWindow,
    defaultContextWindow,
    pairing,
    pairingSelection,
    pairingThoughtLevel,
    pairingSpeed,
    pairingSpeedLevels,
    pairingLabel,
    ultrathinkPromptControlled,
  };
}

// Pairing composition is a lookup among canonical ACP model values. Thought level
// and speed are written to their independent config ids, while legacy matrix and
// generic trait pins are cleared so they cannot override the explicit selection.
export function buildDevinPairingSelectionPatch(input: {
  readonly pairing: DevinPairingModel;
  readonly selection: Pick<
    ComposerTraitSelection,
    "pairingSelection" | "pairingThoughtLevel" | "pairingSpeed"
  >;
  readonly lead?: string;
  readonly sidekick?: string;
  readonly thoughtLevel?: string;
  readonly speed?: string;
}): Record<string, unknown> | null {
  const current = input.selection.pairingSelection;
  const lead = input.lead ?? current?.parts.lead;
  const sidekick = input.sidekick ?? current?.parts.sidekick;
  const model = resolveDevinPairingModelValue(input.pairing, { lead, sidekick });
  const thoughtLevel = input.thoughtLevel ?? input.selection.pairingThoughtLevel;
  const speed = input.speed ?? input.selection.pairingSpeed;
  if (!model || !thoughtLevel || !speed) return null;
  return {
    modelVariant: model,
    thought_level: thoughtLevel,
    speed,
    reasoningEffort: undefined,
    fastMode: undefined,
    thinking: undefined,
    contextWindow: undefined,
  };
}

/** Resolved composer trait state; the single shape every trait surface reads. */
export type ComposerTraitSelection = ReturnType<typeof getComposerTraitSelection>;

// Human label for the currently selected reasoning/thinking trait, shared by the
// composer trigger and any surface that summarizes a thread's model selection.
export function resolveComposerTraitStatusLabel(
  selection: Pick<
    ReturnType<typeof getComposerTraitSelection>,
    "effort" | "effortLevels" | "thinkingEnabled" | "ultrathinkPromptControlled" | "pairingLabel"
  >,
  translate: typeof t = t,
): string | null {
  if (selection.ultrathinkPromptControlled) {
    return "Ultrathink";
  }
  if (selection.pairingLabel) return selection.pairingLabel;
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

// Persisted option key for the primary effort ladder when the descriptor is missing.
function fallbackEffortOptionId(provider: ProviderKind): string {
  if (provider === "opencode") return "variant";
  if (provider === "pi" || provider === "omp") return "thinkingLevel";
  if (provider === "claudeAgent") return "effort";
  return "reasoningEffort";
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
    return {
      kind: "prompt",
      prompt:
        prompt.trim().length === 0
          ? ULTRATHINK_PROMPT_PREFIX
          : applyClaudePromptEffortPrefix(prompt, "ultrathink"),
    };
  }
  const optionId = selection.primarySelectDescriptor?.id ?? fallbackEffortOptionId(provider);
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
  const promptInjectedValues = new Set(selection.promptInjectedValues);
  const levels = selection.effortLevels.filter((level) => !promptInjectedValues.has(level.value));
  if (levels.length < 2) return null;
  const currentIndex = levels.findIndex((level) => level.value === selection.effort);
  const nextLevel = levels[(currentIndex + 1) % levels.length];
  return nextLevel ? planComposerEffortChange({ ...input, value: nextLevel.value }) : null;
}

// Index of the effort the slider thumb should rest on. While Ultrathink is
// pinned by the prompt the resolved `effort` falls back to the default, so the
// thumb follows the prompt-injected level instead when the ladder exposes it.
export function resolveComposerEffortLadderIndex(
  selection: Pick<
    ReturnType<typeof getComposerTraitSelection>,
    "effort" | "effortLevels" | "promptInjectedValues" | "ultrathinkPromptControlled"
  >,
): number {
  if (selection.ultrathinkPromptControlled) {
    const promptInjectedValues = new Set(selection.promptInjectedValues);
    const injectedIndex = selection.effortLevels.findIndex((level) =>
      promptInjectedValues.has(level.value),
    );
    if (injectedIndex >= 0) return injectedIndex;
  }
  const index = selection.effortLevels.findIndex((level) => level.value === selection.effort);
  return index >= 0 ? index : 0;
}

// Canonical effort ids from least to most reasoning. A ladder counts as ordered only
// when every level is one of these and they appear in this order.
const ORDERED_EFFORT_RANK = new Map<string, number>(
  ["off", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"].map(
    (value, rank) => [value, rank] as const,
  ),
);
// Descriptors that carry a reasoning ladder. OpenCode variants and other selects are
// named choices with no inherent order.
const ORDERED_EFFORT_DESCRIPTOR_IDS = new Set(["reasoningEffort", "effort", "thinkingLevel"]);
// Claude Code modes (Ultracode) run on top of an API effort instead of extending the ladder.
const EFFORT_MODE_VALUES = new Set<string>(CLAUDE_CODE_MODE_OPTIONS);

export type ComposerOrderedEffortLadder = {
  readonly levels: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  /** Position of the current effort within `levels`. */
  readonly index: number;
};

// The model's effort ladder when it is a strict low-to-high scale and the current effort
// sits on it; null otherwise (no ladder, variant/unknown values, a mode or Ultrathink
// active). Prompt-injected levels and modes stay picker-only.
export function resolveComposerOrderedEffortLadder(
  selection: Pick<
    ComposerTraitSelection,
    | "effort"
    | "effortLevels"
    | "primarySelectDescriptor"
    | "promptInjectedValues"
    | "ultrathinkPromptControlled"
  >,
): ComposerOrderedEffortLadder | null {
  if (selection.ultrathinkPromptControlled) return null;
  const descriptorId = selection.primarySelectDescriptor?.id;
  if (!descriptorId || !ORDERED_EFFORT_DESCRIPTOR_IDS.has(descriptorId)) return null;
  const levels = selection.effortLevels.filter(
    (level) =>
      !selection.promptInjectedValues.includes(level.value) && !EFFORT_MODE_VALUES.has(level.value),
  );
  if (levels.length < 2) return null;
  let previousRank = -1;
  for (const level of levels) {
    const rank = ORDERED_EFFORT_RANK.get(level.value) ?? -1;
    if (rank <= previousRank) return null;
    previousRank = rank;
  }
  const index = levels.findIndex((level) => level.value === selection.effort);
  return index >= 0 ? { levels, index } : null;
}

// Jump to one position of the ordered ladder (0 is the least effort). Returns null when
// the ladder is not ordered, the index is off the ladder, or it is already the current one.
export function planComposerEffortSetIndex(input: {
  provider: ProviderKind;
  selection: ComposerTraitSelection;
  prompt: string;
  index: number;
}): ComposerEffortChangePlan | null {
  const ladder = resolveComposerOrderedEffortLadder(input.selection);
  if (!ladder || input.index === ladder.index) return null;
  const nextLevel = ladder.levels[input.index];
  return nextLevel ? planComposerEffortChange({ ...input, value: nextLevel.value }) : null;
}

// One step along the ordered ladder: +1 is more effort, -1 is less. Returns null at
// either end (the step clamps) or when the ladder is not ordered.
export function planComposerEffortStep(input: {
  provider: ProviderKind;
  selection: ComposerTraitSelection;
  prompt: string;
  direction: 1 | -1;
}): ComposerEffortChangePlan | null {
  const ladder = resolveComposerOrderedEffortLadder(input.selection);
  if (!ladder) return null;
  return planComposerEffortSetIndex({ ...input, index: ladder.index + input.direction });
}
