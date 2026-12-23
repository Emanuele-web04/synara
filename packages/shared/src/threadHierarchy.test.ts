import { describe, expect, it } from "vitest";

import {
  canArchiveWithCreator,
  createThreadFamilyCollector,
  collectArchivedWithThread,
  collectRestoredWithThread,
  collectSubagentDescendants,
  collectThreadFamilyDescendants,
  isAgentCreatedChildThread,
  wasArchivedWithCreator,
  type ArchiveCascadeThread,
} from "./threadHierarchy";

function thread(id: string, parentThreadId?: string | null) {
  return { id, parentThreadId: parentThreadId ?? null };
}

function created(id: string, sourceThreadId: string, project = "p1") {
  return { id, parentThreadId: null, creationSource: "synara_mcp", sourceThreadId, project };
}

describe("collectSubagentDescendants", () => {
  it("collects nested descendants breadth-first and excludes the root", () => {
    const threads = [
      thread("root"),
      thread("child-a", "root"),
      thread("grandchild", "child-a"),
      thread("child-b", "root"),
      thread("unrelated"),
      thread("unrelated-child", "unrelated"),
    ];

    expect(collectSubagentDescendants(threads, "root").map((entry) => entry.id)).toEqual([
      "child-a",
      "child-b",
      "grandchild",
    ]);
  });

  it("survives cyclic and self-referential linkage", () => {
    const threads = [
      thread("root"),
      thread("child", "root"),
      { id: "root", parentThreadId: "child" },
      thread("self", "self"),
    ];

    expect(collectSubagentDescendants(threads, "root").map((entry) => entry.id)).toEqual(["child"]);
  });
});

describe("isAgentCreatedChildThread", () => {
  it("matches threads created through Synara tools from another thread", () => {
    expect(isAgentCreatedChildThread(created("child", "root"))).toBe(true);
    expect(isAgentCreatedChildThread(created("self", "self"))).toBe(false);
    expect(
      isAgentCreatedChildThread({ id: "fork", creationSource: null, sourceThreadId: "root" }),
    ).toBe(false);
  });
});

describe("collectThreadFamilyDescendants", () => {
  const threads = [
    { ...thread("root"), project: "p1" },
    created("created-a", "root"),
    created("created-elsewhere", "root", "p2"),
    created("created-under-elsewhere", "created-elsewhere"),
    { ...thread("subagent", "created-a"), project: "p1" },
    created("created-nested", "created-a"),
  ];

  it("reuses the index with independent visits for nested roots, cycles and missing parents", () => {
    const collect = createThreadFamilyCollector(
      [thread("a", "b"), thread("b", "a"), created("c", "b"), thread("d", "missing")],
      () => true,
    );
    expect(collect("a").map((t) => t.id)).toEqual(["b", "c"]);
    expect(collect("b").map((t) => t.id)).toEqual(["a", "c"]);
    expect(collect("missing").map((t) => t.id)).toEqual(["d"]);
    expect(collect("a").map((t) => t.id)).toEqual(["b", "c"]);
  });

  it("follows subagent links always and agent-created links the predicate accepts", () => {
    expect(
      collectThreadFamilyDescendants(
        threads,
        "root",
        (child, creator) => child.project === creator.project,
      ).map((entry) => entry.id),
    ).toEqual(["created-a", "subagent", "created-nested"]);
  });

  it("matches collectSubagentDescendants when it accepts no agent-created child", () => {
    expect(collectThreadFamilyDescendants(threads, "root", () => false)).toEqual([]);
    expect(collectSubagentDescendants(threads, "created-a").map((entry) => entry.id)).toEqual([
      "subagent",
    ]);
  });

  it("survives cyclic agent-created linkage", () => {
    const cyclic = [created("a", "b"), created("b", "a")];
    expect(
      collectThreadFamilyDescendants(cyclic, "a", () => true).map((entry) => entry.id),
    ).toEqual(["b"]);
  });
});

describe("archive cascade", () => {
  const T0 = "2026-07-25T17:00:00.000Z";
  const T1 = "2026-07-25T18:00:00.000Z";

  function family(id: string, overrides: Partial<ArchiveCascadeThread> = {}) {
    return {
      id,
      projectId: "p1",
      parentThreadId: null,
      creationSource: "synara_mcp",
      sourceThreadId: "root",
      archivedAt: null,
      session: { status: "ready" },
      latestTurn: { state: "completed" },
      ...overrides,
    } satisfies ArchiveCascadeThread;
  }
  const root = family("root", { creationSource: null, sourceThreadId: null });

  it("keeps Kanban drafts and working children with the board instead of the archive", () => {
    expect(canArchiveWithCreator(family("idle"), root)).toBe(true);
    expect(canArchiveWithCreator(family("draft", { latestTurn: null }), root)).toBe(false);
    expect(
      canArchiveWithCreator(
        family("working", { session: { status: "ready", orchestrationStatus: "running" } }),
        root,
      ),
    ).toBe(false);
    expect(
      canArchiveWithCreator(family("waiting", { usageLimitRecovery: { resetAt: T1 } }), root),
    ).toBe(false);
  });

  it("takes agent-created children only when the archive asks for them", () => {
    const threads = [root, family("child"), family("subagent", { parentThreadId: "root" })];
    expect(collectArchivedWithThread(threads, "root", false).map((entry) => entry.id)).toEqual([
      "subagent",
    ]);
    expect(collectArchivedWithThread(threads, "root", true).map((entry) => entry.id)).toEqual([
      "subagent",
      "child",
    ]);
  });

  it("restores the children archived with their creator, not those archived alone", () => {
    const archivedRoot = { ...root, archivedAt: T1 };
    const threads = [
      archivedRoot,
      family("with-root", { archivedAt: T1 }),
      family("nested", { archivedAt: T1, sourceThreadId: "with-root" }),
      family("alone", { archivedAt: T0 }),
      family("under-alone", { archivedAt: T1, sourceThreadId: "alone" }),
    ];
    expect(wasArchivedWithCreator(threads[1]!, archivedRoot)).toBe(true);
    expect(wasArchivedWithCreator(threads[3]!, archivedRoot)).toBe(false);
    expect(collectRestoredWithThread(threads, "root").map((entry) => entry.id)).toEqual([
      "with-root",
      "nested",
    ]);
  });
});
