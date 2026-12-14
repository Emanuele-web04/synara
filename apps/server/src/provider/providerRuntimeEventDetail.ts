import type { ProviderRuntimeEvent } from "@synara/contracts";

type OptionalDetailEvent = Extract<
  ProviderRuntimeEvent,
  { readonly type: "request.opened" | "event.unmapped" }
>;

// A detail that is only whitespace is absent, not an empty string. Normalizing
// at the edge keeps the live stream, the journal, and a replay in agreement.
export function normalizeOptionalRuntimeDetail(event: ProviderRuntimeEvent): ProviderRuntimeEvent {
  if (event.type !== "request.opened" && event.type !== "event.unmapped") return event;
  // Malformed provider data belongs to the normal schema error and
  // quarantine path. Throwing here would escape the per-event retry handler.
  if (typeof event.payload?.detail !== "string") return event;
  const detail = event.payload.detail.trim() || undefined;
  if (detail === event.payload.detail) return event;
  const source: OptionalDetailEvent = event;
  return { ...source, payload: { ...source.payload, detail } } as OptionalDetailEvent;
}
