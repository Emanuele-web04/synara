import "../../../index.css";
import "../kit/holobot.css";
import "./thread.css";

import { ProjectId, ThreadId, type MateCard } from "@synara/contracts";
import { page, userEvent } from "vitest/browser";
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
    await expect.element(page.getByText("Merged into main")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Yes, merge" })).toBeDisabled();
  });
});

const shipCard: MateCard = {
  id: "mates:card:ship:worker-a",
  kind: "ship-pr",
  mateId: ProjectId.makeUnsafe("mate-frontend"),
  title: "Open a pull request for fix-picker in synara?",
  body: "Fix the picker",
  options: [
    { id: "ship", label: "Yes now", tone: "primary" },
    { id: "not-now", label: "Not now", tone: "dismiss" },
  ],
  task: {
    id: "work-a",
    threadId: ThreadId.makeUnsafe("worker-a"),
    branch: "fix-picker",
    projectName: "synara",
  },
  createdAt: "2026-12-10T10:00:00.000Z",
};

const renderShipCard = (resolution?: { optionId: string; label: string }) =>
  render(
    <div className="hb">
      <MatesCard
        entryId={shipCard.id}
        notice={{ kind: "mates.card", payload: shipCard, ...(resolution ? { resolution } : {}) }}
        threadId={threadId}
      />
    </div>,
  );

describe("the pull request question", () => {
  it("names the branch and project and offers Not now and Yes now as buttons", async () => {
    await renderShipCard();
    await expect
      .element(page.getByText(/Open a pull request for\s*fix-picker\s*in synara\?/))
      .toBeVisible();
    await expect.element(page.getByText("fix-picker", { exact: true })).toBeVisible();
    const group = page.getByRole("group", { name: "Answers" });
    await expect.element(group.getByRole("button", { name: "Not now" })).toBeVisible();
    await expect.element(group.getByRole("button", { name: "Yes now" })).toBeVisible();
    // Not now is a button beside Yes now, not a lone ×, and no lettered "Yes, open PR" row.
    expect(document.querySelector(".choice__close")).toBeNull();
    expect(document.querySelector(".choice__rows")).toBeNull();
  });

  it("Not now answers only with its own option and publishes nothing", async () => {
    await renderShipCard();
    await page.getByRole("button", { name: "Not now" }).click();
    expect(api.cardAction).toHaveBeenCalledTimes(1);
    expect(api.cardAction).toHaveBeenCalledWith({
      threadId,
      cardId: shipCard.id,
      optionId: "not-now",
    });
  });

  it("Yes now answers once, even when pressed again while it runs", async () => {
    let finish: (value: unknown) => void = () => {};
    api.cardAction.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await renderShipCard();
    const yes = page.getByRole("button", { name: "Yes now" });
    await yes.click();
    await expect.element(yes).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Not now" })).toBeDisabled();
    expect(api.cardAction).toHaveBeenCalledTimes(1);
    expect(api.cardAction).toHaveBeenCalledWith({
      threadId,
      cardId: shipCard.id,
      optionId: "ship",
    });
    finish({ cardId: shipCard.id, optionId: "ship", createdMateIds: [] });
    // Answered, only the pick stays.
    await expect.element(page.getByRole("button", { name: "Not now" })).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Yes now" })).toBeDisabled();
  });

  it("answers from the keyboard: A is Not now, B is Yes now", async () => {
    await renderShipCard();
    const notNow = page.getByRole("button", { name: "Not now" });
    (notNow.element() as HTMLElement).focus();
    await userEvent.keyboard("b");
    expect(api.cardAction).toHaveBeenCalledWith({
      threadId,
      cardId: shipCard.id,
      optionId: "ship",
    });
  });

  it("keeps the card open when Yes now fails, so it can be answered again", async () => {
    api.cardAction.mockRejectedValueOnce(new Error("The task is no longer on fix-picker."));
    await renderShipCard();
    await page.getByRole("button", { name: "Yes now" }).click();
    await expect.element(page.getByRole("button", { name: "Yes now" })).toBeEnabled();
    await expect.element(page.getByRole("button", { name: "Not now" })).toBeEnabled();
  });

  it("shows a Not now from another window as answered", async () => {
    await renderShipCard({ optionId: "not-now", label: "Not now" });
    await expect.element(page.getByRole("button", { name: "Yes now" })).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Not now" })).toBeDisabled();
  });
});
