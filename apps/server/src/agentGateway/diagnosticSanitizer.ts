import { redactSensitiveProcessArgs } from "../processArgumentRedaction.ts";

const SENSITIVE_KEY = /(?:authorization|cookie|credential|password|secret|token|api[-_]?key)/i;
const MAX_STRING_CHARS = 4_000;
const MAX_ARRAY_ITEMS = 50;
const MAX_OBJECT_KEYS = 50;
/** Tool payloads nest deep: projected activity wraps the driver result under data.rawOutput.details.structuredContent, and depth 5 cut it off. */
const MAX_DEPTH = 12;

// Only the normalized usage event has a numeric counter schema; keep credentials and provider payloads redacted.
const USAGE_COUNTER_KEYS = new Set([
  "usedTokens",
  "totalProcessedTokens",
  "maxTokens",
  "inputTokens",
  "cachedInputTokens",
  "outputTokens",
  "reasoningOutputTokens",
  "lastUsedTokens",
  "lastInputTokens",
  "lastCachedInputTokens",
  "lastOutputTokens",
  "lastReasoningOutputTokens",
  "cacheCreationInputTokens",
]);
type UsageContext = "event" | "payload" | "usage" | "cumulative" | undefined;

function redactSensitiveDiagnosticString(value: string): string {
  return redactSensitiveProcessArgs(value)
    .replace(
      /\b((?:authorization|proxy-authorization)\s*:\s*)(?:(?:basic|bearer)\s+)?[^\s,;]+/giu,
      "$1[redacted]",
    )
    .replace(
      /([?&](?:access[-_]?token|api[-_]?key|auth|authorization|cookie|credential|password|secret|token)=)[^&#\s]*/giu,
      "$1[redacted]",
    )
    .replace(
      /\b((?:access[-_]?token|api[-_]?key|auth|authorization|cookie|credential|password|secret|token)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&]+)/giu,
      "$1[redacted]",
    );
}

export function sanitizeDiagnosticValue(value: unknown, depth = 0): unknown {
  const isUsageEvent =
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value as Record<string, unknown>).type === "thread.token-usage.updated";
  return sanitizeValue(value, depth, isUsageEvent ? "event" : undefined);
}

function sanitizeValue(value: unknown, depth: number, usageContext: UsageContext): unknown {
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") {
    const redacted = redactSensitiveDiagnosticString(value);
    return redacted.length <= MAX_STRING_CHARS
      ? redacted
      : `${redacted.slice(0, MAX_STRING_CHARS)}… [truncated ${redacted.length - MAX_STRING_CHARS} chars]`;
  }
  if (depth >= MAX_DEPTH) return "[depth limit]";
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((entry) => sanitizeValue(entry, depth + 1, undefined));
  }
  if (typeof value !== "object") return String(value);
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .slice(0, MAX_OBJECT_KEYS)
      .map(([key, entry]) => {
        const isUsageCounter =
          (usageContext === "usage" || usageContext === "cumulative") &&
          (USAGE_COUNTER_KEYS.has(key) || (key === "tokenAccountingVersion" && entry === 1)) &&
          typeof entry === "number" &&
          Number.isSafeInteger(entry) &&
          entry >= 0;
        const childContext: UsageContext =
          usageContext === "event" && key === "payload"
            ? "payload"
            : usageContext === "payload" && key === "usage"
              ? "usage"
              : usageContext === "usage" && key === "cumulativeUsage"
                ? "cumulative"
                : undefined;
        return [
          key,
          SENSITIVE_KEY.test(key) && !isUsageCounter
            ? "[redacted]"
            : sanitizeValue(entry, depth + 1, childContext),
        ];
      }),
  );
}
