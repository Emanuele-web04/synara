import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SYNARA_CUA_DESKTOP_ORIGIN } from "@synara/shared/desktopIdentity";
import { consumeFeedbackRateLimit } from "../../../lib/feedbackRateLimit";
import { OPTIONS, POST } from "./route";

vi.mock("../../../lib/feedbackRateLimit", () => ({
  consumeFeedbackRateLimit: vi.fn(async () => ({ allowed: true })),
}));

const deliver = vi.fn<typeof fetch>();

function feedbackRequest(body: BodyInit | null, headers?: HeadersInit) {
  const requestHeaders = new Headers(headers);
  requestHeaders.set("content-type", "application/json");
  requestHeaders.set("x-synara-feedback", "1");
  // Node requires duplex for a ReadableStream request body.
  const init = { method: "POST", headers: requestHeaders, body, duplex: "half" as const };
  return new Request("https://feedback.example.test/api/feedback", init);
}

function report(body: unknown) {
  return feedbackRequest(JSON.stringify(body));
}

beforeEach(() => {
  deliver.mockReset();
  deliver.mockImplementation(async () => Response.json({ id: "synthetic-delivery" }));
  vi.stubGlobal("fetch", deliver);
  vi.stubEnv("RESEND_API_KEY", "synthetic-feedback-key");
  vi.stubEnv("SYNARA_FEEDBACK_TO_EMAIL", "reports@example.test");
  vi.stubEnv("SYNARA_FEEDBACK_FROM_EMAIL", "feedback@example.test");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("feedback delivery", () => {
  it("accepts a legacy report and drops its automatic context", async () => {
    const response = await POST(
      report({
        category: "bug",
        details: "  Synthetic report.  ",
        summary: "synthetic-private-context",
        diagnostics: { appVersion: "synthetic-private-version", model: "synthetic-private-model" },
      }),
    );
    expect(response.status).toBe(200);
    expect(deliver).toHaveBeenCalledOnce();
    const email = JSON.parse(String(deliver.mock.calls[0]![1]?.body));
    expect(email).toMatchObject({
      subject: "[Synara Feedback] Bug",
      text: "Synthetic report.",
    });
    expect(JSON.stringify(email)).not.toContain("synthetic-private");
  });

  it("accepts a manual report and redacts credentials before rendering escaped HTML", async () => {
    const secret = "ghp_0123456789abcdefghijklmnopqrst";
    const response = await POST(report({ category: null, details: `<button> Pasted ${secret}` }));

    expect(response.status).toBe(200);
    const email = JSON.parse(String(deliver.mock.calls[0]![1]?.body));
    expect(email.text).toBe("<button> Pasted [redacted]");
    expect(email.html).toContain("&lt;button&gt; Pasted [redacted]");
    expect(JSON.stringify(email)).not.toContain(secret);
  });

  it.each(["constructor", "toString", "unknown"])(
    "rejects an unrecognized category %s",
    async (category) => {
      expect((await POST(report({ category, details: "Synthetic report." }))).status).toBe(400);
      expect(deliver).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["undeclared body length", undefined],
    ["declared oversized length", { "content-length": String(64 * 1024 + 2) }],
  ] as const)("rejects and cancels an oversized stream with %s", async (_label, headers) => {
    const cancel = vi.fn(() => new Promise<void>(() => {}));
    const request = feedbackRequest(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(64 * 1024 - 2).fill(0x20));
          controller.enqueue(new TextEncoder().encode("éé"));
        },
        cancel,
      }),
      headers,
    );

    const response = await POST(request);

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "Feedback is too large." });
    expect(cancel).toHaveBeenCalledOnce();
    expect(request.body?.locked).toBe(false);
    expect(deliver).not.toHaveBeenCalled();
  });

  it("decodes split UTF-8 text and accepts a legacy report at the byte limit", async () => {
    const encoder = new TextEncoder();
    const details = "Synthetic café report.";
    const legacy = { category: "bug", details, diagnostics: { padding: "" } };
    const baseLength = encoder.encode(JSON.stringify(legacy)).byteLength;
    legacy.diagnostics.padding = "x".repeat(64 * 1024 - baseLength);
    const body = encoder.encode(JSON.stringify(legacy));
    const splitAt = body.indexOf(0xc3) + 1;

    const response = await POST(
      feedbackRequest(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(body.subarray(0, splitAt));
            controller.enqueue(body.subarray(splitAt));
            controller.close();
          },
        }),
      ),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    const email = JSON.parse(String(deliver.mock.calls[0]![1]?.body));
    expect(email.text).toBe(details);
    expect(email).not.toHaveProperty("diagnostics");
  });

  it.each([null, "{"])("keeps invalid or empty request bodies at 400 (%s)", async (body) => {
    const response = await POST(feedbackRequest(body));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Feedback payload is invalid." });
    expect(deliver).not.toHaveBeenCalled();
  });

  it.each([
    ["an upstream error", { message: "synthetic-private-rejection" }, 422],
    ["an empty delivery ID", { id: "" }, 200],
    ["a blank delivery ID", { id: "  " }, 200],
  ])("rejects %s without exposing upstream response details", async (_label, body, status) => {
    const logError = vi.spyOn(console, "error").mockImplementation(() => {});
    deliver.mockImplementation(async () => Response.json(body, { status }));

    const response = await POST(report({ category: null, details: "Synthetic report." }));

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Feedback could not be delivered." });
    expect(logError).toHaveBeenCalledExactlyOnceWith("[feedback] delivery failed", "rejected");
  });
});

function loggedReport(category: string, logs: unknown[]) {
  const request = report({ category, details: "Failure", logs });
  request.headers.set("x-synara-feedback", "2");
  return request;
}

it("delivers an actual JSON attachment containing only approved fields", async () => {
  const entry = { second: 3, code: "server.completeMcpConnectorAuthorization", reason: "timeout" };
  const response = await POST(loggedReport("bug", [{ ...entry, stack: "private" }]));
  expect(response.status).toBe(200);
  const email = JSON.parse(String(deliver.mock.calls[0]![1]?.body));
  expect(email.attachments).toHaveLength(1);
  expect(email.attachments[0].filename).toBe("synara-errors.json");
  expect(JSON.parse(Buffer.from(email.attachments[0].content, "base64").toString())).toEqual([
    entry,
  ]);
});

it("rejects malformed, oversized or misplaced logs before email delivery", async () => {
  const entry = { second: 3, code: "renderer.error" };
  for (const request of [
    loggedReport("idea", [entry]),
    loggedReport("bug", []),
    loggedReport("bug", Array(41).fill(entry)),
    loggedReport("bug", [{ ...entry, code: "private" }]),
    loggedReport("bug", [{ ...entry, reason: "private" }]),
    report({ category: "bug", details: "Failure", logs: [entry] }),
  ])
    expect((await POST(request)).status).toBe(400);
  expect(deliver).not.toHaveBeenCalled();
});

it("accepts Cua preflight and POST and uses the Cloudflare client address for rate limiting", async () => {
  vi.stubEnv("VERCEL", undefined);
  const request = report({ category: "bug", details: "Issue" });
  request.headers.set("origin", SYNARA_CUA_DESKTOP_ORIGIN);
  request.headers.set("cf-connecting-ip", "192.0.2.1");
  request.headers.set("x-forwarded-for", "192.0.2.2");
  const preflight = OPTIONS(
    new Request(request.url, { method: "OPTIONS", headers: request.headers }),
  );
  expect(preflight.status).toBe(204);
  const response = await POST(request);
  expect(response.status).toBe(200);
  for (const result of [preflight, response])
    expect(result.headers.get("access-control-allow-origin")).toBe(SYNARA_CUA_DESKTOP_ORIGIN);
  expect(consumeFeedbackRateLimit).toHaveBeenLastCalledWith("192.0.2.1");
});

it("passes a validated submission ID to the email provider without exposing it in the email", async () => {
  const submissionId = "e2b5713e-4ab8-4f4f-b7ab-33221f332723";
  const body = { category: null, details: "Retry", submissionId };
  expect((await POST(report({ ...body, submissionId: "bad" }))).status).toBe(400);
  expect((await POST(report(body))).status).toBe(200);
  expect(deliver).toHaveBeenCalledOnce();
  const init = deliver.mock.calls[0]![1]!;
  expect(init.headers).toMatchObject({ "Idempotency-Key": "feedback/" + submissionId });
  expect(init.body).not.toContain(submissionId);
});

it("rejects malformed UTF-8 rather than delivering corrupted details", async () => {
  const bytes = new TextEncoder().encode(JSON.stringify({ category: null, details: "?" }));
  bytes[bytes.indexOf(63)] = 255;
  expect((await POST(feedbackRequest(bytes))).status).toBe(400);
  expect(deliver).not.toHaveBeenCalled();
});
