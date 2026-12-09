import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { expect, it } from "vitest";

import {
  migrationBackupProvenancePath,
  migrationRecoveryMarkerPath,
} from "@synara/shared/migrationRecovery";

import {
  migrationBackupDirectory,
  MigrationDivergenceConsentRequiredError,
  runWithPreMigrationBackup,
} from "./MigrationBackup.ts";
import { runMigrations } from "./Migrations.ts";
import ParallelRuns from "./Migrations/152_ParallelRuns.ts";
import Mind from "./Migrations/153_Mind.ts";
import MindRuntimeIntegrity from "./Migrations/154_MindRuntimeIntegrity.ts";
import MindTextRevisions from "./Migrations/155_MindTextRevisions.ts";
import MindProfiles from "./Migrations/156_MindProfiles.ts";
import MindProjectionDecoupling from "./Migrations/157_MindProjectionDecoupling.ts";
import MindProjectSettings from "./Migrations/158_MindProjectSettings.ts";
import * as NodeSqliteClient from "./NodeSqliteClient.ts";

// The first five migrations apply the same SQL across the published draft histories.
const mindMigrations = [
  ["Mind", Mind],
  ["MindRuntimeIntegrity", MindRuntimeIntegrity],
  ["MindTextRevisions", MindTextRevisions],
  ["MindProfiles", MindProfiles],
  ["MindProjectionDecoupling", MindProjectionDecoupling],
  ["MindProjectSettings", MindProjectSettings],
] as const;
const mainEntries = [
  [148, "SynMate"],
  [149, "SynMateMessageState"],
  [150, "SynMateApprovalRules"],
  [151, "InboxChatRecaps"],
] as const;
const mindEntries = mindMigrations.map(([name], index) => [153 + index, name] as const);
const sharedEntries = [[152, "ParallelRuns"], ...mindEntries] as const;
const finalEntries = [...mainEntries, ...sharedEntries] as const;
const parallelRun = JSON.stringify({
  runId: "saved-batch",
  index: 0,
  count: 2,
  baseCommit: "a".repeat(40),
  requestHash: "b".repeat(64),
});
const receipt = '{"memoryId":"saved-memory","created":true,"reinforced":false}';

async function withTemporaryDatabase<A, E>(
  effect: (dbPath: string) => Effect.Effect<A, E, SqlClient.SqlClient>,
): Promise<A> {
  const directory = await mkdtemp(path.join(tmpdir(), "synara-mind-lineage-"));
  const dbPath = path.join(directory, "state.sqlite");
  try {
    return await Effect.runPromise(
      effect(dbPath).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath }))),
    );
  } finally {
    await rm(directory, { recursive: true });
  }
}

const insertThread = (sql: SqlClient.SqlClient) => sql`
  INSERT INTO projection_threads (thread_id, project_id, title, created_at, updated_at)
  VALUES ('saved-thread', 'project', 'Existing thread', '2026-11-13', '2026-11-13')
`;

const readThread = (sql: SqlClient.SqlClient) => sql`
  SELECT title, parallel_run_json FROM projection_threads WHERE thread_id = 'saved-thread'
`;

const readTracker = (sql: SqlClient.SqlClient, since: number) =>
  sql<{ readonly id: number; readonly name: string }>`
    SELECT migration_id AS id, name FROM effect_sql_migrations
    WHERE migration_id >= ${since} ORDER BY migration_id
  `.pipe(Effect.map((rows) => rows.map(({ id, name }) => [id, name])));

it("appends the shared schema and Mind to the latest released database", () =>
  withTemporaryDatabase((dbPath) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 151 });
      yield* insertThread(sql);
      yield* sql`INSERT INTO mate_settings (id, settings_json, updated_at)
        VALUES (1, '{"enabled":true}', '2026-11-13')`;
      yield* sql`INSERT INTO inbox_chat_recaps (
        recap_id, thread_id, project_id, turn_id, outcome, recap, created_at, read_at
      ) VALUES ('saved-recap', 'saved-thread', 'project', 'turn', 'completed', 'A saved recap',
        '2026-11-13', '2026-11-13')`;
      const readMainData = Effect.all({
        settings: sql`SELECT * FROM mate_settings`,
        recaps: sql`SELECT * FROM inbox_chat_recaps`,
      });
      const mainBefore = yield* readMainData;

      expect(yield* runWithPreMigrationBackup(dbPath, runMigrations())).toEqual(sharedEntries);
      expect(yield* readTracker(sql, 148)).toEqual(finalEntries);
      expect(yield* readThread(sql)).toEqual([
        { title: "Existing thread", parallel_run_json: null },
      ]);
      expect(yield* readMainData).toEqual(mainBefore);
      expect(yield* runWithPreMigrationBackup(dbPath, runMigrations())).toEqual([]);
    }),
  ));

it("keeps the already-applied Parallel Runs migration and its saved batch", () =>
  withTemporaryDatabase((dbPath) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 152 });
      expect(yield* readTracker(sql, 148)).toEqual([...mainEntries, sharedEntries[0]]);
      yield* insertThread(sql);
      yield* sql`UPDATE projection_threads SET parallel_run_json = ${parallelRun}`;

      expect(yield* runWithPreMigrationBackup(dbPath, runMigrations())).toEqual(mindEntries);
      expect(yield* readTracker(sql, 148)).toEqual(finalEntries);
      expect(yield* readThread(sql)).toEqual([
        { title: "Existing thread", parallel_run_json: parallelRun },
      ]);
      expect(yield* runWithPreMigrationBackup(dbPath, runMigrations())).toEqual([]);
    }),
  ));

it.each([
  [135, "ProjectionMessageTurnActivityIndex"],
  [148, "SynMate"],
] as const)("keeps a saved batch from the standalone Parallel Runs draft %i", (id, canonicalName) =>
  withTemporaryDatabase((dbPath) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: id - 1 });
      yield* ParallelRuns;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${id}, 'ParallelRuns')`;
      yield* insertThread(sql);
      yield* sql`UPDATE projection_threads SET parallel_run_json = ${parallelRun}`;

      const applied = yield* runWithPreMigrationBackup(dbPath, runMigrations());
      expect(applied[0]).toEqual([id, canonicalName]);
      expect(applied.filter(([migrationId]) => migrationId >= 148)).toEqual(finalEntries);
      expect(yield* readTracker(sql, 148)).toEqual(finalEntries);
      expect(yield* readThread(sql)).toEqual([
        { title: "Existing thread", parallel_run_json: parallelRun },
      ]);
      expect(yield* runWithPreMigrationBackup(dbPath, runMigrations())).toEqual([]);
    }),
  ),
);

const readMindData = (sql: SqlClient.SqlClient, migrationCount: number = mindMigrations.length) =>
  Effect.gen(function* () {
    return {
      memory: yield* sql`SELECT id, text, provenance_kind FROM mind_memories`,
      journal: yield* sql`SELECT memory_id, op, actor FROM mind_journal`,
      revisions:
        migrationCount >= 3
          ? yield* sql`SELECT memory_id, old_hash, new_hash FROM mind_text_revisions`
          : [],
      profiles: migrationCount >= 4 ? yield* sql`SELECT text, opted_in FROM mind_profiles` : [],
      profileRevisions:
        migrationCount >= 4
          ? yield* sql`SELECT project_id, text_hash, actor FROM mind_profile_revisions`
          : [],
      receipts: yield* sql`SELECT operation_id, result_json FROM mind_operation_receipts`,
      search:
        yield* sql`SELECT text FROM mind_memories_fts WHERE mind_memories_fts MATCH 'retained'`,
      projectSettings:
        migrationCount >= 6
          ? yield* sql`SELECT project_id, enabled FROM mind_project_settings ORDER BY project_id`
          : [],
    };
  });

const installHistoricalMind = (sql: SqlClient.SqlClient, firstMindId: number, count: number) =>
  Effect.gen(function* () {
    for (const [index, [name, migrate]] of mindMigrations.slice(0, count).entries()) {
      yield* migrate;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${firstMindId + index}, ${name})`;
    }
  });

const seedMindData = (sql: SqlClient.SqlClient, migrationCount: number) =>
  Effect.gen(function* () {
    yield* sql`INSERT INTO mind_memories (
      id, project_id, text, type, text_hash, peak_weight, created_at, last_accessed_at,
      provenance_kind
    ) VALUES ('saved-memory', 'project', 'retained context', 'semantic', 'hash', 0.8,
      '2026-11-13', '2026-11-13', 'agent')`;
    yield* sql`INSERT INTO mind_journal (project_id, memory_id, op, actor, created_at)
      VALUES ('project', 'saved-memory', 'remember', 'agent', '2026-11-13')`;
    if (migrationCount >= 3) {
      yield* sql`INSERT INTO mind_text_revisions (memory_id, old_hash, new_hash, actor, created_at)
        VALUES ('saved-memory', 'old', 'hash', 'user', '2026-11-13')`;
    }
    if (migrationCount >= 4) {
      yield* sql`INSERT INTO mind_profiles (project_id, text, opted_in, updated_at)
        VALUES ('project', 'Existing profile', 1, '2026-11-13')`;
      yield* sql`INSERT INTO mind_profile_revisions (project_id, text_hash, actor, created_at)
        VALUES ('project', 'existing-profile-hash', 'user', '2026-11-13')`;
    }
    yield* sql`INSERT INTO mind_operation_receipts (
      project_id, operation_id, op, result_json, created_at
    ) VALUES ('project', 'saved-operation', 'remember', ${receipt}, '2026-11-13')`;
    if (migrationCount >= 6) {
      yield* sql`INSERT INTO mind_project_settings (project_id, enabled) VALUES ('project', 0)`;
    }
  });

const installPublishedMind = (
  sql: SqlClient.SqlClient,
  migrationCount: number = mindMigrations.length,
) =>
  Effect.gen(function* () {
    yield* runMigrations({ toMigrationInclusive: 147 });
    yield* ParallelRuns;
    yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (148, 'ParallelRuns')`;
    yield* installHistoricalMind(sql, 149, migrationCount);
    yield* insertThread(sql);
    yield* sql`UPDATE projection_threads SET parallel_run_json = ${parallelRun}`;
    yield* seedMindData(sql, migrationCount);
  });

interface BackupProvenance {
  readonly backupPath: string;
  readonly targetVersion: number;
  readonly lineageDivergence: unknown;
}

const inspectPreMigrationBackup = (
  dbPath: string,
  inspect: (database: DatabaseSync, provenance: BackupProvenance) => void,
) =>
  Effect.promise(async () => {
    const provenance = JSON.parse(
      await readFile(migrationBackupProvenancePath(dbPath), "utf8"),
    ) as BackupProvenance;
    const snapshot = path.join(path.dirname(dbPath), "before-mind-upgrade.sqlite");
    await writeFile(snapshot, gunzipSync(await readFile(provenance.backupPath)), { flag: "wx" });
    const backup = new DatabaseSync(snapshot, { readOnly: true });
    try {
      inspect(backup, provenance);
    } finally {
      backup.close();
    }
  });

it("backs up and upgrades the exact published Mind history without losing its data", () =>
  withTemporaryDatabase((dbPath) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* installPublishedMind(sql);
      yield* sql`INSERT INTO mind_project_settings (project_id, enabled) VALUES ('opted-in-project', 1)`;
      const originalTracker = yield* readTracker(sql, 148);
      expect(originalTracker).toEqual([
        [148, "ParallelRuns"],
        [149, "Mind"],
        [150, "MindRuntimeIntegrity"],
        [151, "MindTextRevisions"],
        [152, "MindProfiles"],
        [153, "MindProjectionDecoupling"],
        [154, "MindProjectSettings"],
      ]);
      const originalMind = yield* readMindData(sql);
      expect(originalMind.search).toEqual([{ text: "retained context" }]);
      const originalThread = yield* readThread(sql);

      expect(yield* runWithPreMigrationBackup(dbPath, runMigrations())).toEqual(finalEntries);
      expect(yield* readTracker(sql, 148)).toEqual(finalEntries);
      expect(yield* readMindData(sql)).toEqual(originalMind);
      expect(yield* readThread(sql)).toEqual(originalThread);
      yield* inspectPreMigrationBackup(dbPath, (backup, provenance) => {
        expect(provenance).toMatchObject({ targetVersion: 158, lineageDivergence: null });
        expect(
          backup
            .prepare(`SELECT migration_id, name FROM effect_sql_migrations
            WHERE migration_id >= 148 ORDER BY migration_id`)
            .all()
            .map((row) => [row.migration_id, row.name]),
        ).toEqual(originalTracker);
        expect(
          backup.prepare("SELECT parallel_run_json FROM projection_threads").get(),
        ).toMatchObject({
          parallel_run_json: parallelRun,
        });
        expect(
          backup.prepare("SELECT result_json FROM mind_operation_receipts").get(),
        ).toMatchObject({
          result_json: receipt,
        });
        expect(
          backup
            .prepare("SELECT project_id, enabled FROM mind_project_settings ORDER BY project_id")
            .all(),
        ).toEqual(originalMind.projectSettings);
      });

      yield* Effect.gen(function* () {
        const reopened = yield* SqlClient.SqlClient;
        expect(yield* runWithPreMigrationBackup(dbPath, runMigrations())).toEqual([]);
        expect(yield* readTracker(reopened, 148)).toEqual(finalEntries);
        expect(yield* readMindData(reopened)).toEqual(originalMind);
        expect(yield* readThread(reopened)).toEqual(originalThread);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
      yield* Effect.promise(async () => {
        await expect(stat(migrationRecoveryMarkerPath(dbPath))).rejects.toMatchObject({
          code: "ENOENT",
        });
      });
    }),
  ));

it.each(["partial", "mixed", "unknown", "early rename"] as const)(
  "still requires consent for a %s published Mind history",
  (history) =>
    withTemporaryDatabase((dbPath) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const count = history === "partial" ? 5 : mindMigrations.length;
        yield* installPublishedMind(sql, count);
        if (history === "mixed") {
          yield* sql`UPDATE effect_sql_migrations SET name = 'SynMateApprovalRules' WHERE migration_id = 150`;
        }
        if (history === "unknown") {
          yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (155, 'UnverifiedDraft')`;
        }
        if (history === "early rename") {
          yield* sql`UPDATE effect_sql_migrations SET name = 'PreviousMigration32Name' WHERE migration_id = 32`;
        }
        const originalTracker = yield* readTracker(sql, 1);
        const originalMind = yield* readMindData(sql, count);

        const blocked = yield* Effect.flip(runWithPreMigrationBackup(dbPath, runMigrations()));
        expect(blocked).toBeInstanceOf(MigrationDivergenceConsentRequiredError);
        expect(blocked).toMatchObject({ challenge: { targetVersion: 158 } });
        expect(yield* readTracker(sql, 1)).toEqual(originalTracker);
        expect(yield* readMindData(sql, count)).toEqual(originalMind);
        expect(yield* readThread(sql)).toEqual([
          { title: "Existing thread", parallel_run_json: parallelRun },
        ]);
        yield* Effect.promise(async () => {
          await expect(stat(migrationBackupDirectory(dbPath))).rejects.toMatchObject({
            code: "ENOENT",
          });
        });
      }),
    ),
);

// Before projection decoupling these tables had the same columns plus cascade references.
const coupleDraftTablesToProjection = (sql: SqlClient.SqlClient, hasProfiles: boolean) =>
  Effect.gen(function* () {
    yield* sql`INSERT INTO projection_projects (
      project_id, title, workspace_root, scripts_json, created_at, updated_at
    ) VALUES ('project', 'Existing project', '/fixture', '{}', '2026-11-13', '2026-11-13')`;
    yield* sql`DROP TABLE mind_operation_receipts`;
    yield* sql`CREATE TABLE mind_operation_receipts (
      project_id TEXT NOT NULL REFERENCES projection_projects(project_id) ON DELETE CASCADE,
      operation_id TEXT NOT NULL,
      op TEXT NOT NULL,
      result_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (project_id, operation_id)
    )`;
    if (hasProfiles) {
      yield* sql`DROP TABLE mind_profiles`;
      yield* sql`CREATE TABLE mind_profiles (
        project_id TEXT PRIMARY KEY REFERENCES projection_projects(project_id) ON DELETE CASCADE,
        text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 500),
        opted_in INTEGER NOT NULL DEFAULT 0 CHECK (opted_in IN (0, 1)),
        updated_at TEXT NOT NULL
      )`;
    }
  });

it.each([
  {
    lastCanonicalId: 99,
    firstMindId: 101,
    count: 2,
    cascadeCoupled: true,
    expectedAtCollision: "MessageTextChunks",
  },
  {
    lastCanonicalId: 99,
    firstMindId: 104,
    count: 2,
    cascadeCoupled: true,
    expectedAtCollision: "MessageTextChunks",
  },
  {
    lastCanonicalId: 103,
    firstMindId: 104,
    count: 2,
    cascadeCoupled: true,
    expectedAtCollision: "ProjectionThreadsClaudeCacheReview",
  },
  {
    lastCanonicalId: 103,
    firstMindId: 104,
    count: 3,
    cascadeCoupled: true,
    expectedAtCollision: "ProjectionThreadsClaudeCacheReview",
  },
  {
    lastCanonicalId: 103,
    firstMindId: 104,
    count: 4,
    cascadeCoupled: true,
    expectedAtCollision: "ProjectionThreadsClaudeCacheReview",
  },
  {
    lastCanonicalId: 103,
    firstMindId: 104,
    count: 5,
    expectedAtCollision: "ProjectionThreadsClaudeCacheReview",
  },
  {
    lastCanonicalId: 131,
    firstMindId: 132,
    count: 5,
    expectedAtCollision: "ExternalMcpTurnCapacityRecovery",
  },
  {
    lastCanonicalId: 132,
    firstMindId: 133,
    count: 5,
    expectedAtCollision: "ProjectionTurnsWorkspaceInitialization",
  },
  { lastCanonicalId: 135, firstMindId: 136, count: 5, expectedAtCollision: "AccountUsageSync" },
  {
    lastCanonicalId: 146,
    firstMindId: 147,
    count: 5,
    expectedAtCollision: "ManagedAttachmentThumbnailQuota",
  },
  { lastCanonicalId: 147, firstMindId: 148, count: 6, expectedAtCollision: "SynMate" },
])(
  "backs up and replays $count Mind draft migrations at $firstMindId after prefix $lastCanonicalId only after consent",
  (draft) =>
    withTemporaryDatabase((dbPath) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const firstDivergedId = draft.lastCanonicalId + 1;
        yield* runMigrations({ toMigrationInclusive: draft.lastCanonicalId });
        yield* installHistoricalMind(sql, draft.firstMindId, draft.count);
        if (draft.cascadeCoupled) {
          yield* coupleDraftTablesToProjection(sql, draft.count >= 4);
          expect(
            yield* sql`SELECT "table" FROM pragma_foreign_key_list('mind_operation_receipts')`,
          ).toEqual([{ table: "projection_projects" }]);
          expect(yield* sql`SELECT "table" FROM pragma_foreign_key_list('mind_profiles')`).toEqual(
            draft.count >= 4 ? [{ table: "projection_projects" }] : [],
          );
        }
        yield* seedMindData(sql, draft.count);
        const originalTracker = yield* readTracker(sql, firstDivergedId);
        const originalData = yield* readMindData(sql, draft.count);
        expect(originalData.search).toEqual([{ text: "retained context" }]);

        const blocked = yield* Effect.flip(runWithPreMigrationBackup(dbPath, runMigrations()));
        if (!(blocked instanceof MigrationDivergenceConsentRequiredError)) {
          throw new Error("Expected explicit consent for the changed Mind draft lineage", {
            cause: blocked,
          });
        }
        expect(blocked.challenge).toMatchObject({
          firstDivergedId,
          recordedName: firstDivergedId === draft.firstMindId ? "Mind" : "<missing>",
          expectedName: draft.expectedAtCollision,
          highWaterMark: draft.firstMindId + draft.count - 1,
          targetVersion: 158,
        });
        expect(yield* readTracker(sql, firstDivergedId)).toEqual(originalTracker);
        expect(yield* readMindData(sql, draft.count)).toEqual(originalData);
        yield* Effect.promise(async () => {
          await expect(stat(migrationBackupDirectory(dbPath))).rejects.toMatchObject({
            code: "ENOENT",
          });
        });

        const applied = yield* runWithPreMigrationBackup(dbPath, runMigrations(), {
          divergenceConsent: blocked.challenge.consentToken,
        });
        expect(applied[0]).toEqual([firstDivergedId, draft.expectedAtCollision]);
        expect(applied.filter(([id]) => id >= 148)).toEqual(finalEntries);
        expect(yield* readTracker(sql, 148)).toEqual(finalEntries);
        expect(yield* readMindData(sql)).toEqual(originalData);
        expect(
          yield* sql`SELECT "table" FROM pragma_foreign_key_list('mind_operation_receipts')`,
        ).toEqual([]);
        expect(yield* sql`SELECT "table" FROM pragma_foreign_key_list('mind_profiles')`).toEqual(
          [],
        );
        if (draft.cascadeCoupled) {
          yield* sql`DELETE FROM projection_projects WHERE project_id = 'project'`;
          expect(yield* readMindData(sql)).toEqual(originalData);
        }
        expect(yield* runMigrations()).toEqual([]);

        yield* inspectPreMigrationBackup(dbPath, (backup) => {
          if (firstDivergedId < draft.firstMindId) {
            expect(
              backup
                .prepare("SELECT name FROM effect_sql_migrations WHERE migration_id = ?")
                .get(firstDivergedId),
            ).toBeUndefined();
          }
          expect(
            backup
              .prepare("SELECT name FROM effect_sql_migrations WHERE migration_id = ?")
              .get(draft.firstMindId),
          ).toMatchObject({ name: "Mind" });
          expect(
            backup.prepare("SELECT result_json FROM mind_operation_receipts").get(),
          ).toMatchObject({
            result_json: receipt,
          });
          if (draft.cascadeCoupled) {
            expect(
              backup.prepare("PRAGMA foreign_key_list('mind_operation_receipts')").get(),
            ).toMatchObject({ table: "projection_projects", on_delete: "CASCADE" });
          }
        });
      }),
    ),
);
