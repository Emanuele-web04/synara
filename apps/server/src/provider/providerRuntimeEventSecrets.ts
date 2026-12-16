import { isDeepStrictEqual } from "node:util";
import type { ProviderRuntimeEvent, ThreadId } from "@synara/contracts";

import type { SecretValueRegistryShape } from "../secrets/secretValueRegistry.ts";

const MAX_PENDING_THREADS = 128;
const RAW_FIELDS = new Set(["source"]);
const PROTOCOL_FIELDS = new Set([
  "class",
  "exitKind",
  "interactionMode",
  "itemType",
  "outcome",
  "requestType",
  "state",
  "status",
  "streamKind",
  "target",
  "taskId",
  "toolCallId",
  "toolUseId",
]);

export function scrubProviderData(
  data: unknown,
  secrets: SecretValueRegistryShape,
  protectedFields?: ReadonlySet<string>,
): unknown {
  if (secrets.isEmpty()) return data;
  const seen = new WeakMap<object, unknown>();
  function visit(value: unknown, depth: number): unknown {
    if (typeof value === "string") return secrets.scrub(value);
    if (!value || typeof value !== "object") return value;
    if (depth > 64) return "[redacted]";
    if (seen.has(value)) return seen.get(value);
    const prototype = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return value;
    const copy: Record<string, unknown> = Array.isArray(value) ? [] : Object.create(null);
    seen.set(value, copy);
    let changed = false;
    for (const [key, child] of Object.entries(value)) {
      const next = depth === 0 && protectedFields?.has(key) ? child : visit(child, depth + 1);
      const nextKey =
        (depth === 0 && protectedFields) || Array.isArray(value) ? key : secrets.scrub(key);
      copy[nextKey] = next;
      changed ||= next !== child || nextKey !== key;
    }
    const result = changed ? copy : value;
    seen.set(value, result);
    return result;
  }
  return visit(data, 0);
}

type DeltaEvent = Extract<ProviderRuntimeEvent, { type: "content.delta" | "turn.proposed.delta" }>;

function sameStream(a: DeltaEvent, b: DeltaEvent) {
  return (
    a.provider === b.provider &&
    a.providerInstanceId === b.providerInstanceId &&
    a.lifecycleGeneration === b.lifecycleGeneration &&
    a.turnId === b.turnId &&
    a.parentTurnId === b.parentTurnId &&
    a.itemId === b.itemId &&
    isDeepStrictEqual(a.providerRefs, b.providerRefs) &&
    ((a.type === "turn.proposed.delta" && b.type === a.type) ||
      (a.type === "content.delta" &&
        b.type === a.type &&
        a.payload.streamKind === b.payload.streamKind &&
        a.payload.contentIndex === b.payload.contentIndex &&
        a.payload.summaryIndex === b.payload.summaryIndex))
  );
}

function withDelta(event: DeltaEvent, delta: string): DeltaEvent {
  // Native chunks may still contain the original fragments.
  const { raw: _raw, ...rest } = event;
  return { ...rest, payload: { ...event.payload, delta } } as DeltaEvent;
}

function isDelta(event: ProviderRuntimeEvent): event is DeltaEvent {
  return (
    (event.type === "content.delta" || event.type === "turn.proposed.delta") &&
    typeof event.payload?.delta === "string"
  );
}

export function makeRuntimeEventRedactor(secrets: SecretValueRegistryShape) {
  const held = new Map<ThreadId, { event: DeltaEvent; length: number }>();

  function flush(threadId?: ThreadId): ProviderRuntimeEvent[] {
    if (threadId === undefined) {
      const pending = Array.from(held.values(), ({ event }) => event);
      held.clear();
      return pending;
    }
    const pending = held.get(threadId);
    held.delete(threadId);
    return pending ? [pending.event] : [];
  }

  function accept(event: ProviderRuntimeEvent): ProviderRuntimeEvent[] {
    const out: ProviderRuntimeEvent[] = [];
    const pending = held.get(event.threadId);
    if (pending) {
      held.delete(event.threadId);
      if (isDelta(event) && sameStream(pending.event, event)) {
        const previous = pending.event.payload.delta;
        const joined = previous.slice(-pending.length) + event.payload.delta;
        if (
          secrets.scrub(joined) !== joined ||
          secrets.prefixLength(joined) > event.payload.delta.length
        ) {
          // Keep both event IDs for replay deduplication, moving only the undecided suffix.
          out.push(withDelta(pending.event, previous.slice(0, -pending.length)));
          event = withDelta(event, joined);
        } else out.push(pending.event);
      } else out.push(pending.event);
    }

    const payload = scrubProviderData(event.payload, secrets, PROTOCOL_FIELDS);
    const raw = scrubProviderData(event.raw, secrets, RAW_FIELDS);
    if (payload !== event.payload || raw !== event.raw) {
      event = { ...event, payload, ...(raw === undefined ? {} : { raw }) } as ProviderRuntimeEvent;
    }
    if (isDelta(event)) {
      const length = secrets.prefixLength(event.payload.delta);
      if (length > 0) {
        if (held.size === MAX_PENDING_THREADS) out.push(...flush(held.keys().next().value));
        held.set(event.threadId, { event, length });
        return out;
      }
    }
    out.push(event);
    return out;
  }

  return { accept, flush, isIdle: () => held.size === 0 && secrets.isEmpty() };
}
