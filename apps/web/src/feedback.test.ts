import { installFeedbackLog, recordFeedbackError, setFeedbackLogConsent } from "./lib/feedbackLog";
import { afterEach, describe, expect, it, vi } from "vitest";

import { prepareFeedback, submitFeedback } from "./feedback";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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

it("attaches bounded classified failures only to bugs and never retries without logs", async () => {
  const getState = vi.fn(async () => ({ enabled: true }));
  const target = Object.assign(new EventTarget(), {
    desktopBridge: { betaDiagnostics: {}, productAnalytics: { getState } },
  });
  vi.stubGlobal("window", target);
  const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
  const dispose = installFeedbackLog();
  await Promise.resolve();
  await Promise.resolve();
  try {
    for (let index = 0; index < 40; index++) recordFeedbackError("projects.readFile", "auth");
    target.dispatchEvent(
      Object.assign(new Event("error"), {
        error: Object.assign(new TypeError("timeout /private/path"), {
          stack: "TypeError: private\n    at fn (/private/file.js:42:6)",
        }),
      }),
    );
    recordFeedbackError("private method", "unknown");
    const send = vi.fn<typeof fetch>(async () =>
      Response.json({ error: "Feedback payload is invalid." }, { status: 400 }),
    );
    const bug = prepareFeedback("bug", "Failed");
    await expect(submitFeedback(bug, send)).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
    const request = send.mock.calls[0]![1]!;
    expect(request.headers).toMatchObject({ "x-synara-feedback": "2" });
    const { logs } = JSON.parse(String(request.body));
    expect(logs).toHaveLength(40);
    expect(logs.at(-1)).toEqual({
      code: "renderer.error",
      reason: "timeout",
      second: 1,
      location: "TypeError at renderer:42:6",
    });
    const ok = vi.fn<typeof fetch>(async () => Response.json({ ok: true }));
    await submitFeedback({ ...bug, category: "idea" }, ok);
    clock.mockReturnValue(1802000);
    await submitFeedback(prepareFeedback("bug", "Failed"), ok);
    getState.mockResolvedValueOnce({ enabled: false });
    await expect(submitFeedback(bug, ok)).rejects.toThrow("Feedback could not be delivered.");
    setFeedbackLogConsent(false);
    setFeedbackLogConsent(true);
    await expect(submitFeedback(bug, ok)).rejects.toThrow("Feedback could not be delivered.");
    expect(ok).toHaveBeenCalledTimes(2);
    for (const [, init] of ok.mock.calls)
      expect(JSON.parse(String(init?.body))).not.toHaveProperty("logs");
  } finally {
    dispose?.();
  }
});

it("does not capture or send a diagnostic attachment without the Remote bridge", async () => {
  const target = Object.assign(new EventTarget(), {
    desktopBridge: { productAnalytics: { getState: async () => ({ enabled: true }) } },
  });
  vi.stubGlobal("window", target);
  expect(installFeedbackLog()).toBeUndefined();
  recordFeedbackError("projects.readFile", "auth");
  const report = prepareFeedback("bug", "Failed");
  expect(report).not.toHaveProperty("logs");

  const send = vi.fn<typeof fetch>(async () => Response.json({ ok: true }));
  await submitFeedback(
    { ...report, logs: [{ code: "projects.readFile", reason: "auth", second: 1 }] },
    send,
  );
  expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).not.toHaveProperty("logs");
});

it("retries only explicit legacy validation failures and keeps the report ID", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ error: "Feedback payload is invalid." }, { status: 400 }),
    )
    .mockResolvedValueOnce(Response.json({ ok: true }));
  const report = prepareFeedback(null, "Legacy");
  await submitFeedback(report, send);
  expect(send).toHaveBeenCalledTimes(2);
  const retry = JSON.parse(String(send.mock.calls[1]?.[1]?.body));
  expect(retry).toMatchObject(report);
  expect(Object.values(retry.diagnostics).every((value) => value === null)).toBe(true);
});
