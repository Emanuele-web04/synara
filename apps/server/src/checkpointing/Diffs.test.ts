import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { parseCheckpointFilesFromUnifiedDiff } from "./Diffs.ts";

describe("parseCheckpointFilesFromUnifiedDiff", () => {
  it("returns empty list for empty diff", async () => {
    expect(await Effect.runPromise(parseCheckpointFilesFromUnifiedDiff(""))).toEqual([]);
  });

  it.each(["c/w", "i/w", "c/i", "w/i"])("summarizes Git mnemonic prefixes %s", async (prefixes) => {
    const [from, to] = prefixes.split("/");
    const diff = [
      `diff --git ${from}/src/file name.txt ${to}/src/file name.txt`,
      `--- ${from}/src/file name.txt`,
      `+++ ${to}/src/file name.txt`,
      "@@ -1 +1 @@",
      "-old",
      "+new",
    ].join("\n");
    expect(await Effect.runPromise(parseCheckpointFilesFromUnifiedDiff(diff))).toEqual([
      { path: "src/file name.txt", kind: "modified", additions: 1, deletions: 1 },
    ]);
  });

  it("does not pass a blank path from a malformed file to the checkpoint command", async () => {
    const diff = ["diff --git a/  b/ ", "@@ -1 +1 @@", "-old", "+new"].join("\n");
    expect(await Effect.runPromise(parseCheckpointFilesFromUnifiedDiff(diff))).toEqual([]);
  });

  it("parses per-file additions and deletions", async () => {
    const diff = [
      "diff --git a/a.txt b/a.txt",
      "index 1111111..2222222 100644",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1,2 +1,3 @@",
      " one",
      "-two",
      "+two updated",
      "+three",
      "diff --git a/src/b.ts b/src/b.ts",
      "index 3333333..4444444 100644",
      "--- a/src/b.ts",
      "+++ b/src/b.ts",
      "@@ -3,2 +3,0 @@",
      "-old",
      "-stale",
      "",
    ].join("\n");

    expect(await Effect.runPromise(parseCheckpointFilesFromUnifiedDiff(diff))).toEqual([
      { path: "a.txt", kind: "modified", additions: 2, deletions: 1 },
      { path: "src/b.ts", kind: "modified", additions: 0, deletions: 2 },
    ]);
  });

  it("parses rename-only diffs with zero line changes", async () => {
    const diff = [
      "diff --git a/src/old.ts b/src/new.ts",
      "similarity index 100%",
      "rename from src/old.ts",
      "rename to src/new.ts",
      "",
    ].join("\n");

    expect(await Effect.runPromise(parseCheckpointFilesFromUnifiedDiff(diff))).toEqual([
      { path: "src/new.ts", kind: "renamed", additions: 0, deletions: 0 },
    ]);
  });

  it("summarizes each file in a provider patch without Git headers", async () => {
    const diff = [
      "--- a/file.txt",
      "+++ a/file.txt",
      "@@ -1 +1 @@",
      "-old",
      "+new",
      "--- previous.txt",
      "+++ renamed.txt",
      "@@ -1 +1,2 @@",
      " retained",
      "+added",
      "",
    ].join("\n");

    expect(await Effect.runPromise(parseCheckpointFilesFromUnifiedDiff(diff))).toEqual([
      { path: "a/file.txt", kind: "modified", additions: 1, deletions: 1 },
      { path: "renamed.txt", kind: "renamed", additions: 1, deletions: 0 },
    ]);
  });

  it("normalizes CRLF input before parsing", async () => {
    const diff = [
      "diff --git a/a.txt b/a.txt",
      "index 1111111..2222222 100644",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1 +1,2 @@",
      "-one",
      "+one updated",
      "+two",
      "",
    ].join("\r\n");

    expect(await Effect.runPromise(parseCheckpointFilesFromUnifiedDiff(diff))).toEqual([
      { path: "a.txt", kind: "modified", additions: 2, deletions: 1 },
    ]);
  });

  it("merges duplicate entries for the same file path", async () => {
    const diff = [
      "diff --git a/CLAUDE.md b/CLAUDE.md",
      "index 1111111..2222222 100644",
      "--- a/CLAUDE.md",
      "+++ b/CLAUDE.md",
      "@@ -1 +1,2 @@",
      "-one",
      "+one updated",
      "+two",
      "diff --git a/CLAUDE.md b/CLAUDE.md",
      "index 2222222..3333333 100644",
      "--- a/CLAUDE.md",
      "+++ b/CLAUDE.md",
      "@@ -4,2 +5,0 @@",
      "-three",
      "-four",
      "",
    ].join("\n");

    expect(await Effect.runPromise(parseCheckpointFilesFromUnifiedDiff(diff))).toEqual([
      { path: "CLAUDE.md", kind: "modified", additions: 2, deletions: 3 },
    ]);
  });

  it("preserves deleted-file status in checkpoint summaries", async () => {
    const diff = [
      "diff --git a/src/removed.ts b/src/removed.ts",
      "deleted file mode 100644",
      "index 1111111..0000000",
      "--- a/src/removed.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-removed",
      "",
    ].join("\n");

    expect(await Effect.runPromise(parseCheckpointFilesFromUnifiedDiff(diff))).toEqual([
      { path: "src/removed.ts", kind: "deleted", additions: 0, deletions: 1 },
    ]);
  });
});
