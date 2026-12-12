// FILE: replLogic.ts
// Purpose: The pure half of the code-mode REPL — history, submission keys, and
//          the text the surface renders. Kept out of the components so the
//          behaviour is testable without a browser.
// Layer: Web code-mode feature logic.
// Exports: history helpers, key handling, log formatting, status labels.

import type { CodeModeLogEntry, CodeModeRun, CodeModeValue } from "@synara/contracts";

export const REPL_HISTORY_LIMIT = 50;
export const REPL_HISTORY_STORAGE_KEY = "synara.codeMode.history.v1";

export interface ReplHistoryEntry {
  readonly code: string;
  /** The run this program produced, for "open it again" and for de-duplication. */
  readonly runId: string | null;
  readonly at: string;
}

/** A tiny storage port so tests and the browser share one implementation. */
export interface ReplHistoryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function parseHistory(raw: string | null): ReadonlyArray<ReplHistoryEntry> {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is ReplHistoryEntry =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as ReplHistoryEntry).code === "string" &&
        typeof (entry as ReplHistoryEntry).at === "string",
    );
  } catch {
    return [];
  }
}

/**
 * Records a program at the head of the history. A repeat of the newest program
 * is the same entry again (its run id is updated), so pressing Run twice on an
 * unchanged program does not fill the list with duplicates.
 */
export function recordHistory(
  history: ReadonlyArray<ReplHistoryEntry>,
  entry: ReplHistoryEntry,
): ReadonlyArray<ReplHistoryEntry> {
  const code = entry.code.trim();
  if (code.length === 0) return history;
  const withoutSame = history.filter((existing) => existing.code.trim() !== code);
  return [{ ...entry, code }, ...withoutSame].slice(0, REPL_HISTORY_LIMIT);
}

export function readHistory(storage: ReplHistoryStorage | null): ReadonlyArray<ReplHistoryEntry> {
  if (!storage) return [];
  try {
    return parseHistory(storage.getItem(REPL_HISTORY_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function writeHistory(
  storage: ReplHistoryStorage | null,
  history: ReadonlyArray<ReplHistoryEntry>,
): void {
  if (!storage) return;
  try {
    storage.setItem(REPL_HISTORY_STORAGE_KEY, JSON.stringify(history));
  } catch {
    // A full quota must not break the REPL.
  }
}

/** Cmd/Ctrl+Enter runs; Enter alone inserts a newline in the multi-line editor. */
export function isRunShortcut(event: {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
}): boolean {
  return event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.shiftKey;
}

/** Up/Down recall history only at the edges of the editor or with a modifier. */
export function isHistoryShortcut(
  event: { readonly key: string; readonly metaKey: boolean; readonly ctrlKey: boolean },
  caret: { readonly atStart: boolean; readonly atEnd: boolean },
): "previous" | "next" | null {
  if (event.metaKey || event.ctrlKey) return null;
  if (event.key === "ArrowUp" && caret.atStart) return "previous";
  if (event.key === "ArrowDown" && caret.atEnd) return "next";
  return null;
}

/** Tab indents inside the editor instead of leaving it; Shift+Tab outdents. */
export function applyIndent(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  direction: "indent" | "outdent",
): { readonly value: string; readonly selectionStart: number; readonly selectionEnd: number } {
  const indent = "  ";
  const lineStart = value.lastIndexOf("\n", Math.max(0, selectionStart - 1)) + 1;
  const lineEndIndex = value.indexOf("\n", selectionEnd);
  const lineEnd = lineEndIndex === -1 ? value.length : lineEndIndex;
  const block = value.slice(lineStart, lineEnd);
  const lines = block.split("\n");
  const changed =
    direction === "indent"
      ? lines.map((line) => `${indent}${line}`).join("\n")
      : lines
          .map((line) =>
            line.startsWith(indent) ? line.slice(indent.length) : line.replace(/^\t/, ""),
          )
          .join("\n");
  const delta = changed.length - block.length;
  return {
    value: `${value.slice(0, lineStart)}${changed}${value.slice(lineEnd)}`,
    selectionStart: Math.max(
      lineStart,
      selectionStart + (direction === "indent" ? indent.length : -indent.length),
    ),
    selectionEnd: Math.max(lineStart, selectionEnd + delta),
  };
}

const LOG_LEVEL_PREFIX: Record<CodeModeLogEntry["level"], string> = {
  debug: "··",
  log: "›",
  info: "i",
  warn: "!",
  error: "×",
};

export function formatLogLine(entry: CodeModeLogEntry): string {
  return `${LOG_LEVEL_PREFIX[entry.level]} ${entry.text}`;
}

export function formatValue(value: CodeModeValue | null): string {
  if (!value) return "";
  if (value.kind === "string") return JSON.stringify(value.json);
  if (value.kind === "null") return "null";
  if (value.kind === "array") return `Array(${(value.json as ReadonlyArray<unknown>).length})`;
  if (value.kind === "object") {
    return `{${Object.keys(value.json as Record<string, unknown>).length} keys}`;
  }
  return String(value.json);
}

// A cancellation event can precede the supervisor's durable exit record.
function shellStatus(run: CodeModeRun) {
  if (run.terminalStatus) return run.terminalStatus;
  if (
    run.approvals.some(
      (request) => request.name === "terminal.run" && request.status === "accepted",
    )
  ) {
    return "unconfirmed";
  }
  return undefined;
}

export function describeRunStatus(run: CodeModeRun): string {
  if (run.status === "interrupted" || run.status === "cancelled") {
    const shell = shellStatus(run);
    if (shell === "cancelling" || (shell === "running" && run.status === "cancelled")) {
      return "Cancellation requested";
    }
    if (shell === "running") return "Interrupted · shell command still running";
    if (shell === "unconfirmed") return "Shell exit unconfirmed · check the command";
  }
  switch (run.status) {
    case "running":
      return "Running";
    case "waiting":
      return run.pendingHostCall
        ? `Waiting on ${run.pendingHostCall.name}`
        : "Waiting on an approval";
    case "completed":
      return "Finished";
    case "failed":
      return run.error ? `Failed · ${run.error.kind}` : "Failed";
    case "cancelled":
      return "Cancelled";
    case "interrupted":
      return run.resumable ? "Interrupted · can resume" : "Interrupted";
  }
}

/** A run the REPL may offer to resume: parked, or waiting with a snapshot. */
export function canResume(run: CodeModeRun): boolean {
  return (run.status === "interrupted" || run.status === "waiting") && run.resumable;
}

export function isRunActive(run: CodeModeRun): boolean {
  return run.status === "running" || run.status === "waiting";
}

export function canCancel(run: CodeModeRun): boolean {
  if (isRunActive(run)) return true;
  if (run.status !== "interrupted") return false;
  const shell = shellStatus(run);
  return shell === "running" || shell === "unconfirmed";
}

export function needsRunRefresh(run: CodeModeRun): boolean {
  if (isRunActive(run)) return true;
  return (
    (run.status === "cancelled" || run.status === "interrupted") &&
    (run.terminalStatus === "running" || run.terminalStatus === "cancelling")
  );
}

export function pendingApproval(run: CodeModeRun) {
  return run.approvals.find((entry) => entry.status === "pending") ?? null;
}

export function summarizeCode(code: string, maxLength = 60): string {
  const firstLine =
    code
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  return firstLine.length > maxLength ? `${firstLine.slice(0, maxLength - 1)}…` : firstLine;
}
