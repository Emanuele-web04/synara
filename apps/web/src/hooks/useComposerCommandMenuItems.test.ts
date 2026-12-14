import { ProjectId, ThreadId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { ComposerThreadMentionSource, Project } from "../types";
import {
  buildConversationMentionItems,
  buildMateMentionComposerItems,
  buildThreadMentionComposerItems,
  resolveThreadMentionForThreadId,
} from "./useComposerCommandMenuItems";

function project(id: string, kind: Project["kind"], name: string): Project {
  return {
    id,
    kind,
    name,
    remoteName: name,
    folderName: name,
    localName: null,
    cwd: `/workspace/${id}`,
    defaultModelSelection: null,
    expanded: true,
    scripts: [],
  } as unknown as Project;
}

function thread(input: {
  id: string;
  projectId: string;
  title: string;
  provider?: "codex" | "claudeAgent";
  updatedAt?: string;
  archivedAt?: string | null;
}): ComposerThreadMentionSource {
  return {
    id: input.id,
    projectId: input.projectId,
    title: input.title,
    provider: input.provider ?? "codex",
    createdAt: input.updatedAt ?? "2026-01-01T00:00:00.000Z",
    updatedAt: input.updatedAt,
    archivedAt: input.archivedAt ?? null,
    latestUserMessageAt: null,
  } as unknown as ComposerThreadMentionSource;
}

describe("buildThreadMentionComposerItems", () => {
  const projects = [
    project("project", "project", "Synara"),
    project("chats", "chat", "Home"),
    project("studio", "studio", "Studio workspace"),
  ];

  it("searches titles across project, chat, and group sections and excludes the current thread", () => {
    const items = buildThreadMentionComposerItems({
      projects,
      currentThreadId: "current",
      query: "release",
      threads: [
        thread({ id: "current", projectId: "project", title: "Release current" }),
        thread({ id: "project-thread", projectId: "project", title: "Release Synara" }),
        thread({ id: "chat-thread", projectId: "chats", title: "Release notes" }),
        thread({
          id: "studio-thread",
          projectId: "studio",
          title: "Release artwork",
          provider: "claudeAgent",
        }),
        thread({ id: "unrelated", projectId: "project", title: "Bug triage" }),
      ],
    });

    expect(items.map((item) => item.id).toSorted()).toEqual([
      "thread:chat-thread",
      "thread:project-thread",
      "thread:studio-thread",
    ]);
    expect(Object.fromEntries(items.map((item) => [item.id, item.description]))).toEqual({
      "thread:chat-thread": "Chats",
      "thread:project-thread": "Synara",
      "thread:studio-thread": "Studio workspace",
    });
    expect(items.find((item) => item.id === "thread:studio-thread")).toMatchObject({
      provider: "claudeAgent",
      mention: { name: "Release artwork", path: "thread://studio-thread" },
    });
  });

  it("caps the unfiltered list to the 20 most recent active threads", () => {
    const threads = Array.from({ length: 24 }, (_, index) =>
      thread({
        id: `thread-${index}`,
        projectId: "project",
        title: index === 23 ? "" : `Thread ${index}`,
        updatedAt: `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
        archivedAt: index === 22 ? "2026-02-01T00:00:00.000Z" : null,
      }),
    );
    const items = buildThreadMentionComposerItems({
      projects,
      currentThreadId: null,
      query: "",
      threads,
    });

    expect(items).toHaveLength(20);
    expect(items[0]).toMatchObject({ label: "Untitled thread", id: "thread:thread-23" });
    expect(items.some((item) => item.id === "thread:thread-22")).toBe(false);
    expect(items.at(-1)?.id).toBe("thread:thread-3");
  });

  it("caps query-filtered results to the suggestion limit", () => {
    const threads = Array.from({ length: 30 }, (_, index) =>
      thread({ id: `thread-${index}`, projectId: "project", title: `Release ${index}` }),
    );
    const items = buildThreadMentionComposerItems({
      projects,
      currentThreadId: null,
      query: "release",
      threads,
    });

    expect(items).toHaveLength(20);
  });

  it("keeps duplicate-title mention tokens stable with display text", () => {
    const items = buildThreadMentionComposerItems({
      projects,
      currentThreadId: null,
      query: "planning",
      threads: [
        thread({ id: "in-project", projectId: "project", title: "Planning" }),
        thread({ id: "in-chats", projectId: "chats", title: "Planning" }),
        thread({ id: "unique", projectId: "project", title: "Planning extras" }),
      ],
    });

    const mentionNamesById = Object.fromEntries(
      items.map((item) => [item.id, item.type === "thread" ? item.mention.name : null]),
    );
    expect(mentionNamesById["thread:in-project"]).toBe("Planning (Synara)");
    expect(mentionNamesById["thread:in-chats"]).toBe("Planning (Chats)");
    expect(mentionNamesById["thread:unique"]).toBe("Planning extras");
    expect(items.find((item) => item.id === "thread:in-chats")?.description).toBe("Chats");
    expect(items.every((item) => item.label.startsWith("Planning"))).toBe(true);
  });

  it("falls back to a thread-id suffix for duplicate titles inside the same project", () => {
    const items = buildThreadMentionComposerItems({
      projects,
      currentThreadId: null,
      query: "planning",
      threads: [
        thread({ id: "thread-aaa111", projectId: "project", title: "Planning" }),
        thread({ id: "thread-bbb222", projectId: "project", title: "Planning" }),
      ],
    });

    const names = items.map((item) => (item.type === "thread" ? item.mention.name : "")).toSorted();
    expect(names).toEqual(["Planning (Synara, aaa111)", "Planning (Synara, bbb222)"]);
  });

  it("keeps generated names unique when a qualified name matches another real title", () => {
    const items = buildThreadMentionComposerItems({
      projects,
      currentThreadId: null,
      query: "planning",
      threads: [
        thread({ id: "thread-111111", projectId: "project", title: "Planning" }),
        thread({ id: "thread-222222", projectId: "chats", title: "Planning" }),
        thread({
          id: "thread-333333",
          projectId: "project",
          title: "Planning (Synara)",
        }),
      ],
    });

    const names = items.map((item) => (item.type === "thread" ? item.mention.name : ""));
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(names.length);
    expect(names).toContain("Planning (Synara) (111111)");
    expect(names).toContain("Planning (Synara) (333333)");
  });

  it("treats casing-only title differences as the same mention token", () => {
    const items = buildThreadMentionComposerItems({
      projects,
      currentThreadId: null,
      query: "release",
      threads: [
        thread({ id: "thread-aaaaaa", projectId: "project", title: "Release" }),
        thread({ id: "thread-bbbbbb", projectId: "project", title: "release" }),
      ],
    });

    const names = items.map((item) => (item.type === "thread" ? item.mention.name : ""));
    expect(names).toEqual(["Release (aaaaaa)", "release (bbbbbb)"]);
  });
});

describe("resolveThreadMentionForThreadId", () => {
  const projects = [project("project", "project", "Synara"), project("other", "project", "Other")];
  const threads = [
    thread({ id: "current", projectId: "project", title: "Current" }),
    thread({ id: "dup-a", projectId: "project", title: "Release" }),
    thread({ id: "dup-b", projectId: "other", title: "Release" }),
    thread({ id: "archived", projectId: "project", title: "Old", archivedAt: "2026-01-02" }),
  ];

  it("resolves the same disambiguated mention the @ menu inserts", () => {
    const menuItem = buildThreadMentionComposerItems({
      projects,
      threads,
      currentThreadId: "current",
      query: "",
    }).find((item) => item.id === "thread:dup-b");

    expect(
      resolveThreadMentionForThreadId({
        projects,
        threads,
        currentThreadId: "current",
        threadId: "dup-b",
      }),
    ).toEqual({ name: "Release (Other)", path: "thread://dup-b" });
    expect(menuItem?.type === "thread" ? menuItem.mention.name : null).toBe("Release (Other)");
  });

  it("returns null for the current, archived, or unknown chat", () => {
    for (const threadId of ["current", "archived", "missing"]) {
      expect(
        resolveThreadMentionForThreadId({
          projects,
          threads,
          currentThreadId: "current",
          threadId,
        }),
      ).toBeNull();
    }
  });
});

describe("buildMateMentionComposerItems", () => {
  it("finds another Mate by name and disambiguates a chat sharing that name", () => {
    const currentThreadId = ThreadId.makeUnsafe("current");
    const items = buildMateMentionComposerItems({
      mates: [
        {
          id: ProjectId.makeUnsafe("exclude"),
          threadId: currentThreadId,
          name: "Design current",
          role: "Design",
        },
        {
          id: ProjectId.makeUnsafe("mate-design"),
          threadId: ThreadId.makeUnsafe("other"),
          name: "Design Engineer",
          role: "UI",
        },
      ],
      currentThreadId,
      query: "des",
      otherMentionNames: new Set(["design engineer"]),
    });
    expect(items).toMatchObject([
      {
        type: "mate",
        label: "Design Engineer",
        description: "UI",
        mention: { name: "Design Engineer (design)", path: "mate://mate-design" },
      },
    ]);
  });
});

describe("buildConversationMentionItems", () => {
  it.each(["Accessibility", ""])(
    "reserves chat aliases hidden by search or limit (%s)",
    (query) => {
      const threadSources = {
        projects: [project("p", "project", "Synara")],
        threads: [
          thread({ id: "design-chat", projectId: "p", title: "Design Engineer" }),
          ...Array.from({ length: 20 }, (_, i) =>
            thread({
              id: `recent-${i}`,
              projectId: "p",
              title: `Recent chat ${i}`,
              updatedAt: "2026-03-01T10:00:00.000Z",
            }),
          ),
        ],
        currentThreadId: "current",
      };
      const mates = [
        {
          id: ProjectId.makeUnsafe("mate-design"),
          threadId: ThreadId.makeUnsafe("mate-chat"),
          name: "Design Engineer",
          role: "Accessibility",
        },
      ];
      const input = {
        threadSources,
        mates,
        otherMentionNames: new Set<string>(),
      };
      const first = buildConversationMentionItems({ ...input, query });
      expect(first.some((item) => item.id === "thread:design-chat")).toBe(false);
      const fresh = buildConversationMentionItems({ ...input, query: "Design Engineer" });
      const mine = {
        type: "mate",
        mention: { name: "Design Engineer (design)", path: "mate://mate-design" },
      };
      expect(first.find((item) => item.type === "mate")).toMatchObject(mine);
      expect(fresh.find((item) => item.type === "mate")).toMatchObject(mine);
      expect(fresh.find((item) => item.id === "thread:design-chat")).toMatchObject({
        mention: { name: "Design Engineer", path: "thread://design-chat" },
      });
    },
  );
});
