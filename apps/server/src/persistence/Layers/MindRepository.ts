import {
  IsoDateTime,
  MIND_MEMORY_PROJECT_CAP,
  MIND_RECALL_CANDIDATE_MAX_ITEMS,
  MindJournalEntry,
  MindMemoryId,
  MindMemoryType,
  MindProjectSettings,
  MindProjectSettingsGetInput,
  NonNegativeInt,
  ProjectId,
  ThreadId,
} from "@synara/contracts";
import { Effect, Layer, Option, Schema, Struct } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as SqlSchema from "effect/unstable/sql/SqlSchema";

import {
  toPersistenceDecodeCauseError,
  toPersistenceDecodeError,
  toPersistenceSqlError,
} from "../Errors.ts";
import {
  STABILITY_BASE_DAYS,
  STABILITY_PER_ACCESS_DAYS,
  TYPE_FACTORS,
} from "../../mind/scoring.ts";
import {
  ApplyMindConfirmInput,
  AppendMindJournalInput,
  ApplyMindUpdateInput,
  CountMindMemoriesInput,
  CountSearchMatchesInput,
  DeleteMindMemoryInput,
  FindMindJournalOpInput,
  FindMindMemoryByTextHashInput,
  GetMindMemoryInput,
  GetMindProfileInput,
  GetMindReceiptInput,
  InsertMindMemoryInput,
  InsertMindProfileRevisionInput,
  InsertMindRevisionInput,
  ListMindJournalForMemoryInput,
  ListMindMemoriesInput,
  ListMindProfileRevisionsInput,
  ListMindRevisionsInput,
  MindRepository,
  MindMemoryRow,
  MindProfileRow,
  MindProfileRevisionRow,
  MindTextRevisionRow,
  type MindMemoryCandidate,
  type MindRepositoryError,
  type MindRepositoryShape,
  PruneMindReceiptsInput,
  PutMindReceiptInput,
  SearchAllMindCandidatesInput,
  SearchMindCandidatesInput,
  SetMindMemoryPinnedInput,
  SetMindProfileInput,
  isFtsMatchExprQueryable,
} from "../Services/MindRepository.ts";

const MindMemoryDbRow = Schema.Struct({
  memoryId: MindMemoryId,
  projectId: ProjectId,
  text: Schema.String,
  type: MindMemoryType,
  textHash: Schema.String,
  peakWeight: Schema.Number,
  accessCount: NonNegativeInt,
  // SQLite stores booleans as 0/1 integers; converted in toMemory.
  pinned: Schema.Number,
  createdAt: IsoDateTime,
  lastAccessedAt: IsoDateTime,
  provenanceKind: Schema.Literals(["user", "agent"]),
  // Source columns carry no CHECK (providers and thread-id formats evolve),
  // so they decode as plain strings here. Domain validation happens in
  // `toMemory`, where a per-row failure is isolated instead of failing the
  // whole list read.
  sourceThreadId: Schema.NullOr(Schema.String),
  sourceProvider: Schema.NullOr(Schema.String),
});
type MindMemoryDbRow = typeof MindMemoryDbRow.Type;

// The FTS join returns the memory row columns flat, plus the bm25 rank.
const MindMemoryCandidateDbRow = MindMemoryDbRow.mapFields(Struct.assign({ bm25: Schema.Number }));

const MindJournalDbRow = Schema.Struct({
  projectId: ProjectId,
  memoryId: MindMemoryId,
  op: MindJournalEntry.fields.op,
  actor: Schema.String,
  threadId: Schema.NullOr(ThreadId),
  turnId: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
});
type MindJournalDbRow = typeof MindJournalDbRow.Type;

const MindRevisionDbRow = Schema.Struct({
  memoryId: MindMemoryId,
  oldHash: Schema.String,
  newHash: Schema.String,
  actor: Schema.String,
  createdAt: IsoDateTime,
});
type MindRevisionDbRow = typeof MindRevisionDbRow.Type;

// SQLite stores the opt-in flag as a 0/1 integer; converted in toProfile.
const MindProfileDbRow = Schema.Struct({
  projectId: Schema.NullOr(ProjectId),
  text: Schema.String,
  optedIn: Schema.Number,
  updatedAt: IsoDateTime,
});
type MindProfileDbRow = typeof MindProfileDbRow.Type;

const MindProfileRevisionDbRow = Schema.Struct({
  projectId: Schema.NullOr(ProjectId),
  textHash: Schema.String,
  actor: Schema.String,
  createdAt: IsoDateTime,
});
type MindProfileRevisionDbRow = typeof MindProfileRevisionDbRow.Type;

const MindReceiptDbRow = Schema.Struct({
  projectId: ProjectId,
  operationId: Schema.String,
  op: Schema.String,
  resultJson: Schema.String,
  createdAt: IsoDateTime,
});

const decodeMemoryRow = Schema.decodeUnknownEffect(MindMemoryRow);
const decodeJournalEntry = Schema.decodeUnknownEffect(MindJournalEntry);
const decodeProfileRow = Schema.decodeUnknownEffect(MindProfileRow);

/** Decodes the raw DB row into the domain row (pinned 0/1 → boolean, provenance reassembled). */
const toMemory = (row: MindMemoryDbRow) =>
  decodeMemoryRow({
    memoryId: row.memoryId,
    projectId: row.projectId,
    text: row.text,
    type: row.type,
    textHash: row.textHash,
    peakWeight: row.peakWeight,
    accessCount: row.accessCount,
    pinned: row.pinned === 1,
    createdAt: row.createdAt,
    lastAccessedAt: row.lastAccessedAt,
    // Rows written before the provenance backfill can carry agent kind with
    // partial sources. Degrade those to user provenance (same rule as the
    // migration) so one inconsistent row never fails the whole list.
    provenance:
      row.provenanceKind === "agent" && row.sourceThreadId !== null && row.sourceProvider !== null
        ? { kind: "agent", threadId: row.sourceThreadId, provider: row.sourceProvider }
        : { kind: "user" },
  }).pipe(Effect.mapError(toPersistenceDecodeError("MindRepository.memoryRowToDomain")));

const toMemoryOption = (
  row: Option.Option<MindMemoryDbRow>,
): Effect.Effect<Option.Option<MindMemoryRow>, MindRepositoryError> =>
  Option.match(row, {
    onNone: () => Effect.succeed(Option.none()),
    onSome: (memoryRow) => Effect.map(toMemory(memoryRow), Option.some),
  });

/**
 * One corrupt row must never fail a whole list read (legacy corruption,
 * manual DB edits). Decode each row independently and drop the failures; the
 * service layer reconciles the shown rows against the table count and logs
 * the skip with shown/total counts.
 */
const toMemorySafe = (row: MindMemoryDbRow): Effect.Effect<MindMemoryRow | undefined, never> =>
  toMemory(row).pipe(Effect.option, Effect.map(Option.getOrUndefined));

const toMemoryListSafe = (
  rows: ReadonlyArray<MindMemoryDbRow>,
): Effect.Effect<ReadonlyArray<MindMemoryRow>, never> =>
  Effect.forEach(rows, toMemorySafe, { concurrency: "unbounded" }).pipe(
    Effect.map((decoded) => decoded.filter((row) => row !== undefined)),
  );

const toCandidate = (row: typeof MindMemoryCandidateDbRow.Type) =>
  toMemory(row).pipe(Effect.map((memory): MindMemoryCandidate => ({ memory, bm25: row.bm25 })));

const toCandidateSafe = (
  row: typeof MindMemoryCandidateDbRow.Type,
): Effect.Effect<MindMemoryCandidate | undefined, never> =>
  toCandidate(row).pipe(Effect.option, Effect.map(Option.getOrUndefined));

const toJournalEntryOption = (
  row: Option.Option<MindJournalDbRow>,
): Effect.Effect<Option.Option<MindJournalEntry>, MindRepositoryError> =>
  Option.match(row, {
    onNone: () => Effect.succeed(Option.none()),
    onSome: (journalRow) => Effect.map(toJournalEntry(journalRow), Option.some),
  });

// Journal actors round-trip as 'agent:<provider>' | 'user:ui' (plan 05 §6.1).
const encodeJournalActor = (actor: MindJournalEntry["actor"]): string =>
  actor.kind === "agent" ? `agent:${actor.provider}` : "user:ui";

const decodeMindActor = Schema.decodeUnknownSync(MindJournalEntry.fields.actor);
// Journal actors round-trip as 'agent:<provider>' | 'user:ui'. Anything else —
// including an unrecognized provider literal — falls back to the user actor:
// one hand-edited actor string must not poison a whole journal or revision row.
const decodeJournalActor = (actor: string): MindJournalEntry["actor"] => {
  const candidate =
    actor === "user:ui" || !actor.startsWith("agent:")
      ? { kind: "user" }
      : { kind: "agent", provider: actor.slice("agent:".length) };
  try {
    return decodeMindActor(candidate);
  } catch {
    return { kind: "user" };
  }
};

const toJournalEntry = (row: MindJournalDbRow) =>
  decodeJournalEntry({
    projectId: row.projectId,
    memoryId: row.memoryId,
    op: row.op,
    actor: decodeJournalActor(row.actor),
    threadId: row.threadId,
    turnId: row.turnId,
    createdAt: row.createdAt,
  }).pipe(Effect.mapError(toPersistenceDecodeError("MindRepository.journalRowToDomain")));

const toRevisionSafe = (row: MindRevisionDbRow): MindTextRevisionRow => ({
  memoryId: row.memoryId,
  oldHash: row.oldHash,
  newHash: row.newHash,
  actor: decodeJournalActor(row.actor),
  createdAt: row.createdAt,
});

/** Decodes the raw profile row into the domain row (opted_in 0/1 → boolean). */
const toProfile = (row: MindProfileDbRow) =>
  decodeProfileRow({
    projectId: row.projectId,
    text: row.text,
    optedIn: row.optedIn === 1,
    updatedAt: row.updatedAt,
  }).pipe(Effect.mapError(toPersistenceDecodeError("MindRepository.profileRowToDomain")));

const toProfileOption = (
  row: Option.Option<MindProfileDbRow>,
): Effect.Effect<Option.Option<MindProfileRow>, MindRepositoryError> =>
  Option.match(row, {
    onNone: () => Effect.succeed(Option.none()),
    onSome: (profileRow) => Effect.map(toProfile(profileRow), Option.some),
  });

const toProfileRevisionSafe = (row: MindProfileRevisionDbRow): MindProfileRevisionRow => ({
  projectId: row.projectId,
  textHash: row.textHash,
  actor: decodeJournalActor(row.actor),
  createdAt: row.createdAt,
});

const makeMindRepository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const insertMemoryRow = SqlSchema.findOneOption({
    Request: InsertMindMemoryInput,
    Result: MindMemoryDbRow,
    execute: ({
      memoryId,
      projectId,
      text,
      type,
      textHash,
      peakWeight,
      accessCount,
      pinned,
      createdAt,
      lastAccessedAt,
      provenance,
    }) =>
      sql`
        INSERT INTO mind_memories (
          id,
          project_id,
          text,
          type,
          text_hash,
          peak_weight,
          access_count,
          pinned,
          created_at,
          last_accessed_at,
          provenance_kind,
          source_thread_id,
          source_provider
        )
        VALUES (
          ${memoryId},
          ${projectId},
          ${text},
          ${type},
          ${textHash},
          ${peakWeight},
          ${accessCount},
          ${pinned ? 1 : 0},
          ${createdAt},
          ${lastAccessedAt},
          ${provenance.kind},
          ${provenance.kind === "agent" ? provenance.threadId : null},
          ${provenance.kind === "agent" ? provenance.provider : null}
        )
        RETURNING
          id AS "memoryId",
          project_id AS "projectId",
          text,
          type,
          text_hash AS "textHash",
          peak_weight AS "peakWeight",
          access_count AS "accessCount",
          pinned,
          created_at AS "createdAt",
          last_accessed_at AS "lastAccessedAt",
          provenance_kind AS "provenanceKind",
          source_thread_id AS "sourceThreadId",
          source_provider AS "sourceProvider"
      `,
  });

  const findMemoryByTextHashRow = SqlSchema.findOneOption({
    Request: FindMindMemoryByTextHashInput,
    Result: MindMemoryDbRow,
    execute: ({ projectId, textHash }) =>
      sql`
        SELECT
          id AS "memoryId",
          project_id AS "projectId",
          text,
          type,
          text_hash AS "textHash",
          peak_weight AS "peakWeight",
          access_count AS "accessCount",
          pinned,
          created_at AS "createdAt",
          last_accessed_at AS "lastAccessedAt",
          provenance_kind AS "provenanceKind",
          source_thread_id AS "sourceThreadId",
          source_provider AS "sourceProvider"
        FROM mind_memories
        WHERE project_id = ${projectId}
          AND text_hash = ${textHash}
      `,
  });

  const getMemoryRow = SqlSchema.findOneOption({
    Request: GetMindMemoryInput,
    Result: MindMemoryDbRow,
    execute: ({ memoryId }) =>
      sql`
        SELECT
          id AS "memoryId",
          project_id AS "projectId",
          text,
          type,
          text_hash AS "textHash",
          peak_weight AS "peakWeight",
          access_count AS "accessCount",
          pinned,
          created_at AS "createdAt",
          last_accessed_at AS "lastAccessedAt",
          provenance_kind AS "provenanceKind",
          source_thread_id AS "sourceThreadId",
          source_provider AS "sourceProvider"
        FROM mind_memories
        WHERE id = ${memoryId}
      `,
  });

  // SQL mirror of effectiveWeight() in mind/scoring.ts: pinned rows rank at
  // their clamped peak, unpinned rows decay exponentially by idle days over a
  // stability window scaled by type. peak_weight and access_count are
  // CHECK-constrained to [0,1] and >= 0, so the clamp is redundant here.
  // Constants are single-sourced; a parity test asserts the SQL order equals
  // the TypeScript order.
  const typeFactorSql = sql.literal(
    `CASE m.type ${Object.entries(TYPE_FACTORS)
      .map(([type, factor]) => `WHEN '${type}' THEN ${factor}`)
      .join(" ")} ELSE 1 END`,
  );
  // Callers must alias the memory table as `m` so this fragment stays valid
  // when the query joins the FTS shadow table.
  const effectiveWeightSql = (nowIso: string) => sql`
    CASE
      WHEN m.pinned = 1 THEN m.peak_weight
      ELSE m.peak_weight * exp(
        -MAX(0.0, julianday(${nowIso}) - julianday(m.last_accessed_at))
        / ((${STABILITY_BASE_DAYS} + ${STABILITY_PER_ACCESS_DAYS} * MAX(0, m.access_count)) * ${typeFactorSql})
      )
    END
  `;

  // An edit or affirmation leaves the original agent provenance intact.
  // Check the same evidence when selecting sweep candidates and when deleting.
  const unreviewedMemory = sql`
    m.pinned = 0 AND m.provenance_kind = 'agent'
    AND m.source_thread_id IS NOT NULL AND m.source_provider IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM mind_text_revisions
      WHERE memory_id = m.id AND actor = 'user:ui'
    )
    AND NOT EXISTS (
      SELECT 1 FROM mind_journal
      WHERE memory_id = m.id AND op IN ('remember', 'confirm') AND actor = 'user:ui'
    )
  `;

  const listMemoryRows = SqlSchema.findAll({
    Request: ListMindMemoriesInput,
    Result: MindMemoryDbRow,
    execute: ({ projectId, nowIso, limit, unreviewedOnly }) =>
      sql`
        SELECT
          m.id AS "memoryId",
          m.project_id AS "projectId",
          m.text AS "text",
          m.type AS "type",
          m.text_hash AS "textHash",
          m.peak_weight AS "peakWeight",
          m.access_count AS "accessCount",
          m.pinned AS "pinned",
          m.created_at AS "createdAt",
          m.last_accessed_at AS "lastAccessedAt",
          m.provenance_kind AS "provenanceKind",
          m.source_thread_id AS "sourceThreadId",
          m.source_provider AS "sourceProvider"
        FROM mind_memories AS m
        WHERE ${projectId === undefined ? sql`1` : sql`m.project_id = ${projectId}`}
        ${unreviewedOnly ? sql`AND ${unreviewedMemory}` : sql``}
        ORDER BY ${effectiveWeightSql(nowIso)} DESC, m.id ASC
        LIMIT ${limit ?? MIND_MEMORY_PROJECT_CAP}
      `,
  });

  const searchCandidateRows = SqlSchema.findAll({
    Request: SearchMindCandidatesInput,
    Result: MindMemoryCandidateDbRow,
    execute: ({ projectId, matchExpr, limit }) =>
      sql`
        SELECT
          m.id AS "memoryId",
          m.project_id AS "projectId",
          m.text AS "text",
          m.type AS "type",
          m.text_hash AS "textHash",
          m.peak_weight AS "peakWeight",
          m.access_count AS "accessCount",
          m.pinned AS "pinned",
          m.created_at AS "createdAt",
          m.last_accessed_at AS "lastAccessedAt",
          m.provenance_kind AS "provenanceKind",
          m.source_thread_id AS "sourceThreadId",
          m.source_provider AS "sourceProvider",
          bm25(mind_memories_fts) AS "bm25"
        FROM mind_memories_fts
        JOIN mind_memories AS m ON m.rowid = mind_memories_fts.rowid
        WHERE mind_memories_fts MATCH ${matchExpr}
          AND m.project_id = ${projectId}
        ORDER BY bm25(mind_memories_fts) ASC, m.id ASC
        LIMIT ${limit ?? MIND_RECALL_CANDIDATE_MAX_ITEMS}
      `,
  });

  const applyConfirmRow = SqlSchema.findOneOption({
    Request: ApplyMindConfirmInput,
    Result: MindMemoryDbRow,
    execute: ({ memoryId, peakWeight, lastAccessedAt }) =>
      sql`
        UPDATE mind_memories
        SET peak_weight = ${peakWeight},
            access_count = access_count + 1,
            last_accessed_at = ${lastAccessedAt}
        WHERE id = ${memoryId}
        RETURNING
          id AS "memoryId",
          project_id AS "projectId",
          text,
          type,
          text_hash AS "textHash",
          peak_weight AS "peakWeight",
          access_count AS "accessCount",
          pinned,
          created_at AS "createdAt",
          last_accessed_at AS "lastAccessedAt",
          provenance_kind AS "provenanceKind",
          source_thread_id AS "sourceThreadId",
          source_provider AS "sourceProvider"
      `,
  });

  const setPinnedRow = SqlSchema.findOneOption({
    Request: SetMindMemoryPinnedInput,
    Result: MindMemoryDbRow,
    execute: ({ memoryId, pinned, lastAccessedAt }) =>
      sql`
        UPDATE mind_memories
        SET pinned = ${pinned ? 1 : 0},
            last_accessed_at = COALESCE(${lastAccessedAt ?? null}, last_accessed_at)
        WHERE id = ${memoryId}
        RETURNING
          id AS "memoryId",
          project_id AS "projectId",
          text,
          type,
          text_hash AS "textHash",
          peak_weight AS "peakWeight",
          access_count AS "accessCount",
          pinned,
          created_at AS "createdAt",
          last_accessed_at AS "lastAccessedAt",
          provenance_kind AS "provenanceKind",
          source_thread_id AS "sourceThreadId",
          source_provider AS "sourceProvider"
      `,
  });

  const applyUpdateRow = SqlSchema.findOneOption({
    Request: ApplyMindUpdateInput,
    Result: MindMemoryDbRow,
    execute: ({ memoryId, text, type, textHash, lastAccessedAt }) =>
      sql`
        UPDATE mind_memories
        SET text = ${text},
            type = ${type},
            text_hash = ${textHash},
            last_accessed_at = ${lastAccessedAt}
        WHERE id = ${memoryId}
        RETURNING
          id AS "memoryId",
          project_id AS "projectId",
          text,
          type,
          text_hash AS "textHash",
          peak_weight AS "peakWeight",
          access_count AS "accessCount",
          pinned,
          created_at AS "createdAt",
          last_accessed_at AS "lastAccessedAt",
          provenance_kind AS "provenanceKind",
          source_thread_id AS "sourceThreadId",
          source_provider AS "sourceProvider"
      `,
  });

  const insertRevisionRow = SqlSchema.void({
    Request: InsertMindRevisionInput,
    execute: ({ memoryId, oldHash, newHash, actor, createdAt }) =>
      sql`
        INSERT INTO mind_text_revisions (
          memory_id,
          old_hash,
          new_hash,
          actor,
          created_at
        )
        VALUES (
          ${memoryId},
          ${oldHash},
          ${newHash},
          ${encodeJournalActor(actor)},
          ${createdAt}
        )
      `,
  });

  const listJournalForMemoryRows = SqlSchema.findAll({
    Request: ListMindJournalForMemoryInput,
    Result: MindJournalDbRow,
    execute: ({ memoryId }) =>
      sql`
        SELECT
          project_id AS "projectId",
          memory_id AS "memoryId",
          op,
          actor,
          thread_id AS "threadId",
          turn_id AS "turnId",
          created_at AS "createdAt"
        FROM mind_journal
        WHERE memory_id = ${memoryId}
        ORDER BY created_at ASC, id ASC
      `,
  });

  const listRevisionRows = SqlSchema.findAll({
    Request: ListMindRevisionsInput,
    Result: MindRevisionDbRow,
    execute: ({ memoryId }) =>
      sql`
        SELECT
          memory_id AS "memoryId",
          old_hash AS "oldHash",
          new_hash AS "newHash",
          actor,
          created_at AS "createdAt"
        FROM mind_text_revisions
        WHERE memory_id = ${memoryId}
        ORDER BY created_at ASC, id ASC
      `,
  });

  const deleteMemoryRow = SqlSchema.findAll({
    Request: DeleteMindMemoryInput,
    Result: Schema.Struct({ memoryId: MindMemoryId }),
    execute: ({ memoryId, unreviewedOnly }) =>
      sql`
        DELETE FROM mind_memories AS m
        WHERE id = ${memoryId}
          ${unreviewedOnly ? sql`AND ${unreviewedMemory}` : sql``}
        RETURNING id AS "memoryId"
      `,
  });

  const appendJournalRow = SqlSchema.void({
    Request: AppendMindJournalInput,
    execute: ({ projectId, memoryId, op, actor, threadId, turnId, createdAt }) =>
      sql`
        INSERT INTO mind_journal (
          project_id,
          memory_id,
          op,
          actor,
          thread_id,
          turn_id,
          created_at
        )
        VALUES (
          ${projectId},
          ${memoryId},
          ${op},
          ${encodeJournalActor(actor)},
          ${threadId},
          ${turnId},
          ${createdAt}
        )
      `,
  });

  const findJournalRow = SqlSchema.findOneOption({
    Request: FindMindJournalOpInput,
    Result: MindJournalDbRow,
    execute: ({ memoryId, op, threadId, turnId }) =>
      sql`
        SELECT
          project_id AS "projectId",
          memory_id AS "memoryId",
          op,
          actor,
          thread_id AS "threadId",
          turn_id AS "turnId",
          created_at AS "createdAt"
        FROM mind_journal
        WHERE memory_id = ${memoryId}
          AND op = ${op}
          ${threadId === undefined ? sql`` : sql`AND thread_id IS ${threadId}`}
          AND (
            (${turnId} IS NULL AND turn_id IS NULL)
            OR turn_id = ${turnId}
          )
        ORDER BY id ASC
        LIMIT 1
      `,
  });

  const countMemoryRows = SqlSchema.findAll({
    Request: CountMindMemoriesInput,
    Result: Schema.Struct({ count: Schema.Number }),
    execute: ({ projectId }) =>
      sql`
        SELECT COUNT(*) AS "count"
        FROM mind_memories AS m
        ${projectId === undefined ? sql`` : sql`WHERE m.project_id = ${projectId}`}
      `,
  });

  const getReceiptRow = SqlSchema.findOneOption({
    Request: GetMindReceiptInput,
    Result: MindReceiptDbRow,
    execute: ({ projectId, operationId }) =>
      sql`
        SELECT
          project_id AS "projectId",
          operation_id AS "operationId",
          op,
          result_json AS "resultJson",
          created_at AS "createdAt"
        FROM mind_operation_receipts
        WHERE project_id = ${projectId}
          AND operation_id = ${operationId}
      `,
  });

  const putReceiptRow = SqlSchema.findAll({
    Request: PutMindReceiptInput,
    Result: Schema.Struct({ operationId: Schema.String }),
    execute: ({ projectId, operationId, op, resultJson, createdAt }) =>
      sql`
        INSERT OR IGNORE INTO mind_operation_receipts (
          project_id,
          operation_id,
          op,
          result_json,
          created_at
        )
        VALUES (
          ${projectId},
          ${operationId},
          ${op},
          ${resultJson},
          ${createdAt}
        )
        RETURNING operation_id AS "operationId"
      `,
  });

  const insert: MindRepositoryShape["insert"] = (input) =>
    insertMemoryRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.insert:insert")),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              toPersistenceDecodeCauseError("MindRepository.insert:missingRow")(
                new Error("Mind memory was not found after insert."),
              ),
            ),
          onSome: toMemory,
        }),
      ),
    );

  const findByTextHash: MindRepositoryShape["findByTextHash"] = (input) =>
    findMemoryByTextHashRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.findByTextHash:query")),
      Effect.flatMap(toMemoryOption),
    );

  const getById: MindRepositoryShape["getById"] = (input) =>
    getMemoryRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.getById:query")),
      Effect.flatMap(toMemoryOption),
    );

  const list: MindRepositoryShape["list"] = (input) =>
    listMemoryRows(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.list:query")),
      Effect.flatMap(toMemoryListSafe),
    );

  const count: MindRepositoryShape["count"] = (input) =>
    countMemoryRows(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.count:query")),
      Effect.map((rows) => rows[0]?.count ?? 0),
    );

  const searchCandidates: MindRepositoryShape["searchCandidates"] = (input) => {
    // No indexable token (empty, punctuation/quotes-only) is not valid FTS5
    // syntax for a useful search; no tokens means no candidates, never a throw.
    if (!isFtsMatchExprQueryable(input.matchExpr)) {
      return Effect.succeed([]);
    }
    return searchCandidateRows(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.searchCandidates:query")),
      Effect.flatMap((rows) =>
        Effect.forEach(rows, toCandidateSafe, { concurrency: "unbounded" }).pipe(
          Effect.map((candidates) => candidates.filter((candidate) => candidate !== undefined)),
        ),
      ),
    );
  };

  const searchAllCandidateRows = SqlSchema.findAll({
    Request: SearchAllMindCandidatesInput,
    Result: MindMemoryCandidateDbRow,
    execute: ({ projectId, matchExpr, nowIso, limit }) =>
      sql`
        SELECT
          m.id AS "memoryId",
          m.project_id AS "projectId",
          m.text AS "text",
          m.type AS "type",
          m.text_hash AS "textHash",
          m.peak_weight AS "peakWeight",
          m.access_count AS "accessCount",
          m.pinned AS "pinned",
          m.created_at AS "createdAt",
          m.last_accessed_at AS "lastAccessedAt",
          m.provenance_kind AS "provenanceKind",
          m.source_thread_id AS "sourceThreadId",
          m.source_provider AS "sourceProvider",
          bm25(mind_memories_fts) AS "bm25"
        FROM mind_memories_fts
        JOIN mind_memories AS m ON m.rowid = mind_memories_fts.rowid
        WHERE mind_memories_fts MATCH ${matchExpr}
        ${projectId === undefined ? sql`` : sql`AND m.project_id = ${projectId}`}
        ORDER BY ${effectiveWeightSql(nowIso)} DESC, m.id ASC
        LIMIT ${limit ?? MIND_MEMORY_PROJECT_CAP}
      `,
  });

  const searchAllCandidates: MindRepositoryShape["searchAllCandidates"] = (input) => {
    if (!isFtsMatchExprQueryable(input.matchExpr)) {
      return Effect.succeed([]);
    }
    return searchAllCandidateRows(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.searchAllCandidates:query")),
      Effect.flatMap((rows) =>
        Effect.forEach(rows, toCandidateSafe, { concurrency: "unbounded" }).pipe(
          Effect.map((candidates) => candidates.filter((candidate) => candidate !== undefined)),
        ),
      ),
    );
  };

  const countSearchMatchRows = SqlSchema.findAll({
    Request: CountSearchMatchesInput,
    Result: Schema.Struct({ count: Schema.Number }),
    execute: ({ matchExpr }) =>
      // The FTS shadow table is trigger-synced to mind_memories, so the match
      // count needs no join.
      sql`
        SELECT COUNT(*) AS "count"
        FROM mind_memories_fts
        WHERE mind_memories_fts MATCH ${matchExpr}
      `,
  });

  const countSearchMatches: MindRepositoryShape["countSearchMatches"] = (input) => {
    if (!isFtsMatchExprQueryable(input.matchExpr)) {
      return Effect.succeed(0);
    }
    return countSearchMatchRows(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.countSearchMatches:query")),
      Effect.map((rows) => rows[0]?.count ?? 0),
    );
  };

  const ftsIndexUnavailable: MindRepositoryShape["ftsIndexUnavailable"] = () =>
    // Tolerant on purpose: a database migrated before the capability table
    // existed simply has no marker, which is "not recorded", never an error.
    sql<{ readonly enabled: number }>`
      SELECT enabled FROM mind_capabilities WHERE name = 'fts5'
    `.pipe(
      Effect.map((rows) => rows[0]?.enabled === 0),
      Effect.orElseSucceed(() => false),
    );

  const applyConfirm: MindRepositoryShape["applyConfirm"] = (input) =>
    applyConfirmRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.applyConfirm:update")),
      Effect.flatMap(toMemoryOption),
    );

  const applyUpdate: MindRepositoryShape["applyUpdate"] = (input) =>
    applyUpdateRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.applyUpdate:update")),
      Effect.flatMap(toMemoryOption),
    );

  const insertRevision: MindRepositoryShape["insertRevision"] = (input) =>
    insertRevisionRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.insertRevision:insert")),
    );

  // One corrupt journal row must not fail a whole history read: decode each
  // row independently and drop the failures, mirroring the list poison-row rule.
  const listJournalForMemory: MindRepositoryShape["listJournalForMemory"] = (input) =>
    listJournalForMemoryRows(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.listJournalForMemory:query")),
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) => Effect.option(toJournalEntry(row)), {
          concurrency: "unbounded",
        }).pipe(
          Effect.map((decoded) =>
            decoded.flatMap((option) => (Option.isSome(option) ? [option.value] : [])),
          ),
        ),
      ),
    );

  const listRevisions: MindRepositoryShape["listRevisions"] = (input) =>
    listRevisionRows(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.listRevisions:query")),
      Effect.map((rows) => rows.map(toRevisionSafe)),
    );

  const getProjectSettingsRow = SqlSchema.findOneOption({
    Request: MindProjectSettingsGetInput,
    Result: Schema.Struct({ enabled: Schema.Literals([0, 1]) }),
    execute: ({ projectId }) =>
      sql`SELECT enabled FROM mind_project_settings WHERE project_id = ${projectId}`,
  });

  const setProjectSettingsRow = SqlSchema.void({
    Request: MindProjectSettings,
    execute: ({ projectId, enabled }) =>
      sql`INSERT INTO mind_project_settings (project_id, enabled)
          VALUES (${projectId}, ${enabled ? 1 : 0})
          ON CONFLICT (project_id) DO UPDATE SET enabled = excluded.enabled`,
  });

  const getProjectSettings: MindRepositoryShape["getProjectSettings"] = (input) =>
    getProjectSettingsRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.getProjectSettings:query")),
      Effect.map((row) => ({
        projectId: input.projectId,
        enabled: Option.isSome(row) && row.value.enabled === 1,
      })),
    );

  const setProjectSettings: MindRepositoryShape["setProjectSettings"] = (input) =>
    setProjectSettingsRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.setProjectSettings:upsert")),
    );

  // Empty strings cannot be ProjectIds. Only owner-written shared profiles use this key.
  const getProfileRow = SqlSchema.findOneOption({
    Request: GetMindProfileInput,
    Result: MindProfileDbRow,
    execute: ({ projectId }) =>
      sql`
        SELECT
          NULLIF(project_id, '') AS "projectId",
          text,
          opted_in AS "optedIn",
          updated_at AS "updatedAt"
        FROM mind_profiles
        WHERE project_id = ${projectId ?? ""}
      `,
  });

  const setProfileRow = SqlSchema.void({
    Request: SetMindProfileInput,
    execute: ({ projectId, text, optedIn, updatedAt }) =>
      sql`
        INSERT INTO mind_profiles (project_id, text, opted_in, updated_at)
        VALUES (${projectId ?? ""}, ${text}, ${optedIn ? 1 : 0}, ${updatedAt})
        ON CONFLICT (project_id) DO UPDATE
        SET text = excluded.text,
            opted_in = excluded.opted_in,
            updated_at = excluded.updated_at
      `,
  });

  const insertProfileRevisionRow = SqlSchema.void({
    Request: InsertMindProfileRevisionInput,
    execute: ({ projectId, textHash, actor, createdAt }) =>
      sql`
        INSERT INTO mind_profile_revisions (project_id, text_hash, actor, created_at)
        VALUES (${projectId ?? ""}, ${textHash}, ${encodeJournalActor(actor)}, ${createdAt})
      `,
  });

  const listProfileRevisionRows = SqlSchema.findAll({
    Request: ListMindProfileRevisionsInput,
    Result: MindProfileRevisionDbRow,
    execute: ({ projectId }) =>
      sql`
        SELECT
          NULLIF(project_id, '') AS "projectId",
          text_hash AS "textHash",
          actor,
          created_at AS "createdAt"
        FROM mind_profile_revisions
        WHERE project_id = ${projectId ?? ""}
        ORDER BY created_at ASC, id ASC
      `,
  });

  const getProfile: MindRepositoryShape["getProfile"] = (input) =>
    getProfileRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.getProfile:query")),
      Effect.flatMap(toProfileOption),
    );

  const setProfile: MindRepositoryShape["setProfile"] = (input) =>
    setProfileRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.setProfile:upsert")),
    );

  const insertProfileRevision: MindRepositoryShape["insertProfileRevision"] = (input) =>
    insertProfileRevisionRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.insertProfileRevision:insert")),
    );

  const listProfileRevisions: MindRepositoryShape["listProfileRevisions"] = (input) =>
    listProfileRevisionRows(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.listProfileRevisions:query")),
      Effect.map((rows) => rows.map(toProfileRevisionSafe)),
    );

  const setPinned: MindRepositoryShape["setPinned"] = (input) =>
    setPinnedRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.setPinned:update")),
      Effect.flatMap(toMemoryOption),
    );

  const deleteById: MindRepositoryShape["deleteById"] = (input) =>
    deleteMemoryRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.deleteById:delete")),
      Effect.map((rows) => rows.length > 0),
    );

  const appendJournal: MindRepositoryShape["appendJournal"] = (input) =>
    appendJournalRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.appendJournal:insert")),
    );

  const findJournalOp: MindRepositoryShape["findJournalOp"] = (input) =>
    findJournalRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.findJournalOp:query")),
      Effect.flatMap(toJournalEntryOption),
    );

  const getReceipt: MindRepositoryShape["getReceipt"] = (input) =>
    getReceiptRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.getReceipt:query")),
    );

  const putReceipt: MindRepositoryShape["putReceipt"] = (input) =>
    putReceiptRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.putReceipt:insert")),
      Effect.map((rows) => rows.length > 0),
    );

  const pruneReceiptRows = SqlSchema.findAll({
    Request: PruneMindReceiptsInput,
    Result: Schema.Struct({ operationId: Schema.String }),
    execute: ({ projectId, olderThanIso, limit }) =>
      sql`
        DELETE FROM mind_operation_receipts
        WHERE rowid IN (
          SELECT r.rowid
          FROM mind_operation_receipts AS r
          WHERE r.project_id = ${projectId}
            AND r.created_at < ${olderThanIso}
            AND r.op = 'confirm'
            AND EXISTS (
              SELECT 1
              FROM mind_journal AS j
              WHERE j.project_id = r.project_id
                AND j.memory_id = json_extract(
                  CASE WHEN json_valid(r.result_json) THEN r.result_json END, '$.memoryId'
                )
                AND j.op = r.op
                AND r.operation_id IN (
                  'confirm:' || j.turn_id || ':' || j.memory_id,
                  'confirm:' || j.turn_id || ':' || json_array(j.thread_id, j.memory_id)
                )
            )
          ORDER BY r.created_at ASC
          LIMIT ${limit}
        )
        RETURNING operation_id AS "operationId"
      `,
  });

  const pruneReceipts: MindRepositoryShape["pruneReceipts"] = (input) =>
    pruneReceiptRows(input).pipe(
      Effect.mapError(toPersistenceSqlError("MindRepository.pruneReceipts:delete")),
      Effect.map((rows) => rows.length),
    );

  return {
    insert,
    findByTextHash,
    getById,
    list,
    count,
    searchCandidates,
    searchAllCandidates,
    countSearchMatches,
    ftsIndexUnavailable,
    applyConfirm,
    applyUpdate,
    insertRevision,
    listJournalForMemory,
    listRevisions,
    getProfile,
    setProfile,
    getProjectSettings,
    setProjectSettings,
    insertProfileRevision,
    listProfileRevisions,
    setPinned,
    deleteById,
    appendJournal,
    findJournalOp,

    getReceipt,
    putReceipt,
    pruneReceipts,
  } satisfies MindRepositoryShape;
});

export const MindRepositoryLive = Layer.effect(MindRepository, makeMindRepository);
