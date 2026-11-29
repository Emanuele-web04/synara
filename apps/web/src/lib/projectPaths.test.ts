import { describe, expect, it } from "vitest";

import {
  expandProjectHomePath,
  folderBrowseInput,
  isFilesystemBrowseQuery,
  joinProjectPath,
} from "./projectPaths";

describe("joinProjectPath", () => {
  it.each([
    ["/Users/test/Developer/", "codex", "/Users/test/Developer/codex"],
    ["/", "codex", "/codex"],
    ["C:\\Users\\test\\", "codex", "C:\\Users\\test\\codex"],
    ["C:\\", "codex", "C:\\codex"],
  ])("joins %s and %s", (parent, child, expected) => {
    expect(joinProjectPath(parent, child)).toBe(expected);
  });
});

describe("expandProjectHomePath", () => {
  it.each([
    ["~", "/Users/test", "/Users/test"],
    ["~/Developer", "/Users/test", "/Users/test/Developer"],
    ["~\\Developer", "C:\\Users\\test", "C:\\Users\\test\\Developer"],
    ["/srv/repos", "/Users/test", "/srv/repos"],
    ["~/Developer", null, "~/Developer"],
  ])("expands %s against %s", (value, homeDir, expected) => {
    expect(expandProjectHomePath(value, homeDir)).toBe(expected);
  });
});

describe("isFilesystemBrowseQuery", () => {
  it("recognizes a Windows-style home path on Windows", () => {
    expect(isFilesystemBrowseQuery("~\\Developer", "Win32")).toBe(true);
  });

  it("does not treat a Windows-style home path as a browse query on macOS", () => {
    expect(isFilesystemBrowseQuery("~\\Developer", "MacIntel")).toBe(false);
  });
});

describe("folder browsing path modes", () => {
  it.each([
    ["/absolute/path", "/workspace"],
    ["./child", "/workspace"],
    ["../sibling", "/workspace"],
    ["~/Documents", "/workspace"],
    ["~\\Documents", "C:\\workspace"],
    ["D:\\absolute\\path", "C:\\workspace"],
    ["D:drive-relative", "C:\\workspace"],
    ["\\drive-rooted", "C:\\workspace"],
    ["\\\\server\\share", "C:\\workspace"],
    [`${"a".repeat(255)}/${"b".repeat(255)}`, "/workspace"],
  ])("preserves %s when browsing from %s", (partialPath, cwd) => {
    expect(folderBrowseInput(partialPath, cwd)).toEqual({ partialPath, cwd });
  });

  it("keeps backslashes literal for a Unix host", () => {
    expect(folderBrowseInput("\\child", "/workspace")).toEqual({
      partialPath: "./\\child",
      cwd: "/workspace",
    });
  });

  it("preserves the host default when there is no displayed folder", () => {
    expect(folderBrowseInput("child")).toEqual({ partialPath: "child" });
  });
});
