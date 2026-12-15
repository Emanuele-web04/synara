// FILE: 154_AutomationWatchGate.ts
// Purpose: Adds the additive heartbeat watch gate (a built-in check Synara runs before waking the
//          model) and the gate's last observed state. Null on every existing row: no gate.

import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { columnExists } from "./schemaHelpers.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  if (!(yield* columnExists(sql, "automation_definitions", "watch_gate_json"))) {
    yield* sql`
      ALTER TABLE automation_definitions
      ADD COLUMN watch_gate_json TEXT
    `;
  }
  if (!(yield* columnExists(sql, "automation_definitions", "watch_gate_state_json"))) {
    yield* sql`
      ALTER TABLE automation_definitions
      ADD COLUMN watch_gate_state_json TEXT
    `;
  }
});
