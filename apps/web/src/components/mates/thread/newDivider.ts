import type { MateThreadRow } from "~/mates/mateThread.logic";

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
    for (let drawn = index; drawn < rows.length; drawn += 1) {
      const candidate = rows[drawn]!;
      if (candidate.kind === "separator" || hidden(candidate.key)) continue;
      return candidate.key;
    }
    return null;
  }
  return null;
}
