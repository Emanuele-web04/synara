// FILE: turnFolds.ts
// Purpose: The folded steps of a bot's finished turns: one quiet "Worked for 29s · 5 steps" row
//          before the turn's reply (its first drawn bubble, else its failure row), which opens
//          the turn's steps as the main chat draws them. The steps are the turn's own work-log
//          entries from ChatView (the main chat's derivation), without the rows the thread
//          already draws (SynBot cards, worker notices, failures, rule lines) or the main chat
//          keeps outside a folded turn. Turns whose activities the client no longer holds (it
//          keeps a thread's latest 2,000) have no steps, so no fold. A failed step stays in view while folded (fold success,
//          show trouble). The running turn gets none: the typing row says what it is doing.
// Layer: SynBot thread UI (pure)
// Exports: TurnFold, isFoldStep, isTroubleStep, turnFoldsByRowKey

import type { TurnId } from "@synara/contracts";

import { resolveSynaraMcpToolName } from "~/lib/toolCallLabel";
import type { BotThreadRow } from "~/synbot/botThread.logic";
import { formatElapsed } from "~/session-logic";
import type { WorkLogEntry } from "~/workLog";

import {
  isStandaloneWorkEntry,
  type TurnHeader,
  type TurnTiming,
} from "../../chat/MessagesTimeline.logic";

export interface TurnFold {
  readonly key: string;
  readonly turnId: TurnId;
  /** Every step of the turn, oldest first. */
  readonly steps: readonly WorkLogEntry[];
  /** The steps that failed: shown while the fold is closed. */
  readonly trouble: readonly WorkLogEntry[];
  /** How long the turn ran and how it ended, for the row's words. */
  readonly header: TurnHeader;
}

/** A SynBot tool call (delegate, propose, report…): the thread already draws it as a hand-off
 * line or a card, so it is not a step of its own. */
function isSynbotToolCall(entry: WorkLogEntry): boolean {
  const tool = resolveSynaraMcpToolName([entry.toolName, entry.toolTitle, entry.label]);
  return tool?.startsWith("synara_bot_") ?? false;
}

/** A work-log entry that is one of a turn's steps (not a row the thread draws on its own). */
export function isFoldStep(entry: WorkLogEntry): boolean {
  if (!entry.turnId) return false;
  if (isStandaloneWorkEntry(entry)) return false;
  if (isSynbotToolCall(entry)) return false;
  return !entry.ruleAllowedCommand && !entry.userInputExchange && !entry.inlineVisual;
}

/** A step that went wrong: a tool call that failed, or a tool's own error row. Notices (a
 * session that restarted, a summary carried over) stay inside the fold. */
export function isTroubleStep(entry: WorkLogEntry): boolean {
  return entry.toolStatus === "failed" || (entry.tone === "error" && Boolean(entry.toolName));
}

/** The turn a drawn row answers for: a bot's bubble, or a failed turn's row. */
function rowTurnId(row: BotThreadRow): TurnId | null {
  if (row.kind === "message") {
    return row.message.role === "assistant" ? (row.message.turnId ?? null) : null;
  }
  if (row.kind === "failure") return row.entry.turnId ?? null;
  return null;
}

const parse = (iso: string | null | undefined) => {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
};

/** The later of two times (either may be missing). */
function later(left: string | null, right: string | null): string | null {
  const leftMs = parse(left);
  const rightMs = parse(right);
  if (leftMs === null) return rightMs === null ? null : right;
  if (rightMs === null) return left;
  return rightMs > leftMs ? right : left;
}

function headerOf(
  timing: TurnTiming | undefined,
  steps: readonly WorkLogEntry[],
  replyEnd: string | null,
): TurnHeader {
  // The turn's own clock when the thread knows it; else its first step to its last word.
  const start = timing?.startedAt ?? steps[0]?.createdAt ?? null;
  const end = timing?.completedAt ?? later(replyEnd, steps.at(-1)?.createdAt ?? null);
  return {
    elapsed: start && end ? formatElapsed(start, end) : null,
    endedAt: end,
    outcome: timing?.failed
      ? "interrupted"
      : timing?.stoppedByUser
        ? "stopped"
        : timing?.interrupted
          ? "interrupted"
          : "completed",
    reason: timing?.failureReason ?? null,
    resumedBy: null,
  };
}

/**
 * Each finished turn's fold, by the key of the drawn row it goes before: the turn's first bot
 * bubble, else its failure row. Only turns with at least one step; never `liveTurnId` (the
 * turn running now). `hidden`: rows the thread does not draw.
 */
export function turnFoldsByRowKey(input: {
  readonly rows: readonly BotThreadRow[];
  readonly workEntries: readonly WorkLogEntry[];
  readonly timings: ReadonlyMap<TurnId, TurnTiming>;
  readonly liveTurnId: TurnId | null;
  readonly hidden?: (key: string) => boolean;
}): ReadonlyMap<string, TurnFold> {
  const stepsByTurn = new Map<TurnId, WorkLogEntry[]>();
  for (const entry of input.workEntries) {
    if (!isFoldStep(entry)) continue;
    const turnId = entry.turnId!;
    if (turnId === input.liveTurnId) continue;
    const steps = stepsByTurn.get(turnId);
    if (steps) steps.push(entry);
    else stepsByTurn.set(turnId, [entry]);
  }
  const folds = new Map<string, TurnFold>();
  if (stepsByTurn.size === 0) return folds;

  // Where each turn's fold goes, and when its last bubble was done.
  const anchors = new Map<TurnId, string>();
  const replyEnd = new Map<TurnId, string>();
  for (const row of input.rows) {
    const turnId = rowTurnId(row);
    if (!turnId || !stepsByTurn.has(turnId)) continue;
    if (row.kind === "message") {
      const end = row.message.completedAt ?? row.message.createdAt;
      replyEnd.set(turnId, later(replyEnd.get(turnId) ?? null, end) ?? end);
    }
    if (input.hidden?.(row.key) || anchors.has(turnId)) continue;
    anchors.set(turnId, row.key);
  }
  for (const [turnId, anchorKey] of anchors) {
    const steps = stepsByTurn.get(turnId)!;
    folds.set(anchorKey, {
      key: `fold:${turnId}`,
      turnId,
      steps,
      trouble: steps.filter(isTroubleStep),
      header: headerOf(input.timings.get(turnId), steps, replyEnd.get(turnId) ?? null),
    });
  }
  return folds;
}
