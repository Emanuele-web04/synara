// FILE: MateRepository.ts (layer)
// Purpose: SQLite implementation of MateRepository over the migration 148, 149 and 150 tables.
// Layer: Persistence layer

import {
  MateApprovalRuleKind,
  MateAutonomy,
  MateDelegationState,
  MateKind,
  MateMascot,
  MatePinnedSkill,
  MateScope,
  MateSettings,
  DEFAULT_MATE_SETTINGS,
  HubWorkSourceMessage,
  ProjectId,
  ThreadId,
} from "@synara/contracts";
import { Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import {
  MateRepository,
  MateRepositoryError,
  type MateApprovalRuleRecord,
  type MateDelegationRecord,
  type MateProfileRecord,
  type MateReactionRecord,
  type MateRepositoryShape,
} from "../Services/MateRepository";

const storageError = (cause: unknown) =>
  cause instanceof MateRepositoryError
    ? cause
    : new MateRepositoryError({ message: "Could not persist Mates data.", code: "storage", cause });

const decodeJson = <S extends Schema.Top>(schema: S) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema));

const decodeMascot = decodeJson(MateMascot);
// The legacy scope JSON reader ignores extra fields, so no migration is needed for the variant.
const decodeProfileScope = decodeJson(
  Schema.Struct({ ...MateScope.fields, mascotVariant: Schema.optional(Schema.String) }),
);
const decodeSkills = decodeJson(Schema.Array(MatePinnedSkill));
const decodeSources = decodeJson(Schema.Array(HubWorkSourceMessage));
const decodeChain = decodeJson(Schema.Array(ProjectId));
const decodeTaskIds = decodeJson(Schema.Array(Schema.String));
const decodeSettings = decodeJson(MateSettings);
const decodeKind = Schema.decodeUnknownEffect(MateKind);
const decodeAutonomy = Schema.decodeUnknownEffect(MateAutonomy);
const decodeState = Schema.decodeUnknownEffect(MateDelegationState);
const decodeRuleKind = Schema.decodeUnknownEffect(MateApprovalRuleKind);

interface ProfileRow {
  readonly projectId: string;
  readonly kind: string;
  readonly role: string;
  readonly mascotShape: string;
  readonly mascotColor: string;
  readonly scopeJson: string;
  readonly autonomy: string;
  readonly pinnedSkillsJson: string;
  readonly pinned: number;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface DelegationRow {
  readonly delegationId: string;
  readonly requestId: string;
  readonly rootId: string;
  readonly depth: number;
  readonly chainJson: string;
  readonly fromProjectId: string;
  readonly fromThreadId: string;
  readonly fromTurnId: string | null;
  readonly toProjectId: string;
  readonly toThreadId: string;
  readonly messageId: string;
  readonly brief: string;
  readonly sourceMessagesJson: string;
  readonly humanRooted: number;
  readonly state: string;
  readonly resultSummary: string | null;
  readonly taskIdsJson: string;
  readonly reportedAt: string | null;
  readonly reportMessageId: string | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly settledAt: string | null;
  readonly updatedAt: string;
}

const decodeProfile = (row: ProfileRow) =>
  Effect.gen(function* () {
    const { mascotVariant, ...scope } = yield* decodeProfileScope(row.scopeJson);
    const shape =
      row.mascotShape === "circle" && mascotVariant === "heart" ? "heart" : row.mascotShape;
    return {
      projectId: ProjectId.makeUnsafe(row.projectId),
      kind: yield* decodeKind(row.kind),
      role: row.role,
      mascot: yield* decodeMascot(JSON.stringify({ shape, color: row.mascotColor })),
      scope,
      autonomy: yield* decodeAutonomy(row.autonomy),
      pinnedSkills: yield* decodeSkills(row.pinnedSkillsJson),
      pinned: row.pinned === 1,
      revision: row.revision,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    } satisfies MateProfileRecord;
  });

const decodeDelegation = (row: DelegationRow) =>
  Effect.gen(function* () {
    return {
      id: row.delegationId,
      requestId: row.requestId,
      rootId: row.rootId,
      depth: row.depth,
      chain: yield* decodeChain(row.chainJson),
      fromMateId: ProjectId.makeUnsafe(row.fromProjectId),
      fromThreadId: ThreadId.makeUnsafe(row.fromThreadId),
      fromTurnId: row.fromTurnId,
      toMateId: ProjectId.makeUnsafe(row.toProjectId),
      toThreadId: ThreadId.makeUnsafe(row.toThreadId),
      messageId: row.messageId,
      brief: row.brief,
      sourceMessages: yield* decodeSources(row.sourceMessagesJson),
      humanRooted: row.humanRooted === 1,
      state: yield* decodeState(row.state),
      resultSummary: row.resultSummary,
      taskIds: yield* decodeTaskIds(row.taskIdsJson),
      reportedAt: row.reportedAt,
      reportMessageId: row.reportMessageId,
      createdAt: row.createdAt,
      startedAt: row.startedAt,
      settledAt: row.settledAt,
      updatedAt: row.updatedAt,
    } satisfies MateDelegationRecord;
  });

const first = <A>(rows: readonly A[]) => rows[0] ?? null;

// A worker can belong to the same project. Only the coordinator owns the Mate chat.
export const makeMateCoordinatorLookup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return (threadId: ThreadId) =>
    sql`
      SELECT 1 FROM project_agent_configs config
      JOIN mate_profiles mate ON mate.project_id = config.project_id
      WHERE config.coordinator_thread_id = ${threadId}
      LIMIT 1
    `.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.mapError(storageError),
    );
});

export const makeMateRepository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const profileColumns = sql`
    project_id AS "projectId", kind, role, mascot_shape AS "mascotShape",
    mascot_color AS "mascotColor", scope_json AS "scopeJson", autonomy,
    pinned_skills_json AS "pinnedSkillsJson", pinned, revision, created_at AS "createdAt",
    updated_at AS "updatedAt"
  `;
  const delegationColumns = sql`
    delegation_id AS "delegationId", request_id AS "requestId", root_id AS "rootId", depth,
    chain_json AS "chainJson", from_project_id AS "fromProjectId",
    from_thread_id AS "fromThreadId", from_turn_id AS "fromTurnId",
    to_project_id AS "toProjectId", to_thread_id AS "toThreadId", message_id AS "messageId",
    brief, source_messages_json AS "sourceMessagesJson", human_rooted AS "humanRooted", state,
    result_summary AS "resultSummary", task_ids_json AS "taskIdsJson",
    reported_at AS "reportedAt", report_message_id AS "reportMessageId", created_at AS "createdAt", started_at AS "startedAt",
    settled_at AS "settledAt", updated_at AS "updatedAt"
  `;
  const profiles = (rows: readonly ProfileRow[]) => Effect.forEach(rows, decodeProfile);
  const delegations = (rows: readonly DelegationRow[]) => Effect.forEach(rows, decodeDelegation);

  const writeDelegation = (record: MateDelegationRecord, mode: "insert" | "upsert") => {
    const values = sql`(
      ${record.id}, ${record.requestId}, ${record.rootId}, ${record.depth},
      ${JSON.stringify(record.chain)}, ${record.fromMateId}, ${record.fromThreadId},
      ${record.fromTurnId}, ${record.toMateId}, ${record.toThreadId}, ${record.messageId},
      ${record.brief}, ${JSON.stringify(record.sourceMessages)}, ${record.humanRooted ? 1 : 0},
      ${record.state}, ${record.resultSummary}, ${JSON.stringify(record.taskIds)},
      ${record.reportedAt}, ${record.reportMessageId}, ${record.createdAt}, ${record.startedAt},
      ${record.settledAt},
      ${record.updatedAt}
    )`;
    const columns = sql`(
      delegation_id, request_id, root_id, depth, chain_json, from_project_id, from_thread_id,
      from_turn_id, to_project_id, to_thread_id, message_id, brief, source_messages_json,
      human_rooted, state, result_summary, task_ids_json, reported_at, report_message_id,
      created_at, started_at,
      settled_at, updated_at
    )`;
    return mode === "insert"
      ? sql`INSERT INTO mate_delegations ${columns} VALUES ${values}
          ON CONFLICT (delegation_id) DO NOTHING`
      : sql`INSERT INTO mate_delegations ${columns} VALUES ${values}
          ON CONFLICT (delegation_id) DO UPDATE SET
            state = excluded.state, result_summary = excluded.result_summary,
            task_ids_json = excluded.task_ids_json, reported_at = excluded.reported_at,
            report_message_id = excluded.report_message_id,
            started_at = excluded.started_at, settled_at = excluded.settled_at,
            updated_at = excluded.updated_at`;
  };

  const repository: MateRepositoryShape = {
    getProfile: (projectId) =>
      sql<ProfileRow>`SELECT ${profileColumns} FROM mate_profiles WHERE project_id = ${projectId}`.pipe(
        Effect.flatMap(profiles),
        Effect.map(first),
        Effect.mapError(storageError),
      ),
    getMainProfile: () =>
      sql<ProfileRow>`SELECT ${profileColumns} FROM mate_profiles WHERE kind = 'main'`.pipe(
        Effect.flatMap(profiles),
        Effect.map(first),
        Effect.mapError(storageError),
      ),
    listProfiles: () =>
      sql<ProfileRow>`
        SELECT ${profileColumns} FROM mate_profiles
        ORDER BY CASE kind WHEN 'main' THEN 0 ELSE 1 END, created_at, project_id
      `.pipe(Effect.flatMap(profiles), Effect.mapError(storageError)),
    upsertProfile: (profile) => {
      // Older builds must be able to decode every mascot to load the Mate list.
      const heart = profile.mascot.shape === "heart";
      const shape = heart ? "circle" : profile.mascot.shape;
      const scope = heart ? { ...profile.scope, mascotVariant: "heart" } : profile.scope;
      return sql`
        INSERT INTO mate_profiles (
          project_id, kind, role, mascot_shape, mascot_color, scope_json, autonomy,
          pinned_skills_json, pinned, revision, created_at, updated_at
        ) VALUES (
          ${profile.projectId}, ${profile.kind}, ${profile.role}, ${shape},
          ${profile.mascot.color}, ${JSON.stringify(scope)}, ${profile.autonomy},
          ${JSON.stringify(profile.pinnedSkills)}, ${profile.pinned ? 1 : 0}, ${profile.revision},
          ${profile.createdAt}, ${profile.updatedAt}
        )
        ON CONFLICT (project_id) DO UPDATE SET
          role = excluded.role, mascot_shape = excluded.mascot_shape,
          mascot_color = excluded.mascot_color, scope_json = excluded.scope_json,
          autonomy = excluded.autonomy, pinned_skills_json = excluded.pinned_skills_json,
          pinned = excluded.pinned, revision = excluded.revision,
          updated_at = excluded.updated_at
      `.pipe(Effect.asVoid, Effect.mapError(storageError));
    },
    deleteProfile: (projectId) =>
      sql`DELETE FROM mate_profiles WHERE project_id = ${projectId}`.pipe(
        Effect.asVoid,
        Effect.mapError(storageError),
      ),

    insertDelegation: (record) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const existing = yield* repository.getDelegation(record.id);
            if (existing) return { record: existing, inserted: false };
            yield* writeDelegation(record, "insert");
            return { record, inserted: true };
          }),
        )
        .pipe(Effect.mapError(storageError)),
    saveDelegation: (record) =>
      writeDelegation(record, "upsert").pipe(Effect.asVoid, Effect.mapError(storageError)),
    stageDelegationReport: ({ delegationIds, messageId }) =>
      sql`
        UPDATE mate_delegations
        SET report_message_id = ${messageId}
        WHERE delegation_id IN ${sql.in(delegationIds)}
          AND report_message_id IS NULL AND reported_at IS NULL
      `.pipe(Effect.asVoid, Effect.mapError(storageError)),
    acknowledgeDelegationReport: ({ messageId, reportedAt }) =>
      sql`
        UPDATE mate_delegations
        SET reported_at = ${reportedAt}, updated_at = ${reportedAt}
        WHERE report_message_id = ${messageId} AND reported_at IS NULL
      `.pipe(Effect.asVoid, Effect.mapError(storageError)),
    getDelegation: (id) =>
      sql<DelegationRow>`
        SELECT ${delegationColumns} FROM mate_delegations WHERE delegation_id = ${id}
      `.pipe(Effect.flatMap(delegations), Effect.map(first), Effect.mapError(storageError)),
    getDelegationByMessage: (messageId) =>
      sql<DelegationRow>`
        SELECT ${delegationColumns} FROM mate_delegations WHERE message_id = ${messageId}
      `.pipe(Effect.flatMap(delegations), Effect.map(first), Effect.mapError(storageError)),
    listRecentDelegations: (limit) =>
      sql<DelegationRow>`
        SELECT ${delegationColumns} FROM mate_delegations
        WHERE settled_at IS NULL OR reported_at IS NULL
        UNION
        SELECT * FROM (
          SELECT ${delegationColumns} FROM mate_delegations
          WHERE settled_at IS NOT NULL
          ORDER BY settled_at DESC LIMIT ${limit}
        )
        ORDER BY "createdAt" DESC
      `.pipe(Effect.flatMap(delegations), Effect.mapError(storageError)),
    listActiveDelegations: () =>
      sql<DelegationRow>`
        SELECT ${delegationColumns} FROM mate_delegations
        WHERE settled_at IS NULL OR reported_at IS NULL
        ORDER BY created_at
      `.pipe(Effect.flatMap(delegations), Effect.mapError(storageError)),
    listDelegationsByRequesterTurn: (input) =>
      (input.fromTurnId === null
        ? sql<DelegationRow>`
            SELECT ${delegationColumns} FROM mate_delegations
            WHERE from_thread_id = ${input.fromThreadId} AND from_turn_id IS NULL
            ORDER BY created_at`
        : sql<DelegationRow>`
            SELECT ${delegationColumns} FROM mate_delegations
            WHERE from_thread_id = ${input.fromThreadId} AND from_turn_id = ${input.fromTurnId}
            ORDER BY created_at`
      ).pipe(Effect.flatMap(delegations), Effect.mapError(storageError)),
    listDelegationsFromThread: (input) =>
      sql<DelegationRow>`
        SELECT ${delegationColumns} FROM mate_delegations
        WHERE from_thread_id = ${input.fromThreadId} AND created_at >= ${input.since}
        ORDER BY created_at
      `.pipe(Effect.flatMap(delegations), Effect.mapError(storageError)),
    listDelegationsByReportMessage: (messageId) =>
      sql<DelegationRow>`
        SELECT ${delegationColumns} FROM mate_delegations
        WHERE report_message_id = ${messageId} ORDER BY created_at
      `.pipe(Effect.flatMap(delegations), Effect.mapError(storageError)),
    listDelegationsByRequest: (requestId) =>
      sql<DelegationRow>`
        SELECT ${delegationColumns} FROM mate_delegations
        WHERE request_id = ${requestId} ORDER BY created_at
      `.pipe(Effect.flatMap(delegations), Effect.mapError(storageError)),

    listReactions: () =>
      sql<{
        readonly threadId: string;
        readonly messageId: string;
        readonly emoji: string;
        readonly createdAt: string;
      }>`
        SELECT thread_id AS "threadId", message_id AS "messageId", emoji, created_at AS "createdAt"
        FROM mate_message_reactions
        ORDER BY thread_id, message_id, created_at, rowid
      `.pipe(
        Effect.map((rows) =>
          rows.map(
            (row): MateReactionRecord => ({ ...row, threadId: ThreadId.makeUnsafe(row.threadId) }),
          ),
        ),
        Effect.mapError(storageError),
      ),
    getMessageReactions: (input) =>
      sql<{ readonly emoji: string }>`
        SELECT emoji FROM mate_message_reactions
        WHERE thread_id = ${input.threadId} AND message_id = ${input.messageId}
        ORDER BY created_at, rowid
      `.pipe(
        Effect.map((rows) => rows.map((row) => row.emoji)),
        Effect.mapError(storageError),
      ),
    addReaction: (record) =>
      sql`
        INSERT INTO mate_message_reactions (thread_id, message_id, emoji, created_at)
        VALUES (${record.threadId}, ${record.messageId}, ${record.emoji}, ${record.createdAt})
        ON CONFLICT (thread_id, message_id, emoji) DO NOTHING
      `.pipe(Effect.asVoid, Effect.mapError(storageError)),
    removeReaction: (input) =>
      sql`
        DELETE FROM mate_message_reactions
        WHERE thread_id = ${input.threadId} AND message_id = ${input.messageId}
          AND emoji = ${input.emoji}
      `.pipe(Effect.asVoid, Effect.mapError(storageError)),
    deleteReactionsForThread: (threadId) =>
      sql`DELETE FROM mate_message_reactions WHERE thread_id = ${threadId}`.pipe(
        Effect.asVoid,
        Effect.mapError(storageError),
      ),

    getReadMark: (projectId) =>
      sql<{ readonly readAt: string; readonly markedUnread: number }>`
        SELECT read_at AS "readAt", marked_unread AS "markedUnread"
        FROM mate_read_marks WHERE project_id = ${projectId}
      `.pipe(
        Effect.map((rows) => {
          const row = rows[0];
          return row
            ? { projectId, readAt: row.readAt, markedUnread: row.markedUnread === 1 }
            : null;
        }),
        Effect.mapError(storageError),
      ),
    putReadMark: (record) =>
      sql`
        INSERT INTO mate_read_marks (project_id, read_at, marked_unread)
        VALUES (${record.projectId}, ${record.readAt}, ${record.markedUnread ? 1 : 0})
        ON CONFLICT (project_id) DO UPDATE SET
          read_at = excluded.read_at, marked_unread = excluded.marked_unread
      `.pipe(Effect.asVoid, Effect.mapError(storageError)),
    deleteReadMark: (projectId) =>
      sql`DELETE FROM mate_read_marks WHERE project_id = ${projectId}`.pipe(
        Effect.asVoid,
        Effect.mapError(storageError),
      ),

    getMemoryCaptureCursor: (projectId) =>
      sql<{
        readonly messageId: string;
        readonly messageCreatedAt: string;
        readonly reviewedAt: string;
      }>`
        SELECT message_id AS "messageId", message_created_at AS "messageCreatedAt",
          reviewed_at AS "reviewedAt"
        FROM mate_memory_capture WHERE project_id = ${projectId}
      `.pipe(
        Effect.map((rows) => {
          const row = rows[0];
          return row ? { projectId, ...row } : null;
        }),
        Effect.mapError(storageError),
      ),
    putMemoryCaptureCursor: (record) =>
      sql`
        INSERT INTO mate_memory_capture (project_id, message_id, message_created_at, reviewed_at)
        VALUES (${record.projectId}, ${record.messageId}, ${record.messageCreatedAt},
          ${record.reviewedAt})
        ON CONFLICT (project_id) DO UPDATE SET
          message_id = excluded.message_id,
          message_created_at = excluded.message_created_at,
          reviewed_at = excluded.reviewed_at
      `.pipe(Effect.asVoid, Effect.mapError(storageError)),
    deleteMemoryCaptureCursor: (projectId) =>
      sql`DELETE FROM mate_memory_capture WHERE project_id = ${projectId}`.pipe(
        Effect.asVoid,
        Effect.mapError(storageError),
      ),

    listRules: (projectId) =>
      sql<{ readonly kind: string; readonly command: string; readonly createdAt: string }>`
        SELECT request_kind AS "kind", command, created_at AS "createdAt"
        FROM mate_approval_rules WHERE project_id = ${projectId}
        ORDER BY created_at, rowid
      `.pipe(
        Effect.flatMap((rows) =>
          Effect.forEach(rows, (row) =>
            decodeRuleKind(row.kind).pipe(
              Effect.map(
                (kind): MateApprovalRuleRecord => ({
                  projectId,
                  kind,
                  command: row.command,
                  createdAt: row.createdAt,
                }),
              ),
            ),
          ),
        ),
        Effect.mapError(storageError),
      ),
    hasRule: (input) =>
      sql<{ readonly found: number }>`
        SELECT 1 AS "found" FROM mate_approval_rules
        WHERE project_id = ${input.projectId} AND request_kind = ${input.kind}
          AND command = ${input.command}
      `.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(storageError),
      ),
    addRule: (record) =>
      sql`
        INSERT INTO mate_approval_rules (project_id, request_kind, command, created_at)
        VALUES (${record.projectId}, ${record.kind}, ${record.command}, ${record.createdAt})
        ON CONFLICT (project_id, request_kind, command) DO NOTHING
      `.pipe(Effect.asVoid, Effect.mapError(storageError)),
    removeRule: (input) =>
      sql`
        DELETE FROM mate_approval_rules
        WHERE project_id = ${input.projectId} AND request_kind = ${input.kind}
          AND command = ${input.command}
      `.pipe(Effect.asVoid, Effect.mapError(storageError)),
    deleteRulesForMate: (projectId) =>
      sql`DELETE FROM mate_approval_rules WHERE project_id = ${projectId}`.pipe(
        Effect.asVoid,
        Effect.mapError(storageError),
      ),

    getSettings: () =>
      Effect.gen(function* () {
        const rows = yield* sql<{
          readonly settingsJson: string;
        }>`SELECT settings_json AS "settingsJson" FROM mate_settings WHERE id = 1`;
        const row = rows[0];
        if (!row) return DEFAULT_MATE_SETTINGS;
        // Unknown or damaged rows fall back to the defaults instead of breaking SynMate.
        return yield* decodeSettings(row.settingsJson).pipe(
          Effect.orElseSucceed(() => DEFAULT_MATE_SETTINGS),
        );
      }).pipe(Effect.mapError(storageError)),
    putSettings: (settings) =>
      sql`
        INSERT INTO mate_settings (id, settings_json, updated_at)
        VALUES (1, ${JSON.stringify(settings)}, ${new Date().toISOString()})
        ON CONFLICT (id) DO UPDATE SET
          settings_json = excluded.settings_json, updated_at = excluded.updated_at
      `.pipe(Effect.asVoid, Effect.mapError(storageError)),
  };
  return repository;
});

export const MateRepositoryLive = Layer.effect(MateRepository, makeMateRepository);
