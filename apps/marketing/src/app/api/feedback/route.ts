// FILE: api/feedback/route.ts
// Purpose: Receives explicit Synara feedback and delivers it to the maintainer through Resend.
// Layer: App Router route handler (Node.js runtime)
// Depends on: Server-only Resend, recipient, and verified sender configuration.

import { FEEDBACK_DETAILS_MAX_LENGTH, FeedbackSubmission } from "@synara/contracts";
import {
  redactDiagnosticText,
  sanitizeFeedbackLogEntry,
} from "@synara/shared/diagnosticsRedaction";
import {
  SYNARA_CANARY_DESKTOP_ORIGIN,
  SYNARA_CUA_DESKTOP_ORIGIN,
  SYNARA_DESKTOP_ORIGIN,
  SYNARA_REMOTE_DESKTOP_ORIGIN,
} from "@synara/shared/desktopIdentity";
import { Schema } from "effect";

import { consumeFeedbackRateLimit } from "../../../lib/feedbackRateLimit";

export const runtime = "nodejs";

const RESEND_API_URL = "https://api.resend.com/emails";
const DEFAULT_FROM_EMAIL = "Synara Feedback <feedback@trysynara.com>";
const MAX_REQUEST_BYTES = 64 * 1024;
const SEND_TIMEOUT_MS = 15_000;

const CATEGORY_LABELS = {
  bug: "Bug",
  session: "Session",
  ui: "UI",
  performance: "Performance",
  idea: "Idea",
  other: "Other",
} as const;

const decodeFeedback = Schema.decodeUnknownSync(FeedbackSubmission);

function corsOrigin(request: Request): string | null {
  const origin = request.headers.get("origin");
  if (!origin) return null;
  if (
    origin === SYNARA_DESKTOP_ORIGIN ||
    origin === SYNARA_CUA_DESKTOP_ORIGIN ||
    origin === SYNARA_REMOTE_DESKTOP_ORIGIN ||
    origin === SYNARA_CANARY_DESKTOP_ORIGIN
  )
    return origin;

  try {
    const url = new URL(origin);
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]")
    ) {
      return origin;
    }
  } catch {
    return null;
  }
  return null;
}

function responseHeaders(origin: string | null): HeadersInit {
  return {
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
    vary: "origin",
    ...(origin
      ? {
          "access-control-allow-origin": origin,
          "access-control-allow-methods": "POST, OPTIONS",
          "access-control-allow-headers": "content-type, x-synara-feedback",
        }
      : {}),
  };
}

function jsonResponse(body: unknown, status: number, origin: string | null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: responseHeaders(origin),
  });
}

// Web Request.text() buffers the entire body before the route can check its size.
async function readFeedbackBody(body: ReadableStream<Uint8Array> | null): Promise<string | null> {
  if (!body) return "";

  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytesRead = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytesRead += value.byteLength;
      if (bytesRead > MAX_REQUEST_BYTES) {
        void reader.cancel().catch(() => {});
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function requestIp(request: Request): string {
  const clientIp = request.headers.get("cf-connecting-ip")?.trim();
  if (process.env.VERCEL !== "1" && clientIp) return clientIp;
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip")?.trim() || "unknown";
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#039;",
    };
    return entities[character] ?? character;
  });
}

async function sendEmail(feedback: FeedbackSubmission): Promise<string> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const toEmail = process.env.SYNARA_FEEDBACK_TO_EMAIL?.trim();
  if (!apiKey || !toEmail) throw new Error("Feedback delivery is not configured.");

  const categoryLabel = feedback.category ? CATEGORY_LABELS[feedback.category] : "General";
  const text = redactDiagnosticText(feedback.details, { maxLength: FEEDBACK_DETAILS_MAX_LENGTH });
  const html = `<h2>${escapeHtml(categoryLabel)} feedback</h2><p style="white-space:pre-wrap">${escapeHtml(text)}</p>`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
  try {
    const response = await fetch(RESEND_API_URL, {
      method: "POST",
      headers: {
        ...(feedback.submissionId
          ? { "Idempotency-Key": `feedback/${feedback.submissionId}` }
          : {}),
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: process.env.SYNARA_FEEDBACK_FROM_EMAIL?.trim() || DEFAULT_FROM_EMAIL,
        to: [toEmail],
        ...(feedback.logs
          ? {
              attachments: [
                {
                  filename: "synara-errors.json",
                  content: Buffer.from(
                    JSON.stringify(
                      feedback.logs.map((entry) => sanitizeFeedbackLogEntry(entry)),
                      null,
                      2,
                    ),
                  ).toString("base64"),
                },
              ],
            }
          : {}),
        subject: `[Synara Feedback] ${categoryLabel}`,
        text,
        html,
      }),
      signal: controller.signal,
    });
    const payload = (await response.json().catch(() => null)) as {
      id?: unknown;
    } | null;
    if (!response.ok || typeof payload?.id !== "string" || !payload.id.trim()) {
      throw new Error("Feedback delivery was rejected.");
    }
    return payload.id;
  } finally {
    clearTimeout(timeout);
  }
}

export function OPTIONS(request: Request): Response {
  const requestOrigin = request.headers.get("origin");
  const allowedOrigin = corsOrigin(request);
  if (requestOrigin && !allowedOrigin) {
    return jsonResponse({ error: "Origin is not allowed." }, 403, null);
  }
  return new Response(null, {
    status: 204,
    headers: responseHeaders(allowedOrigin),
  });
}

export async function POST(request: Request): Promise<Response> {
  const requestOrigin = request.headers.get("origin");
  const allowedOrigin = corsOrigin(request);
  if (requestOrigin && !allowedOrigin) {
    return jsonResponse({ error: "Origin is not allowed." }, 403, null);
  }
  const version = request.headers.get("x-synara-feedback");
  if (version !== "1" && version !== "2") {
    return jsonResponse({ error: "Invalid feedback client." }, 400, allowedOrigin);
  }

  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
    void request.body?.cancel().catch(() => {});
    return jsonResponse({ error: "Feedback is too large." }, 413, allowedOrigin);
  }

  const rateLimit = await consumeFeedbackRateLimit(requestIp(request));
  if (!rateLimit.allowed) {
    const response = jsonResponse(
      { error: "Too many feedback reports. Please try again later." },
      429,
      allowedOrigin,
    );
    response.headers.set("retry-after", String(rateLimit.retryAfter));
    return response;
  }

  let feedback: FeedbackSubmission;
  try {
    const rawBody = await readFeedbackBody(request.body);
    if (rawBody === null) {
      return jsonResponse({ error: "Feedback is too large." }, 413, allowedOrigin);
    }
    feedback = decodeFeedback(JSON.parse(rawBody));
    if (
      version === "2" ? feedback.category !== "bug" || !feedback.logs : feedback.logs !== undefined
    ) {
      return jsonResponse({ error: "Invalid feedback attachment." }, 400, allowedOrigin);
    }
  } catch {
    return jsonResponse({ error: "Feedback payload is invalid." }, 400, allowedOrigin);
  }

  try {
    await sendEmail(feedback);
    return jsonResponse({ ok: true }, 200, allowedOrigin);
  } catch (error) {
    const unavailable =
      error instanceof Error && error.message === "Feedback delivery is not configured.";
    console.error("[feedback] delivery failed", unavailable ? "unavailable" : "rejected");
    return jsonResponse(
      {
        error: unavailable
          ? "Feedback delivery is temporarily unavailable."
          : "Feedback could not be delivered.",
      },
      unavailable ? 503 : 502,
      allowedOrigin,
    );
  }
}
