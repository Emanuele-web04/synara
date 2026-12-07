// FILE: projectImport.ts
// Purpose: Pure rules shared by project import: what a pasted lookup query means,
//          and which discovered projects are recommended by default.
// Layer: Shared runtime utility (no I/O)

export type ProjectImportQueryProvider = "codex" | "claudeAgent";

export type ProjectImportQuery =
  | { readonly kind: "recent" }
  | {
      readonly kind: "id";
      readonly id: string;
      readonly provider?: ProjectImportQueryProvider;
    }
  | {
      readonly kind: "path";
      readonly path: string;
      /** Native ID taken from the transcript file name. */
      readonly id: string;
      readonly provider?: ProjectImportQueryProvider;
    }
  | { readonly kind: "title"; readonly text: string };

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const BARE_ID = new RegExp(`^${UUID}$`, "i");
const CLAUDE_RESUME = new RegExp(
  `^claude(?:\\s+\\S+)*?\\s+(?:--resume|-r)(?:\\s+|=)["']?(${UUID})["']?(?:\\s.*)?$`,
  "i",
);
const CODEX_RESUME = new RegExp(
  `^codex(?:\\s+\\S+)*?\\s+resume\\s+["']?(${UUID})["']?(?:\\s.*)?$`,
  "i",
);
const CLAUDE_TRANSCRIPT = new RegExp(`^(${UUID})\\.jsonl$`, "i");
const CODEX_ROLLOUT = new RegExp(`^rollout-.*-(${UUID})\\.jsonl$`, "i");

function unquote(value: string): string {
  const quoted = /^(["'`])(.*)\1$/s.exec(value);
  return quoted ? quoted[2]!.trim() : value;
}

function isAbsolutePath(value: string): boolean {
  return value.startsWith("/") || value.startsWith("~/") || /^[A-Za-z]:[\\/]/.test(value);
}

function baseName(value: string): string {
  return value.split(/[\\/]/).at(-1) ?? value;
}

/**
 * Classifies what a user pasted into the single-chat import lookup. Never
 * touches the file system: a path is only recognised by its shape and name.
 */
export function parseProjectImportQuery(raw: string): ProjectImportQuery {
  const text = unquote(raw.trim());
  if (text.length === 0) return { kind: "recent" };
  if (BARE_ID.test(text)) return { kind: "id", id: text.toLowerCase() };
  const claude = CLAUDE_RESUME.exec(text);
  if (claude) return { kind: "id", id: claude[1]!.toLowerCase(), provider: "claudeAgent" };
  const codex = CODEX_RESUME.exec(text);
  if (codex) return { kind: "id", id: codex[1]!.toLowerCase(), provider: "codex" };
  if (isAbsolutePath(text) && !/[\r\n]/.test(text)) {
    const name = baseName(text);
    const rollout = CODEX_ROLLOUT.exec(name);
    if (rollout)
      return { kind: "path", path: text, id: rollout[1]!.toLowerCase(), provider: "codex" };
    const transcript = CLAUDE_TRANSCRIPT.exec(name);
    if (transcript) {
      return {
        kind: "path",
        path: text,
        id: transcript[1]!.toLowerCase(),
        provider: "claudeAgent",
      };
    }
  }
  return { kind: "title", text };
}

/** How recent a project's last conversation must be to be recommended. */
export const PROJECT_IMPORT_RECENT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Recommended for import by default: active in the last 30 days and holding at
 * least one conversation that is not in Synara yet.
 */
export function isRecommendedProjectImport(
  project: {
    readonly lastActiveAt: string | null;
    readonly threadCount: number;
    readonly importedCount: number;
  },
  now: number,
): boolean {
  if (project.lastActiveAt === null || project.importedCount >= project.threadCount) return false;
  const lastActive = Date.parse(project.lastActiveAt);
  return Number.isFinite(lastActive) && lastActive >= now - PROJECT_IMPORT_RECENT_WINDOW_MS;
}
