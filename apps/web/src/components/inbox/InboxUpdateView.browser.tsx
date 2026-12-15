// FILE: InboxUpdateView.browser.tsx
// Purpose: An agent's Inbox update in a headless browser: its summary and blocks draw, and its
//          one-click replies (actions and a choices block) send into the agent's chat.
// Layer: Inbox UI browser test

import { ThreadId } from "@synara/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const fixture = vi.hoisted(() => ({ reply: vi.fn(async () => {}) }));
vi.mock("~/chatRecaps/chatRecapsStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/chatRecaps/chatRecapsStore")>()),
  replyToChat: fixture.reply,
}));

import { InboxUpdateBody } from "./InboxUpdateView";

afterEach(() => {
  fixture.reply.mockClear();
});

it("draws an update and sends its replies into the chat", async () => {
  const threadId = ThreadId.makeUnsafe("thread-update");
  const onReplied = vi.fn();
  const view = await render(
    <InboxUpdateBody
      threadId={threadId}
      cwd="/tmp"
      onReplied={onReplied}
      entry={{
        id: "activity-1",
        createdAt: "2026-12-14T10:00:00.000Z",
        update: {
          title: "Which pricing page should we ship?",
          kind: "decision",
          summary: "Three drafts passed review.",
          blocks: [
            {
              type: "stats",
              items: [
                { label: "Short draft", value: "4 min" },
                { label: "Long draft", value: "9 min" },
              ],
            },
            {
              type: "choices",
              options: [{ label: "Keep the current page", message: "Keep the current page" }],
            },
          ],
          actions: [
            { label: "Ship the short one", message: "Ship the short draft", primary: true },
          ],
        },
      }}
    />,
  );
  try {
    await expect.element(view.getByText("Three drafts passed review.")).toBeVisible();
    await expect.element(view.getByText("Long draft")).toBeVisible();

    await view.getByRole("button", { name: "Ship the short one" }).click();
    expect(fixture.reply).toHaveBeenCalledWith(threadId, "Ship the short draft");
    await expect.poll(() => onReplied.mock.calls.length).toBe(1);
    expect(onReplied).toHaveBeenCalledWith("Ship the short one");

    await view.getByRole("button", { name: /Keep the current page/ }).click();
    expect(fixture.reply).toHaveBeenLastCalledWith(threadId, "Keep the current page");
  } finally {
    await view.unmount();
  }
});
