// FILE: approvalCard.logic.ts
// Purpose: The words of SynBot's approval card, one source for every place it shows (a bot's
//          chat, a task card, the worker panel): the command as a person would type it (no
//          `/bin/zsh -lc '…'` wrapper, no `cd <dir> &&` preamble, no `git -C <dir>`, no
//          `/usr/bin/` before a tool), who asks and for what ("Frontend QA wants to run:"),
//          what an answer settles on once given ("Allow once", "Declined"), and the plain step
//          a waiting request stands for ("Checking git status").
// Layer: Web domain logic (pure)
// Exports: readableCommand, approvalCommand, approvalAskKey, approvalAnswerKey,
//          approvalStepWords

import type { ProviderApprovalDecision } from "@synara/contracts";

import { deriveLiteralCommand, deriveReadableCommandDisplay } from "../lib/toolCallLabel";
import type { PendingApproval } from "../pendingInteractionDerivation";

/** A leading absolute path to a program (`/usr/bin/git`, `/opt/homebrew/bin/rg`). */
const ABSOLUTE_PROGRAM = /^\/(?:[\w.+-]+\/)+([\w.+-]+)(?=\s|$)/u;
/** One `-C <dir>` (quoted or bare) right after `git`. */
const GIT_DIRECTORY = /^-C\s+(?:'[^']*'|"(?:[^"\\]|\\.)*"|\S+)\s*/u;

/**
 * The command a request runs, as a person would type it: the shell wrapper and a leading
 * `cd <dir> &&` go (Synara's own row wording, deriveLiteralCommand), then a program's absolute
 * path becomes its name and `git -C <dir>` plain `git`. Pipes, chains and quoting stay as
 * they are; anything it cannot read stays whole.
 */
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
  command: "synbot:asksToRun",
  "file-read": "synbot:asksToRead",
  "file-change": "synbot:asksToEdit",
  permissions: "synbot:asksForPermissions",
  tool: "synbot:asksToUse",
};

/** A tool's name as a provider writes it before its request ("Bash", "mcp__x.y"). */
const TOOL_NAME = /^[A-Za-z][\w.-]*$/u;

/**
 * The command a command approval asks to run, as the provider sent it: the parsed JSON's
 * `command`, else the detail after a tool's name ("Bash: …"), else the whole detail (a
 * provider that sends the bare command line); null for any other request.
 */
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

/** "{{name}} wants to run:" for the request's kind (a Computer scope asks its own question,
 * so null for it). */
export function approvalAskKey(approval: PendingApproval): string | null {
  return approval.approvalScope ? null : ASK_KEY[approval.requestKind];
}

const ANSWER_KEY: Record<ProviderApprovalDecision, string> = {
  accept: "synbot:answered_accept",
  acceptForSession: "synbot:answered_acceptForSession",
  decline: "synbot:answered_decline",
  cancel: "synbot:answered_cancel",
};

/** What an answered card settles on ("Allow once", "Declined"). */
export function approvalAnswerKey(decision: ProviderApprovalDecision): string {
  return ANSWER_KEY[decision];
}

/**
 * The step a waiting request stands for, in plain words: a command as Synara's rows say it
 * while it runs ("Checking git status"), a file by its name, a tool by its name; null when
 * the request says nothing readable.
 */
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
