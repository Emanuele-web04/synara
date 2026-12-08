import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "./route";

vi.mock("../../../lib/feedbackRateLimit", () => ({
  consumeFeedbackRateLimit: vi.fn(async () => ({ allowed: true })),
}));

const deliver = vi.fn<typeof fetch>();

function report(body: unknown) {
  return new Request("https://feedback.example.test/api/feedback", {
    method: "POST",
    headers: { "content-type": "application/json", "x-synara-feedback": "1" },
    body: JSON.stringify(body),
  });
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

  it("keeps delivery error bodies out of logs and responses", async () => {
    const logError = vi.spyOn(console, "error").mockImplementation(() => {});
    deliver.mockImplementation(async () =>
      Response.json({ message: "synthetic-private-rejection" }, { status: 422 }),
    );

    const response = await POST(report({ category: null, details: "Synthetic report." }));

    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("synthetic-private-rejection");
    expect(logError).toHaveBeenCalledExactlyOnceWith("[feedback] delivery failed", "rejected");
  });
});
