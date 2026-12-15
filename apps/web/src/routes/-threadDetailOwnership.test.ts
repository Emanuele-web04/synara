import { describe, expect, it } from "vitest";
import { ThreadId } from "@synara/contracts";
import { canApplyThreadSnapshot, selectOrphanedThreadDetailIds } from "./-threadDetailOwnership";

const threadId = (value: string) => ThreadId.makeUnsafe(value);

describe("canApplyThreadSnapshot", () => {
  it("applies a snapshot for a leased thread", () => {
    const leased = threadId("leased");
    expect(canApplyThreadSnapshot({ threadId: leased, leasedThreadIds: new Set([leased]) })).toBe(
      true,
    );
  });

  it("drops a snapshot whose lease was released while it was in flight", () => {
    // Applying a snapshot whose lease was released would restore detail that nothing owns and nothing could free.
    expect(
      canApplyThreadSnapshot({ threadId: threadId("released"), leasedThreadIds: new Set() }),
    ).toBe(false);
  });
});

describe("selectOrphanedThreadDetailIds", () => {
  it("frees released threads that retention does not own", () => {
    expect(
      selectOrphanedThreadDetailIds({
        releasedThreadIds: [threadId("a"), threadId("b")],
        isRetained: (candidate) => candidate === threadId("a"),
      }),
    ).toEqual([threadId("b")]);
  });

  it("keeps threads the caller is about to re-lease", () => {
    expect(
      selectOrphanedThreadDetailIds({
        releasedThreadIds: [threadId("visible"), threadId("background")],
        isRetained: () => false,
        keptThreadIds: new Set([threadId("visible")]),
      }),
    ).toEqual([threadId("background")]);
  });

  it("reports each thread once so a batched eviction cannot double-write", () => {
    expect(
      selectOrphanedThreadDetailIds({
        releasedThreadIds: [threadId("dupe"), threadId("dupe")],
        isRetained: () => false,
      }),
    ).toEqual([threadId("dupe")]);
  });
});
