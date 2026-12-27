import { describe, expect, it } from "vitest";

import {
  normalizeRuntimeModeForProvider,
  providerSupportsAutoRuntimeMode,
  runtimeModeEscalatesPrivilege,
  threadDriveBlock,
} from "./runtimeMode";

describe("runtime mode compatibility", () => {
  it("limits Auto to providers with a native reviewer", () => {
    expect(providerSupportsAutoRuntimeMode("codex")).toBe(true);
    expect(providerSupportsAutoRuntimeMode("claudeAgent")).toBe(true);
    expect(providerSupportsAutoRuntimeMode("devin")).toBe(true);
    expect(providerSupportsAutoRuntimeMode("opencode")).toBe(false);
    expect(providerSupportsAutoRuntimeMode("cursor")).toBe(false);
  });

  it("normalizes only unsupported Auto selections", () => {
    expect(normalizeRuntimeModeForProvider("auto", "opencode")).toBe("approval-required");
    expect(normalizeRuntimeModeForProvider("approval-required", "opencode")).toBe(
      "approval-required",
    );
    expect(normalizeRuntimeModeForProvider("full-access", "opencode")).toBe("full-access");
    expect(normalizeRuntimeModeForProvider("auto", "devin")).toBe("auto");
  });

  it("treats Auto as more privileged than Supervised but less privileged than Full access", () => {
    expect(runtimeModeEscalatesPrivilege("approval-required", "auto")).toBe(true);
    expect(runtimeModeEscalatesPrivilege("auto", "full-access")).toBe(true);
    expect(runtimeModeEscalatesPrivilege("auto", "approval-required")).toBe(false);
  });

  it("stops a thread from driving one with more access or, from a worktree, the local checkout", () => {
    const local = { runtimeMode: "auto", envMode: "local" } as const;
    const worktree = { runtimeMode: "auto", envMode: "worktree" } as const;
    expect(threadDriveBlock(local, { ...local, runtimeMode: "full-access" })).toBe("runtime-mode");
    expect(threadDriveBlock(worktree, local)).toBe("local-checkout");
    expect(threadDriveBlock(worktree, { runtimeMode: "auto" })).toBe("local-checkout");
    expect(threadDriveBlock(local, worktree)).toBeNull();
    expect(threadDriveBlock(worktree, worktree)).toBeNull();
  });
});
