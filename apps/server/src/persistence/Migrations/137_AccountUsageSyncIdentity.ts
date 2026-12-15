import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { columnExists } from "./schemaHelpers.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  if (!(yield* columnExists(sql, "account_usage_sync", "account_identity"))) {
    yield* sql`
      ALTER TABLE account_usage_sync
      ADD COLUMN account_identity TEXT
    `;
  }
});
