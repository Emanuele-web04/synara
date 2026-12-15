import { INBOX_UPDATE_ACTIVITY_KIND, type InboxUpdate } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { inboxUpdateMarkdown, latestInboxUpdate } from "./inboxUpdate.logic";

const activity = (
  id: string,
  createdAt: string,
  payload: unknown,
  kind = INBOX_UPDATE_ACTIVITY_KIND,
) => ({
  id,
  kind,
  createdAt,
  payload,
});

const update = (title: string): InboxUpdate => ({ title, kind: "review" });

describe("latestInboxUpdate", () => {
  it("picks the newest update that decodes, until the user writes after it", () => {
    const activities = [
      activity("old", "2026-12-14T10:00:00.000Z", update("First pass")),
      activity("tool", "2026-12-14T10:05:00.000Z", { anything: true }, "tool.completed"),
      activity("new", "2026-12-14T10:10:00.000Z", update("Ready for review")),
      activity("broken", "2026-12-14T10:15:00.000Z", { title: "No kind" }),
    ];

    expect(latestInboxUpdate(activities, "2026-12-14T09:00:00.000Z")).toMatchObject({
      id: "new",
      update: { title: "Ready for review" },
    });
    // Answered: the user wrote after the agent's newest update.
    expect(latestInboxUpdate(activities, "2026-12-14T10:12:00.000Z")).toBeNull();
    expect(latestInboxUpdate([], null)).toBeNull();
  });
});

describe("inboxUpdateMarkdown", () => {
  it("draws media inline and links files and URLs, with labels that cannot break the Markdown", () => {
    const markdown = inboxUpdateMarkdown({
      title: "Demo recorded",
      kind: "review",
      summary: "The flow works end to end.",
      attachments: [
        { source: "/Users/sample/proof/settings 1440.png", label: "Settings [1440]" },
        { source: "/Users/sample/proof/flow.mp4", caption: "Approve from the feed" },
        { source: "/Users/sample/report.pdf", label: "Report" },
        { source: "https://github.com/acme/repo/pull/7", label: "PR #7" },
      ],
    });

    expect(markdown.split("\n\n")).toEqual([
      "The flow works end to end.",
      "![Settings 1440](</Users/sample/proof/settings 1440.png>)",
      "![flow.mp4](</Users/sample/proof/flow.mp4>)",
      "Approve from the feed",
      "[Report](<file:///Users/sample/report.pdf>)",
      "[PR #7](<https://github.com/acme/repo/pull/7>)",
    ]);
  });
});
