import { FEEDBACK_LOG_LIMIT, type FeedbackLogEntry } from "@synara/contracts";
import { diagnosticIssueReason } from "@synara/shared/diagnosticIssue";
import {
  sanitizeDiagnosticError,
  sanitizeFeedbackLogEntry,
} from "@synara/shared/diagnosticsRedaction";

let entries: FeedbackLogEntry[] | undefined;
let consentRevision = 0;

export function feedbackLogConsentRevision(): number {
  return consentRevision;
}

export async function readFeedbackLogConsent(): Promise<boolean> {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  if (!bridge?.betaDiagnostics || !bridge.productAnalytics) return false;
  try {
    return (await bridge.productAnalytics.getState()).enabled;
  } catch {
    return false;
  }
}

export function setFeedbackLogConsent(enabled: boolean) {
  consentRevision++;
  if (enabled && window.desktopBridge?.betaDiagnostics) entries ??= [];
  else entries = undefined;
}

// Local to this renderer. Never store exception messages, stacks, identifiers or RPC arguments.
export function recordFeedbackError(
  code: string,
  reason: FeedbackLogEntry["reason"],
  location?: string,
) {
  if (!entries) return;
  try {
    const entry = sanitizeFeedbackLogEntry({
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
  if (!window.desktopBridge?.betaDiagnostics) return undefined;
  const revision = consentRevision;
  void readFeedbackLogConsent().then((enabled) => {
    if (revision === consentRevision) setFeedbackLogConsent(enabled);
  });
  const error = (event: ErrorEvent) => recordException("renderer.error", event.error);
  const rejection = (event: PromiseRejectionEvent) =>
    recordException("renderer.rejection", event.reason);
  window.addEventListener("error", error);
  window.addEventListener("unhandledrejection", rejection);
  return () => {
    window.removeEventListener("error", error);
    window.removeEventListener("unhandledrejection", rejection);
    setFeedbackLogConsent(false);
  };
}
