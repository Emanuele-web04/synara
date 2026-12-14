import "../index.css";

import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { useFeedbackDialogStore } from "../feedbackDialogStore";
import { installFeedbackLog, recordFeedbackError } from "../lib/feedbackLog";
import { FeedbackDialog } from "./FeedbackDialog";

afterEach(() => {
  vi.unstubAllGlobals();
  useFeedbackDialogStore.setState(useFeedbackDialogStore.getInitialState(), true);
});

function FeedbackEntrypoints() {
  const { isOpen, initialCategory, openBugReport, openDialog, setOpen } = useFeedbackDialogStore();
  return (
    <>
      <button type="button" onClick={openBugReport}>
        Report a bug
      </button>
      <button type="button" onClick={openDialog}>
        Send feedback
      </button>
      <FeedbackDialog open={isOpen} initialCategory={initialCategory} onOpenChange={setOpen} />
    </>
  );
}

it("opens the same form with Bug selected only for the bug shortcut", async () => {
  const fetchFeedback = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetchFeedback);
  await render(<FeedbackEntrypoints />);

  await page.getByRole("button", { name: "Report a bug" }).click();
  const dialog = page.getByRole("dialog", { name: "Report a bug" });
  const report = page.getByRole("textbox", { name: "Feedback details" });
  const bug = page.getByRole("button", { name: "Bug", exact: true });
  await expect.element(dialog).toBeVisible();
  await expect.element(page.getByText(/automatically attaches recent error logs/)).toBeVisible();
  await expect.element(report).toHaveFocus();
  await expect.element(bug).toHaveAttribute("aria-pressed", "true");
  await expect.element(page.getByRole("button", { name: "Send bug report" })).toBeDisabled();
  await expect
    .element(report)
    .toHaveAttribute("placeholder", expect.stringContaining("What happened?"));
  await report.fill("Synthetic bug report.");
  await bug.click();
  await expect.element(page.getByRole("button", { name: "Submit" })).toBeEnabled();
  await expect.element(report).toHaveValue("Synthetic bug report.");
  await bug.click();
  expect(fetchFeedback).not.toHaveBeenCalled();

  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Send feedback" }).click();

  await expect.element(page.getByRole("dialog", { name: "Share feedback" })).toBeVisible();
  await expect.element(report).toHaveFocus();
  await expect.element(report).toHaveValue("");
  await expect.element(bug).toHaveAttribute("aria-pressed", "false");
  expect(fetchFeedback).not.toHaveBeenCalled();
});

it("submits the entered report and keeps it in the form after a failed delivery", async ({
  onTestFinished,
}) => {
  vi.stubGlobal("desktopBridge", {
    betaDiagnostics: {},
    productAnalytics: { getState: async () => ({ enabled: true }) },
  });
  const dispose = installFeedbackLog();
  onTestFinished(() => dispose?.());
  await Promise.resolve();
  await Promise.resolve();
  recordFeedbackError("projects.readFile", "timeout");
  const fetchFeedback = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ error: "Delivery unavailable." }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetchFeedback);
  const onOpenChange = vi.fn();
  await render(<FeedbackDialog open onOpenChange={onOpenChange} />);

  const report = page.getByRole("textbox", { name: "Feedback details" });
  const submit = page.getByRole("button", { name: "Send bug report" });
  const details = [
    "Synthetic composer report.",
    'tool --password "example value"',
    '{"Authorization":"Bearer example", "message":"retry failed"}',
    "auth: Basic example",
  ].join("\n");
  await report.fill(details);
  await page.getByRole("button", { name: "Bug", exact: true }).click();
  await submit.click();

  await expect.element(submit).toBeEnabled();
  await expect.element(report).toHaveFocus();
  await expect.element(report).toHaveValue(details);
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(fetchFeedback.mock.calls[0]?.[1]).toMatchObject({
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
  });
  expect(JSON.parse(String(fetchFeedback.mock.calls[0]?.[1]?.body))).toEqual({
    submissionId: expect.any(String),
    logs: [{ code: "projects.readFile", reason: "timeout", second: expect.any(Number) }],
    category: "bug",
    details: [
      "Synthetic composer report.",
      'tool --password "[redacted]"',
      '{"Authorization":"[redacted]", "message":"retry failed"}',
      "auth: [redacted]",
    ].join("\n"),
  });

  recordFeedbackError("projects.readFile", "auth");
  await submit.click();
  await expect.poll(() => onOpenChange.mock.calls).toEqual([[false]]);
  expect(fetchFeedback.mock.calls[1]?.[1]?.body).toEqual(fetchFeedback.mock.calls[0]?.[1]?.body);
});

it("keeps one pending report open and lets the keyboard retry after a failure", async () => {
  let resolveDelivery!: (response: Response) => void;
  const delivery = new Promise<Response>((resolve) => {
    resolveDelivery = resolve;
  });
  const fetchFeedback = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(delivery)
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetchFeedback);
  await render(<FeedbackEntrypoints />);
  await page.getByRole("button", { name: "Report a bug" }).click();
  const dialog = page.getByRole("dialog", { name: "Report a bug" });
  const report = page.getByRole("textbox", { name: "Feedback details" });
  await report.fill("Keyboard report.");
  const form = report.element().closest("form")!;
  form.requestSubmit();
  form.requestSubmit();
  await expect.element(report).toBeDisabled();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).toBeVisible();
  expect(fetchFeedback).toHaveBeenCalledTimes(1);

  resolveDelivery(Response.json({ error: "Unavailable." }, { status: 503 }));
  await expect.element(report).toHaveFocus();
  await expect.element(report).toHaveValue("Keyboard report.");
  await userEvent.keyboard("{Tab}");
  await expect.element(page.getByRole("button", { name: "Send bug report" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(dialog).not.toBeInTheDocument();
  expect(fetchFeedback).toHaveBeenCalledTimes(2);
});

it("keeps the submit button reachable on short screens with a long report", async ({
  onTestFinished,
}) => {
  const { innerWidth, innerHeight } = window;
  onTestFinished(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(390, 360);
  await render(<FeedbackEntrypoints />);
  await page.getByRole("button", { name: "Report a bug" }).click();
  const report = page.getByRole("textbox", { name: "Feedback details" });
  await expect.element(report).toHaveFocus();
  await report.fill("long report\n".repeat(200));
  const submit = page.getByRole("button", { name: "Send bug report" }).element();
  await expect
    .poll(() => {
      submit.scrollIntoView({ block: "nearest" });
      const rect = submit.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= window.innerHeight;
    })
    .toBe(true);
});
