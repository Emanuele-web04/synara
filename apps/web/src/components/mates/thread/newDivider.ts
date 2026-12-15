// FILE: newDivider.ts
// Purpose: Where the "New" divider goes in a mate's thread: before the first row the mate (or a
//          mate handing it work) added after the user last read the chat (the mate's `readAt`,
//          taken when the chat opens). Only when the mate replied since, as the unread mark
//          counts; never for the user's own messages. A row without its own time (a task card,
//          a card whose activity time is unknown) goes with the next row that has one; a SynMate card takes its activity's
//          time.
// Layer: SynMate thread UI (pure)
// Exports: newDividerRowKey

import type { MateThreadRow } from "~/mates/mateThread.logic";

/** When a row happened, or null for a row with no time of its own. */
function rowTime(row: MateThreadRow, entryAt: ReadonlyMap<string, string>): number | null {
  const iso =
    row.kind === "message"
      ? row.message.createdAt
      : row.kind === "earlier"
        ? (row.rows[0]?.message.createdAt ?? null)
        : row.kind === "from" || row.kind === "artifact"
          ? row.at
          : row.kind === "failure" || row.kind === "system"
            ? row.entry.createdAt
            : row.kind === "card"
              ? (entryAt.get(row.entryId) ?? null)
              : null;
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

const isUserMessage = (row: MateThreadRow) => row.kind === "message" && row.message.role === "user";

/**
 * The key of the row the "New" divider goes before, or null when nothing the mate said is newer
 * than `readAt` (no read mark yet, a reply only the user's own messages follow, or all read).
 * `entryAt`: each timeline work entry's time by its id (a SynMate card's time). `hidden`: rows
 * the thread does not draw (the divider goes before the next drawn one).
 */
export function newDividerRowKey(
  rows: readonly MateThreadRow[],
  readAt: string | null | undefined,
  entryAt: ReadonlyMap<string, string>,
  hidden: (key: string) => boolean = () => false,
): string | null {
  if (!readAt) return null;
  const read = Date.parse(readAt);
  if (Number.isNaN(read)) return null;
  const mateReplied = rows.some(
    (row) =>
      row.kind === "message" &&
      row.message.role !== "user" &&
      Date.parse(row.message.createdAt) > read,
  );
  if (!mateReplied) return null;

  // Each untimed row takes the time of the next row that has one (it is placed before it).
  const times: (number | null)[] = rows.map((row) => rowTime(row, entryAt));
  let next: number | null = null;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (rows[index]!.kind === "separator") continue;
    if (times[index] === null) times[index] = next;
    else next = times[index]!;
  }

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (row.kind === "separator" || isUserMessage(row)) continue;
    const at = times[index];
    if (at === null || at === undefined || at <= read) continue;
    // The first unread row is not drawn: the divider goes before the next drawn row after it.
    for (let drawn = index; drawn < rows.length; drawn += 1) {
      const candidate = rows[drawn]!;
      if (candidate.kind === "separator" || hidden(candidate.key)) continue;
      return candidate.key;
    }
    return null;
  }
  return null;
}
