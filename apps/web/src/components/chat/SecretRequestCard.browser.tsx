import "../../index.css";

import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { SecretRequestCard } from "./SecretRequestCard";

const harness = vi.hoisted(() => ({ answer: vi.fn(async () => {}) }));
vi.mock("~/nativeApi", () => ({
  ensureNativeApi: () => ({ secretRequest: { answer: harness.answer } }),
}));

it("requires a user action for the one-time GitHub read and clears the private field", async () => {
  const request = {
    requestId: "secret:fixture",
    label: "GitHub token for org/project #42",
    reason: "Allow one read of org/project issue #42 on api.github.com.",
  };
  const token = "github_pat_fixtureSecret";
  await render(<SecretRequestCard request={request} threadId="thread-fixture" />);

  await expect.element(page.getByText(request.reason)).toBeVisible();
  const field = page.getByLabelText(request.label, { exact: true });
  await expect.element(field).toHaveAttribute("type", "password");
  await field.fill(token);
  expect(harness.answer).not.toHaveBeenCalled();

  await page.getByRole("button", { name: "Read issue" }).click();
  await expect.element(field).not.toBeInTheDocument();
  expect(harness.answer).toHaveBeenCalledExactlyOnceWith({
    threadId: "thread-fixture",
    requestId: request.requestId,
    answer: { type: "save", secret: token },
  });
});
