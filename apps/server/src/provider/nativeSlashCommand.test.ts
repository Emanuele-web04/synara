import { describe, expect, it } from "vitest";

import { isVerbatimDevinNativeCommandPrompt } from "./nativeSlashCommand.ts";

describe("isVerbatimDevinNativeCommandPrompt", () => {
  it("matches only yielded Devin native commands at the start of the prompt", () => {
    expect(isVerbatimDevinNativeCommandPrompt("/goal ship it")).toBe(true);
    expect(isVerbatimDevinNativeCommandPrompt("  /goal resume  ")).toBe(true);
    expect(isVerbatimDevinNativeCommandPrompt("/recap")).toBe(true);
    expect(isVerbatimDevinNativeCommandPrompt("/session-stats")).toBe(true);
    expect(isVerbatimDevinNativeCommandPrompt("/session-stats-extra")).toBe(false);
    expect(isVerbatimDevinNativeCommandPrompt("/share")).toBe(true);
    expect(isVerbatimDevinNativeCommandPrompt("/context")).toBe(true);
    expect(isVerbatimDevinNativeCommandPrompt("/handoff continue fixing the tests")).toBe(true);

    expect(isVerbatimDevinNativeCommandPrompt("/compact")).toBe(false);
    expect(isVerbatimDevinNativeCommandPrompt("please run /goal ship it")).toBe(false);
    expect(isVerbatimDevinNativeCommandPrompt("hello")).toBe(false);
  });
});
