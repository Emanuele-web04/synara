import "../../../index.css";
import "../kit/holobot.css";
import "./thread.css";

import { ApprovalRequestId } from "@synara/contracts";
import { page } from "vitest/browser";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import type { ResolvedInteraction } from "~/synbot/resolvedInteractions.logic";

import { ResolvedInteractionRow } from "./ResolvedInteractionRow";

const approval: ResolvedInteraction = {
  kind: "approval",
  key: "a1",
  at: "2026-11-05T09:00:00.000Z",
  approval: {
    requestId: ApprovalRequestId.makeUnsafe("a1"),
    requestKind: "command",
    detail: 'Bash: {"command":"bun run test"}',
    createdAt: "2026-11-05T09:00:00.000Z",
  },
  outcome: "always-allowed",
};

const question: ResolvedInteraction = {
  kind: "question",
  key: "q1",
  at: "2026-11-05T09:00:00.000Z",
  input: {
    requestId: ApprovalRequestId.makeUnsafe("q1"),
    createdAt: "2026-11-05T09:00:00.000Z",
    questions: [
      {
        id: "db",
        header: "Database",
        question: "Which database?",
        options: [
          { label: "Postgres", description: "Relational" },
          { label: "SQLite", description: "Embedded" },
        ],
        multiSelect: false,
      },
    ],
  },
  answers: [["SQLite"]],
  outcome: "answered",
};

const row = (interaction: ResolvedInteraction) => (
  <div className="hb">
    <ResolvedInteractionRow interaction={interaction} />
  </div>
);

describe("ResolvedInteractionRow", () => {
  it("says what was decided on one line and opens the request read-only", async () => {
    await render(row(approval));
    const line = page.getByRole("button", { name: "Always allowed: bun run test" });
    await expect.element(line).toHaveAttribute("aria-expanded", "false");
    await line.click();
    await expect.element(line).toHaveAttribute("aria-expanded", "true");
    await expect.element(page.getByText("bun run test", { exact: true })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /Approve|Allow|Decline/ }))
      .not.toBeInTheDocument();
  });

  it("lists each question with its pick, the picks not answerable again", async () => {
    await render(row(question));
    const line = page.getByRole("button", { name: "Answers sent · Which database? → SQLite" });
    await line.click();
    const pick = page.getByRole("button", { name: "SQLite", exact: true });
    await expect.element(pick).toHaveAttribute("aria-pressed", "true");
    await expect.element(pick).toBeDisabled();
  });
});
