import {
  feedbackLogConsentRevision,
  readFeedbackLogConsent,
  recentFeedbackErrors,
} from "./lib/feedbackLog";
import { randomUUID } from "./lib/utils";

import {
  FEEDBACK_DETAILS_MAX_LENGTH,
  type FeedbackCategory,
  FeedbackSubmission,
} from "@synara/contracts";
import { redactDiagnosticText } from "@synara/shared/diagnosticsRedaction";
import { Schema } from "effect";

export type { FeedbackCategory, FeedbackSubmission } from "@synara/contracts";

export const FEEDBACK_CATEGORIES = [
  { value: "bug", label: "Bug" },
  { value: "session", label: "Session" },
  { value: "ui", label: "UI" },
  { value: "performance", label: "Performance" },
  { value: "idea", label: "Idea" },
  { value: "other", label: "Other" },
] as const;

const DEFAULT_FEEDBACK_ENDPOINT = "https://www.trysynara.com/api/feedback";
const FEEDBACK_REQUEST_TIMEOUT_MS = 20_000;
const decodeFeedback = Schema.decodeUnknownSync(FeedbackSubmission);
const attachmentConsents = new WeakMap<FeedbackSubmission, number>();

function feedbackEndpoint(): string {
  return import.meta.env.VITE_FEEDBACK_ENDPOINT?.trim() || DEFAULT_FEEDBACK_ENDPOINT;
}

// Older endpoints require the original shape and accept null for each field.
// Never derive values from the session, browser or user-provided metadata.
const LEGACY_EMPTY_DIAGNOSTICS = {
  appVersion: null,
  submittedAt: null,
  provider: null,
  model: null,
  projectKind: null,
  environmentMode: null,
  runtimeMode: null,
  interactionMode: null,
  sessionStatus: null,
  latestTurnState: null,
  messageCount: null,
  activityCount: null,
  hasPendingApproval: null,
  hasPendingUserInput: null,
  hasThreadError: null,
  userAgent: null,
  platform: null,
  language: null,
  viewport: null,
};

// Snapshot once per draft. A lost response must be retryable with the same
// idempotency key and identical attachment, even if new errors have arrived.
export function prepareFeedback(
  category: FeedbackCategory | null,
  details: string,
): FeedbackSubmission {
  const logs = category === "bug" ? recentFeedbackErrors() : [];
  const submission: FeedbackSubmission = {
    submissionId: randomUUID(),
    ...(logs.length ? { logs } : {}),
    category,
    details,
  };
  if (logs.length) attachmentConsents.set(submission, feedbackLogConsentRevision());
  return submission;
}

export async function submitFeedback(
  submission: FeedbackSubmission,
  fetchImplementation: typeof fetch = fetch,
): Promise<void> {
  const { category, details, logs, submissionId } = decodeFeedback(submission);
  const consent = attachmentConsents.get(submission);
  if (
    consent !== undefined &&
    (!(await readFeedbackLogConsent()) || consent !== feedbackLogConsentRevision())
  ) {
    // A previous attempt may already have reached the server. Keep that ID tied
    // to the original payload, even when consent now rules out sending it again.
    throw new Error("Feedback could not be delivered.");
  }
  const report = {
    submissionId,
    ...(category === "bug" && logs && consent !== undefined ? { logs } : {}),
    category,
    details: redactDiagnosticText(details, { maxLength: FEEDBACK_DETAILS_MAX_LENGTH }),
  };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FEEDBACK_REQUEST_TIMEOUT_MS);
  const send = async (body: string) => {
    const response = await fetchImplementation(feedbackEndpoint(), {
      method: "POST",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      headers: {
        "content-type": "application/json",
        "x-synara-feedback": report.logs ? "2" : "1",
      },
      body,
      signal: controller.signal,
    });
    const payload = (await response.json().catch(() => null)) as {
      ok?: unknown;
      error?: unknown;
    } | null;
    return { response, payload };
  };
  let status: number;
  try {
    let result = await send(JSON.stringify(report));
    // Only an explicit validation failure proves the server did not send the email.
    if (
      !report.logs &&
      result.response.status === 400 &&
      result.payload?.error === "Feedback payload is invalid."
    ) {
      result = await send(JSON.stringify({ ...report, diagnostics: LEGACY_EMPTY_DIAGNOSTICS }));
    }
    if (result.response.ok && result.payload?.ok === true) return;
    status = result.response.status;
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("Feedback delivery timed out. Please try again.", { cause: error });
    }
    throw new Error("Feedback could not be delivered.", { cause: error });
  } finally {
    clearTimeout(timeout);
  }
  if (status === 429) throw new Error("Too many feedback reports. Please try again later.");
  throw new Error("Feedback could not be delivered.");
}
