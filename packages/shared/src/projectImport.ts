// FILE: projectImport.ts
// Purpose: Pure rules shared by project import: what a pasted lookup query means,
//          and which discovered projects are recommended by default.
// Layer: Shared runtime utility (no I/O)

import type { ProjectImportProvider } from "@synara/contracts";

export type ProjectImportQueryProvider = ProjectImportProvider;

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
// Parse only known resume forms. These strings never enter a shell.
const RESUME_FLAGS = [
  ["opencode", /^opencode\s+(?:-s|--session)(?:\s+|=)/i],
  ["pi", /^pi\s+--session(?:\s+|=)/i],
  ["omp", /^omp\s+(?:-r|--resume)(?:\s+|=)/i],
  ["grok", /^grok\s+(?:-r|--resume)(?:\s+|=)/i],
  ["devin", /^devin\s+(?:-r|--resume)(?:\s+|=)/i],
  ["droid", /^droid\s+(?:resume|-r|--resume)(?:\s+|=)/i],
  ["cursor", /^cursor-agent\s+--resume(?:\s+|=)/i],
  ["antigravity", /^agy\s+--(?:conversation|resume)(?:\s+|=)/i],
] as const;
const PI_TRANSCRIPT = /^\d{4}-\d\d-\d\dT[\d.:+-]+Z_([a-z0-9._-]+)\.jsonl$/i;
const PROVIDER_ID = /^[a-z0-9][a-z0-9._-]{0,255}$/i;
const CLAUDE_TRANSCRIPT = new RegExp(`^(${UUID})\\.jsonl$`, "i");
const CODEX_ROLLOUT = new RegExp(`^rollout-.*-(${UUID})\\.jsonl$`, "i");

export function piSessionIdFromPath(value: string): string | undefined {
  return PI_TRANSCRIPT.exec(baseName(value))?.[1];
}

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
  if (/^ses_[A-Za-z0-9_-]{1,252}$/.test(text))
    return { kind: "id", id: text, provider: "opencode" };
  for (const [provider, flag] of RESUME_FLAGS) {
    const prefix = flag.exec(text);
    if (!prefix) continue;
    const id = unquote(text.slice(prefix[0].length));
    if (PROVIDER_ID.test(id)) return { kind: "id", id, provider };
    if ((provider === "pi" || provider === "omp") && isAbsolutePath(id)) {
      const file = piSessionIdFromPath(id);
      if (file) return { kind: "path", path: id, id: file, provider };
    }
  }
  if (isAbsolutePath(text) && !/[\r\n]/.test(text)) {
    const name = baseName(text);
    const rollout = CODEX_ROLLOUT.exec(name);
    if (rollout)
      return { kind: "path", path: text, id: rollout[1]!.toLowerCase(), provider: "codex" };
    const segments = text.split(/[\\/]/);
    const pi = piSessionIdFromPath(name);
    if (pi) return { kind: "path", path: text, id: pi };
    const parent = segments.at(-2);
    if (name === "updates.jsonl" && parent && PROVIDER_ID.test(parent))
      return { kind: "path", path: text, id: parent, provider: "grok" };
    const conversation = segments.at(-4);
    if (
      name === "transcript.jsonl" &&
      segments.at(-3) === ".system_generated" &&
      segments.at(-2) === "logs" &&
      conversation &&
      PROVIDER_ID.test(conversation)
    )
      return { kind: "path", path: text, id: conversation, provider: "antigravity" };
    const transcript = CLAUDE_TRANSCRIPT.exec(name);
    if (transcript) {
      return {
        kind: "path",
        path: text,
        id: transcript[1]!.toLowerCase(),
        ...(segments.includes("agent-transcripts")
          ? { provider: "cursor" as const }
          : segments.includes(".factory")
            ? { provider: "droid" as const }
            : segments.includes("projects")
              ? { provider: "claudeAgent" as const }
              : {}),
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
