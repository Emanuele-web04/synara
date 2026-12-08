import "../../../index.css";
import "../kit/holobot.css";
import "./thread.css";

import { ApprovalRequestId, ThreadId } from "@synara/contracts";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import type { PendingApproval } from "~/session-logic";
import { useStore } from "~/store";
import { EMPTY_SYNBOT_DATA } from "~/synbot/synbotState.logic";
import { useSynbotStore } from "~/synbot/synbotStore";
import { makeBot } from "~/synbot/synbotTestFixtures";

import type { ChatTranscriptSlotInput } from "../../chat/chatTranscriptSlot";

const api = vi.hoisted(() => ({ addRule: vi.fn() }));

vi.mock("~/betaFeatures", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/betaFeatures")>()),
  SYNBOT_ON: true,
}));
vi.mock("~/nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/nativeApi")>()),
  readNativeApi: () => ({ bots: api }),
}));

import { ApprovalCard } from "./PendingCards";

const frontend = makeBot({ rules: [] });
const requestId = ApprovalRequestId.makeUnsafe("approval-1");
const approval = {
  requestId,
  requestKind: "command",
  detail: "bun run test",
  createdAt: "2026-11-05T09:00:00.000Z",
} as PendingApproval;

const onRespondToApproval = vi.fn(async () => undefined);
const slot = {
  respondingRequestKeys: [],
  onRespondToApproval,
} as unknown as ChatTranscriptSlotInput;

const card = (threadId: ThreadId) => (
  <div className="hb">
    <ApprovalCard approval={approval} pendingCount={1} pending={slot} threadId={threadId} />
  </div>
);
const always = () => page.getByRole("menuitem", { name: /Always allow for Frontend/ });
/** Opens "Always allow" and picks the bot's rule. */
const pickRule = async () => {
  await page.getByRole("button", { name: "Always allow", exact: true }).click();
  await always().click();
};

beforeEach(() => {
  api.addRule.mockReset();
  onRespondToApproval.mockClear();
  useSynbotStore.setState({
    status: "ready",
    error: null,
    data: { ...EMPTY_SYNBOT_DATA, bots: [frontend] },
  });
  useStore.setState({
    threadSessionById: { [frontend.threadId]: { provider: "codex" } },
  } as never);
});
afterEach(() => {
  useSynbotStore.setState(useSynbotStore.getInitialState(), true);
  useStore.setState(useStore.getInitialState(), true);
});

describe("ApprovalCard", () => {
  it("keeps the command as the bot's rule, then approves the request once", async () => {
    api.addRule.mockResolvedValue(frontend);
    await render(card(frontend.threadId));
    await pickRule();
    await expect.poll(() => onRespondToApproval.mock.calls).toHaveLength(1);
    expect(api.addRule).toHaveBeenCalledExactlyOnceWith({
      threadId: frontend.threadId,
      requestId,
    });
    expect(onRespondToApproval).toHaveBeenCalledWith(requestId, "accept", undefined, "command");
  });

  it("does not approve when the rule is refused, and can be answered again", async () => {
    api.addRule.mockRejectedValue(new Error("refused"));
    await render(card(frontend.threadId));
    await pickRule();
    await expect.poll(() => api.addRule.mock.calls).toHaveLength(1);
    await pickRule();
    await expect.poll(() => api.addRule.mock.calls).toHaveLength(2);
    expect(onRespondToApproval).not.toHaveBeenCalled();
  });

  it("offers no rule in a thread that is not the bot's: the session is a plain button", async () => {
    await render(card(ThreadId.makeUnsafe("thread-other")));
    await page.getByRole("button", { name: "Always allow this session" }).click();
    await expect.poll(() => onRespondToApproval.mock.calls).toHaveLength(1);
    expect(onRespondToApproval).toHaveBeenCalledWith(
      requestId,
      "acceptForSession",
      undefined,
      "command",
    );
    await expect
      .element(page.getByRole("button", { name: "Always allow", exact: true }))
      .not.toBeInTheDocument();
  });

  it("cancels the turn from the ×", async () => {
    await render(card(frontend.threadId));
    await page.getByRole("button", { name: "Cancel turn" }).click();
    await expect.poll(() => onRespondToApproval.mock.calls).toHaveLength(1);
    expect(onRespondToApproval).toHaveBeenCalledWith(requestId, "cancel", undefined, "command");
  });
});
