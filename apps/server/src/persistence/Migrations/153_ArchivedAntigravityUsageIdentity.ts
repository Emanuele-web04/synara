// Persists only the local deduplication digest when an Antigravity chat is purged.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { columnExists } from "./schemaHelpers.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  if (!(yield* columnExists(sql, "profile_stats_deleted_tokens", "antigravity_session_digest"))) {
    yield* sql`ALTER TABLE profile_stats_deleted_tokens ADD COLUMN antigravity_session_digest TEXT`;
  }
  if (!(yield* columnExists(sql, "usage_analytics_deleted_tokens", "antigravity_session_digest"))) {
    yield* sql`ALTER TABLE usage_analytics_deleted_tokens ADD COLUMN antigravity_session_digest TEXT`;
  }
});
