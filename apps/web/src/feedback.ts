// Explicit feedback delivery. Reports contain the selected category and entered text.

import { FEEDBACK_DETAILS_MAX_LENGTH, FeedbackSubmission } from "@synara/contracts";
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

function feedbackEndpoint(): string {
  return import.meta.env.VITE_FEEDBACK_ENDPOINT?.trim() || DEFAULT_FEEDBACK_ENDPOINT;
}

export async function submitFeedback(
  submission: FeedbackSubmission,
  fetchImplementation: typeof fetch = fetch,
): Promise<void> {
  const { category, details } = decodeFeedback(submission);
  const body = JSON.stringify({
    category,
    details: redactDiagnosticText(details, { maxLength: FEEDBACK_DETAILS_MAX_LENGTH }),
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FEEDBACK_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImplementation(feedbackEndpoint(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-synara-feedback": "1",
      },
      body,
      signal: controller.signal,
    });
    const payload = (await response.json().catch(() => null)) as {
      ok?: unknown;
      error?: unknown;
    } | null;
    if (response.ok) {
      if (payload?.ok === true) return;
      throw new Error("Feedback could not be delivered.");
    }

    const message = typeof payload?.error === "string" ? payload.error.trim() : "";
    throw new Error(message || `Feedback could not be sent (${response.status}).`);
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("Feedback delivery timed out. Please try again.", { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
