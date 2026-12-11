// FILE: 150_SynMateApprovalRules.ts
// Purpose: Mates (Stable with Alto, Beta label) approval rules: the user's "Always allow for <mate>" on a command
//          approval. One row per mate and exact command (trimmed, nothing else); a later request
//          of the same command in that mate's chat or task threads is approved once without
//          asking. Purely additive, so Stable ignores it safely.
// Layer: Persistence migration

import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // `project_id` is the mate (its Hub's project id). `request_kind` names the provider approval
  // the rule answers: only command execution, never file writes, network, MCP or anything else.
  yield* sql`
    CREATE TABLE IF NOT EXISTS mate_approval_rules (
      project_id TEXT NOT NULL,
      request_kind TEXT NOT NULL CHECK (request_kind = 'command'),
      command TEXT NOT NULL CHECK (length(command) > 0),
      created_at TEXT NOT NULL,
      PRIMARY KEY (project_id, request_kind, command)
    )
  `;
});
