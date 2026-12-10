import type {
  AutomationDefinition,
  AutomationRun,
  MateDelegation,
  HubWorkItem,
  ThreadId,
} from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  mateActivity,
  filterLibrary,
  groupByTime,
  libraryItems,
  type LibraryMessage,
} from "./mateInfo.logic";

const message = (
  id: string,
  createdAt: string,
  text: string,
  attachments?: LibraryMessage["attachments"],
): LibraryMessage => ({
  id: id as LibraryMessage["id"],
  createdAt,
  text,
  ...(attachments ? { attachments } : {}),
});

describe("libraryItems", () => {
  it("collects images, files, bare links, markdown links and local file links", () => {
    const items = libraryItems([
      message("m1", "2026-12-01T10:00:00.000Z", "See https://example.com/docs, and done.", [
        {
          type: "image",
          id: "img-1",
          name: "shot.png",
          mimeType: "image/png",
          sizeBytes: 10,
          previewUrl: "blob:shot",
        },
        {
          type: "file",
          id: "file-1",
          name: "notes.pdf",
          mimeType: "application/pdf",
          sizeBytes: 5,
        },
        { type: "assistant-selection", id: "sel", assistantMessageId: "x", text: "quoted" },
      ]),
      message(
        "m2",
        "2026-12-02T10:00:00.000Z",
        "Changed [ThreadPane.tsx](/repo/apps/web/ThreadPane.tsx:42) per [the spec](https://spec.dev/a).",
      ),
    ]);
    expect(items.map((item) => [item.kind, item.title, item.target])).toEqual([
      ["file", "ThreadPane.tsx", "/repo/apps/web/ThreadPane.tsx"],
      ["link", "the spec", "https://spec.dev/a"],
      ["media", "shot.png", "shot.png"],
      ["file", "notes.pdf", "notes.pdf"],
      ["link", "example.com/docs", "https://example.com/docs"],
    ]);
    expect(items.find((item) => item.kind === "media")?.previewUrl).toBe("blob:shot");
  });

  it("counts a markdown link once and keeps the newest mention", () => {
    const items = libraryItems([
      message("m1", "2026-12-01T10:00:00.000Z", "[site](https://a.dev/x)"),
      message("m2", "2026-12-03T10:00:00.000Z", "again https://a.dev/x"),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "link",
      messageId: "m2",
      at: "2026-12-03T10:00:00.000Z",
    });
  });

  it("treats a markdown image on the web as media and strips file anchors", () => {
    const items = libraryItems([
      message(
        "m1",
        "2026-12-01T10:00:00.000Z",
        "![chart](https://cdn.dev/c.png) and [`a.ts`](file:///repo/a%20b.ts#L3)",
      ),
    ]);
    expect(items.map((item) => [item.kind, item.title, item.target, item.previewUrl])).toEqual([
      ["media", "chart", "https://cdn.dev/c.png", "https://cdn.dev/c.png"],
      ["file", "a.ts", "/repo/a b.ts", null],
    ]);
  });

  it("ignores file names that look like domains and text without links", () => {
    expect(libraryItems([message("m1", "2026-12-01T10:00:00.000Z", "edit index.ts now")])).toEqual(
      [],
    );
  });
});

describe("filterLibrary", () => {
  const items = libraryItems([
    message(
      "m1",
      "2026-12-01T10:00:00.000Z",
      "https://github.com/acme/app and [plan](/repo/PLAN.md)",
    ),
  ]);

  it("keeps one kind", () => {
    expect(filterLibrary(items, "file", "").map((item) => item.title)).toEqual(["plan"]);
    expect(filterLibrary(items, "media", "")).toEqual([]);
    expect(filterLibrary(items, "all", "")).toHaveLength(2);
  });

  it("matches the query in the title or target, ignoring case", () => {
    expect(filterLibrary(items, "all", " PLAN.md ").map((item) => item.kind)).toEqual(["file"]);
    expect(filterLibrary(items, "all", "ACME").map((item) => item.kind)).toEqual(["link"]);
  });
});

describe("groupByTime", () => {
  const now = Date.parse("2026-12-06T12:00:00.000Z");
  const items = [
    { at: "2026-12-05T00:00:00.000Z", id: "recent" },
    { at: "2026-11-01T00:00:00.000Z", id: "old" },
    { at: "2026-12-01T00:00:00.000Z", id: "week" },
    { at: "not a date", id: "bad" },
  ];

  it("puts the last seven days in This week, newest first", () => {
    expect(
      groupByTime(items, now, "newest").map((group) => [
        group.key,
        group.items.map((item) => item.id),
      ]),
    ).toEqual([
      ["week", ["recent", "week"]],
      ["older", ["bad", "old"]],
    ]);
  });

  it("puts Older first when oldest first, and drops empty groups", () => {
    expect(groupByTime(items, now, "oldest").map((group) => group.key)).toEqual(["older", "week"]);
    expect(groupByTime(items.slice(0, 1), now, "newest").map((group) => group.key)).toEqual([
      "week",
    ]);
  });
});

describe("mateActivity", () => {
  const threadId = "thread-mate" as ThreadId;
  const task = {
    id: "t1",
    title: "Fix the build",
    updatedAt: "2026-12-04T00:00:00.000Z",
  } as HubWorkItem;
  const delegation = (
    id: string,
    from: string,
    to: string,
    createdAt: string,
    settledAt: string | null = null,
  ) =>
    ({
      id,
      brief: `brief ${id}`,
      fromThreadId: from,
      toThreadId: to,
      createdAt,
      startedAt: null,
      settledAt,
    }) as unknown as MateDelegation;
  const watch = { id: "w1", name: "Nightly CI" } as unknown as AutomationDefinition;
  const run = (id: string, status: AutomationRun["status"], finishedAt: string | null) =>
    ({
      id,
      automationId: "w1",
      status,
      finishedAt,
      startedAt: null,
      scheduledFor: "2026-12-01T00:00:00.000Z",
    }) as unknown as AutomationRun;

  it("lists tasks, hand-offs both ways and watch runs, newest first", () => {
    const items = mateActivity({
      threadId,
      tasks: [task],
      delegations: [
        delegation(
          "d-out",
          "thread-mate",
          "thread-peer",
          "2026-12-02T00:00:00.000Z",
          "2026-12-05T00:00:00.000Z",
        ),
        delegation("d-in", "thread-peer", "thread-mate", "2026-12-03T00:00:00.000Z"),
        delegation("d-other", "thread-a", "thread-b", "2026-12-06T00:00:00.000Z"),
      ],
      watches: [watch],
      runs: [
        run("r1", "succeeded", "2026-12-01T06:00:00.000Z"),
        run("r2", "pending", null),
        {
          ...run("r3", "failed", "2026-12-06T00:00:00.000Z"),
          automationId: "other",
        } as AutomationRun,
      ],
    });
    expect(items.map((item) => [item.kind, item.title, item.at])).toEqual([
      ["handoff", "brief d-out", "2026-12-05T00:00:00.000Z"],
      ["task", "Fix the build", "2026-12-04T00:00:00.000Z"],
      ["handoff", "brief d-in", "2026-12-03T00:00:00.000Z"],
      ["run", "Nightly CI", "2026-12-01T06:00:00.000Z"],
    ]);
    const handoffs = items.flatMap((item) =>
      item.kind === "handoff" ? [[item.direction, item.peerThreadId]] : [],
    );
    expect(handoffs).toEqual([
      ["out", "thread-peer"],
      ["in", "thread-peer"],
    ]);
  });
});
