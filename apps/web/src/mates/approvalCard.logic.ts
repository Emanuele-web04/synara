import type { ProviderApprovalDecision } from "@synara/contracts";

import { deriveLiteralCommand, deriveReadableCommandDisplay } from "../lib/toolCallLabel";
import type { PendingApproval } from "../pendingInteractionDerivation";

const ABSOLUTE_PROGRAM = /^\/(?:[\w.+-]+\/)+([\w.+-]+)(?=\s|$)/u;
const GIT_DIRECTORY = /^-C\s+(?:'[^']*'|"(?:[^"\\]|\\.)*"|\S+)\s*/u;

export function readableCommand(raw: string): string {
  const literal = deriveLiteralCommand(raw);
  if (literal.length === 0) return raw.trim();
  const named = literal.replace(ABSOLUTE_PROGRAM, "$1");
  if (!/^git\s/u.test(named)) return named;
  let rest = named.slice(4).trimStart();
  for (let match = GIT_DIRECTORY.exec(rest); match; match = GIT_DIRECTORY.exec(rest)) {
    rest = rest.slice(match[0].length);
  }
  return rest.length > 0 ? `git ${rest}` : "git";
}

const ASK_KEY: Record<PendingApproval["requestKind"], string> = {
  command: "mates:asksToRun",
  "file-read": "mates:asksToRead",
  "file-change": "mates:asksToEdit",
  permissions: "mates:asksForPermissions",
  tool: "mates:asksToUse",
};

const TOOL_NAME = /^[A-Za-z][\w.-]*$/u;

export function approvalCommand(
  approval: PendingApproval,
  parsed: {
    readonly tool: string | null;
    readonly command: string | null;
    readonly fallback: string | null;
  },
): string | null {
  if (approval.requestKind !== "command") return null;
  if (parsed.command) return parsed.command;
  const detail = approval.detail?.trim();
  if (!detail) return null;
  return parsed.tool && TOOL_NAME.test(parsed.tool) ? parsed.fallback : detail;
}

export function approvalAskKey(approval: PendingApproval): string | null {
  return approval.approvalScope ? null : ASK_KEY[approval.requestKind];
}

const ANSWER_KEY: Record<ProviderApprovalDecision, string> = {
  accept: "mates:answered_accept",
  acceptForSession: "mates:answered_acceptForSession",
  decline: "mates:answered_decline",
  cancel: "mates:answered_cancel",
};

export function approvalAnswerKey(decision: ProviderApprovalDecision): string {
  return ANSWER_KEY[decision];
}

export function approvalStepWords(
  approval: PendingApproval,
  command: string | null,
  fileName: string | null,
): string | null {
  if (approval.requestKind === "command" && command) {
    const { verb, target } = deriveReadableCommandDisplay(command, true);
    const words = `${verb} ${target}`.trim();
    return words.length > 0 ? words : null;
  }
  if (fileName) return fileName;
  return approval.toolName ?? null;
}
