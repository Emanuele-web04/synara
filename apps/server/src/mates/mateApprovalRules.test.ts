import { describe, expect, it } from "vitest";

import { normalizeRuleCommand, ruleCommandOf } from "./mateApprovalRules.ts";

const codex = (args: unknown) => ({
  provider: "codex",
  requestType: "command_execution_approval",
  args,
});
const claude = (input: unknown, toolName = "Bash") => ({
  provider: "claudeAgent",
  requestType: "command_execution_approval",
  args: { toolName, input, sessionApprovalAvailable: true },
});

describe("ruleCommandOf", () => {
  it("reads the exact command of a Codex command approval, trimmed only", () => {
    expect(ruleCommandOf(codex({ command: "  bun run test\n", cwd: "/repo" }))).toBe(
      "bun run test",
    );
    expect(ruleCommandOf(codex({ command: "bun  run   test" }))).toBe("bun  run   test");
    expect(ruleCommandOf(codex({ command: "bun run test", availableDecisions: ["accept"] }))).toBe(
      "bun run test",
    );
  });

  it("refuses Codex requests that ask for more than the command, or carry none", () => {
    expect(
      ruleCommandOf(codex({ command: "curl x", networkApprovalContext: { host: "x" } })),
    ).toBeNull();
    expect(ruleCommandOf(codex({ command: "ls", additionalPermissions: { network: true } }))).toBe(
      null,
    );
    expect(ruleCommandOf(codex({ command: "ls", proposedNetworkPolicyAmendments: [{}] }))).toBe(
      null,
    );
    expect(ruleCommandOf(codex({ command: "ls", availableDecisions: ["decline"] }))).toBeNull();
    expect(ruleCommandOf(codex({ reason: "ls" }))).toBeNull();
    expect(ruleCommandOf(codex({ command: ["ls", "-la"] }))).toBeNull();
    expect(ruleCommandOf(codex({ command: "   " }))).toBeNull();
    expect(ruleCommandOf(codex({ command: "x".repeat(4_001) }))).toBeNull();
    expect(ruleCommandOf(codex(null))).toBeNull();
  });

  it("reads Claude's Bash command, never another tool's, nor one leaving the sandbox", () => {
    expect(ruleCommandOf(claude({ command: "bun run lint", description: "Lint" }))).toBe(
      "bun run lint",
    );
    expect(ruleCommandOf(claude({ command: "ls", dangerouslyDisableSandbox: false }))).toBe("ls");
    expect(ruleCommandOf(claude({ command: "ls", dangerouslyDisableSandbox: true }))).toBeNull();
    expect(ruleCommandOf(claude({ command: "ls" }, "mcp__x__run_command"))).toBeNull();
    expect(ruleCommandOf(claude({ cmd: "ls" }))).toBeNull();
  });

  it("answers only command approvals of the covered providers", () => {
    expect(
      ruleCommandOf({ ...codex({ command: "ls" }), requestType: "file_change_approval" }),
    ).toBeNull();
    expect(
      ruleCommandOf({ ...codex({ command: "ls" }), requestType: "exec_command_approval" }),
    ).toBeNull();
    expect(ruleCommandOf({ ...codex({ command: "ls" }), requestType: "tool_approval" })).toBeNull();
    for (const provider of ["opencode", "cursor", "grok", "devin", "droid", "pi"]) {
      expect(ruleCommandOf({ ...codex({ command: "ls" }), provider })).toBeNull();
    }
  });
});

describe("normalizeRuleCommand", () => {
  it("only trims", () => {
    expect(normalizeRuleCommand("\t a  b \n")).toBe("a  b");
  });
});
