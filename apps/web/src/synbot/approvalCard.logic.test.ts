import { ApprovalRequestId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { PendingApproval } from "../pendingInteractionDerivation";
import {
  approvalAnswerKey,
  approvalCommand,
  approvalAskKey,
  approvalStepWords,
  readableCommand,
} from "./approvalCard.logic";

const approval = (overrides: Partial<PendingApproval> = {}): PendingApproval => ({
  requestId: ApprovalRequestId.makeUnsafe("approval-1"),
  requestKind: "command",
  createdAt: "2026-12-08T09:00:00.000Z",
  ...overrides,
});

describe("readableCommand", () => {
  it.each([
    [
      "/bin/zsh -lc '/usr/bin/git -C /private/tmp/synbot-desk-qa.6eORPH/home/demo-repo status --porcelain=v1'",
      "git status --porcelain=v1",
    ],
    [
      "/bin/zsh -lc 'cd /tmp/demo-repo && git status --short --branch'",
      "git status --short --branch",
    ],
    ['/bin/bash -lc "cd \\"/a b\\" && bun run test"', "bun run test"],
    ['git -C "/path with space" -C sub log --oneline', "git log --oneline"],
    ["/usr/bin/git status", "git status"],
    ["/opt/homebrew/bin/rg -n TODO src", "rg -n TODO src"],
    ["git status --short", "git status --short"],
    ["bun run test | tee out.txt", "bun run test | tee out.txt"],
    ["ls   -la", "ls -la"],
    ["git -C /tmp/repo", "git"],
  ])("reads %s as %s", (raw, expected) => {
    expect(readableCommand(raw)).toBe(expected);
  });

  it("keeps what it cannot read whole", () => {
    expect(readableCommand("  ")).toBe("");
    expect(readableCommand("echo $(git -C /tmp status)")).toBe("echo $(git -C /tmp status)");
  });
});

const parsed = (tool: string | null, command: string | null, fallback: string | null) => ({
  tool,
  command,
  fallback,
});

describe("approvalCommand", () => {
  it("reads the command from the request's JSON, after a tool's name, or as the whole line", () => {
    expect(approvalCommand(approval(), parsed("Bash", "bun run test", null))).toBe("bun run test");
    expect(
      approvalCommand(approval({ detail: "Bash: ls -la" }), parsed("Bash", null, "ls -la")),
    ).toBe("ls -la");
    const line = "/bin/zsh -lc 'echo \"a: b\"'";
    expect(
      approvalCommand(approval({ detail: line }), parsed("/bin/zsh -lc 'echo \"a", null, "b\"'")),
    ).toBe(line);
  });

  it("is null for any other request, or one with nothing to read", () => {
    expect(
      approvalCommand(approval({ requestKind: "file-change" }), parsed(null, "x", null)),
    ).toBeNull();
    expect(approvalCommand(approval(), parsed(null, null, null))).toBeNull();
  });
});

describe("approval words", () => {
  it("asks in the bot's words for each kind, and leaves a Computer scope its own question", () => {
    expect(approvalAskKey(approval())).toBe("synbot:asksToRun");
    expect(approvalAskKey(approval({ requestKind: "file-change" }))).toBe("synbot:asksToEdit");
    expect(approvalAskKey(approval({ requestKind: "file-read" }))).toBe("synbot:asksToRead");
    expect(approvalAskKey(approval({ requestKind: "tool" }))).toBe("synbot:asksToUse");
    expect(approvalAskKey(approval({ approvalScope: "computer-task" }))).toBeNull();
  });

  it("settles on the answer given", () => {
    expect(approvalAnswerKey("accept")).toBe("synbot:answered_accept");
    expect(approvalAnswerKey("acceptForSession")).toBe("synbot:answered_acceptForSession");
    expect(approvalAnswerKey("decline")).toBe("synbot:answered_decline");
    expect(approvalAnswerKey("cancel")).toBe("synbot:answered_cancel");
  });

  it("names the step a request stands for", () => {
    expect(approvalStepWords(approval(), "git status --short", null)).toBe("Checking git status");
    expect(approvalStepWords(approval({ requestKind: "file-change" }), null, "README.md")).toBe(
      "README.md",
    );
    expect(
      approvalStepWords(approval({ requestKind: "tool", toolName: "WebFetch" }), null, null),
    ).toBe("WebFetch");
    expect(approvalStepWords(approval(), null, null)).toBeNull();
  });
});
