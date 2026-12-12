import {
  IsoDateTime,
  MIND_MEMORY_PROJECT_CAP,
  MIND_PROFILE_TEXT_MAX_CHARS,
  MIND_RECALL_CANDIDATE_MAX_ITEMS,
  MindJournalEntry,
  MindJournalOp,
  MindMemory,
  MindMemoryId,
  MindMemoryType,
  type MindProjectSettings,
  type MindProjectSettingsGetInput,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@synara/contracts";
import { Option, Schema, ServiceMap } from "effect";
import type { Effect } from "effect";

import type { PersistenceDecodeError, PersistenceSqlError } from "../Errors.ts";

export type MindRepositoryError = PersistenceSqlError | PersistenceDecodeError;

/** Per-run bound for the receipt retention sweep (see `pruneReceipts`). */
export const MIND_RECEIPT_PRUNE_MAX_ITEMS = 500;

/**
 * A stored mind memory: the persisted row (peak weight, decay anchor,
 * provenance) before any server-computed effective weight is derived from it.
 */
export const MindMemoryRow = Schema.Struct({
  memoryId: MindMemoryId,
  projectId: ProjectId,
  text: MindMemory.fields.text,
  type: MindMemoryType,
  textHash: Schema.String,
  peakWeight: MindMemory.fields.weight,
  accessCount: NonNegativeInt,
  pinned: Schema.Boolean,
  createdAt: IsoDateTime,
  lastAccessedAt: IsoDateTime,
  provenance: MindMemory.fields.provenance,
});
export type MindMemoryRow = typeof MindMemoryRow.Type;

/** An FTS candidate: the stored memory plus its raw (negative, lower-is-better) bm25 rank. */
export interface MindMemoryCandidate {
  readonly memory: MindMemoryRow;
  readonly bm25: number;
}

/** A durable operation receipt for retry idempotency (mind_operation_receipts row). */
export const MindReceiptRow = Schema.Struct({
  projectId: ProjectId,
  operationId: TrimmedNonEmptyString,
  op: Schema.String,
  resultJson: Schema.String,
  createdAt: IsoDateTime,
});
export type MindReceiptRow = typeof MindReceiptRow.Type;

export const InsertMindMemoryInput = MindMemoryRow;
export type InsertMindMemoryInput = typeof InsertMindMemoryInput.Type;

export const FindMindMemoryByTextHashInput = Schema.Struct({
  projectId: ProjectId,
  textHash: Schema.String,
});
export type FindMindMemoryByTextHashInput = typeof FindMindMemoryByTextHashInput.Type;

export const GetMindMemoryInput = Schema.Struct({
  memoryId: MindMemoryId,
});
export type GetMindMemoryInput = typeof GetMindMemoryInput.Type;

export const ListMindMemoriesInput = Schema.Struct({
  /** Omitted lists one global page across all projects. */
  projectId: Schema.optional(ProjectId),
  /** Exclude pinned and owner-reviewed rows before limiting the sweep. */
  unreviewedOnly: Schema.optional(Schema.Boolean),
  /** Scoring instant for the SQL effective-weight ranking (see `list`). */
  nowIso: IsoDateTime,
  // The list surface is bounded by the per-project cap: no unbounded reads.
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MIND_MEMORY_PROJECT_CAP })),
  ).pipe(Schema.withDecodingDefault(() => MIND_MEMORY_PROJECT_CAP)),
});
export type ListMindMemoriesInput = typeof ListMindMemoriesInput.Type;

export const SearchMindCandidatesInput = Schema.Struct({
  projectId: ProjectId,
  /** Prebuilt FTS5 MATCH expression; build it with {@link buildMindFtsMatchExpr}. */
  matchExpr: Schema.String,
  // Default stays the recall bound; the UI search widens to the project cap —
  // a project can never hold more rows, so its match total is a true count.
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MIND_MEMORY_PROJECT_CAP })),
  ).pipe(Schema.withDecodingDefault(() => MIND_RECALL_CANDIDATE_MAX_ITEMS)),
});
export type SearchMindCandidatesInput = typeof SearchMindCandidatesInput.Type;

export const SearchAllMindCandidatesInput = Schema.Struct({
  /** Omitted searches every project (the global Mind view). */
  projectId: Schema.optional(ProjectId),
  /** Prebuilt FTS5 MATCH expression; build it with {@link buildMindFtsMatchExpr}. */
  matchExpr: Schema.String,
  /** Scoring instant for the SQL effective-weight ranking. */
  nowIso: IsoDateTime,
  // One cap-sized global page; the true match total comes from
  // `countSearchMatches` so callers can label truncation honestly.
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MIND_MEMORY_PROJECT_CAP })),
  ).pipe(Schema.withDecodingDefault(() => MIND_MEMORY_PROJECT_CAP)),
});
export type SearchAllMindCandidatesInput = typeof SearchAllMindCandidatesInput.Type;

export const CountSearchMatchesInput = Schema.Struct({
  /** Prebuilt FTS5 MATCH expression; build it with {@link buildMindFtsMatchExpr}. */
  matchExpr: Schema.String,
});
export type CountSearchMatchesInput = typeof CountSearchMatchesInput.Type;

export const PruneMindReceiptsInput = Schema.Struct({
  projectId: ProjectId,
  /** Receipts created strictly before this instant are retention-eligible. */
  olderThanIso: IsoDateTime,
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MIND_RECEIPT_PRUNE_MAX_ITEMS })),
  ).pipe(Schema.withDecodingDefault(() => MIND_RECEIPT_PRUNE_MAX_ITEMS)),
});
export type PruneMindReceiptsInput = typeof PruneMindReceiptsInput.Type;

export const ApplyMindConfirmInput = Schema.Struct({
  memoryId: MindMemoryId,
  peakWeight: MindMemory.fields.weight,
  lastAccessedAt: IsoDateTime,
});
export type ApplyMindConfirmInput = typeof ApplyMindConfirmInput.Type;

export const SetMindMemoryPinnedInput = Schema.Struct({
  memoryId: MindMemoryId,
  pinned: Schema.Boolean,
  lastAccessedAt: Schema.optional(IsoDateTime),
});
export type SetMindMemoryPinnedInput = typeof SetMindMemoryPinnedInput.Type;

/**
 * Inline edit: new text/hash plus the resolved type (callers keep the old
 * type when no change was requested), and the fresh decay anchor. Peak
 * weight and access count are never touched by an edit.
 */
export const ApplyMindUpdateInput = Schema.Struct({
  memoryId: MindMemoryId,
  text: MindMemory.fields.text,
  type: MindMemoryType,
  textHash: Schema.String,
  lastAccessedAt: IsoDateTime,
});
export type ApplyMindUpdateInput = typeof ApplyMindUpdateInput.Type;

/** One text-revision row: hash evidence of an edit, never memory text. */
export const MindTextRevisionRow = Schema.Struct({
  memoryId: MindMemoryId,
  oldHash: Schema.String,
  newHash: Schema.String,
  actor: MindJournalEntry.fields.actor,
  createdAt: IsoDateTime,
});
export type MindTextRevisionRow = typeof MindTextRevisionRow.Type;

export const InsertMindRevisionInput = MindTextRevisionRow;
export type InsertMindRevisionInput = typeof InsertMindRevisionInput.Type;

/**
 * One project profile row: user-authored context with its own opt-in flag.
 * Lives in `mind_profiles`, never in `mind_memories`, so FTS, list, cap, and
 * sweep queries cannot see it by construction.
 */
export const MindProfileRow = Schema.Struct({
  projectId: Schema.NullOr(ProjectId),
  text: Schema.String.check(Schema.isMaxLength(MIND_PROFILE_TEXT_MAX_CHARS)),
  optedIn: Schema.Boolean,
  updatedAt: IsoDateTime,
});
export type MindProfileRow = typeof MindProfileRow.Type;

/** One profile text-revision row: hash evidence of a profile edit, never the text. */
export const MindProfileRevisionRow = Schema.Struct({
  projectId: Schema.NullOr(ProjectId),
  textHash: Schema.String,
  actor: MindJournalEntry.fields.actor,
  createdAt: IsoDateTime,
});
export type MindProfileRevisionRow = typeof MindProfileRevisionRow.Type;

export const GetMindProfileInput = Schema.Struct({
  projectId: Schema.NullOr(ProjectId),
});
export type GetMindProfileInput = typeof GetMindProfileInput.Type;

export const SetMindProfileInput = MindProfileRow;
export type SetMindProfileInput = typeof SetMindProfileInput.Type;

export const InsertMindProfileRevisionInput = MindProfileRevisionRow;
export type InsertMindProfileRevisionInput = typeof InsertMindProfileRevisionInput.Type;

export const ListMindProfileRevisionsInput = Schema.Struct({
  projectId: Schema.NullOr(ProjectId),
});
export type ListMindProfileRevisionsInput = typeof ListMindProfileRevisionsInput.Type;

export const ListMindJournalForMemoryInput = Schema.Struct({
  memoryId: MindMemoryId,
});
export type ListMindJournalForMemoryInput = typeof ListMindJournalForMemoryInput.Type;

export const ListMindRevisionsInput = Schema.Struct({
  memoryId: MindMemoryId,
});
export type ListMindRevisionsInput = typeof ListMindRevisionsInput.Type;

export const DeleteMindMemoryInput = Schema.Struct({
  memoryId: MindMemoryId,
  unreviewedOnly: Schema.optional(Schema.Boolean),
});
export type DeleteMindMemoryInput = typeof DeleteMindMemoryInput.Type;

export const AppendMindJournalInput = Schema.Struct({
  projectId: ProjectId,
  memoryId: MindMemoryId,
  op: MindJournalOp,
  actor: MindJournalEntry.fields.actor,
  threadId: Schema.NullOr(ThreadId),
  turnId: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
});
export type AppendMindJournalInput = typeof AppendMindJournalInput.Type;

export const FindMindJournalOpInput = Schema.Struct({
  memoryId: MindMemoryId,
  op: MindJournalOp,
  threadId: Schema.optional(Schema.NullOr(ThreadId)),
  turnId: Schema.NullOr(TrimmedNonEmptyString),
});
export type FindMindJournalOpInput = typeof FindMindJournalOpInput.Type;

export const CountMindMemoriesInput = Schema.Struct({
  /** Omitted counts across all projects. */
  projectId: Schema.optional(ProjectId),
});
export type CountMindMemoriesInput = typeof CountMindMemoriesInput.Type;

export const GetMindReceiptInput = Schema.Struct({
  projectId: ProjectId,
  operationId: TrimmedNonEmptyString,
});
export type GetMindReceiptInput = typeof GetMindReceiptInput.Type;

export const PutMindReceiptInput = MindReceiptRow;
export type PutMindReceiptInput = typeof PutMindReceiptInput.Type;

/**
 * Builds a safe FTS5 MATCH expression from raw user text: every whitespace
 * token is double-quoted (internal quotes doubled so they stay literal),
 * turned into a prefix query with a trailing `*`, and combined with OR.
 * Quoting neutralizes FTS5 operator syntax (`AND`, `OR`, `NOT`, `NEAR(...)`,
 * column filters), so user text can never inject match operators. OR keeps a
 * natural-language query useful when only some terms appear in a memory.
 */
export const buildMindFtsMatchExpr = (query: string): string =>
  query
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .map((token) => `"${token.replace(/"/g, '""')}"*`)
    .join(" OR ");

/**
 * Read guard for FTS5 candidate search: an expression with no letter or digit
 * (punctuation/quotes/whitespace only) can never match an indexed token, so
 * the caller returns [] without paying for an FTS parse. Letter- or
 * digit-bearing expressions — including CJK, which unicode61 accepts — still
 * query; FTS returns no rows for those, never throws.
 */
export const isFtsMatchExprQueryable = (matchExpr: string): boolean =>
  /[\p{L}\p{N}]/u.test(matchExpr);

export interface MindRepositoryShape {
  /**
   * Inserts a new memory row. The `UNIQUE (project_id, text_hash)` constraint
   * is honored, not bypassed: a duplicate insert fails, so dedupe surfaces as
   * a reinforce of the existing row (never a second row).
   */
  readonly insert: (
    input: InsertMindMemoryInput,
  ) => Effect.Effect<MindMemoryRow, MindRepositoryError>;
  readonly findByTextHash: (
    input: FindMindMemoryByTextHashInput,
  ) => Effect.Effect<Option.Option<MindMemoryRow>, MindRepositoryError>;
  readonly getById: (
    input: GetMindMemoryInput,
  ) => Effect.Effect<Option.Option<MindMemoryRow>, MindRepositoryError>;
  /**
   * One memory page ranked by effective weight in SQL (the formula mirrors
   * `effectiveWeight` in mind/scoring.ts; a parity test asserts both produce
   * the same order): one project when `projectId` is set, otherwise one
   * global page across all projects. Bounded to one project-cap page; the
   * true total comes from `count`. Poison rows are skipped, never fatal.
   */
  readonly list: (
    input: ListMindMemoriesInput,
  ) => Effect.Effect<ReadonlyArray<MindMemoryRow>, MindRepositoryError>;
  /** True total for the given scope — the denominator for the bounded `list` page. */
  readonly count: (input: CountMindMemoriesInput) => Effect.Effect<number, MindRepositoryError>;
  /**
   * FTS5 candidate fetch: joins `mind_memories` against `mind_memories_fts`
   * and returns rows with their raw bm25 rank (best first). The match
   * expression must come from {@link buildMindFtsMatchExpr}; it is always a
   * bound parameter, never concatenated SQL.
   */
  readonly searchCandidates: (
    input: SearchMindCandidatesInput,
  ) => Effect.Effect<ReadonlyArray<MindMemoryCandidate>, MindRepositoryError>;
  /**
   * Weight-ranked FTS5 candidate page: one query ranked by the same SQL
   * effective weight as `list`, scoped to one project or spanning every
   * project when `projectId` is omitted. For global searches pair with
   * `countSearchMatches` for the true match total; a scoped page can never
   * exceed the cap, so its length is already the true total.
   */
  readonly searchAllCandidates: (
    input: SearchAllMindCandidatesInput,
  ) => Effect.Effect<ReadonlyArray<MindMemoryCandidate>, MindRepositoryError>;
  /** True count of FTS5 matches across all projects — the denominator for the bounded `searchAllCandidates` page. */
  readonly countSearchMatches: (
    input: CountSearchMatchesInput,
  ) => Effect.Effect<number, MindRepositoryError>;
  /**
   * Whether the install recorded that this SQLite build ships no FTS5 module,
   * in which case the search index was never created and FTS queries answer
   * from the fallback. A database migrated before the marker existed reports
   * false: it holds the index, so no missing-index error ever reaches this
   * question.
   */
  readonly ftsIndexUnavailable: () => Effect.Effect<boolean>;
  /**
   * Reinforces a memory: sets the confirmed peak weight, resets the decay
   * anchor, and bumps the access count. Returns none if the memory is gone.
   */
  readonly applyConfirm: (
    input: ApplyMindConfirmInput,
  ) => Effect.Effect<Option.Option<MindMemoryRow>, MindRepositoryError>;
  readonly setPinned: (
    input: SetMindMemoryPinnedInput,
  ) => Effect.Effect<Option.Option<MindMemoryRow>, MindRepositoryError>;
  /**
   * Inline edit: sets text/type/hash, resets the decay anchor, leaves peak
   * weight and access count alone. Returns none if the memory is gone.
   */
  readonly applyUpdate: (
    input: ApplyMindUpdateInput,
  ) => Effect.Effect<Option.Option<MindMemoryRow>, MindRepositoryError>;
  /** Records hash-only revision evidence for an edit (never memory text). */
  readonly insertRevision: (
    input: InsertMindRevisionInput,
  ) => Effect.Effect<void, MindRepositoryError>;
  /** Every journal row for one memory, oldest first (op timeline, no text). */
  readonly listJournalForMemory: (
    input: ListMindJournalForMemoryInput,
  ) => Effect.Effect<ReadonlyArray<MindJournalEntry>, MindRepositoryError>;
  /** Every revision row for one memory, oldest first. */
  readonly listRevisions: (
    input: ListMindRevisionsInput,
  ) => Effect.Effect<ReadonlyArray<MindTextRevisionRow>, MindRepositoryError>;
  /**
   * The project's profile row, if one was ever saved. Profiles are keyed by
   * project only — no memory ids, no FTS, no cap accounting.
   */
  readonly getProfile: (
    input: GetMindProfileInput,
  ) => Effect.Effect<Option.Option<MindProfileRow>, MindRepositoryError>;
  /** Upserts the project's profile row (text + opt-in flag + timestamp). */
  readonly setProfile: (input: SetMindProfileInput) => Effect.Effect<void, MindRepositoryError>;
  readonly getProjectSettings: (
    input: MindProjectSettingsGetInput,
  ) => Effect.Effect<MindProjectSettings, MindRepositoryError>;
  readonly setProjectSettings: (
    input: MindProjectSettings,
  ) => Effect.Effect<void, MindRepositoryError>;
  /** Records hash-only revision evidence for a profile text change (never the text). */
  readonly insertProfileRevision: (
    input: InsertMindProfileRevisionInput,
  ) => Effect.Effect<void, MindRepositoryError>;
  /** Every profile revision row for one project, oldest first. */
  readonly listProfileRevisions: (
    input: ListMindProfileRevisionsInput,
  ) => Effect.Effect<ReadonlyArray<MindProfileRevisionRow>, MindRepositoryError>;
  /** Deletes a memory row (FTS sync trigger keeps the index in step). True when a row was deleted. */
  readonly deleteById: (
    input: DeleteMindMemoryInput,
  ) => Effect.Effect<boolean, MindRepositoryError>;
  /** Appends an op-only journal row. Journal rows never carry memory text. */
  readonly appendJournal: (
    input: AppendMindJournalInput,
  ) => Effect.Effect<void, MindRepositoryError>;
  /** Find an operation, scoped to the caller thread for agent retries. */
  readonly findJournalOp: (
    input: FindMindJournalOpInput,
  ) => Effect.Effect<Option.Option<MindJournalEntry>, MindRepositoryError>;
  readonly getReceipt: (
    input: GetMindReceiptInput,
  ) => Effect.Effect<Option.Option<MindReceiptRow>, MindRepositoryError>;
  /**
   * Records an operation receipt. Returns true when this call created the row;
   * false means the `(project_id, operation_id)` receipt already existed and
   * the caller should replay the recorded result instead of re-applying.
   */
  readonly putReceipt: (input: PutMindReceiptInput) => Effect.Effect<boolean, MindRepositoryError>;
  /**
   * Returns the number of old confirmation receipts removed, up to `limit`.
   * Only confirmations have a journal fallback for the exact memory and turn.
   */
  readonly pruneReceipts: (
    input: PruneMindReceiptsInput,
  ) => Effect.Effect<number, MindRepositoryError>;
}

export class MindRepository extends ServiceMap.Service<MindRepository, MindRepositoryShape>()(
  "synara/persistence/Services/MindRepository",
) {}
