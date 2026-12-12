import { assert, it } from "@effect/vitest";
import { MIND_MEMORY_PROJECT_CAP, MindMemoryId, ProjectId, ThreadId } from "@synara/contracts";
import { Effect, Layer, Option } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { effectiveWeight } from "../../mind/scoring.ts";
import Migration0158 from "../Migrations/158_Mind.ts";
import { runMigrations } from "../Migrations.ts";
import {
  buildMindFtsMatchExpr,
  MindRepository,
  type InsertMindMemoryInput,
} from "../Services/MindRepository.ts";
import { MindRepositoryLive } from "./MindRepository.ts";
import { SqlitePersistenceMemory } from "./Sqlite.ts";

const layer = it.layer(MindRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)));

// The suite shares one in-memory database, so every test owns a unique project.
const PROJECTS = {
  dedupe: "project-mind-dedupe",
  list: "project-mind-list",
  listOther: "project-mind-list-other",
  search: "project-mind-search",
  searchOther: "project-mind-search-other",
  confirm: "project-mind-confirm",
  pin: "project-mind-pin",
  forget: "project-mind-forget",
  journal: "project-mind-journal",
  count: "project-mind-count",
  countOther: "project-mind-count-other",
  receipt: "project-mind-receipt",
  receiptOther: "project-mind-receipt-other",
  legacy: "project-mind-legacy-agent",
  poison: "project-mind-poison",
  bound: "project-mind-bound",
  desync: "project-mind-desync",
  rankAll: "project-mind-rank-all",
  rankAllOther: "project-mind-rank-all-other",
  legacyMarker: "project-mind-legacy-marker",
} as const;

let memoryCounter = 0;
const memoryInput = (overrides: Partial<InsertMindMemoryInput> = {}): InsertMindMemoryInput => {
  memoryCounter += 1;
  return {
    memoryId: MindMemoryId.makeUnsafe(`memory-${memoryCounter}`),
    projectId: ProjectId.makeUnsafe(PROJECTS.dedupe),
    text: "Use bun run test, never bun test.",
    type: "decision",
    textHash: `hash-${memoryCounter}`,
    peakWeight: 0.6,
    accessCount: 0,
    pinned: false,
    createdAt: "2026-09-01T00:00:00.000Z",
    lastAccessedAt: "2026-09-01T00:00:00.000Z",
    provenance: { kind: "user" },
    ...overrides,
  };
};

const agentProvenance = {
  kind: "agent" as const,
  threadId: ThreadId.makeUnsafe("thread-mind-1"),
  provider: "codex" as const,
};

const ensureProjectRow = (projectId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO projection_projects (
        project_id,
        title,
        workspace_root,
        scripts_json,
        created_at,
        updated_at
      )
      VALUES (
        ${projectId},
        'Mind test project',
        '/tmp/mind-test',
        '[]',
        '2026-09-01T00:00:00.000Z',
        '2026-09-01T00:00:00.000Z'
      )
      ON CONFLICT (project_id) DO NOTHING
    `;
  });

layer("MindRepository", (it) => {
  it.effect("inserts, round-trips provenance, and dedupes by (project, text hash)", () =>
    Effect.gen(function* () {
      const repository = yield* MindRepository;
      yield* runMigrations();
      const projectId = ProjectId.makeUnsafe(PROJECTS.dedupe);

      const agent = yield* repository.insert(
        memoryInput({ projectId, provenance: agentProvenance, textHash: "shared-hash" }),
      );
      assert.strictEqual(agent.provenance.kind, "agent");
      if (agent.provenance.kind === "agent") {
        assert.strictEqual(agent.provenance.provider, "codex");
        assert.strictEqual(agent.provenance.threadId, "thread-mind-1");
      }

      const found = yield* repository.findByTextHash({ projectId, textHash: "shared-hash" });
      assert.isTrue(Option.isSome(found));
      assert.strictEqual(Option.getOrThrow(found).memoryId, agent.memoryId);

      // The UNIQUE (project_id, text_hash) constraint surfaces a duplicate insert
      // as a failure — never a second row.
      const duplicate = yield* Effect.flip(
        repository.insert(
          memoryInput({
            projectId,
            provenance: agentProvenance,
            textHash: "shared-hash",
          }),
        ),
      );
      assert.isDefined(duplicate);

      const missingHash = yield* repository.findByTextHash({ projectId, textHash: "no-such-hash" });
      assert.isTrue(Option.isNone(missingHash));
      assert.strictEqual(yield* repository.count({ projectId }), 1);
    }),
  );

  it.effect("degrades pre-backfill agent rows with null sources to user provenance", () =>
    Effect.gen(function* () {
      const repository = yield* MindRepository;
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const projectId = ProjectId.makeUnsafe(PROJECTS.legacy);

      // Rows written before the 105 backfill can carry agent kind without
      // source metadata. Reads must degrade, never fail the list.
      yield* sql`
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
          provenance_kind
        )
        VALUES (
          'memory-legacy-agent',
          ${projectId},
          'Legacy agent memory without sources.',
          'semantic',
          'legacy-agent-hash',
          0.6,
          0,
          0,
          '2026-09-01T00:00:00.000Z',
          '2026-09-01T00:00:00.000Z',
          'agent'
        )
      `;

      const listed = yield* repository.list({ projectId, nowIso: "2026-09-20T00:00:00.000Z" });
      assert.lengthOf(listed, 1);
      assert.deepStrictEqual(listed[0]?.provenance, { kind: "user" });
    }),
  );

  it.effect("lists a project by effective weight, bounded by limit", () =>
    Effect.gen(function* () {
      const repository = yield* MindRepository;
      yield* runMigrations();
      const projectId = ProjectId.makeUnsafe(PROJECTS.list);

      const oldest = yield* repository.insert(
        memoryInput({ projectId, lastAccessedAt: "2026-09-01T00:00:00.000Z" }),
      );
      const newer = yield* repository.insert(
        memoryInput({ projectId, lastAccessedAt: "2026-09-02T00:00:00.000Z" }),
      );
      const pinned = yield* repository.insert(
        memoryInput({ projectId, pinned: true, lastAccessedAt: "2026-08-31T00:00:00.000Z" }),
      );
      yield* repository.insert(
        memoryInput({ projectId: ProjectId.makeUnsafe(PROJECTS.listOther) }),
      );

      const nowIso = "2026-09-13T00:00:00.000Z";
      const listed = yield* repository.list({ projectId, nowIso });
      assert.deepStrictEqual(
        listed.map((memory) => memory.memoryId),
        [pinned.memoryId, newer.memoryId, oldest.memoryId],
      );

      const bounded = yield* repository.list({ projectId, nowIso, limit: 2 });
      assert.deepStrictEqual(
        bounded.map((memory) => memory.memoryId),
        [pinned.memoryId, newer.memoryId],
      );
    }),
  );

  it.effect("ranks FTS candidates by bm25 and survives match-operator injection", () =>
    Effect.gen(function* () {
      const repository = yield* MindRepository;
      yield* runMigrations();
      const projectId = ProjectId.makeUnsafe(PROJECTS.search);

      const bunMemory = yield* repository.insert(
        memoryInput({ projectId, text: "Use bun run test, never bun test." }),
      );
      yield* repository.insert(
        memoryInput({ projectId, text: "Deploy ports offset via SYNARA_PORT_OFFSET" }),
      );
      yield* repository.insert(
        memoryInput({
          projectId: ProjectId.makeUnsafe(PROJECTS.searchOther),
          text: "Other project bun rule",
        }),
      );

      const candidates = yield* repository.searchCandidates({
        projectId,
        matchExpr: buildMindFtsMatchExpr("bun test"),
      });
      assert.deepStrictEqual(
        candidates.map((candidate) => candidate.memory.memoryId),
        [bunMemory.memoryId],
      );
      for (const candidate of candidates) {
        assert.isTrue(candidate.bm25 < 0);
      }

      // Quotes, asterisks, and NEAR syntax in user text cannot inject match operators.
      const hostile = 'never" OR NEAR(a b) OR "test* --';
      const safeCandidates = yield* repository.searchCandidates({
        projectId,
        matchExpr: buildMindFtsMatchExpr(hostile),
      });
      for (const candidate of safeCandidates) {
        assert.strictEqual(candidate.memory.projectId, ProjectId.makeUnsafe(PROJECTS.search));
      }

      // A match expression with no tokens yields no candidates instead of an SQL error.
      const empty = yield* repository.searchCandidates({ projectId, matchExpr: "   " });
      assert.deepStrictEqual(empty, []);
    }),
  );

  it("buildMindFtsMatchExpr quotes every token, attaches the prefix asterisk, and OR-joins terms", () => {
    assert.strictEqual(
      buildMindFtsMatchExpr("  use   bun run test "),
      '"use"* OR "bun"* OR "run"* OR "test"*',
    );
    assert.strictEqual(buildMindFtsMatchExpr('say "hello"'), '"say"* OR """hello"""*');
    assert.strictEqual(
      buildMindFtsMatchExpr("NEAR(a b) OR x"),
      '"NEAR(a"* OR "b)"* OR "OR"* OR "x"*',
    );
    assert.strictEqual(buildMindFtsMatchExpr(""), "");
  });

  it.effect("lists skip undecodable rows instead of failing the whole read", () =>
    Effect.gen(function* () {
      const repository = yield* MindRepository;
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const projectId = ProjectId.makeUnsafe(PROJECTS.poison);

      const good = yield* repository.insert(memoryInput({ projectId, textHash: "poison-good" }));
      // Legacy corruption / manual DB edits can leave rows the schema rejects
      // (here: an unknown provider no CHECK constrains — e.g. a provider
      // renamed after the row was written). Reads must drop the row and keep
      // the rest — the service layer accounts the skip.
      yield* sql`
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
          'memory-poison-row',
          ${projectId},
          'Poison row neutral fact.',
          'semantic',
          'poison-hash',
          0.6,
          0,
          0,
          '2026-09-01T00:00:00.000Z',
          '2026-09-01T00:00:00.000Z',
          'agent',
          'thread-poison',
          'bogus-provider'
        )
      `;

      const listed = yield* repository.list({ projectId, nowIso: "2026-09-20T00:00:00.000Z" });
      assert.deepStrictEqual(
        listed.map((memory) => memory.memoryId),
        [good.memoryId],
      );
      assert.strictEqual(yield* repository.count({ projectId }), 2);
    }),
  );

  it.effect("list is bounded to one project-cap page with an explicit limit override", () =>
    Effect.gen(function* () {
      const repository = yield* MindRepository;
      yield* runMigrations();
      const projectId = ProjectId.makeUnsafe(PROJECTS.bound);
      for (let index = 0; index < MIND_MEMORY_PROJECT_CAP + 5; index++) {
        memoryCounter += 1;
        yield* repository.insert({
          memoryId: MindMemoryId.makeUnsafe(`memory-bound-${memoryCounter}`),
          projectId,
          text: `bound filler fact ${memoryCounter}`,
          type: "semantic",
          textHash: `bound-hash-${memoryCounter}`,
          peakWeight: 0.6,
          accessCount: 0,
          pinned: false,
          createdAt: "2026-09-01T00:00:00.000Z",
          lastAccessedAt: "2026-09-01T00:00:00.000Z",
          provenance: { kind: "user" },
        });
      }

      // The default page never exceeds the cap even though the project holds more.
      const nowIso = new Date().toISOString();
      assert.strictEqual((yield* repository.list({ nowIso })).length, MIND_MEMORY_PROJECT_CAP);
      assert.strictEqual((yield* repository.list({ nowIso, limit: 2 })).length, 2);
      assert.isTrue((yield* repository.count({})) >= MIND_MEMORY_PROJECT_CAP + 5);
    }),
  );

  it.effect("FTS search survives index desync and never throws on query edges", () =>
    Effect.gen(function* () {
      const repository = yield* MindRepository;
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const projectId = ProjectId.makeUnsafe(PROJECTS.desync);

      const indexed = yield* repository.insert(
        memoryInput({ projectId, text: "Desync probe alpha token", textHash: "desync-indexed" }),
      );
      // Desync one way: the FTS row is gone but the memory row survives.
      yield* sql`DELETE FROM mind_memories_fts WHERE rowid = (SELECT rowid FROM mind_memories WHERE id = ${indexed.memoryId})`;
      assert.deepStrictEqual(
        yield* repository.searchCandidates({
          projectId,
          matchExpr: buildMindFtsMatchExpr("alpha token"),
        }),
        [],
      );
      // Desync the other way: an FTS orphan with no memory row never surfaces.
      yield* sql`INSERT INTO mind_memories_fts (rowid, text) VALUES (987654321, 'orphan alpha token')`;
      assert.deepStrictEqual(
        yield* repository.searchCandidates({
          projectId,
          matchExpr: buildMindFtsMatchExpr("orphan"),
        }),
        [],
      );

      // Query edges return no candidates instead of throwing: CJK,
      // punctuation-only, quotes-only, and the 200-char cap edge.
      for (const query of ["日本語テスト", "!!!", '"', "?", "x".repeat(200), "   "]) {
        assert.deepStrictEqual(
          yield* repository.searchCandidates({
            projectId,
            matchExpr: buildMindFtsMatchExpr(query),
          }),
          [],
          query,
        );
      }
    }),
  );

  it.effect("applyConfirm updates weight, access count, and the decay anchor", () =>
    Effect.gen(function* () {
      const repository = yield* MindRepository;
      yield* runMigrations();

      const inserted = yield* repository.insert(
        memoryInput({ projectId: ProjectId.makeUnsafe(PROJECTS.confirm) }),
      );
      const confirmed = yield* repository.applyConfirm({
        memoryId: inserted.memoryId,
        peakWeight: 0.75,
        lastAccessedAt: "2026-09-03T00:00:00.000Z",
      });
      const confirmedRow = Option.getOrThrow(confirmed);
      assert.strictEqual(confirmedRow.memoryId, inserted.memoryId);
      assert.strictEqual(confirmedRow.peakWeight, 0.75);
      assert.strictEqual(confirmedRow.accessCount, 1);
      assert.strictEqual(confirmedRow.lastAccessedAt, "2026-09-03T00:00:00.000Z");

      const missing = yield* repository.applyConfirm({
        memoryId: MindMemoryId.makeUnsafe("memory-missing-confirm"),
        peakWeight: 0.9,
        lastAccessedAt: "2026-09-03T00:00:00.000Z",
      });
      assert.isTrue(Option.isNone(missing));
    }),
  );

  it.effect("pins and unpins a memory", () =>
    Effect.gen(function* () {
      const repository = yield* MindRepository;
      yield* runMigrations();

      const inserted = yield* repository.insert(
        memoryInput({ projectId: ProjectId.makeUnsafe(PROJECTS.pin) }),
      );
      const pinned = Option.getOrThrow(
        yield* repository.setPinned({ memoryId: inserted.memoryId, pinned: true }),
      );
      assert.isTrue(pinned.pinned);
      const unpinned = Option.getOrThrow(
        yield* repository.setPinned({ memoryId: inserted.memoryId, pinned: false }),
      );
      assert.isFalse(unpinned.pinned);

      const missing = yield* repository.setPinned({
        memoryId: MindMemoryId.makeUnsafe("memory-missing-pin"),
        pinned: true,
      });
      assert.isTrue(Option.isNone(missing));
    }),
  );

  it.effect("deletes by id, keeps an op-only journal row, and clears the FTS index", () =>
    Effect.gen(function* () {
      const repository = yield* MindRepository;
      yield* runMigrations();
      const projectId = ProjectId.makeUnsafe(PROJECTS.forget);

      const inserted = yield* repository.insert(
        memoryInput({ projectId, textHash: "forget-hash" }),
      );
      const journalTurnId = "turn-forget-1";
      yield* repository.appendJournal({
        projectId,
        memoryId: inserted.memoryId,
        op: "remember",
        actor: { kind: "user" },
        threadId: null,
        turnId: journalTurnId,
        createdAt: "2026-09-01T00:00:00.000Z",
      });

      assert.isTrue(yield* repository.deleteById({ memoryId: inserted.memoryId }));
      assert.isTrue(Option.isNone(yield* repository.getById({ memoryId: inserted.memoryId })));
      // Forget is idempotent: a missing id reports already-gone.
      assert.isFalse(yield* repository.deleteById({ memoryId: inserted.memoryId }));

      // The journal row survives the delete and carries no memory text.
      const journalRow = Option.getOrThrow(
        yield* repository.findJournalOp({
          memoryId: inserted.memoryId,
          op: "remember",
          turnId: journalTurnId,
        }),
      );
      assert.strictEqual(journalRow.op, "remember");
      assert.strictEqual(journalRow.turnId, journalTurnId);

      const candidates = yield* repository.searchCandidates({
        projectId,
        matchExpr: buildMindFtsMatchExpr("bun test"),
      });
      assert.deepStrictEqual(candidates, []);
    }),
  );

  it.effect("findJournalOp is the (memoryId, op, turnId) idempotency lookup", () =>
    Effect.gen(function* () {
      const repository = yield* MindRepository;
      yield* runMigrations();

      const inserted = yield* repository.insert(
        memoryInput({ projectId: ProjectId.makeUnsafe(PROJECTS.journal) }),
      );
      yield* repository.appendJournal({
        projectId: ProjectId.makeUnsafe(PROJECTS.journal),
        memoryId: inserted.memoryId,
        op: "remember",
        actor: agentProvenance,
        threadId: ThreadId.makeUnsafe("thread-mind-1"),
        turnId: "turn-retry-1",
        createdAt: "2026-09-01T00:00:00.000Z",
      });

      const hit = Option.getOrThrow(
        yield* repository.findJournalOp({
          memoryId: inserted.memoryId,
          op: "remember",
          turnId: "turn-retry-1",
        }),
      );
      assert.strictEqual(hit.op, "remember");
      assert.strictEqual(hit.actor.kind, "agent");
      if (hit.actor.kind === "agent") {
        assert.strictEqual(hit.actor.provider, "codex");
      }
      assert.strictEqual(hit.threadId, "thread-mind-1");

      const otherTurn = yield* repository.findJournalOp({
        memoryId: inserted.memoryId,
        op: "remember",
        turnId: "turn-retry-2",
      });
      assert.isTrue(Option.isNone(otherTurn));

      const otherOp = yield* repository.findJournalOp({
        memoryId: inserted.memoryId,
        op: "confirm",
        turnId: "turn-retry-1",
      });
      assert.isTrue(Option.isNone(otherOp));
    }),
  );

  it.effect("counts memories per project", () =>
    Effect.gen(function* () {
      const repository = yield* MindRepository;
      yield* runMigrations();
      const projectId = ProjectId.makeUnsafe(PROJECTS.count);
      const otherProjectId = ProjectId.makeUnsafe(PROJECTS.countOther);

      assert.strictEqual(yield* repository.count({ projectId }), 0);
      yield* repository.insert(memoryInput({ projectId }));
      yield* repository.insert(memoryInput({ projectId }));
      yield* repository.insert(memoryInput({ projectId: otherProjectId }));

      assert.strictEqual(yield* repository.count({ projectId }), 2);
      assert.strictEqual(yield* repository.count({ projectId: otherProjectId }), 1);
    }),
  );

  it.effect("operation receipts are unique per project and replay-safe", () =>
    Effect.gen(function* () {
      const repository = yield* MindRepository;
      yield* runMigrations();
      yield* ensureProjectRow(PROJECTS.receipt);
      yield* ensureProjectRow(PROJECTS.receiptOther);

      const receipt = {
        projectId: ProjectId.makeUnsafe(PROJECTS.receipt),
        operationId: "operation-1",
        op: "remember",
        resultJson: '{"memoryId":"memory-1","created":true}',
        createdAt: "2026-09-01T00:00:00.000Z",
      };
      assert.isTrue(yield* repository.putReceipt(receipt));
      const stored = Option.getOrThrow(
        yield* repository.getReceipt({
          projectId: ProjectId.makeUnsafe(PROJECTS.receipt),
          operationId: "operation-1",
        }),
      );
      assert.strictEqual(stored.resultJson, '{"memoryId":"memory-1","created":true}');
      assert.strictEqual(stored.op, "remember");

      // Same (project, operation) again: not inserted, original result preserved.
      assert.isFalse(
        yield* repository.putReceipt({ ...receipt, resultJson: '{"overwritten":true}' }),
      );
      const replayed = Option.getOrThrow(
        yield* repository.getReceipt({
          projectId: ProjectId.makeUnsafe(PROJECTS.receipt),
          operationId: "operation-1",
        }),
      );
      assert.strictEqual(replayed.resultJson, '{"memoryId":"memory-1","created":true}');

      // The same operation id in a different project is allowed.
      assert.isTrue(
        yield* repository.putReceipt({
          ...receipt,
          projectId: ProjectId.makeUnsafe(PROJECTS.receiptOther),
        }),
      );
    }),
  );

  it.effect("list ranks the global page by the scoring.ts effective weight", () =>
    Effect.gen(function* () {
      const repository = yield* MindRepository;
      yield* runMigrations();
      const rankAll = ProjectId.makeUnsafe(PROJECTS.rankAll);
      const rankAllOther = ProjectId.makeUnsafe(PROJECTS.rankAllOther);
      const nowIso = "2026-09-20T00:00:00.000Z";
      // Spread across two projects and every scoring input: type factor,
      // access-count stability, idle decay, pin floor.
      const seeds = [
        memoryInput({
          projectId: rankAll,
          text: "r-semantic-old-strong",
          type: "semantic",
          peakWeight: 0.9,
          lastAccessedAt: "2026-09-10T00:00:00.000Z",
        }),
        memoryInput({
          projectId: rankAll,
          text: "r-decision-aged",
          type: "decision",
          peakWeight: 0.8,
          accessCount: 3,
          lastAccessedAt: "2026-09-05T00:00:00.000Z",
        }),
        memoryInput({
          projectId: rankAllOther,
          text: "r-pinned-mid",
          type: "episodic",
          peakWeight: 0.4,
          pinned: true,
          lastAccessedAt: "2026-08-01T00:00:00.000Z",
        }),
        memoryInput({
          projectId: rankAllOther,
          text: "r-fresh-low",
          type: "procedural",
          peakWeight: 0.25,
          lastAccessedAt: "2026-09-20T00:00:00.000Z",
        }),
        memoryInput({
          projectId: rankAllOther,
          text: "r-episodic-decayed",
          type: "episodic",
          peakWeight: 0.85,
          accessCount: 1,
          lastAccessedAt: "2026-08-20T00:00:00.000Z",
        }),
        memoryInput({
          projectId: rankAll,
          text: "r-fresh-top",
          type: "semantic",
          peakWeight: 0.95,
          lastAccessedAt: "2026-09-20T00:00:00.000Z",
        }),
      ];
      for (const seed of seeds) {
        yield* repository.insert(seed);
      }

      const page = yield* repository.list({ nowIso });
      const mine = new Set(seeds.map((seed) => seed.memoryId));
      const expected = seeds.toSorted(
        (a, b) =>
          effectiveWeight(b, nowIso) - effectiveWeight(a, nowIso) ||
          a.memoryId.localeCompare(b.memoryId),
      );
      // The shared suite database holds other tests' rows; parity is checked
      // on this test's rows inside the global page.
      assert.deepStrictEqual(
        page.filter((row) => mine.has(row.memoryId)).map((row) => row.memoryId),
        expected.map((row) => row.memoryId),
      );
    }),
  );
  it.effect("treats a dropped capability marker as not recorded and keeps searching", () =>
    Effect.gen(function* () {
      const repository = yield* MindRepository;
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const projectId = ProjectId.makeUnsafe(PROJECTS.legacyMarker);
      const stored = yield* repository.insert(
        memoryInput({
          projectId,
          text: "legacy database fact about the marker",
          textHash: "legacy-marker-hash",
        }),
      );

      // A database migrated before the capability table existed: 158 already ran,
      // nothing re-probes, and there is no row to read.
      yield* sql`DROP TABLE mind_capabilities`;
      yield* Effect.gen(function* () {
        // Not recorded reads as "not unavailable", never as a degraded install.
        assert.isFalse(yield* repository.ftsIndexUnavailable());

        const candidates = yield* repository.searchCandidates({
          projectId,
          matchExpr: buildMindFtsMatchExpr("marker"),
          limit: 8,
        });
        assert.include(
          candidates.map((candidate) => candidate.memory.memoryId),
          stored.memoryId,
        );
      }).pipe(
        // Re-running 158 restores exactly what it produced originally: every
        // statement is IF NOT EXISTS, the probe rolls its savepoint back, and the
        // marker upserts, so the restore cannot drift as 158 changes.
        Effect.ensuring(
          Effect.gen(function* () {
            yield* Migration0158;
          }).pipe(Effect.orDie),
        ),
      );
    }),
  );
});
