import { SECRET_VALUE_MAX_LENGTH } from "@synara/contracts";
import { Effect, Layer, ServiceMap } from "effect";

import { MAX_SECRET_FILES, SECRET_FILE_TTL_MS } from "./TemporarySecretFiles.ts";

const REDACTED = "[redacted]";

export function makeSecretValueRegistry() {
  const entries = new Map<string, { timer: NodeJS.Timeout; expiresAt: number }>();
  let values: string[] = [];

  function remove(value: string) {
    clearTimeout(entries.get(value)?.timer);
    entries.delete(value);
    values = values.filter((entry) => entry !== value);
  }

  function register(value: string, remainingMs = SECRET_FILE_TTL_MS) {
    if (value.length > SECRET_VALUE_MAX_LENGTH || !(remainingMs > 0)) return;
    value = value.trim();
    // Short values would replace common words throughout unrelated transcripts.
    if (value.length < 8) return;
    const delay = Math.min(remainingMs, SECRET_FILE_TTL_MS);
    const expiresAt = Date.now() + delay;
    const existing = entries.get(value);
    if (existing && existing.expiresAt >= expiresAt) return;
    if (existing) remove(value);
    if (entries.size === MAX_SECRET_FILES) remove(entries.keys().next().value!);
    entries.set(value, { timer: setTimeout(remove, delay, value).unref(), expiresAt });
    values = [...entries.keys()].toSorted((a, b) => b.length - a.length);
  }

  function scrub(text: string) {
    for (const value of values) {
      if (text.includes(value)) text = text.replaceAll(value, REDACTED);
    }
    return text;
  }

  function prefixLength(text: string) {
    let longest = 0;
    for (const value of values) {
      if (value.length <= longest + 1) break;
      for (
        let i = text.indexOf(value[0]!, Math.max(0, text.length - value.length + 1));
        i !== -1 && text.length - i > longest;
        i = text.indexOf(value[0]!, i + 1)
      ) {
        if (value.startsWith(text.slice(i))) longest = text.length - i;
      }
    }
    return longest;
  }

  return {
    register,
    scrub,
    prefixLength,
    isEmpty: () => entries.size === 0,
    clear: () => {
      for (const entry of entries.values()) clearTimeout(entry.timer);
      entries.clear();
      values = [];
    },
  };
}

export type SecretValueRegistryShape = ReturnType<typeof makeSecretValueRegistry>;
export class SecretValueRegistry extends ServiceMap.Service<
  SecretValueRegistry,
  SecretValueRegistryShape
>()("synara/secrets/SecretValueRegistry") {}

export const SecretValueRegistryLive = Layer.effect(
  SecretValueRegistry,
  Effect.acquireRelease(Effect.sync(makeSecretValueRegistry), (registry) =>
    Effect.sync(registry.clear),
  ),
);
