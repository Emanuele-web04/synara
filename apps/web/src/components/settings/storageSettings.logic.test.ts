import {
  type ServerStorageWorktree,
  type ServerStorageWorktreeStatus,
  STORAGE_CLEANUP_MAX_WORKTREES,
} from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { SidebarThreadSummary } from "~/types";
import {
  linkedStorageThreads,
  liveStorageChats,
  sortStorageWorktrees,
  storageChatTitles,
  storageSegments,
  summarizeSafeWorktrees,
} from "./storageSettings.logic";

const worktree = (
  name: string,
  status: ServerStorageWorktreeStatus | null,
  bytes: number | null,
): ServerStorageWorktree => ({
  path: `/worktrees/${name}/app`,
  workspaceRoot: "/repos/app",
  project: "app",
  name,
  status,
  bytes,
});

describe("storage settings", () => {
  it("lists what can be deleted first, largest first", () => {
    const sorted = sortStorageWorktrees([
      worktree("unchecked", null, 900),
      worktree("in-use", "in-use", 800),
      worktree("small", "safe", 10),
      worktree("edited", "uncommitted-changes", 700),
      worktree("large", "safe", 500),
    ]);
    expect(sorted.map((entry) => entry.name)).toEqual([
      "large",
      "small",
      "edited",
      "in-use",
      "unchecked",
    ]);
  });

  it("counts only safe worktrees in the bulk delete", () => {
    expect(
      summarizeSafeWorktrees([
        worktree("a", "safe", 100),
        worktree("b", "safe", null),
        worktree("c", "recent", 100),
        worktree("d", null, 100),
      ]),
    ).toEqual({ paths: ["/worktrees/a/app", "/worktrees/b/app"], bytes: 100 });
  });

  it("offers the heaviest worktrees first when there are more than one cleanup accepts", () => {
    const crowd = Array.from({ length: STORAGE_CLEANUP_MAX_WORKTREES + 1 }, (_, index) =>
      worktree(`w${index}`, "safe", index + 1),
    );
    const { paths, bytes } = summarizeSafeWorktrees(crowd);
    expect(paths).toHaveLength(STORAGE_CLEANUP_MAX_WORKTREES);
    expect(paths).not.toContain("/worktrees/w0/app");
    expect(bytes).toBe(crowd.reduce((total, entry) => total + entry.bytes!, 0) - 1);
  });

  it("folds small categories into Other without losing bytes", () => {
    expect(
      storageSegments([
        { id: "worktrees", bytes: 100 },
        { id: "logs", bytes: 5 },
        { id: "attachments", bytes: 7 },
        { id: "database", bytes: 0 },
        { id: "other", bytes: 1 },
      ]),
    ).toEqual({
      totalBytes: 113,
      segments: [
        { id: "worktrees", bytes: 100 },
        { id: "other", bytes: 13 },
      ],
    });
  });

  it("links chats by direct or associated path, newest archived first", () => {
    const threads = [
      { title: "Direct", worktreePath: "/w/a" },
      { title: "Associated", associatedWorktreePath: "/w/a" },
      { title: "Older", worktreePath: "/w/a", archivedAt: "2026-01-01T00:00:00.000Z" },
      { title: "Newer", worktreePath: "/w/a", archivedAt: "2026-02-01T00:00:00.000Z" },
      { title: "Elsewhere", worktreePath: "/w/b" },
    ];
    const linked = linkedStorageThreads(threads, "/w/a");
    expect(linked.active.map((thread) => thread.title)).toEqual(["Direct", "Associated"]);
    expect(linked.archived.map((thread) => thread.title)).toEqual(["Newer", "Older"]);
  });

  it("names a worktree after its active chat, else its newest archived one", () => {
    const archived = (title: string, worktreePath: string, month: number) => ({
      title,
      worktreePath,
      archivedAt: `2026-0${month}-01T00:00:00.000Z`,
    });
    expect([
      ...storageChatTitles([
        archived("Older", "/w/archived", 1),
        archived("Newer", "/w/archived", 2),
        archived("Oldest", "/w/archived", 1),
        { title: "Active", associatedWorktreePath: "/w/active" },
        archived("Archived later", "/w/active", 3),
        { title: "No worktree" },
      ]),
    ]).toEqual([
      ["/w/archived", "Newer"],
      ["/w/active", "Active"],
    ]);
  });

  it("finds the chats that are live in a worktree, not idle or archived ones", () => {
    const chat = (title: string, change: Partial<SidebarThreadSummary>) =>
      ({
        title,
        session: null,
        latestTurn: null,
        interactionMode: "default",
        archivedAt: null,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        hasActionableProposedPlan: false,
        hasLiveTailWork: false,
        pendingBackgroundWorkCount: 0,
        ...change,
      }) as SidebarThreadSummary;
    const chats = liveStorageChats([
      chat("Idle", { worktreePath: "/w/idle" }),
      chat("Background", { worktreePath: "/w/a", pendingBackgroundWorkCount: 1 }),
      chat("Working", { associatedWorktreePath: "/w/a", hasLiveTailWork: true }),
      chat("Archived", {
        worktreePath: "/w/old",
        hasLiveTailWork: true,
        archivedAt: "2026-01-01T00:00:00.000Z",
      }),
      chat("No worktree", { hasLiveTailWork: true }),
    ]);
    expect([...chats]).toEqual([
      ["/w/a", { title: "Working", status: "Working", startedAt: null }],
    ]);
  });
});
