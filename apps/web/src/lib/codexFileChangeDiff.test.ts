import { describe, expect, it } from "vitest";

import { codexFileChangeDiff } from "./codexFileChangeDiff";
import { fileDiffStatsByPath } from "./diffTheme";

const stats = (changes: unknown) => [...fileDiffStatsByPath(codexFileChangeDiff(changes))];

describe("codexFileChangeDiff", () => {
  it("turns an added file's content into a patch", () => {
    const changes = [{ path: "/work/demo.txt", kind: { type: "add" }, diff: "alpha\nbeta\n" }];
    expect(codexFileChangeDiff(changes)).toBe(
      "--- /dev/null\n+++ /work/demo.txt\n@@ -0,0 +1,2 @@\n+alpha\n+beta",
    );
    expect(stats(changes)).toEqual([["/work/demo.txt", { additions: 2, deletions: 0 }]]);
  });

  it("turns a deleted file's content into a patch", () => {
    const changes = [{ path: "/work/old.txt", kind: { type: "delete" }, diff: "gone" }];
    expect(codexFileChangeDiff(changes)).toBe(
      "--- /work/old.txt\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-gone",
    );
    expect(stats(changes)).toEqual([["/work/old.txt", { additions: 0, deletions: 1 }]]);
  });

  it("puts file headers on an update's hunks, with the new path of a moved file", () => {
    const hunks = "@@ -1,2 +1,2 @@\n alpha\n-beta\n+gamma\n";
    expect(
      codexFileChangeDiff([
        { path: "/work/a.txt", kind: { type: "update", move_path: null }, diff: hunks },
        {
          path: "/work/b.txt",
          kind: { type: "update", move_path: "/work/c.txt" },
          diff: `${hunks}\n\nMoved to: /work/c.txt`,
        },
      ]),
    ).toBe(
      [
        "--- /work/a.txt\n+++ /work/a.txt\n@@ -1,2 +1,2 @@\n alpha\n-beta\n+gamma",
        "--- /work/b.txt\n+++ /work/c.txt\n@@ -1,2 +1,2 @@\n alpha\n-beta\n+gamma",
      ].join("\n"),
    );
  });

  it("leaves out what it cannot place, including the marker of a cut list", () => {
    expect(
      codexFileChangeDiff([
        { path: "/work/a.txt", kind: { __synaraTruncated: true }, diff: "alpha" },
        { path: "/work/b.txt", kind: { type: "add" }, diff: "" },
        { __synaraTruncated: true, omittedItems: 3 },
      ]),
    ).toBeUndefined();
    expect(codexFileChangeDiff(null)).toBeUndefined();
  });
});
