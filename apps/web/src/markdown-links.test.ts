import { describe, expect, it } from "vitest";

import {
  extractAbsoluteFilesystemPaths,
  markdownFilePathHref,
  resolveChatFileChipTarget,
  resolveMarkdownFileLinkTarget,
  resolveUniqueAbsoluteSuffixTarget,
  rewriteMarkdownFileUriHref,
} from "./markdown-links";

describe("resolveMarkdownFileLinkTarget", () => {
  it("resolves relative file paths against cwd", () => {
    expect(resolveMarkdownFileLinkTarget("src/processRunner.ts:71", "/Users/julius/project")).toBe(
      "/Users/julius/project/src/processRunner.ts:71",
    );
  });

  it("does not treat filename line references as external schemes", () => {
    expect(resolveMarkdownFileLinkTarget("script.ts:10", "/Users/julius/project")).toBe(
      "/Users/julius/project/script.ts:10",
    );
  });

  it("maps #L line anchors to editor line suffixes", () => {
    expect(resolveMarkdownFileLinkTarget("/Users/julius/project/src/main.ts#L42C7")).toBe(
      "/Users/julius/project/src/main.ts:42:7",
    );
  });

  it("ignores external urls", () => {
    expect(resolveMarkdownFileLinkTarget("https://example.com/docs")).toBeNull();
  });

  it("does not treat app routes as file links", () => {
    expect(resolveMarkdownFileLinkTarget("/chat/settings")).toBeNull();
  });

  it.each([
    ["file:///a/b.ts,file:///a/c.ts", "/a/b.ts"],
    ["file:///a/b.ts file:///a/c.ts", "/a/b.ts"],
    ["file:///a/b.ts%20file:///a/c.ts", "/a/b.ts"],
    ["file:///a/b.ts, file:///a/c.ts", "/a/b.ts"],
    ["file:///a/b.ts,file:///a/c.ts,file:///a/d.ts", "/a/b.ts"],
    ["file:///C:/work/a.ts,file:///C:/work/b.ts", "C:/work/a.ts"],
  ])("resolves the first file URI packed into %s", (href, expected) => {
    expect(resolveMarkdownFileLinkTarget(href, "/Users/x")).toBe(expected);
  });

  it("keeps the line anchor of the first packed file URI", () => {
    expect(resolveMarkdownFileLinkTarget("file:///a/b.ts,file:///a/c.ts#L10", "/Users/x")).toBe(
      "/a/b.ts:10",
    );
  });

  it("does not truncate a path that contains a file: directory", () => {
    expect(resolveMarkdownFileLinkTarget("file:///a/file:1/b.ts", "/Users/x")).toBe(
      "/a/file:1/b.ts",
    );
  });
});

describe("resolveUniqueAbsoluteSuffixTarget", () => {
  const skillFile = "/Users/tester/.agents/skills/annotate-pr/references/uploadthing.md";
  const tempFile = "/tmp/synara-codex-workspaces/thread-1/notes.md";

  it("keeps line suffixes on the known absolute path", () => {
    expect(resolveUniqueAbsoluteSuffixTarget("notes.md:12", [tempFile])).toBe(`${tempFile}:12`);
  });

  it("returns null when no known path matches", () => {
    expect(resolveUniqueAbsoluteSuffixTarget("references/uploadthing.md", [tempFile])).toBeNull();
  });

  it("returns null when two known paths share the same suffix", () => {
    expect(
      resolveUniqueAbsoluteSuffixTarget("references/uploadthing.md", [
        skillFile,
        "/Users/tester/.codex/skills/other/references/uploadthing.md",
      ]),
    ).toBeNull();
  });

  it("does not treat workspace-relative tool paths as known destinations", () => {
    expect(resolveUniqueAbsoluteSuffixTarget("src/index.ts", ["apps/web/src/index.ts"])).toBeNull();
  });

  it("strips a collapsed .../ prefix before matching the real tool path", () => {
    expect(
      resolveUniqueAbsoluteSuffixTarget(".../scripts/delete_uploadthing.py", [
        "/Users/tester/.agents/skills/annotate-pr/scripts/delete_uploadthing.py",
      ]),
    ).toBe("/Users/tester/.agents/skills/annotate-pr/scripts/delete_uploadthing.py");
  });

  it("uses a unique basename when the relative path is truncated", () => {
    expect(
      resolveUniqueAbsoluteSuffixTarget("delete_uploadthing.py", [
        "/Users/tester/.agents/skills/annotate-pr/scripts/delete_uploadthing.py",
      ]),
    ).toBe("/Users/tester/.agents/skills/annotate-pr/scripts/delete_uploadthing.py");
  });

  it("does not treat a unique known file's parent as a join directory", () => {
    expect(
      resolveUniqueAbsoluteSuffixTarget("scripts/upsert_pr_proof.py", [
        "/Users/tester/.agents/skills/annotate-pr/SKILL.md",
      ]),
    ).toBeNull();
  });

  it("returns null when two declared directories would join to different files", () => {
    expect(
      resolveUniqueAbsoluteSuffixTarget("scripts/delete_uploadthing.py", [
        "/Users/tester/.agents/skills/annotate-pr",
        "/Users/tester/.config/opencode/skills/annotate-pr",
      ]),
    ).toBeNull();
  });

  it("ignores captured tool output that merely ends with the file path", () => {
    expect(
      resolveUniqueAbsoluteSuffixTarget("notes.md", [
        "// a comment line\nconst x = 1;\n/tmp/synara-codex-workspaces/thread-1/notes.md",
      ]),
    ).toBeNull();
  });
});

describe("resolveChatFileChipTarget", () => {
  it("falls back to the cwd join when the only known path is multi-line tool output", () => {
    expect(
      resolveChatFileChipTarget("ChatPaneKeepAlive.browser.tsx", "/Users/r/proj", [
        "// render because it closes over the message's mention references).\nconst X = [remarkGfm];\n/Users/r/src/components/chat/ChatPaneKeepAlive.browser.tsx",
      ]),
    ).toBe("/Users/r/proj/ChatPaneKeepAlive.browser.tsx");
  });

  it("resolves a bare name against the real path collected from tool output", () => {
    expect(
      resolveChatFileChipTarget("ChatPaneKeepAlive.browser.tsx", "/Users/r/proj", [
        "/Users/r/src/components/chat/ChatPaneKeepAlive.browser.tsx",
      ]),
    ).toBe("/Users/r/src/components/chat/ChatPaneKeepAlive.browser.tsx");
  });
});

describe("extractAbsoluteFilesystemPaths", () => {
  it("collects a bare POSIX home path in prose", () => {
    expect(
      extractAbsoluteFilesystemPaths(
        "Created global copy at /Users/tester/.agents/skills/annotate-pr for every project.",
      ),
    ).toEqual(["/Users/tester/.agents/skills/annotate-pr"]);
  });
});

describe("markdownFilePathHref", () => {
  it.each([
    "/vault/space %20 #hash?.md",
    "C:/Users/me/space %20 #hash?.md",
    "//server/share/space %20 #hash?.md",
  ])("round-trips literal path characters in %s", (path) => {
    const href = markdownFilePathHref(path);
    expect(resolveMarkdownFileLinkTarget(href)).toBe(path);
    expect(resolveMarkdownFileLinkTarget(rewriteMarkdownFileUriHref(href)!)).toBe(path);
  });
});
