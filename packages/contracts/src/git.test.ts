import { describe, expect, it } from "vitest";
import { Schema } from "effect";

import { GitDiscardFilesInput, GitStageFilesInput } from "./git";

describe("git file action paths", () => {
  it("keeps a significant trailing space in GitStageFilesInput paths", () => {
    const decode = Schema.decodeUnknownSync(GitStageFilesInput);
    expect(decode({ cwd: "/repo", paths: ["notes "] }).paths).toEqual(["notes "]);
  });

  it("keeps a significant trailing space and a tab in GitDiscardFilesInput paths", () => {
    const decode = Schema.decodeUnknownSync(GitDiscardFilesInput);
    expect(decode({ cwd: "/repo", paths: ["notes ", "a\tb"] }).paths).toEqual(["notes ", "a\tb"]);
  });
});
