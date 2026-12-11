import type { ProviderRuntimeEvent } from "@synara/contracts";

export function normalizeOptionalRuntimeDetail(event: ProviderRuntimeEvent): ProviderRuntimeEvent {
  if (
    (event.type !== "request.opened" && event.type !== "event.unmapped") ||
    typeof event.payload.detail !== "string"
  ) {
    return event;
  }
  const detail = event.payload.detail.trim() || undefined;
  if (event.payload.detail === detail) return event;
  // Narrow the envelope so the result retains the corresponding payload type.
  return event.type === "request.opened"
    ? { ...event, payload: { ...event.payload, detail } }
    : { ...event, payload: { ...event.payload, detail } };
}
