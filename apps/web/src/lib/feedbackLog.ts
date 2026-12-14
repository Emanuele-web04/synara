import { FEEDBACK_LOG_LIMIT, FeedbackLogEntry } from "@synara/contracts";
import { diagnosticIssueReason } from "@synara/shared/diagnosticIssue";
import { sanitizeDiagnosticError } from "@synara/shared/diagnosticsRedaction";
import { Schema } from "effect";

const decodeEntry = Schema.decodeUnknownSync(FeedbackLogEntry);
let entries: FeedbackLogEntry[] | undefined;

// Local to this renderer. Never store exception messages, stacks, identifiers or RPC arguments.
export function recordFeedbackError(
  code: string,
  reason: FeedbackLogEntry["reason"],
  location?: string,
) {
  if (!entries) return;
  try {
    const entry = decodeEntry({
      code,
      reason,
      location,
      second: Math.floor(performance.now() / 1000),
    });
    if (entries.length >= FEEDBACK_LOG_LIMIT) entries.shift();
    entries.push(entry);
  } catch {
    // An unknown operation must never interfere with error propagation.
  }
}

export function recentFeedbackErrors() {
  if (!entries) return [];
  const cutoff = Math.floor(performance.now() / 1000) - 1800;
  return entries.filter((entry) => entry.second >= cutoff);
}

function recordException(code: string, error: unknown) {
  let location: string | undefined;
  try {
    if (error instanceof Error && typeof error.stack === "string") {
      location = sanitizeDiagnosticError({
        source: "renderer",
        message: "",
        stack: error.stack,
      }).message;
    }
  } catch {
    // Exception properties may have throwing accessors.
  }
  recordFeedbackError(code, diagnosticIssueReason(error), location);
}

export function installFeedbackLog() {
  entries = [];
  const error = (event: ErrorEvent) => recordException("renderer.error", event.error);
  const rejection = (event: PromiseRejectionEvent) =>
    recordException("renderer.rejection", event.reason);
  window.addEventListener("error", error);
  window.addEventListener("unhandledrejection", rejection);
  return () => {
    window.removeEventListener("error", error);
    window.removeEventListener("unhandledrejection", rejection);
    entries = undefined;
  };
}
