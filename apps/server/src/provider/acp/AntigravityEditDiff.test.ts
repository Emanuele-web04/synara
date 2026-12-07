import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { AcpToolCallState } from "./AcpRuntimeModel";
import {
  type ReadAntigravityEditedFile,
  readAntigravityEditedFile,
  withAntigravityEditDiff,
} from "./AntigravityEditDiff";

const PATH = "/work/app/bench.ts";

const lines = (count: number, label = "line") =>
  Array.from({ length: count }, (_, index) => `${label} ${index + 1}\n`).join("");

const editCall = (input: {
  readonly status: NonNullable<AcpToolCallState["status"]>;
  readonly rawInput: Record<string, unknown>;
  readonly content?: unknown;
}): AcpToolCallState => ({
  toolCallId: "call-edit",
  kind: "edit",
  title: "Edited",
  status: input.status,
  detail: PATH,
  data: {
    toolCallId: "call-edit",
    kind: "edit",
    rawInput: input.rawInput,
    rawOutput: {},
    ...(input.content !== undefined ? { content: input.content } : {}),
    locations: [{ path: PATH }],
  },
});

const diffContent = (oldText: string | undefined, newText: string, path = PATH) => [
  { type: "diff", path, ...(oldText !== undefined ? { oldText } : {}), newText },
];

const diskWith = (text: string | undefined) => vi.fn((_path: string) => Effect.succeed(text));

const editDiff = (call: AcpToolCallState, readFile: ReadAntigravityEditedFile) =>
  Effect.runSync(withAntigravityEditDiff(call, readFile));

describe("withAntigravityEditDiff", () => {
  it("diffs a whole-file edit_file against the disk and drops the whole-file texts", () => {
    const before = lines(60);
    const after = before.replace("line 30\n", "line 30 changed\n");
    const readFile = diskWith(after);
    const result = editDiff(
      editCall({
        status: "completed",
        rawInput: {
          _toolName: "edit_file",
          Path: PATH,
          Target: "line 30\n",
          Replacement: "line 30 changed\n",
        },
        content: diffContent(before, after),
      }),
      readFile,
    );
    expect(readFile).toHaveBeenCalledWith(PATH);
    expect(result.data.unifiedDiff).toBe(
      [
        `--- ${PATH}`,
        `+++ ${PATH}`,
        "@@ -27,7 +27,7 @@",
        " line 27",
        " line 28",
        " line 29",
        "-line 30",
        "+line 30 changed",
        " line 31",
        " line 32",
        " line 33",
        "",
      ].join("\n"),
    );
    expect(result.data.diffUnavailable).toBeUndefined();
    expect(result.data.content).toEqual([{ type: "diff", path: PATH }]);
    expect(result.detail).toBe(PATH);
  });

  it("numbers every hunk of a multi-edit call", () => {
    const before = lines(80);
    const after = before
      .replace("line 10\n", "line 10 a\nline 10 b\n")
      .replace("line 70\n", "line 70 changed\n");
    const result = editDiff(
      editCall({
        status: "completed",
        rawInput: {
          _toolName: "edit_file",
          Path: PATH,
          Edits: [
            { Target: "line 10\n", Replacement: "line 10 a\nline 10 b\n" },
            { Target: "line 70\n", Replacement: "line 70 changed\n" },
          ],
        },
        content: diffContent(before, after),
      }),
      diskWith(after),
    );
    const headers = String(result.data.unifiedDiff).match(/^@@ .* @@$/gmu);
    expect(headers).toEqual(["@@ -7,7 +7,8 @@", "@@ -67,7 +68,7 @@"]);
  });

  it("locates snippet edits on disk when the diff texts are not the whole file", () => {
    const before = lines(80);
    const after = before
      .replace("line 10\n", "line 10 a\nline 10 b\n")
      .replace("line 70\n", "line 70 changed\n");
    const result = editDiff(
      editCall({
        status: "completed",
        rawInput: {
          _toolName: "edit_file",
          Path: PATH,
          // Listed out of file order on purpose.
          Edits: [
            { Target: "70\n", Replacement: "70 changed\n" },
            { Target: "line 10\n", Replacement: "line 10 a\nline 10 b\n" },
          ],
        },
        content: diffContent("line 10\n", "line 10 a\nline 10 b\n"),
      }),
      diskWith(after),
    );
    const patch = String(result.data.unifiedDiff);
    expect(patch.match(/^@@ .* @@$/gmu)).toEqual(["@@ -7,7 +7,8 @@", "@@ -67,7 +68,7 @@"]);
    // A mid-line target still renders the whole line on both sides.
    expect(patch).toContain("-line 70\n+line 70 changed\n");
  });

  it("places an edit of repeated target text at the occurrence that changed", () => {
    const before = "start\nfoo();\nmiddle\nfoo();\nend\n";
    const after = "start\nfoo();\nmiddle\nbar();\nend\n";
    const rawInput = {
      _toolName: "edit_file",
      Path: PATH,
      Target: "foo();",
      Replacement: "bar();",
    };
    const whole = editDiff(
      editCall({ status: "completed", rawInput, content: diffContent(before, after) }),
      diskWith(after),
    );
    expect(whole.data.unifiedDiff).toContain("-foo();\n+bar();\n");
    expect(String(whole.data.unifiedDiff)).toMatch(/^@@ -1,5 \+1,5 @@$/mu);
    expect(String(whole.data.unifiedDiff).split("\n").slice(3, 8)).toEqual([
      " start",
      " foo();",
      " middle",
      "-foo();",
      "+bar();",
    ]);

    // Snippet-only: the replacement is found once, so the hunk lands on line 4.
    const snippet = editDiff(editCall({ status: "completed", rawInput }), diskWith(after));
    expect(snippet.data.unifiedDiff).toBe(whole.data.unifiedDiff);
  });

  it("marks the diff unavailable when the replacement occurs more than once", () => {
    const after = "bar();\nmiddle\nbar();\n";
    const result = editDiff(
      editCall({
        status: "completed",
        rawInput: { _toolName: "edit_file", Path: PATH, Target: "foo();", Replacement: "bar();" },
        content: diffContent("foo();", "bar();"),
      }),
      diskWith(after),
    );
    expect(result.data.unifiedDiff).toBeUndefined();
    expect(result.data.diffUnavailable).toBe(true);
  });

  it("matches CRLF files and numbers lines the same way", () => {
    const before = lines(12).replaceAll("\n", "\r\n");
    const after = before.replace("line 6\r\n", "line 6 changed\r\n");
    const result = editDiff(
      editCall({
        status: "completed",
        rawInput: {
          _toolName: "edit_file",
          Path: PATH,
          Target: "line 6\r\n",
          Replacement: "line 6 changed\r\n",
        },
        content: diffContent(before, after),
      }),
      diskWith(after),
    );
    expect(String(result.data.unifiedDiff)).toContain(
      "@@ -3,7 +3,7 @@\n line 3\n line 4\n line 5\n-line 6\n+line 6 changed\n",
    );
    expect(String(result.data.unifiedDiff)).not.toContain("\r");
  });

  it("shows a new write_file as additions from line 1 without reading the disk", () => {
    const readFile = diskWith(undefined);
    const content = "#!/usr/bin/env bun\nconsole.log(1);\n";
    const result = editDiff(
      editCall({
        status: "completed",
        rawInput: { _toolName: "write_file", Path: PATH, Content: content },
        content: diffContent(undefined, content),
      }),
      readFile,
    );
    expect(readFile).not.toHaveBeenCalled();
    expect(result.data.unifiedDiff).toBe(
      [
        "--- /dev/null",
        `+++ ${PATH}`,
        "@@ -0,0 +1,2 @@",
        "+#!/usr/bin/env bun",
        "+console.log(1);",
        "",
      ].join("\n"),
    );
  });

  it("diffs an overwriting write_file only when the disk confirms the whole file", () => {
    const before = lines(20);
    const after = before.replace("line 15\n", "line 15 changed\n");
    const call = editCall({
      status: "completed",
      rawInput: { _toolName: "write_file", Path: PATH, Content: after, Overwrite: true },
      content: diffContent(before, after),
    });
    expect(editDiff(call, diskWith(after)).data.unifiedDiff).toMatch(/^@@ -12,7 \+12,7 @@$/mu);
    const changedSince = editDiff(call, diskWith(`${after}more\n`));
    expect(changedSince.data.unifiedDiff).toBeUndefined();
    expect(changedSince.data.diffUnavailable).toBe(true);
  });

  it("marks a truncated or unreadable edit unavailable instead of drawing it at line 1", () => {
    const after = lines(400).replace("line 300\n", "line 300 changed\n");
    const rawInput = {
      _toolName: "edit_file",
      Path: PATH,
      Target: "line 300\n",
      Replacement: "line 300 changed\n",
    };
    // The texts arrived cut to a prefix, and the snippet is not on disk any more.
    const truncated = editDiff(
      editCall({
        status: "completed",
        rawInput,
        content: diffContent(lines(400).slice(0, 2_000), after.slice(0, 2_000)),
      }),
      diskWith(lines(400)),
    );
    expect(truncated.data.unifiedDiff).toBeUndefined();
    expect(truncated.data.diffUnavailable).toBe(true);

    const unreadable = editDiff(
      editCall({ status: "completed", rawInput, content: diffContent(lines(400), after) }),
      diskWith(undefined),
    );
    expect(unreadable.data.diffUnavailable).toBe(true);

    const relativeRead = diskWith(after);
    const relative = editDiff(
      editCall({
        status: "completed",
        rawInput: { ...rawInput, Path: "bench.ts" },
        content: diffContent(lines(400), after, "bench.ts"),
      }),
      relativeRead,
    );
    expect(relativeRead).not.toHaveBeenCalled();
    expect(relative.data.diffUnavailable).toBe(true);
  });

  it("marks a patch too large for the activity budget unavailable", () => {
    const before = lines(600);
    const after = lines(600, "rewritten");
    const result = editDiff(
      editCall({
        status: "completed",
        rawInput: { _toolName: "write_file", Path: PATH, Content: after },
        content: diffContent(before, after),
      }),
      diskWith(after),
    );
    expect(result.data.unifiedDiff).toBeUndefined();
    expect(result.data.diffUnavailable).toBe(true);
    expect(JSON.stringify(result.data).length).toBeLessThan(2_000);
  });

  it("never attaches a diff to a failed or still pending edit, but still bounds its texts", () => {
    const before = lines(500);
    const after = before.replace("line 250\n", "line 250 changed\n");
    for (const status of ["failed", "pending", "inProgress"] as const) {
      const readFile = diskWith(after);
      const result = editDiff(
        editCall({
          status,
          rawInput: {
            _toolName: "edit_file",
            Path: PATH,
            Target: before,
            Replacement: after,
          },
          content: diffContent(before, after),
        }),
        readFile,
      );
      expect(readFile).not.toHaveBeenCalled();
      expect(result.data.unifiedDiff).toBeUndefined();
      expect(result.data.diffUnavailable).toBeUndefined();
      expect(result.data.content).toEqual([{ type: "diff", path: PATH }]);
      expect(result.data.rawInput).toMatchObject({ _toolName: "edit_file", Path: PATH });
      expect(JSON.stringify(result.data).length).toBeLessThan(1_000);
    }
  });

  it("bounds long Edits lists to a few previews", () => {
    const result = editDiff(
      editCall({
        status: "pending",
        rawInput: {
          _toolName: "edit_file",
          Path: PATH,
          Edits: Array.from({ length: 10 }, (_, index) => ({
            Target: `${"t".repeat(500)}${index}`,
            Replacement: `${"r".repeat(500)}${index}`,
          })),
        },
      }),
      diskWith(undefined),
    );
    const rawInput = result.data.rawInput as { Edits: unknown[]; omittedEdits: number };
    expect(rawInput.Edits).toHaveLength(4);
    expect(rawInput.omittedEdits).toBe(6);
    expect(JSON.stringify(rawInput).length).toBeLessThan(2_500);
  });

  it("leaves other Antigravity tools untouched", () => {
    const call: AcpToolCallState = {
      toolCallId: "call-run",
      kind: "execute",
      status: "completed",
      data: { toolCallId: "call-run", rawInput: { _toolName: "run_command", CommandLine: "ls" } },
    };
    expect(editDiff(call, diskWith("x"))).toBe(call);
  });
});

describe("readAntigravityEditedFile", () => {
  const prefix = join(tmpdir(), "synara-agy-edit-diff-");
  let dir: string | undefined;
  let outside: string | undefined;

  beforeAll(() => {
    dir = mkdtempSync(prefix);
    outside = mkdtempSync(prefix);
  });

  afterAll(() => {
    // Only the directories mkdtemp created above, never a fallback path.
    for (const created of [dir, outside]) {
      if (created?.startsWith(prefix)) rmSync(created, { recursive: true, force: true });
    }
  });

  const read = (target: string, roots: ReadonlyArray<string>) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        return yield* readAntigravityEditedFile(fileSystem, target, roots);
      }).pipe(Effect.provide(NodeServices.layer)),
    );

  it("reads regular files and refuses directories and missing paths", async () => {
    const path = join(dir!, "file.ts");
    writeFileSync(path, "hello\n");
    expect(await read(path, [dir!])).toBe("hello\n");
    expect(await read(dir!, [dir!])).toBeUndefined();
    expect(await read(join(dir!, "missing.ts"), [dir!])).toBeUndefined();
  });

  it("preserves empty files and refuses text larger than one MiB", async () => {
    const empty = join(dir!, "empty.txt");
    writeFileSync(empty, "");
    expect(await read(empty, [dir!])).toBe("");

    const overLimit = join(dir!, "oversize.txt");
    writeFileSync(overLimit, Buffer.alloc(1024 * 1024 + 1));
    expect(await read(overLimit, [dir!])).toBeUndefined();
  });

  it("reads only inside the session's folders, after resolving symlinks", async () => {
    const secret = join(outside!, "secret.txt");
    writeFileSync(secret, "not for the transcript\n");
    expect(await read(secret, [dir!])).toBeUndefined();
    expect(await read(secret, [dir!, outside!])).toBe("not for the transcript\n");
    const link = join(dir!, "link.txt");
    symlinkSync(secret, link);
    expect(await read(link, [dir!])).toBeUndefined();
  });
});
