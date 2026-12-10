import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import authAccessManagement from "./034_AuthAccessManagement.ts";
import remoteDeviceTrust from "./138_RemoteDeviceTrust.ts";
import authAccessOrigin from "./142_AuthAccessOrigin.ts";
import { columnExists } from "./schemaHelpers.ts";

// T3 Code replaced role with scopes in both tables. CREATE TABLE IF NOT EXISTS
// left those tables in place during import. Its credentials have no Synara role.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  let archived = false;
  for (const table of ["auth_pairing_links", "auth_sessions"] as const) {
    if ((yield* columnExists(sql, table, "scopes")) && !(yield* columnExists(sql, table, "role"))) {
      yield* sql`ALTER TABLE ${sql(table)} RENAME TO ${sql(`imported_scoped_${table}`)}`;
      // SQLite kept the index on the archived table. Free its name for the live one.
      yield* sql`DROP INDEX IF EXISTS ${sql(`idx_${table}_active`)}`;
      archived = true;
    }
  }
  if (archived) {
    yield* authAccessManagement;
    yield* remoteDeviceTrust;
    yield* authAccessOrigin;
  }
});
