/**
 * Verifies that to-dos gain a status and labels without losing anything: every stored field
 * survives, the new status says what the stored state already said, and replaying the migration
 * never rewrites a status or labels set since, only a finished to-do left with an open status.
 */
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import migration from "./158_TodoStatusAndLabels.ts";

const at = "2026-12-14T00:00:00.000Z";

it.layer(NodeSqliteClient.layerMemory())("158_TodoStatusAndLabels", (it) => {
  it.effect("backfills status from what was stored and keeps later edits on replay", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 157 });
      const insert = (id: string, threadId: string | null, completedAt: string | null) => sql`
        INSERT INTO todos (todo_id, title, notes, priority, project_id, due_date, thread_id,
          delegation_base_turn_id, linked_at, completed_at, created_at, updated_at)
        VALUES (${id}, ${`Title ${id}`}, 'note', 'high', 'project-1', '2026-12-20', ${threadId},
          NULL, ${threadId === null ? null : at}, ${completedAt}, ${at}, ${at})
      `;
      yield* insert("open", null, null);
      yield* insert("handed-off", "thread-1", null);
      yield* insert("finished", null, at);
      yield* insert("finished-by-agent", "thread-2", at);
      const before = yield* sql`SELECT * FROM todos ORDER BY todo_id`;

      yield* runMigrations();

      const added = { labels_json: "[]" };
      const statusById: Record<string, string> = {
        open: "todo",
        "handed-off": "in_progress",
        finished: "done",
        "finished-by-agent": "done",
      };
      assert.deepStrictEqual(
        yield* sql`SELECT * FROM todos ORDER BY todo_id`,
        before.map((row) => ({ ...row, status: statusById[row.todo_id as string], ...added })),
      );

      yield* sql`UPDATE todos SET status = 'todo', labels_json = '["bug"]'
        WHERE todo_id = 'handed-off'`;
      yield* sql`UPDATE todos SET status = 'canceled' WHERE todo_id = 'finished'`;
      const edited = yield* sql`SELECT * FROM todos ORDER BY todo_id`;
      // As a build that knows no status leaves it: finished, but still to do.
      yield* sql`UPDATE todos SET status = 'todo' WHERE todo_id = 'finished-by-agent'`;
      yield* migration;
      assert.deepStrictEqual(yield* sql`SELECT * FROM todos ORDER BY todo_id`, edited);
    }),
  );
});
