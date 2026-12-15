import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Statement from "effect/unstable/sql/Statement";

import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import {
  OrchestrationProjectionSnapshotQueryLive,
  REQUIRED_SNAPSHOT_PROJECTORS,
} from "./ProjectionSnapshotQuery.ts";

/**
 * The shell snapshot memo is keyed on the projection cursors, three counts and the
 * `shell_snapshot_revision` counter (see `getShellSnapshot`). That is only sound
 * while every runtime write to a table the shell reads either moves a cursor in the
 * same transaction (the projection pipeline and its repositories), changes a counted
 * row set (the thread purge), bumps the counter (the triggers on import provenance
 * and the session activity pair), or runs inside repair, which invalidates the memo.
 *
 * This test derives the shell's tables from the SQL `getShellSnapshot` actually runs
 * and fails when a source file outside that set of writers issues an INSERT, UPDATE,
 * DELETE or REPLACE against one of them. A new writer has to choose: route through the
 * projectors, bump the counter, or invalidate the memo, and then join the list below
 * with its reason. Statements built from an interpolated table name are invisible to
 * a source scan; keep writes to shell tables literal.
 */

interface ShellWriter {
  /** Path under apps/server/src; a trailing slash allows the whole directory. */
  readonly path: string;
  /** The shell tables the file may write; omitted means any of them. */
  readonly tables?: ReadonlyArray<string>;
  readonly reason: string;
}

const SHELL_WRITERS: ReadonlyArray<ShellWriter> = [
  {
    path: "orchestration/Layers/ProjectionPipeline.ts",
    tables: ["projection_state", "projection_thread_messages", "project_import_origins"],
    reason:
      "rows and their cursor advance together. Moving an import also triggers a shell revision bump",
  },
  {
    path: "persistence/messageTextChunks.ts",
    tables: ["projection_thread_messages"],
    reason: "message text projection, run by the projection pipeline",
  },
  ...(
    [
      ["ProjectionProjects.ts", "projection_projects"],
      ["ProjectionSpaces.ts", "projection_spaces"],
      ["ProjectionState.ts", "projection_state"],
      ["ProjectionThreadActivities.ts", "projection_thread_activities"],
      ["ProjectionThreadMessages.ts", "projection_thread_messages"],
      ["ProjectionThreadSessions.ts", "projection_thread_sessions"],
      ["ProjectionThreads.ts", "projection_threads"],
      ["ProjectionTurns.ts", "projection_turns"],
    ] as const
  ).map(([file, table]) => ({
    path: `persistence/Layers/${file}`,
    tables: [table],
    reason:
      "projection repository, written by the projectors (touchLastActivity's activity " +
      "clamp bumps shell_snapshot_revision through its trigger)",
  })),
  {
    path: "profileStatsArchive.ts",
    tables: [
      "projection_thread_activities",
      "projection_thread_messages",
      "projection_thread_sessions",
      "projection_threads",
      "projection_turns",
    ],
    reason: "thread purge: deletes the thread row in the same transaction (thread count)",
  },
  {
    path: "persistence/projectImportRepository.ts",
    tables: ["project_import_origins"],
    reason: "import provenance: triggers bump shell_snapshot_revision on every write",
  },
  {
    path: "orchestration/Layers/OrchestrationEngine.ts",
    tables: ["projection_projects", "projection_spaces", "projection_state"],
    reason: "projection repair, run inside withShellSnapshotMemoSuspended",
  },
  {
    path: "orchestration/testing/",
    reason: "test harnesses, never part of a running server",
  },
  {
    path: "persistence/Migrations/",
    reason: "migrations run before the snapshot query layer is built",
  },
];

/** Tables the shell must keep reading; guards the derivation below against going blind. */
const KNOWN_SHELL_TABLES = [
  "project_import_origins",
  "projection_projects",
  "projection_spaces",
  "projection_state",
  "projection_thread_activities",
  "projection_thread_messages",
  "projection_thread_sessions",
  "projection_threads",
  "projection_turns",
  "shell_snapshot_revision",
];

const SERVER_SOURCE_ROOT = fileURLToPath(new URL("../../", import.meta.url));

function listSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return listSourceFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

/** Drops comment lines so prose about a write is not mistaken for one. */
function stripCommentLines(source: string): string {
  return source
    .split("\n")
    .filter((line) => {
      const trimmed = line.trimStart();
      return !trimmed.startsWith("//") && !trimmed.startsWith("*") && !trimmed.startsWith("/*");
    })
    .join("\n");
}

const WRITE_PATTERN =
  /\b(?:INSERT(?:\s+OR\s+[A-Z]+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+[A-Z]+)?|DELETE\s+FROM)\s+["`]?([A-Za-z_][A-Za-z0-9_]*)/g;

const READ_PATTERN = /\b(?:FROM|JOIN)\s+["`]?([A-Za-z_][A-Za-z0-9_]*)/gi;

const at = "2026-11-13T10:00:00.000Z";

const seedEveryShellPath = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects
    (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES ('writers-project', 'Writers', '/tmp/writers', '[]', ${at}, ${at})`;
  yield* sql`INSERT INTO projection_threads
    (thread_id, project_id, title, model_selection_json, created_at, updated_at)
    VALUES ('writers-thread', 'writers-project', 'Writers',
      '{"provider":"codex","model":"gpt-5"}', ${at}, ${at})`;
  // A running session makes the shell read background task activities.
  yield* sql`INSERT INTO projection_thread_sessions
    (thread_id, status, provider_name, runtime_mode, last_activity_at, updated_at)
    VALUES ('writers-thread', 'running', 'codex', 'full-access', ${at}, ${at})`;
  yield* sql`INSERT INTO projection_thread_messages
    (thread_id, message_id, turn_id, role, text, text_json, is_streaming, source, sequence,
     created_at, updated_at)
    VALUES ('writers-thread', 'writers-message', 'turn-1', 'assistant', 'Answer.', NULL, 0,
      'native', 1, ${at}, ${at})`;
  for (const projector of REQUIRED_SNAPSHOT_PROJECTORS) {
    yield* sql`INSERT INTO projection_state (projector, last_applied_sequence, updated_at)
      VALUES (${projector}, 4, ${at})`;
  }
});

it.layer(
  OrchestrationProjectionSnapshotQueryLive.pipe(
    Layer.provideMerge(SqlitePersistenceMemory),
    Layer.provideMerge(ServerSettingsService.layerTest()),
  ),
)("shell snapshot table writers", (it) => {
  it.effect("only the projection pipeline, purge, import, repair and migrations write them", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const query = yield* ProjectionSnapshotQuery;
      yield* seedEveryShellPath;

      const statements: string[] = [];
      const capture: Statement.Transformer = (statement) => {
        statements.push(statement.compile()[0]);
        return Effect.succeed(statement);
      };
      yield* Effect.gen(function* () {
        yield* query.getShellSnapshot();
        yield* query.getShellSnapshot({ includeLatestReplyPreview: true });
      }).pipe(Effect.provideService(Statement.CurrentTransformer, capture));

      const existingTables = new Set(
        (yield* sql<{ name: string }>`SELECT name FROM sqlite_master WHERE type = 'table'`).map(
          (row) => row.name,
        ),
      );
      const shellTables = new Set<string>();
      for (const statement of statements) {
        for (const match of statement.matchAll(READ_PATTERN)) {
          const table = match[1];
          if (table !== undefined && existingTables.has(table)) shellTables.add(table);
        }
      }
      for (const table of KNOWN_SHELL_TABLES) {
        assert.isTrue(shellTables.has(table), `the shell no longer reads ${table}`);
      }

      const violations: string[] = [];
      for (const file of listSourceFiles(SERVER_SOURCE_ROOT)) {
        const path = relative(SERVER_SOURCE_ROOT, file).split(sep).join("/");
        const writer = SHELL_WRITERS.find((candidate) =>
          candidate.path.endsWith("/") ? path.startsWith(candidate.path) : path === candidate.path,
        );
        const source = stripCommentLines(readFileSync(file, "utf8"));
        for (const match of source.matchAll(WRITE_PATTERN)) {
          const table = match[1];
          if (table === undefined || !shellTables.has(table)) continue;
          if (writer !== undefined && (writer.tables?.includes(table) ?? true)) continue;
          violations.push(`${path}: ${match[0].replace(/\s+/g, " ")}`);
        }
      }
      assert.deepEqual(
        violations,
        [],
        "A write to a table the shell snapshot reads must move a projection cursor, bump " +
          "shell_snapshot_revision or invalidate the memo; see getShellSnapshot",
      );
    }),
  );
});
