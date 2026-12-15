import "../../../index.css";
import "../kit/holobot.css";
import "./thread.css";

import { ApprovalRequestId, ThreadId } from "@synara/contracts";
import type { ComponentProps } from "react";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import type { PendingApproval } from "~/session-logic";
import { useStore } from "~/store";
import { EMPTY_MATES_DATA } from "~/mates/matesState.logic";
import { useMatesStore } from "~/mates/matesStore";
import { makeMate } from "~/mates/matesTestFixtures";

const api = vi.hoisted(() => ({ addRule: vi.fn() }));

vi.mock("~/betaFeatures", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/betaFeatures")>()),
  MATES_ON: true,
}));
vi.mock("~/nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/nativeApi")>()),
  readNativeApi: () => ({ mates: api }),
}));

import { ApprovalCard } from "./ApprovalCard";

const frontend = makeMate({ name: "Frontend QA", rules: [] });
const requestId = ApprovalRequestId.makeUnsafe("approval-1");
const RAW =
  "/bin/zsh -lc '/usr/bin/git -C /private/tmp/mates-desk-qa.6eORPH/home/demo-repo status --short --branch'";
const approval = {
  requestId,
  requestKind: "command",
  detail: RAW,
  createdAt: "2026-11-05T09:00:00.000Z",
} as PendingApproval;

const onRespond = vi.fn(async () => undefined);

const card = (props: Partial<ComponentProps<typeof ApprovalCard>> = {}) => (
  <div className="hb">
    <div className="thread-pane">
      <ApprovalCard
        approval={approval}
        place="chat"
        asker={frontend.name}
        onRespond={onRespond}
        threadId={frontend.threadId}
        {...props}
      />
    </div>
  </div>
);
const alwaysAllow = () => page.getByRole("button", { name: "Always allow", exact: true });

beforeEach(() => {
  api.addRule.mockReset();
  onRespond.mockClear();
  useMatesStore.setState({
    status: "ready",
    error: null,
    data: { ...EMPTY_MATES_DATA, mates: [frontend] },
  });
  useStore.setState({
    threadSessionById: { [frontend.threadId]: { provider: "codex" } },
  } as never);
});
afterEach(() => {
  useMatesStore.setState(useMatesStore.getInitialState(), true);
  useStore.setState(useStore.getInitialState(), true);
});

describe("ApprovalCard", () => {
  it("uses compact squircle bubbles for pending and answered chat approvals", async () => {
    const view = await render(card());
    for (const answer of [undefined, "accept"] as const) {
      if (answer) await view.rerender(card({ answer }));
      const frame = page.getByTestId("mates-approval-card").element();
      expect(frame.classList.contains("squircle")).toBe(true);
      const style = getComputedStyle(frame);
      expect(style.rowGap).toBe(style.getPropertyValue("--hb-gap-sm").trim());
      if (CSS.supports("corner-shape: squircle")) {
        expect(style.getPropertyValue("corner-shape")).toBe("squircle");
      }
    }
  });

  it("asks in plain words and shows the command as a person would type it", async () => {
    await render(card({ pendingCount: 2 }));
    await expect.element(page.getByText("Frontend QA wants to run:")).toBeVisible();
    await expect.element(page.getByText("1/2")).toBeVisible();
    const command = page.getByText("git status --short --branch", { exact: true });
    await expect.element(command).toBeVisible();
    await expect.element(command.element().closest("pre")!).toHaveAttribute("title", RAW);
    await expect.element(page.getByText(/\/bin\/zsh/)).not.toBeInTheDocument();
  });

  it("answers from its capsules: Approve, Decline and Cancel turn", async () => {
    await render(card());
    await page.getByRole("button", { name: "Decline" }).click();
    await expect.poll(() => onRespond.mock.calls).toHaveLength(1);
    expect(onRespond).toHaveBeenCalledWith(requestId, "decline", undefined, "command");
  });

  it("cancels the turn from its labelled capsule", async () => {
    await render(card());
    await page.getByRole("button", { name: "Cancel turn" }).click();
    await expect.poll(() => onRespond.mock.calls).toHaveLength(1);
    expect(onRespond).toHaveBeenCalledWith(requestId, "cancel", undefined, "command");
  });

  it("keeps the command as the mate's rule, then approves the request once", async () => {
    api.addRule.mockResolvedValue(frontend);
    await render(card());
    await alwaysAllow().click();
    await page.getByRole("menuitem", { name: /For Frontend QA/ }).click();
    await expect.poll(() => onRespond.mock.calls).toHaveLength(1);
    expect(api.addRule).toHaveBeenCalledExactlyOnceWith({
      threadId: frontend.threadId,
      requestId,
    });
    expect(onRespond).toHaveBeenCalledWith(requestId, "accept", undefined, "command");
  });

  it("does not approve when the rule is refused, and can be answered again", async () => {
    api.addRule.mockRejectedValue(new Error("refused"));
    await render(card());
    await alwaysAllow().click();
    await page.getByRole("menuitem", { name: /For Frontend QA/ }).click();
    await expect.poll(() => api.addRule.mock.calls).toHaveLength(1);
    await alwaysAllow().click();
    await page.getByRole("menuitem", { name: /For Frontend QA/ }).click();
    await expect.poll(() => api.addRule.mock.calls).toHaveLength(2);
    expect(onRespond).not.toHaveBeenCalled();
  });

  it("offers only the session where no rule fits, under the same Always allow", async () => {
    await render(card({ threadId: ThreadId.makeUnsafe("thread-other") }));
    await alwaysAllow().click();
    await expect
      .element(page.getByRole("menuitem", { name: /For Frontend QA/ }))
      .not.toBeInTheDocument();
    await page.getByRole("menuitem", { name: /For this session/ }).click();
    await expect.poll(() => onRespond.mock.calls).toHaveLength(1);
    expect(onRespond).toHaveBeenCalledWith(requestId, "acceptForSession", undefined, "command");
  });

  it("inside a task card it has no Cancel turn of its own", async () => {
    await render(card({ place: "task" }));
    await expect.element(page.getByRole("button", { name: "Approve" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Cancel turn" })).not.toBeInTheDocument();
    await expect.element(page.getByTestId("mates-approval-card")).toHaveClass(/approval--task/);
  });

  it("settles on its answer once answered: question and command kept, a refusal crossed", async () => {
    await render(card({ answer: "decline", onRespond: undefined }));
    await expect.element(page.getByText("Frontend QA wants to run:")).toBeVisible();
    await expect.element(page.getByText("git status --short --branch")).toBeVisible();
    await expect.element(page.getByText("Declined", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("Declined", { exact: true }))
      .toHaveAttribute("data-refused", "true");
    await expect.element(page.getByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    await expect.element(page.getByTestId("mates-approval-card")).toHaveClass(/choice--done/);
    await render(card({ answer: "cancel", onRespond: undefined }));
    await expect
      .element(page.getByText("Turn cancelled", { exact: true }))
      .toHaveAttribute("data-refused", "true");
    await render(card({ answer: "accept", onRespond: undefined }));
    await expect.element(page.getByText("Allow once")).toBeVisible();
    await expect.element(page.getByText("Allow once")).not.toHaveAttribute("data-refused");
  });
});
