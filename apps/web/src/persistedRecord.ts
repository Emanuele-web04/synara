export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Assigning `__proto__` via bracket notation can mutate the object prototype (prototype pollution).
const UNSAFE_RECORD_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

export function sanitizeStringKeyedRecord<T>(
  value: unknown,
  sanitizeEntry: (rawEntry: unknown) => T | null,
): Record<string, T> {
  if (!isPlainObject(value)) {
    return {};
  }

  const result: Record<string, T> = {};
  for (const [key, rawEntry] of Object.entries(value)) {
    if (UNSAFE_RECORD_KEYS.has(key)) {
      continue;
    }
    const sanitized = sanitizeEntry(rawEntry);
    if (sanitized !== null) {
      result[key] = sanitized;
    }
  }
  return result;
}
