import path from "node:path";
import { describe, expect, it } from "vitest";

import { resolveNormalizedWorkItemCwd } from "./wsRpc";

describe("resolveNormalizedWorkItemCwd", () => {
  it.each(["C:\\", "C:/", "C:\\\\", "\\\\server\\share\\"])(
    "preserves Windows filesystem root cwd %s",
    (cwd) => {
      expect(resolveNormalizedWorkItemCwd(cwd, path.win32)).toBe(path.win32.resolve(cwd));
    },
  );

  it("rejects drive-relative work item cwd paths", () => {
    expect(resolveNormalizedWorkItemCwd("C:", path.win32)).toBeNull();
  });

  it("preserves literal trailing backslashes in POSIX workspaces", () => {
    expect(resolveNormalizedWorkItemCwd("/repos/foo\\", path.posix)).toBe("/repos/foo\\");
    expect(resolveNormalizedWorkItemCwd("/repos/foo\\/", path.posix)).toBe("/repos/foo\\");
  });
});
