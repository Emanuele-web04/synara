// FILE: handoffGroups.ts
// Purpose: Consecutive hand-off lines in a bot's thread ("Messaged Frontend · Finished",
//          "Message from SynBot") with nothing drawn between them fold into one muted marker,
//          "3 messages with [faces] 2 bots", that opens them. A single hand-off stays its own
//          line, and so does a hand-off that needs the user (waiting for them, or its Start /
//          Not now still open): it is never folded away. A row the thread marks (the "New"
//          divider goes before it) starts a new run.
// Layer: SynBot thread UI (pure)
// Exports: HandoffMark, ThreadSegment, handoffNeedsYou, handoffMarkOf, groupHandoffs

import type { BotDelegationState } from "@synara/contracts";

import type { BotThreadRow } from "~/synbot/botThread.logic";
import type { WorkLogSynbotNotice } from "~/workLog";

/** What grouping needs to know of a hand-off line. */
export interface HandoffMark {
  /** The other bot of the hand-off (its face in the marker); null once it is unknown. */
  readonly botId: string | null;
  /** The line waits for the user: it stays outside any group. */
  readonly needsYou: boolean;
}

/** A drawn row, or a run of hand-off lines folded into one marker. */
export type ThreadSegment<T> =
  | { readonly kind: "row"; readonly item: T }
  | {
      readonly kind: "group";
      /** The first line's key: the marker keeps it as later lines join the run. */
      readonly key: string;
      readonly items: readonly T[];
      /** The other bots, each once, in order of appearance (null: a removed bot). */
      readonly botIds: readonly (string | null)[];
    };

/** A hand-off waits for the user: its Start is open, or the delegation waits for them. */
export function handoffNeedsYou(input: {
  readonly state: BotDelegationState | null;
  readonly startOpen: boolean;
}): boolean {
  return input.startOpen || input.state === "awaiting-start" || input.state === "waiting";
}

interface DelegationView {
  readonly state: BotDelegationState;
  readonly fromBotId: string;
  readonly toBotId: string;
}

/** The delegation a `synbot.delegation` notice is about, read loosely (as SynbotCard does). */
function delegationNotice(
  notice: WorkLogSynbotNotice,
): { delegationId: string; toBotId: string | null } | null {
  if (notice.kind !== "synbot.delegation") return null;
  const payload = notice.payload as { delegationId?: unknown; toBotId?: unknown } | null;
  if (typeof payload?.delegationId !== "string") return null;
  return {
    delegationId: payload.delegationId,
    toBotId: typeof payload.toBotId === "string" ? payload.toBotId : null,
  };
}

/**
 * The row's hand-off line, or null for any other row. `delegationOf`: the live delegation;
 * `startOf`: a "Message from" line's Start card (answered or not); `startCardOf`: the
 * delegation a lone Start card belongs to (and the bot it was sent to).
 */
export function handoffMarkOf(
  row: BotThreadRow,
  context: {
    readonly delegationOf: (delegationId: string) => DelegationView | null;
    readonly startOf: (delegationId: string) => { readonly resolution: unknown } | null;
    readonly startCardOf: (notice: WorkLogSynbotNotice) => { readonly delegationId: string } | null;
  },
): HandoffMark | null {
  if (row.kind === "from") {
    const delegation = context.delegationOf(row.delegationId);
    const start = context.startOf(row.delegationId);
    return {
      botId: delegation?.fromBotId ?? null,
      needsYou: handoffNeedsYou({
        state: delegation?.state ?? null,
        startOpen: start !== null && !start.resolution,
      }),
    };
  }
  if (row.kind !== "card") return null;
  const sent = delegationNotice(row.notice);
  if (sent) {
    const delegation = context.delegationOf(sent.delegationId);
    return {
      botId: sent.toBotId ?? delegation?.toBotId ?? null,
      needsYou: handoffNeedsYou({ state: delegation?.state ?? null, startOpen: false }),
    };
  }
  const startCard = context.startCardOf(row.notice);
  if (!startCard) return null;
  const delegation = context.delegationOf(startCard.delegationId);
  return {
    botId: delegation?.fromBotId ?? null,
    needsYou: handoffNeedsYou({
      state: delegation?.state ?? null,
      startOpen: !row.notice.resolution,
    }),
  };
}

/**
 * The drawn rows (`items`, in order) as segments: each run of two or more hand-off lines with
 * no other row between them becomes a group. `markOf`: the item's hand-off line, or null;
 * `breaksBefore`: a run never continues into this item.
 */
export function groupHandoffs<T extends { readonly key: string }>(
  items: readonly T[],
  markOf: (item: T) => HandoffMark | null,
  breaksBefore: (key: string) => boolean = () => false,
): ThreadSegment<T>[] {
  const segments: ThreadSegment<T>[] = [];
  let run: { item: T; mark: HandoffMark }[] = [];
  const flush = () => {
    if (run.length === 1) segments.push({ kind: "row", item: run[0]!.item });
    if (run.length > 1) {
      const botIds: (string | null)[] = [];
      for (const { mark } of run) {
        if (!botIds.includes(mark.botId)) botIds.push(mark.botId);
      }
      segments.push({
        kind: "group",
        key: `handoffs:${run[0]!.item.key}`,
        items: run.map(({ item }) => item),
        botIds,
      });
    }
    run = [];
  };
  for (const item of items) {
    const mark = markOf(item);
    if (breaksBefore(item.key)) flush();
    if (mark && !mark.needsYou) {
      run.push({ item, mark });
      continue;
    }
    flush();
    segments.push({ kind: "row", item });
  }
  flush();
  return segments;
}
