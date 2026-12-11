import { describe, expect, it } from "vitest";

import {
  isDirectoryPathError,
  LOCAL_PREVIEW_PATH_IS_DIRECTORY_CODE,
  WORKSPACE_PATH_IS_DIRECTORY_CODE,
} from "./workspacePathErrors";

describe("isDirectoryPathError", () => {
  it("recognizes both directory error codes", () => {
    expect(isDirectoryPathError({ code: WORKSPACE_PATH_IS_DIRECTORY_CODE })).toBe(true);
    expect(isDirectoryPathError({ code: LOCAL_PREVIEW_PATH_IS_DIRECTORY_CODE })).toBe(true);
  });

  it("rejects other RPC errors and non-object values", () => {
    expect(isDirectoryPathError({ code: "WORKSPACE_PATH_OUTSIDE_ROOT" })).toBe(false);
    expect(isDirectoryPathError(new Error("boom"))).toBe(false);
    expect(isDirectoryPathError(null)).toBe(false);
    expect(isDirectoryPathError("WORKSPACE_PATH_IS_DIRECTORY")).toBe(false);
  });
});
