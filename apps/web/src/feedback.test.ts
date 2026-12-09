import { afterEach, describe, expect, it, vi } from "vitest";

import { submitFeedback } from "./feedback";

afterEach(() => {
  vi.useRealTimers();
});

describe("submitFeedback", () => {
  it("sends only the selected category and sanitized text, even with extra fields", async () => {
    const fetchFeedback = vi.fn<typeof fetch>(async () => Response.json({ ok: true }));
    const secret = "ghp_0123456789abcdefghijklmnopqrst";
    const legacyReport = {
      category: "bug" as const,
      details: `  Synthetic report with ${secret}.  `,
      summary: "synthetic summary",
      diagnostics: { provider: "synthetic provider" },
    };

    await submitFeedback(legacyReport, fetchFeedback);

    expect(fetchFeedback).toHaveBeenCalledOnce();
    expect(fetchFeedback.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      headers: { "content-type": "application/json", "x-synara-feedback": "1" },
    });
    expect(JSON.parse(String(fetchFeedback.mock.calls[0]?.[1]?.body))).toEqual({
      category: "bug",
      details: "Synthetic report with [redacted].",
    });
  });

  it.each([
    ["an HTML response", () => new Response("<!doctype html><title>Welcome</title>")],
    ["a negative acknowledgment", () => Response.json({ ok: false })],
    ["a string acknowledgment", () => Response.json({ ok: "true" })],
  ])("rejects an HTTP success with %s", async (_description, response) => {
    const fetchFeedback = vi.fn<typeof fetch>(async () => response());

    await expect(
      submitFeedback({ category: null, details: "Synthetic report." }, fetchFeedback),
    ).rejects.toThrow("Feedback could not be delivered.");
  });

  it("keeps the existing delivery failure message", async () => {
    const fetchFeedback = vi.fn<typeof fetch>(async () =>
      Response.json({ error: "Feedback could not be delivered." }, { status: 502 }),
    );

    await expect(
      submitFeedback({ category: null, details: "Synthetic report." }, fetchFeedback),
    ).rejects.toThrow("Feedback could not be delivered.");
  });

  it("aborts a timed-out request", async () => {
    vi.useFakeTimers();
    const fetchFeedback = vi.fn<typeof fetch>(
      (_url, options) =>
        new Promise((_, reject) => {
          options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), {
            once: true,
          });
        }),
    );

    const result = submitFeedback({ category: null, details: "Synthetic report." }, fetchFeedback);
    const failure = expect(result).rejects.toThrow(
      "Feedback delivery timed out. Please try again.",
    );
    await vi.advanceTimersByTimeAsync(20_000);
    await failure;
  });
});
