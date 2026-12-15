// FILE: openCodeReasoningOptions.ts
// Purpose: Normalize models.dev/OpenCode reasoning option metadata.
// Layer: Server provider discovery utility
import type { ProviderReasoningEffortDescriptor as OpenCodeReasoningDescriptor } from "@synara/contracts";
import { reasoningValueSemantics } from "@synara/shared/model";
import { nonEmptyTrimmed } from "@synara/shared/text";

export function trimNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" ? nonEmptyTrimmed(value) : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function readOpenCodeEffortSetting(settings: Record<string, unknown>): string | undefined {
  const thinking = asRecord(settings.thinkingConfig) ?? asRecord(settings.thinking_config);
  const reasoning = asRecord(settings.reasoning);
  const reasoningConfig = asRecord(settings.reasoningConfig) ?? asRecord(settings.reasoning_config);
  return (
    trimNonEmptyString(settings.reasoningEffort) ??
    trimNonEmptyString(settings.reasoning_effort) ??
    trimNonEmptyString(settings.effort) ??
    trimNonEmptyString(thinking?.thinkingLevel) ??
    trimNonEmptyString(thinking?.thinking_level) ??
    trimNonEmptyString(reasoning?.effort) ??
    trimNonEmptyString(reasoningConfig?.maxReasoningEffort) ??
    trimNonEmptyString(reasoningConfig?.max_reasoning_effort)
  );
}

/**
 * Reads the effort-shaped entries from models.dev's `reasoning_options` field.
 * Toggle and budget entries are intentionally ignored because the OpenCode
 * picker can only dispatch discrete effort variants through its `variant`
 * option. A null effort value is OpenCode's documented spelling for `none`.
 */
function parseOpenCodeReasoningOptions(value: unknown): ReadonlyArray<OpenCodeReasoningDescriptor> {
  if (!Array.isArray(value)) {
    return [];
  }

  const descriptors = new Map<string, OpenCodeReasoningDescriptor>();
  for (const entry of value) {
    const option = asRecord(entry);
    if (option?.type !== "effort" || !Array.isArray(option.values)) {
      continue;
    }

    for (const rawValue of option.values) {
      const effort = rawValue === null ? "none" : trimNonEmptyString(rawValue);
      if (!effort || descriptors.has(effort)) {
        continue;
      }

      const label = option.values.length === 1 ? trimNonEmptyString(option.label) : undefined;
      const description = trimNonEmptyString(option.description);
      descriptors.set(effort, {
        value: effort,
        ...(label ? { label } : {}),
        ...(description ? { description } : {}),
        ...reasoningValueSemantics(effort),
      });
    }
  }

  return [...descriptors.values()];
}

/**
 * Picks a default descriptor value by provider family. Used when the CLI does
 * not name a default; prefer the native level over aliases with the same effort.
 */
export function inferOpenCodeDefaultReasoningEffort(
  providerId: string,
  descriptors: ReadonlyArray<OpenCodeReasoningDescriptor>,
): string | undefined {
  if (descriptors.length === 1) {
    return descriptors[0]?.value;
  }
  const findEffort = (value: string): string | undefined =>
    descriptors.find((d) => d.value === value && d.kind !== "preset" && !d.apiEffortValue)?.value ??
    descriptors.find((d) => d.apiEffortValue === value)?.value;

  const normalizedProviderId = providerId.trim().toLowerCase();
  if (normalizedProviderId === "anthropic" || normalizedProviderId.startsWith("google")) {
    return findEffort("high");
  }
  if (normalizedProviderId === "openai" || normalizedProviderId === "opencode") {
    return findEffort("medium") ?? findEffort("high");
  }
  return undefined;
}

export function isOpenCodeVariantDisabled(value: unknown): boolean {
  const variant = asRecord(value);
  return variant?.disabled === true || variant?.enabled === false;
}

function parseOpenCodeVariants(variants: Record<string, unknown>): OpenCodeReasoningDescriptor[] {
  const descriptors: OpenCodeReasoningDescriptor[] = [];
  for (const [value, raw] of Object.entries(variants)) {
    const variant = asRecord(raw);
    if (!variant || !value || value !== value.trim() || isOpenCodeVariantDisabled(variant))
      continue;
    const setting = readOpenCodeEffortSetting(variant);
    const semantics = reasoningValueSemantics(setting ?? value);
    // Thinking levels can be enum names (HIGH). Variant keys and opaque presets are case-sensitive.
    const effort = semantics.kind === "preset" ? setting : setting?.toLowerCase();
    const keys = Object.keys(variant);
    // Empty objects are native variant keys. Display metadata alone only
    // identifies a reasoning choice when the key is a known effort or mode.
    const hasReasoning = keys.some((key) => /^(thinking|reasoning)(Config|_config)?$/u.test(key));
    const labeledLevel =
      semantics.kind !== "preset" &&
      keys.every((key) => ["label", "description", "enabled", "disabled"].includes(key));
    if (!effort && keys.length && !hasReasoning && !labeledLevel) continue;
    const label = trimNonEmptyString(variant.label);
    const description = trimNonEmptyString(variant.description);
    descriptors.push({
      value,
      ...semantics,
      ...(effort && effort !== value ? { apiEffortValue: effort } : {}),
      ...(label ? { label } : {}),
      ...(description ? { description } : {}),
    });
  }
  return descriptors;
}

// The picker uses the first option at each rank for its slider.
function compareOpenCodeEfforts(a: OpenCodeReasoningDescriptor, b: OpenCodeReasoningDescriptor) {
  const rank = (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER);
  if (rank || a.rank === undefined) return rank;
  return Number(!!a.apiEffortValue) - Number(!!b.apiEffortValue);
}

function resolveOpenCodeVariantDefault(
  descriptors: readonly OpenCodeReasoningDescriptor[],
  value: string | undefined,
) {
  if (!value) return undefined;
  return (
    descriptors.find((d) => d.value === value)?.value ??
    descriptors.find((d) => d.apiEffortValue === value)?.value ??
    descriptors.find(
      (d) =>
        d.kind !== "preset" && (d.apiEffortValue ?? d.value).toLowerCase() === value.toLowerCase(),
    )?.value
  );
}

// The CLI and server use the same model metadata. Normalized variants (even
// an empty record) supersede models.dev options, which can include disabled keys.
export function readOpenCodeReasoning(model: Record<string, unknown>) {
  const variants = asRecord(model.variants);
  const options = asRecord(model.options);
  const choices = variants
    ? parseOpenCodeVariants(variants)
    : parseOpenCodeReasoningOptions(
        model.reasoning_options ??
          model.reasoningOptions ??
          options?.reasoning_options ??
          options?.reasoningOptions,
      );
  const supportedReasoningEfforts = choices.toSorted(compareOpenCodeEfforts);
  const requested =
    trimNonEmptyString(model.defaultReasoningEffort) ??
    trimNonEmptyString(model.default_reasoning_effort) ??
    (options && readOpenCodeEffortSetting(options));
  return {
    supportedReasoningEfforts,
    defaultReasoningEffort: resolveOpenCodeVariantDefault(supportedReasoningEfforts, requested),
    variants,
    hasRequestedDefault: requested !== undefined,
  };
}
