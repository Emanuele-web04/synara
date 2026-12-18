import "../../index.css";

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";

import { deferred } from "~/lib/pullRequestReactQuery.testUtils";
import { SecretRequestCard } from "./SecretRequestCard";

const harness = vi.hoisted(() => ({
  answer: vi.fn(async () => {}),
  openExternal: vi.fn(async () => {}),
  context: vi.fn(),
  endpoint: vi.fn(),
}));
vi.mock("~/wsTransport", () => ({ rawSocketUrl: harness.endpoint }));
vi.mock("~/nativeApi", () => {
  const api = () => ({
    secretRequest: { answer: harness.answer },
    shell: { openExternal: harness.openExternal },
  });
  return { ensureNativeApi: api, readNativeApi: api };
});
vi.mock("~/lib/hosts/executionContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/hosts/executionContext")>()),
  readExecutionContext: harness.context,
}));

const apiKey = {
  requestId: "secret:api",
  delivery: "temporary_file",
  label: "Staging API key",
  reason: "Check the staging deployment.",
} as const;
const accessCheck = {
  ...apiKey,
  delivery: "secretRef",
  target: "openai",
} as const;
const checkOnce = page.getByRole("button", { name: "Check once" });
const value = page.getByLabelText("Enter a secret");
const share = page.getByRole("button", { name: "Share with agent" });

const request = {
  requestId: "secret:fixture",
  label: "Untrusted label",
  reason: "Untrusted reason",
  placeholder: "Untrusted placeholder",
  url: "https://github.com/org/project/issues/42",
};
const token = "github_pat_fixtureSecret";
const field = page.getByLabelText("GitHub personal access token");
const read = page.getByRole("button", { name: "Read issue" });
const decline = page.getByRole("button", { name: "Decline" });

beforeEach(() => {
  harness.endpoint.mockReset().mockReturnValue("ws://127.0.0.1:5123");
  harness.answer.mockReset();
  harness.openExternal.mockReset();
  const local = { environmentId: "local" };
  harness.context
    .mockReset()
    .mockReturnValue({ remote: null, controller: local, execution: local });
});
afterEach(cleanup);

it("shares a password verbatim only after explicit consent", async () => {
  const screen = await render(<SecretRequestCard request={apiKey} threadId="thread-fixture" />);
  await expect.element(page.getByText(apiKey.reason)).toBeVisible();
  await expect.element(page.getByText(/agent can read and copy.+24 hours/)).toBeVisible();
  await expect.element(value).toHaveAttribute("type", "password");
  await expect.element(share).toBeDisabled();
  await expect.element(read).not.toBeInTheDocument();
  const password = "   fixture 密碼  ";
  await value.fill(password);
  await userEvent.keyboard("{Enter}");
  expect(harness.answer).not.toHaveBeenCalled();
  expect(screen.container.innerHTML).not.toContain(password);
  await share.click();
  expect(harness.answer).toHaveBeenCalledExactlyOnceWith({
    threadId: "thread-fixture",
    requestId: apiKey.requestId,
    answer: { type: "share24h", secret: password },
  });
  await expect.element(value).not.toBeInTheDocument();
  await expect.element(page.getByRole("status")).toHaveTextContent("Shared with the agent");
});

it("shows the trusted API destination and requires explicit one-time consent", async () => {
  const screen = await render(
    <div style={{ width: 260 }}>
      <SecretRequestCard request={accessCheck} threadId="thread-fixture" />
    </div>,
  );
  await expect.element(page.getByText("Check OpenAI access")).toBeVisible();
  await expect.element(page.getByText("https://api.openai.com/v1/models")).toBeVisible();
  await expect.element(page.getByText(/agent sees only the HTTP status/)).toBeVisible();
  await expect.element(page.getByRole("link")).not.toBeInTheDocument();
  await expect.element(share).not.toBeInTheDocument();
  expect(screen.container.textContent).not.toContain(apiKey.label);
  expect(screen.container.textContent).not.toContain(apiKey.reason);
  const card = screen.container.querySelector("section")!;
  expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
  await value.fill("fixture-key");
  await userEvent.keyboard("{Enter}");
  expect(harness.answer).not.toHaveBeenCalled();
  await checkOnce.click();
  expect(harness.answer).toHaveBeenCalledExactlyOnceWith({
    threadId: "thread-fixture",
    requestId: apiKey.requestId,
    answer: { type: "authorize", secret: "fixture-key" },
  });
  await expect.element(value).not.toBeInTheDocument();
  await expect.element(page.getByRole("status")).toHaveTextContent("authorized");
});

it("erases a draft when the target or delivery changes without a new request ID", async () => {
  const screen = await render(<SecretRequestCard request={accessCheck} threadId="thread-A" />);
  await value.fill("fixture");
  const oldInput = value.element() as HTMLInputElement;
  await screen.rerender(
    <SecretRequestCard request={{ ...accessCheck, target: "github" }} threadId="thread-A" />,
  );
  expect(oldInput.value).toBe("");
  await expect.element(page.getByText("https://api.github.com/user")).toBeVisible();
  await expect.element(checkOnce).toBeDisabled();
  await value.fill("another fixture");
  await screen.rerender(<SecretRequestCard request={apiKey} threadId="thread-A" />);
  await expect.element(value).toHaveValue("");
  await expect.element(share).toBeDisabled();
  expect(harness.answer).not.toHaveBeenCalled();
});

it.each([
  { ...apiKey, delivery: "secretRef" },
  { ...accessCheck, target: "constructor" },
  { ...accessCheck, url: request.url },
  { ...accessCheck, delivery: "temporary_file" },
  { ...request, target: "openai" },
])("withholds controls for an invalid request %j", async (invalid) => {
  await render(
    <SecretRequestCard request={invalid as typeof accessCheck} threadId="thread-fixture" />,
  );
  await expect.element(value).not.toBeInTheDocument();
  await expect.element(page.getByRole("button")).not.toBeInTheDocument();
});

it("clears a secret if the purpose changes and treats the reason as text", async () => {
  const screen = await render(<SecretRequestCard request={apiKey} threadId="thread-fixture" />);
  await value.fill("fixture");
  const reason = "<a href='/'>Click here</a>";
  await screen.rerender(
    <SecretRequestCard request={{ ...apiKey, reason }} threadId="thread-fixture" />,
  );
  await expect.element(page.getByText(reason)).toBeVisible();
  await expect.element(page.getByRole("link")).not.toBeInTheDocument();
  await expect.element(value).toHaveValue("");
  await value.fill("another fixture");
  await decline.click();
  expect(harness.answer).toHaveBeenCalledExactlyOnceWith({
    threadId: "thread-fixture",
    requestId: apiKey.requestId,
    answer: { type: "decline" },
  });
});

it("rejects a multiline paste instead of silently changing the value", async () => {
  await render(<SecretRequestCard request={apiKey} threadId="thread-fixture" />);
  await value.fill("earlier fixture");
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", "test\nfixture");
  const paste = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
  value.element().dispatchEvent(paste);
  expect(paste.defaultPrevented).toBe(true);
  await expect.element(value).toHaveValue("");
  await expect.element(share).toBeDisabled();
  await expect.element(page.getByRole("alert")).toHaveTextContent("single line");
});

it("refuses a file request with an external destination", async () => {
  await render(
    <SecretRequestCard request={{ ...apiKey, url: request.url }} threadId="thread-fixture" />,
  );
  await expect.element(page.getByRole("button")).not.toBeInTheDocument();
});

it("shows the verified issue and only submits on an explicit read", async () => {
  const screen = await render(<SecretRequestCard request={request} threadId="thread-fixture" />);
  expect(screen.container.innerHTML).not.toContain("Untrusted");
  await expect.element(page.getByText(/api.github.com/)).toBeVisible();
  await page.getByRole("button", { name: "Open org/project#42 on GitHub" }).click();
  expect(harness.openExternal).toHaveBeenCalledExactlyOnceWith(request.url);
  await expect.element(field).toHaveAttribute("type", "password");
  await expect.element(field).toHaveAttribute("autocomplete", "new-password");
  await field.fill("   ");
  await expect.element(read).toBeDisabled();
  await field.fill(token);
  await userEvent.keyboard("{Enter}");
  expect(screen.container.innerHTML).not.toContain(token);
  expect(harness.answer).not.toHaveBeenCalled();

  await read.click();
  await expect.element(field).not.toBeInTheDocument();
  expect(harness.answer).toHaveBeenCalledExactlyOnceWith({
    threadId: "thread-fixture",
    requestId: request.requestId,
    answer: { type: "save", secret: token },
  });
});

it("remasks on blur and declines without sending the token", async () => {
  await render(<SecretRequestCard request={request} threadId="thread-fixture" />);
  await field.fill(token);
  await page.getByRole("button", { name: "Show secret" }).click();
  await expect.element(field).toHaveAttribute("type", "text");
  await field.fill("");
  await expect.element(field).toHaveAttribute("type", "password");
  await field.fill(token);
  await page.getByRole("button", { name: "Show secret" }).click();
  (decline.element() as HTMLButtonElement).focus();
  await expect.element(field).toHaveAttribute("type", "password");
  await decline.click();
  await expect.element(field).not.toBeInTheDocument();
  expect(harness.answer).toHaveBeenCalledExactlyOnceWith({
    threadId: "thread-fixture",
    requestId: request.requestId,
    answer: { type: "decline" },
  });
});

it("clears a pending value immediately, suppresses raw errors and permits a fresh attempt", async () => {
  const pending = deferred<void>();
  harness.answer.mockReturnValueOnce(pending.promise);
  const screen = await render(<SecretRequestCard request={request} threadId="thread-fixture" />);
  await field.fill("unrelated-password");
  await read.click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("GitHub personal access token");
  expect(harness.answer).not.toHaveBeenCalled();
  await field.fill(token);
  await page.getByRole("button", { name: "Show secret" }).click();
  await read.click();
  await expect.element(field).toHaveValue("");
  await expect.element(field).toHaveAttribute("type", "password");
  await expect.element(decline).toBeDisabled();
  await expect.element(read).toBeDisabled();
  pending.reject(new Error(`RPC error: ${token}`));
  await expect.element(page.getByRole("alert")).toHaveTextContent("Couldn’t confirm");
  expect(screen.container.innerHTML).not.toContain(token);
  await expect.element(read).toBeDisabled();
  await field.fill("ghp_retry");
  await read.click();
  await expect.element(field).not.toBeInTheDocument();
});

it("ignores late replies and drops the secret on identity changes and expiry", async () => {
  const pending = deferred<void>();
  harness.answer.mockReturnValueOnce(pending.promise);
  const screen = await render(<SecretRequestCard request={request} threadId="thread-A" />);
  await field.fill(token);
  await read.click();
  await screen.rerender(<SecretRequestCard request={request} threadId="thread-B" />);
  await field.fill("ghp_new");
  pending.resolve();
  await expect.element(field).toHaveValue("ghp_new");
  const next = { ...request, requestId: "secret:next" };
  await screen.rerender(<SecretRequestCard request={next} threadId="thread-B" />);
  await expect.element(field).toHaveValue("");
  await field.fill(token);
  const oldInput = field.element() as HTMLInputElement;
  await screen.rerender(
    <SecretRequestCard request={{ ...next, status: "timed_out" }} threadId="thread-B" />,
  );
  expect(oldInput.value).toBe("");
  await expect.element(field).not.toBeInTheDocument();
  await expect.element(page.getByRole("status")).toHaveTextContent("expired");
  expect(harness.answer).toHaveBeenCalledOnce();
});

it("clears the field on page exit and when only the issue changes", async () => {
  const screen = await render(<SecretRequestCard request={request} threadId="thread-A" />);
  await field.fill(token);
  await page.getByRole("button", { name: "Show secret" }).click();
  window.dispatchEvent(new Event("blur"));
  await expect.element(field).toHaveAttribute("type", "password");
  window.dispatchEvent(new Event("pagehide"));
  await expect.element(field).toHaveValue("");
  await field.fill(token);
  const next = { ...request, url: "https://github.com/org/project/issues/43" };
  await screen.rerender(<SecretRequestCard request={next} threadId="thread-A" />);
  await expect.element(field).toHaveValue("");
  await expect.element(read).toBeDisabled();
  expect(harness.answer).not.toHaveBeenCalled();
});

it("closes when the server has stopped waiting", async () => {
  harness.answer.mockRejectedValueOnce(new Error("This secret request is no longer waiting."));
  await render(<SecretRequestCard request={request} threadId="thread-fixture" />);
  await field.fill(token);
  await read.click();
  await expect.element(field).not.toBeInTheDocument();
  await expect.element(page.getByRole("status")).toHaveTextContent("closed");
});

it.each([
  "javascript:alert(1)",
  "https://github.com.example/org/project/issues/42",
  request.url + "?next=other",
  "https://github.com/org/project/pull/42",
  "",
])("refuses an invalid destination %s", async (url) => {
  await render(<SecretRequestCard request={{ ...request, url }} threadId="thread-fixture" />);
  await expect.element(field).not.toBeInTheDocument();
  await expect.element(page.getByRole("button")).not.toBeInTheDocument();
});

it.each([undefined, { remote: { environmentId: "remote" } }])(
  "withholds all fields outside a known local session (%j)",
  async (context) => {
    harness.context.mockReturnValue(context);
    await render(
      <>
        <SecretRequestCard request={apiKey} threadId="thread-fixture" />
        <SecretRequestCard request={accessCheck} threadId="thread-fixture" />
        <SecretRequestCard request={request} threadId="thread-fixture" />
      </>,
    );
    await expect.element(field).not.toBeInTheDocument();
    await expect.element(value).not.toBeInTheDocument();
    expect(harness.answer).not.toHaveBeenCalled();
  },
);

it.each(["ws://example.org", "ws://localhost/ws/remote/host", "invalid"])(
  "withholds the token field on a direct connection to %s",
  async (endpoint) => {
    harness.endpoint.mockReturnValue(endpoint);
    await render(<SecretRequestCard request={request} threadId="thread-fixture" />);
    await expect.element(field).not.toBeInTheDocument();
    expect(harness.answer).not.toHaveBeenCalled();
  },
);

it("checks the connection again before sending", async () => {
  await render(<SecretRequestCard request={request} threadId="thread-fixture" />);
  await field.fill(token);
  harness.endpoint.mockReturnValue("wss://example.org");
  await read.click();
  await expect.element(field).not.toBeInTheDocument();
  expect(harness.answer).not.toHaveBeenCalled();
});

it("wraps long repository names on narrow screens", async () => {
  const url = `https://github.com/owner/${"r".repeat(100)}/issues/42`;
  const screen = await render(
    <div style={{ width: 260 }}>
      <SecretRequestCard request={{ ...request, url }} threadId="thread-fixture" />
    </div>,
  );
  const card = screen.container.querySelector("section")!;
  expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
});
