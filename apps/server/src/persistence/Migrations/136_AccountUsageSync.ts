import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS account_usage_sync (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      watermark_minute TEXT,
      last_failure_at TEXT
    )
  `;

  yield* sql`
    INSERT OR IGNORE INTO account_usage_sync (id, watermark_minute, last_failure_at)
    VALUES (1, NULL, NULL)
  `;
});
