import { describe, expect, it } from "vitest";

import {
  isRecommendedProjectImport,
  parseProjectImportQuery,
  PROJECT_IMPORT_RECENT_WINDOW_MS,
} from "./projectImport";

const CLAUDE_ID = "7f9c2f60-1111-4a2b-9c3d-8e5f6a7b8c9d";
const CODEX_ID = "019fbe83-572e-7092-a84e-5ba7285ca2c5";

describe("parseProjectImportQuery", () => {
  it.each([
    ["", { kind: "recent" }],
    ["   ", { kind: "recent" }],
    [CLAUDE_ID, { kind: "id", id: CLAUDE_ID }],
    [` "${CLAUDE_ID.toUpperCase()}" `, { kind: "id", id: CLAUDE_ID }],
    [`claude --resume ${CLAUDE_ID}`, { kind: "id", id: CLAUDE_ID, provider: "claudeAgent" }],
    [`claude -r ${CLAUDE_ID}`, { kind: "id", id: CLAUDE_ID, provider: "claudeAgent" }],
    [`claude --resume=${CLAUDE_ID}`, { kind: "id", id: CLAUDE_ID, provider: "claudeAgent" }],
    [
      `claude --model opus --resume '${CLAUDE_ID}' --verbose`,
      { kind: "id", id: CLAUDE_ID, provider: "claudeAgent" },
    ],
    [`codex resume ${CODEX_ID}`, { kind: "id", id: CODEX_ID, provider: "codex" }],
    [`codex --yolo resume ${CODEX_ID}`, { kind: "id", id: CODEX_ID, provider: "codex" }],
    [
      `/Users/me/.claude/projects/-Users-me-app/${CLAUDE_ID}.jsonl`,
      {
        kind: "path",
        path: `/Users/me/.claude/projects/-Users-me-app/${CLAUDE_ID}.jsonl`,
        id: CLAUDE_ID,
        provider: "claudeAgent",
      },
    ],
    [
      `'~/.codex/sessions/2026/09/01/rollout-2026-09-01T10-00-00-${CODEX_ID}.jsonl'`,
      {
        kind: "path",
        path: `~/.codex/sessions/2026/09/01/rollout-2026-09-01T10-00-00-${CODEX_ID}.jsonl`,
        id: CODEX_ID,
        provider: "codex",
      },
    ],
    [
      `C:\\Users\\me\\.claude\\projects\\C--app\\${CLAUDE_ID}.jsonl`,
      {
        kind: "path",
        path: `C:\\Users\\me\\.claude\\projects\\C--app\\${CLAUDE_ID}.jsonl`,
        id: CLAUDE_ID,
        provider: "claudeAgent",
      },
    ],
  ])("classifies %j", (query, expected) => {
    expect(parseProjectImportQuery(query)).toEqual(expected);
  });

  it.each([
    "Fix the login redirect",
    `claude --resume`,
    `${CLAUDE_ID}-suffix`,
    "/Users/me/projects/app",
    `/Users/me/notes/${CLAUDE_ID}.md`,
    `rm -rf / ${CLAUDE_ID}`,
  ])("treats %j as title text", (query) => {
    expect(parseProjectImportQuery(query)).toEqual({ kind: "title", text: query });
  });
});

describe("isRecommendedProjectImport", () => {
  const now = Date.parse("2026-11-30T12:00:00.000Z");
  const daysAgo = (days: number) => new Date(now - days * 24 * 60 * 60 * 1000).toISOString();

  it.each([
    {
      name: "recent with new conversations",
      lastActiveAt: daysAgo(2),
      threads: 5,
      imported: 1,
      expected: true,
    },
    {
      name: "exactly at the window edge",
      lastActiveAt: new Date(now - PROJECT_IMPORT_RECENT_WINDOW_MS).toISOString(),
      threads: 1,
      imported: 0,
      expected: true,
    },
    {
      name: "older than 30 days",
      lastActiveAt: daysAgo(31),
      threads: 5,
      imported: 0,
      expected: false,
    },
    {
      name: "recent but fully imported",
      lastActiveAt: daysAgo(1),
      threads: 3,
      imported: 3,
      expected: false,
    },
    {
      name: "a folder without conversations",
      lastActiveAt: null,
      threads: 0,
      imported: 0,
      expected: false,
    },
    {
      name: "an unreadable date",
      lastActiveAt: "not a date",
      threads: 2,
      imported: 0,
      expected: false,
    },
    {
      name: "a clock-skewed future date",
      lastActiveAt: daysAgo(-1),
      threads: 2,
      imported: 0,
      expected: true,
    },
  ])("$name → $expected", ({ lastActiveAt, threads, imported, expected }) => {
    expect(
      isRecommendedProjectImport(
        { lastActiveAt, threadCount: threads, importedCount: imported },
        now,
      ),
    ).toBe(expected);
  });
});
