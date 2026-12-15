// FILE: composerProviderRegistry.tsx
// Purpose: Normalizes provider-specific composer state for display and dispatch.
// Layer: Chat composer orchestration
// Depends on: shared model helpers and runtime model discovery metadata.

import {
  type ModelSlug,
  type ProviderKind,
  type ProviderModelDescriptor,
  type ProviderModelOptions,
} from "@synara/contracts";
import {
  getDefaultContextWindow,
  getDefaultEffort,
  hasContextWindowOption,
  isClaudeUltrathinkPrompt,
  normalizeClaudeModelOptions,
  normalizeCursorModelOptions,
  normalizeOmpModelOptions,
  normalizeOpenCodeModelOptions,
  normalizePiModelOptions,
  resolveDevinModelVariant,
  reasoningDescriptorId,
  providerOptionSelectionValue,
  resolveLabeledOptionValue,
  trimOrNull,
} from "@synara/shared/model";
import {
  getRuntimeAwareModelCapabilities,
  resolveOpenCodeVariantKey,
} from "./runtimeModelCapabilities";

export type ComposerProviderStateInput = {
  provider: ProviderKind;
  model: ModelSlug;
  runtimeModel?: ProviderModelDescriptor | undefined;
  prompt: string;
  modelOptions: ProviderModelOptions | null | undefined;
};

export type ComposerProviderState = {
  provider: ProviderKind;
  promptEffort: string | null;
  modelOptionsForDispatch: ProviderModelOptions[ProviderKind] | undefined;
  composerFrameClassName?: string;
  composerSurfaceClassName?: string;
  modelPickerIconClassName?: string;
};

export function getComposerProviderState(input: ComposerProviderStateInput): ComposerProviderState {
  const { provider, model, runtimeModel, prompt, modelOptions } = input;
  const caps = getRuntimeAwareModelCapabilities({ provider, model, runtimeModel });

  const saved = providerOptionSelectionValue(
    modelOptions?.[provider],
    reasoningDescriptorId(provider),
  );
  const rawEffort =
    provider === "opencode"
      ? resolveOpenCodeVariantKey(modelOptions?.opencode?.variant, caps.variantOptions)
      : typeof saved === "string"
        ? trimOrNull(saved)
        : null;
  const levels = provider === "opencode" ? caps.variantOptions : caps.reasoningEffortLevels;
  // Keep forward-compatible saved values before discovery. Once the catalog
  // is available, validate against the same options the composer presents.
  const pending =
    !levels?.length &&
    (provider === "codex" ||
      provider === "opencode" ||
      (!runtimeModel && (provider === "pi" || provider === "omp")) ||
      (provider === "antigravity" && runtimeModel?.supportedReasoningEfforts === undefined));
  const supported =
    rawEffort &&
    !caps.promptInjectedEffortLevels.includes(rawEffort) &&
    (pending || levels?.some((option) => option.value === rawEffort))
      ? rawEffort
      : undefined;
  const reasoningEffort = supported !== getDefaultEffort(caps) ? supported : undefined;
  const descriptor = caps.optionDescriptors?.find(
    (d) => d.type === "select" && d.role === "reasoning",
  );
  const current = descriptor?.type === "select" ? descriptor.currentValue : undefined;
  const promptEffort =
    supported ?? (levels?.length ? resolveLabeledOptionValue(levels, current) : null);
  let normalizedOptions: ProviderModelOptions[ProviderKind] | undefined;

  switch (provider) {
    case "codex": {
      const providerOptions = modelOptions?.codex;
      const fastModeEnabled = caps.supportsFastMode && providerOptions?.fastMode === true;
      const ultrafastRequested = providerOptions?.serviceTier === "ultrafast";
      const speedOptions = ultrafastRequested
        ? runtimeModel?.supportsUltrafastMode === true
          ? { serviceTier: "ultrafast" as const }
          : { fastMode: false }
        : fastModeEnabled || providerOptions?.fastMode === false
          ? { fastMode: fastModeEnabled }
          : {};
      const nextOptions = {
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...speedOptions,
      };
      normalizedOptions = Object.keys(nextOptions).length > 0 ? nextOptions : undefined;
      break;
    }
    case "claudeAgent":
      normalizedOptions = normalizeClaudeModelOptions(model, modelOptions?.claudeAgent, caps);
      break;
    case "cursor":
      normalizedOptions = normalizeCursorModelOptions(
        model,
        {
          ...modelOptions?.cursor,
          ...(promptEffort ? { reasoningEffort: promptEffort } : {}),
        },
        caps,
      );
      break;
    case "antigravity":
      // A saved Orchestrator option may name a planner even after a catalog change.
      normalizedOptions =
        rawEffort && model.trim().toLowerCase() === "orchestrator"
          ? { reasoningEffort: rawEffort }
          : reasoningEffort
            ? { reasoningEffort }
            : undefined;
      break;
    case "grok":
      normalizedOptions =
        reasoningEffort && modelOptions?.grok
          ? { reasoningEffort: modelOptions.grok.reasoningEffort }
          : undefined;
      break;
    case "droid":
      // Droid's advertised default is the mutable current CLI preference.
      normalizedOptions = supported ? { reasoningEffort: supported } : undefined;
      break;
    case "opencode":
      normalizedOptions = normalizeOpenCodeModelOptions({
        ...modelOptions?.opencode,
        variant: supported,
      });
      break;
    case "pi":
      normalizedOptions = normalizePiModelOptions(
        modelOptions?.pi,
        runtimeModel ? caps : undefined,
      );
      break;
    case "omp":
      normalizedOptions = normalizeOmpModelOptions(
        modelOptions?.omp,
        runtimeModel ? caps : undefined,
      );
      break;
    case "devin": {
      const providerOptions = modelOptions?.devin;
      const rawContextWindow = trimOrNull(providerOptions?.contextWindow);
      const defaultContextWindow = getDefaultContextWindow(caps);
      const contextWindow =
        rawContextWindow &&
        hasContextWindowOption(caps, rawContextWindow) &&
        rawContextWindow !== defaultContextWindow
          ? rawContextWindow
          : undefined;
      const fastModeEnabled = caps.supportsFastMode && providerOptions?.fastMode === true;
      const requestedThinking =
        caps.supportsThinkingToggle && providerOptions?.thinking !== undefined
          ? providerOptions.thinking
          : undefined;
      const modelVariant = resolveDevinModelVariant({
        model,
        runtimeModel,
        modelVariant: providerOptions?.modelVariant,
        reasoningEffort: supported,
        fastMode: caps.supportsFastMode ? providerOptions?.fastMode : undefined,
        thinking: requestedThinking,
        contextWindow:
          rawContextWindow && hasContextWindowOption(caps, rawContextWindow)
            ? rawContextWindow
            : undefined,
      });
      const nextOptions = {
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...(fastModeEnabled ? { fastMode: true } : {}),
        ...(requestedThinking !== undefined ? { thinking: requestedThinking } : {}),
        ...(contextWindow ? { contextWindow } : {}),
        ...(modelVariant &&
        (Boolean(reasoningEffort) ||
          fastModeEnabled ||
          requestedThinking !== undefined ||
          Boolean(contextWindow) ||
          Boolean(providerOptions?.modelVariant))
          ? { modelVariant }
          : {}),
      };
      normalizedOptions = Object.keys(nextOptions).length > 0 ? nextOptions : undefined;
      break;
    }
  }

  const ultrathinkActive =
    provider === "claudeAgent" &&
    caps.promptInjectedEffortLevels.length > 0 &&
    isClaudeUltrathinkPrompt(prompt);

  return {
    provider,
    promptEffort:
      promptEffort && caps.promptInjectedEffortLevels.includes(promptEffort) ? null : promptEffort,
    modelOptionsForDispatch: normalizedOptions,
    ...(ultrathinkActive ? { composerFrameClassName: "ultrathink-frame" } : {}),
    ...(ultrathinkActive ? { modelPickerIconClassName: "ultrathink-chroma" } : {}),
  };
}
