import type { ProviderStartOptions } from "@synara/contracts";

const PROVIDER_OPTION_KEYS = [
  "codex",
  "claudeAgent",
  "cursor",
  "devin",
  "antigravity",
  "grok",
  "droid",
  "opencode",
  "pi",
  "omp",
  "mistralVibe",
] as const satisfies ReadonlyArray<keyof ProviderStartOptions>;

const PROVIDER_OPTIONS_EVENT_TYPES = new Set([
  "thread.turn-queued",
  "thread.turn-start-requested",
  "thread.message-edit-resend-requested",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sanitizeProviderOptionsUnknown(value: unknown): unknown {
  if (!isRecord(value)) {
    return value;
  }

  let sanitized: Record<string, unknown> | undefined;
  const mutable = () => (sanitized ??= { ...value });
  for (const provider of PROVIDER_OPTION_KEYS) {
    const rawOptions = value[provider];
    if (!isRecord(rawOptions)) {
      continue;
    }

    let sanitizedOptions: Record<string, unknown> | undefined;
    const mutableOptions = () => (sanitizedOptions ??= { ...rawOptions });
    if (Object.prototype.hasOwnProperty.call(rawOptions, "environment")) {
      mutableOptions().environment = {};
    }
    if (
      provider === "opencode" &&
      Object.prototype.hasOwnProperty.call(rawOptions, "serverPassword")
    ) {
      delete mutableOptions().serverPassword;
    }
    if (sanitizedOptions !== undefined) {
      mutable()[provider] = sanitizedOptions;
    }
  }

  return sanitized ?? value;
}

/** Provider env values and server passwords are runtime-only; the empty env boundary stops legacy queued turns using ambient credentials. */
export function sanitizeProviderStartOptionsForPersistence(
  providerOptions: ProviderStartOptions | undefined,
): ProviderStartOptions | undefined {
  return sanitizeProviderOptionsUnknown(providerOptions) as ProviderStartOptions | undefined;
}

export function sanitizeOrchestrationEventProviderOptions<
  Event extends { readonly type: string; readonly payload: unknown },
>(event: Event): Event {
  if (!PROVIDER_OPTIONS_EVENT_TYPES.has(event.type) || !isRecord(event.payload)) {
    return event;
  }
  if (!Object.prototype.hasOwnProperty.call(event.payload, "providerOptions")) {
    return event;
  }

  const sanitized = sanitizeProviderOptionsUnknown(event.payload.providerOptions);
  if (sanitized === event.payload.providerOptions) {
    return event;
  }
  const payload = { ...event.payload, providerOptions: sanitized };
  return { ...event, payload } as Event;
}

export function restoreTransientOrchestrationEventProviderOptions<
  Event extends { readonly type: string; readonly payload: unknown },
  OriginalEvent extends { readonly type: string; readonly payload: unknown },
>(savedEvent: Event, originalEvent: OriginalEvent): Event {
  if (
    !PROVIDER_OPTIONS_EVENT_TYPES.has(savedEvent.type) ||
    !isRecord(savedEvent.payload) ||
    !isRecord(originalEvent.payload) ||
    !Object.prototype.hasOwnProperty.call(originalEvent.payload, "providerOptions")
  ) {
    return savedEvent;
  }
  return {
    ...savedEvent,
    payload: {
      ...savedEvent.payload,
      providerOptions: originalEvent.payload.providerOptions,
    },
  } as Event;
}
