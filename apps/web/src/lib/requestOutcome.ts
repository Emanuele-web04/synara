export function isRequestOutcomeUnknown(
  error: unknown,
  options?: { requireSent: boolean },
): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "WsTransportRequestInterruptedError" &&
    "code" in error &&
    error.code !== "WS_REQUEST_ABORTED" &&
    (!options?.requireSent || !("delivery" in error) || error.delivery !== "not_sent")
  );
}
