function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function wholeFileHunk(content: string, sign: "+" | "-"): string {
  const lines = (content.endsWith("\n") ? content.slice(0, -1) : content).split("\n");
  const range = `1,${lines.length}`;
  const header = sign === "+" ? `@@ -0,0 +${range} @@` : `@@ -${range} +0,0 @@`;
  return [header, ...lines.map((line) => `${sign}${line}`)].join("\n");
}

function fileChangePatch(value: unknown): string | null {
  const change = asRecord(value);
  const { path, diff } = change ?? {};
  if (typeof path !== "string" || typeof diff !== "string" || diff.length === 0) return null;
  const kind = asRecord(change?.kind);
  const type = kind?.type;
  // Codex sends the whole file for an added or deleted path, and bare hunks for an updated one.
  if (type === "add") return `--- /dev/null\n+++ ${path}\n${wholeFileHunk(diff, "+")}`;
  if (type === "delete") return `--- ${path}\n+++ /dev/null\n${wholeFileHunk(diff, "-")}`;
  if (!diff.startsWith("@@")) return null;
  const movedTo = typeof kind?.move_path === "string" ? kind.move_path : null;
  const moveNote = `\n\nMoved to: ${movedTo}`;
  const hunks = movedTo && diff.endsWith(moveNote) ? diff.slice(0, -moveNote.length) : diff;
  return `--- ${path}\n+++ ${movedTo ?? path}\n${hunks.trimEnd()}`;
}

export function codexFileChangeDiff(changes: unknown): string | undefined {
  if (!Array.isArray(changes)) return undefined;
  const patches = changes.map(fileChangePatch).filter((patch) => patch !== null);
  return patches.length > 0 ? patches.join("\n") : undefined;
}
