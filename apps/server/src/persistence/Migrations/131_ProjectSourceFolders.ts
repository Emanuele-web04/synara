import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(projection_projects)`;
  if (!columns.some((column) => column.name === "additional_folders_json")) {
    yield* sql`
      ALTER TABLE projection_projects
      ADD COLUMN additional_folders_json TEXT NOT NULL DEFAULT '[]'
    `;
  }
});
