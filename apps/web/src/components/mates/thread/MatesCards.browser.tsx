import "../../../index.css";
import "../kit/holobot.css";
import "./thread.css";

import { ProjectId, ThreadId, type MateCard } from "@synara/contracts";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { useMatesStore } from "~/mates/matesStore";

const api = vi.hoisted(() => ({
  cardAction: vi.fn(async (): Promise<unknown> => undefined),
}));

vi.mock("../matesNav", () => ({
  useOpenMate: () => vi.fn(),
  useOpenTask: () => vi.fn(),
}));
vi.mock("~/nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/nativeApi")>()),
  readNativeApi: () => ({ mates: api }),
}));

import { MatesCard } from "./MatesCards";

const threadId = ThreadId.makeUnsafe("thread-frontend");

const card: MateCard = {
  id: "mates:card:merge:worker-a:12",
  kind: "merge-pr",
  mateId: ProjectId.makeUnsafe("mate-frontend"),
  title: "Merge PR #12 into main?",
  body: "Fix the picker",
  options: [
    { id: "merge", label: "Yes, merge", tone: "primary" },
    { id: "not-now", label: "Not now", tone: "dismiss" },
  ],
  pullRequest: {
    threadId: ThreadId.makeUnsafe("worker-a"),
    number: 12,
    url: "https://github.com/o/r/pull/12",
    baseBranch: "main",
    headBranch: "fix-picker",
    headSha: "abc123",
  },
  createdAt: "2026-12-10T10:00:00.000Z",
};

beforeEach(() => {
  api.cardAction.mockReset();
  api.cardAction.mockResolvedValue(undefined);
});
afterEach(() => {
  useMatesStore.setState(useMatesStore.getInitialState(), true);
});

describe("the merge question", () => {
  it("asks to merge the PR into its base with a lettered Yes and Not now as the ×", async () => {
    api.cardAction.mockResolvedValue({
      cardId: card.id,
      optionId: "merge",
      createdMateIds: [],
      outcome: { kind: "refused", message: "It conflicts with main." },
    });
    await render(
      <div className="hb">
        <MatesCard
          entryId={card.id}
          notice={{ kind: "mates.card", payload: card }}
          threadId={threadId}
        />
      </div>,
    );
    await expect.element(page.getByText("Merge PR #12 into main?")).toBeVisible();
    await expect.element(page.getByText("Fix the picker")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Not now" })).toBeVisible();

    await page.getByRole("button", { name: "Yes, merge" }).click();
    expect(api.cardAction).toHaveBeenCalledWith({ threadId, cardId: card.id, optionId: "merge" });
    // Answered, the card keeps the pick and says why it did not merge.
    await expect.element(page.getByText("Not merged: It conflicts with main.")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Not now" })).not.toBeInTheDocument();
  });

  it("shows what an earlier Yes did once the answer is in the thread", async () => {
    await render(
      <div className="hb">
        <MatesCard
          entryId={card.id}
          notice={{
            kind: "mates.card",
            payload: card,
            resolution: { optionId: "merge", label: "Yes, merge", outcome: { kind: "merged" } },
          }}
          threadId={threadId}
        />
      </div>,
    );
    await expect.element(page.getByText("Merged into main.")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Yes, merge" })).toBeDisabled();
  });
});
