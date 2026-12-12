// FILE: openCodeReasoningOptions.ts
// Purpose: Normalize models.dev/OpenCode reasoning option metadata.
// Layer: Server provider discovery utility
import { reasoningValueSemantics } from "@synara/shared/model";

export interface OpenCodeReasoningDescriptor {
  readonly value: string;
  readonly label?: string;
  readonly description?: string;
  readonly kind?: "level" | "mode" | "preset";
  readonly rank?: number;
  /** The inner effort the variant maps to; `value` is the dispatched variant key. */
  readonly effort?: string;
}

function trimNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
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
export function parseOpenCodeReasoningOptions(
  value: unknown,
): ReadonlyArray<OpenCodeReasoningDescriptor> {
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

      const label = trimNonEmptyString(option.label);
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
    descriptors.find(
      (d) => d.value === value && d.kind !== "preset" && (!d.effort || d.effort === value),
    )?.value ?? descriptors.find((d) => d.effort === value)?.value;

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

export function parseOpenCodeVariants(
  variants: Record<string, unknown>,
): OpenCodeReasoningDescriptor[] {
  const descriptors: OpenCodeReasoningDescriptor[] = [];
  for (const [value, raw] of Object.entries(variants)) {
    const variant = asRecord(raw);
    if (!variant || !value.trim() || isOpenCodeVariantDisabled(variant)) continue;
    const effort = readOpenCodeEffortSetting(variant);
    if (
      !effort &&
      Object.keys(variant).length &&
      ![
        "thinking",
        "thinkingConfig",
        "thinking_config",
        "reasoning",
        "reasoningConfig",
        "reasoning_config",
      ].some((key) => key in variant)
    )
      continue;
    const semantics = reasoningValueSemantics(effort ?? value);
    const label = trimNonEmptyString(variant.label);
    const description = trimNonEmptyString(variant.description);
    descriptors.push({
      value,
      ...semantics,
      ...(effort ? { effort } : {}),
      ...(label ? { label } : {}),
      ...(description ? { description } : {}),
    });
  }
  return descriptors;
}

// The picker uses the first option at each rank for its slider.
export function compareOpenCodeEfforts(
  a: OpenCodeReasoningDescriptor,
  b: OpenCodeReasoningDescriptor,
) {
  const rank = (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER);
  if (rank || a.rank === undefined) return rank;
  const alias = (d: OpenCodeReasoningDescriptor) => d.effort !== undefined && d.effort !== d.value;
  return Number(alias(a)) - Number(alias(b));
}

export function resolveOpenCodeVariantDefault(
  descriptors: readonly OpenCodeReasoningDescriptor[],
  value: string | undefined,
) {
  if (!value) return undefined;
  return (
    descriptors.find((d) => d.kind !== "preset" && d.value === value)?.value ??
    descriptors.find((d) => d.effort === value)?.value ??
    descriptors.find((d) => d.value === value)?.value
  );
}

export function openCodeEffortOption({ effort, ...option }: OpenCodeReasoningDescriptor) {
  return {
    ...option,
    ...(effort && effort !== option.value ? { apiEffortValue: effort } : {}),
  };
}
