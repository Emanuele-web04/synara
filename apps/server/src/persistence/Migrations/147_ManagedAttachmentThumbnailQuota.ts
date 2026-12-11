// Charge optional thumbnails to the same storage quota as the original.
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Effect from "effect/Effect";
import { columnExists } from "./schemaHelpers.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  if (!(yield* columnExists(sql, "managed_attachment_blobs", "thumbnail_bytes"))) {
    yield* sql`
      ALTER TABLE managed_attachment_blobs
      ADD COLUMN thumbnail_bytes INTEGER NOT NULL DEFAULT 0 CHECK (thumbnail_bytes >= 0)
    `;
  }
});
