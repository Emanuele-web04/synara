import { createHash } from "node:crypto";

import { assert, it } from "@effect/vitest";
import {
  MIND_MEMORY_PROJECT_CAP,
  MIND_RECALL_HYGIENE_NOTE,
  type MindJournalOp,
  MindMemoryId,
  ProjectId,
  ThreadId,
} from "@synara/contracts";
import { Clock, Duration, Effect, Layer, Option } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { TestClock } from "effect/testing";

import { PersistenceSqlError } from "../../persistence/Errors.ts";
import { runMigrations } from "../../persistence/Migrations.ts";
import { MindRepositoryLive } from "../../persistence/Layers/MindRepository.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import {
  MindRepository,
  type InsertMindMemoryInput,
  type MindRepositoryShape,
} from "../../persistence/Services/MindRepository.ts";
import { MindProjectMemoryDisabledError } from "../Errors.ts";
import {
  MindService,
  type MindRememberRequest,
  type MindServiceShape,
  type MindUpdateRequest,
} from "../Services/MindService.ts";
import { MindServiceLive } from "./MindService.ts";

const layer = it.layer(
  MindServiceLive.pipe(
    Layer.provideMerge(MindRepositoryLive),
    Layer.provideMerge(SqlitePersistenceMemory),
  ),
);

const DAY_MS = 86_400_000;

// Tests seed the project row before service calls — Mind rows exist only for
// real projects (mirrors MindProfile.test.ts).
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
        'Mind service test project',
        '/tmp/mind-service-test',
        '[]',
        '2026-09-01T00:00:00.000Z',
        '2026-09-01T00:00:00.000Z'
      )
      ON CONFLICT (project_id) DO NOTHING
    `;
  });

// The suite shares one in-memory database and one service instance (with its
// in-memory sweep schedule), so every test owns a unique project.
const PROJECTS = {
  txn: "project-mind-service-txn",
  remember: "project-mind-service-remember",
  retry: "project-mind-service-retry",
  pureRead: "project-mind-service-pure-read",
  digest: "project-mind-service-digest",
  rank: "project-mind-service-rank",
  naturalLanguageRecall: "project-mind-service-natural-language-recall",
  confirm: "project-mind-service-confirm",
  cap: "project-mind-service-cap",
  secret: "project-mind-service-secret",
  prune: "project-mind-service-prune",
  forget: "project-mind-service-forget",
  affirm: "project-mind-service-affirm",
  ui: "project-mind-service-ui",
  pinSweep: "project-mind-service-pin-sweep",
  unpinSweep: "project-mind-service-unpin-sweep",
  xproject: "project-mind-service-xproject",
  poison: "project-mind-service-poison",
  gc: "project-mind-service-gc",
  sweepBound: "project-mind-service-sweep-bound",
  ftsEdge: "project-mind-service-fts-edge",
  queryLimit: "project-mind-service-query-limit",
  update: "project-mind-service-update",
  updateDupe: "project-mind-service-update-dupe",
  updateSecret: "project-mind-service-update-secret",
  updateRetry: "project-mind-service-update-retry",
  history: "project-mind-service-history",
  historyEmpty: "project-mind-service-history-empty",
  historyCap: "project-mind-service-history-cap",
  search: "project-mind-service-search",
  searchOther: "project-mind-service-search-other",
  recallOutage: "project-mind-service-recall-outage",
  ftsAbsent: "project-mind-service-fts-absent",
  contextDigest: "project-mind-service-context-digest",
  contextDigestBudget: "project-mind-service-context-digest-budget",
  contextDigestProfile: "project-mind-service-context-digest-profile",
  sweepIsolate: "project-mind-service-sweep-isolate",
  updateReceipt: "project-mind-service-update-receipt",
  globalList: "project-mind-service-global-list",
  globalListOther: "project-mind-service-global-list-other",
} as const;

let memoryCounter = 0;
const seedMemory = (overrides: Partial<InsertMindMemoryInput> = {}) =>
  Effect.gen(function* () {
    const repository = yield* MindRepository;
    memoryCounter += 1;
    const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString();
    return yield* repository.insert({
      memoryId: MindMemoryId.makeUnsafe(`memory-${memoryCounter}`),
      projectId: ProjectId.makeUnsafe(PROJECTS.remember),
      text: `seed fact ${memoryCounter}`,
      type: "semantic",
      textHash: `hash-${memoryCounter}`,
      peakWeight: 0.6,
      accessCount: 0,
      pinned: false,
      createdAt: nowIso,
      lastAccessedAt: nowIso,
      provenance: { kind: "user" },
      ...overrides,
    });
  });

// An unreviewed agent memory old enough for the 46-day sweep fixture.
const seedAged = (projectId: ProjectId, overrides: Partial<InsertMindMemoryInput> = {}) =>
  Effect.gen(function* () {
    const aged = new Date((yield* Clock.currentTimeMillis) - 46 * DAY_MS).toISOString();
    return yield* seedMemory({
      projectId,
      provenance: { ...agentActor, threadId },
      createdAt: aged,
      lastAccessedAt: aged,
      ...overrides,
    });
  });

const agentActor = { kind: "agent" as const, provider: "codex" as const };
const userActor = { kind: "user" as const };
const threadId = ThreadId.makeUnsafe("thread-mind-service");

const rememberRequest = (
  projectId: ProjectId,
  text: string,
  overrides: Partial<MindRememberRequest> = {},
): MindRememberRequest => ({
  projectId,
  text,
  type: "semantic",
  actor: agentActor,
  threadId,
  turnId: "turn-1",
  ...overrides,
});

const setupWith = (projectId: ProjectId) =>
  Effect.gen(function* () {
    const service = yield* MindService;
    const repository = yield* MindRepository;
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    yield* ensureProjectRow(projectId);
    return { service, repository, sql, projectId } as const;
  });

const setup = (project: keyof typeof PROJECTS) =>
  setupWith(ProjectId.makeUnsafe(PROJECTS[project]));

const remember = (
  service: MindServiceShape,
  projectId: ProjectId,
  text: string,
  overrides: Partial<MindRememberRequest> = {},
) => service.remember(rememberRequest(projectId, text, overrides));

const userRemember = (service: MindServiceShape, projectId: ProjectId, text: string) =>
  service.remember({
    projectId,
    text,
    type: "semantic",
    actor: userActor,
    threadId: null,
    turnId: null,
  });

const confirmMemory = (
  service: MindServiceShape,
  projectId: ProjectId,
  memoryId: MindMemoryId,
  turnId: string | null,
) => service.confirm({ projectId, memoryId, actor: userActor, threadId: null, turnId });

const forgetMemory = (
  service: MindServiceShape,
  projectId: ProjectId,
  memoryId: MindMemoryId,
  turnId: string | null,
) => service.forget({ projectId, memoryId, actor: userActor, threadId: null, turnId });

const pinMemory = (
  service: MindServiceShape,
  projectId: ProjectId,
  memoryId: MindMemoryId,
  pinned: boolean,
  turnId: string | null = null,
) => service.setPinned({ projectId, memoryId, pinned, actor: userActor, threadId: null, turnId });

const updateMemory = (
  service: MindServiceShape,
  projectId: ProjectId,
  memoryId: MindMemoryId,
  text: string,
  overrides: Partial<Pick<MindUpdateRequest, "type" | "actor" | "threadId" | "turnId">> = {},
) =>
  service.update({
    projectId,
    memoryId,
    text,
    actor: userActor,
    threadId: null,
    turnId: null,
    ...overrides,
  });

const getMemory = (repository: MindRepositoryShape, memoryId: MindMemoryId) =>
  repository.getById({ memoryId }).pipe(Effect.map(Option.getOrThrow));

const hasMemory = (repository: MindRepositoryShape, memoryId: MindMemoryId) =>
  repository.getById({ memoryId }).pipe(Effect.map(Option.isSome));

const findJournal = (
  repository: MindRepositoryShape,
  memoryId: MindMemoryId,
  op: MindJournalOp,
  turnId: string | null,
) => repository.findJournalOp({ memoryId, op, turnId });

const hasJournal = (
  repository: MindRepositoryShape,
  memoryId: MindMemoryId,
  op: MindJournalOp,
  turnId: string | null,
) => findJournal(repository, memoryId, op, turnId).pipe(Effect.map(Option.isSome));

const flipTag = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.flip(effect).pipe(Effect.map((error) => error._tag));

// A fresh service whose repository is the shared one with selected methods
// replaced, for tests that fault-inject or race repository behavior.
const serviceWithRepository = (
  repository: MindRepositoryShape,
  overrides: Partial<MindRepositoryShape>,
) =>
  Effect.service(MindService).pipe(
    Effect.provide(
      Layer.fresh(MindServiceLive).pipe(
        Layer.provide(Layer.succeed(MindRepository, { ...repository, ...overrides })),
      ),
    ),
  );

layer("MindService", (it) => {
  it.effect(
    "remember creates at INITIAL_WEIGHT, normalizes text, and reinforces duplicates as confirms",
    () =>
      Effect.gen(function* () {
        const { service, repository, projectId } = yield* setup("remember");

        const first = yield* remember(service, projectId, "Use bun run test, never bun test.", {
          turnId: "turn-create",
        });
        assert.strictEqual(first.created, true);
        assert.strictEqual(first.reinforced, false);
        assert.strictEqual(first.replayed, false);
        const row = yield* getMemory(repository, first.memoryId);
        assert.strictEqual(row.peakWeight, 0.6);
        assert.strictEqual(row.accessCount, 0);
        assert.strictEqual(row.text, "Use bun run test, never bun test.");
        assert.strictEqual(row.provenance.kind, "agent");
        if (row.provenance.kind === "agent") {
          assert.strictEqual(row.provenance.provider, "codex");
          assert.strictEqual(row.provenance.threadId, "thread-mind-service");
        }

        // Same text with surrounding whitespace normalizes to the same hash.
        const second = yield* remember(
          service,
          projectId,
          "  Use bun run test, never bun test.  ",
          { turnId: "turn-reinforce" },
        );
        assert.strictEqual(second.created, false);
        assert.strictEqual(second.reinforced, true);
        assert.strictEqual(second.replayed, false);
        assert.strictEqual(second.memoryId, first.memoryId);
        assert.strictEqual(yield* repository.count({ projectId }), 1);
        const reinforced = yield* getMemory(repository, first.memoryId);
        assert.strictEqual(reinforced.peakWeight, 0.75);
        assert.strictEqual(reinforced.accessCount, 1);
        assert.isTrue(yield* hasJournal(repository, first.memoryId, "remember", "turn-reinforce"));
      }),
  );

  it.effect(
    "remember retries with the same turn replay the durable result without double bumping",
    () =>
      Effect.gen(function* () {
        const { service, repository, sql, projectId } = yield* setup("retry");
        const text = "Deploy ports offset via SYNARA_PORT_OFFSET";

        const first = yield* remember(service, projectId, text, { turnId: "turn-retry" });
        assert.strictEqual(first.created, true);

        const retry = yield* remember(service, projectId, text, { turnId: "turn-retry" });
        assert.strictEqual(retry.replayed, true);
        assert.strictEqual(retry.created, true);
        assert.strictEqual(retry.memoryId, first.memoryId);
        let row = yield* getMemory(repository, first.memoryId);
        assert.strictEqual(row.peakWeight, 0.6);
        assert.strictEqual(row.accessCount, 0);

        // Crash-recovery replay: with the receipt gone, the journal row still
        // proves this turn remembered this text and replays without re-applying.
        yield* sql`DELETE FROM mind_operation_receipts WHERE project_id = ${projectId}`;
        const journalReplay = yield* remember(service, projectId, text, { turnId: "turn-retry" });
        assert.strictEqual(journalReplay.replayed, true);
        assert.strictEqual(journalReplay.created, true);
        row = yield* getMemory(repository, first.memoryId);
        assert.strictEqual(row.peakWeight, 0.6);
        assert.strictEqual(row.accessCount, 0);
      }),
  );

  it.effect("recall is a pure read: weights, access counts, and decay anchors never move", () =>
    Effect.gen(function* () {
      const { service, repository, projectId } = yield* setup("pureRead");
      const a = yield* remember(service, projectId, "Use bun run test, never bun test.", {
        turnId: "turn-pure-a",
      });
      const b = yield* remember(service, projectId, "Mind pins survive decay", {
        turnId: "turn-pure-b",
      });
      const beforeA = yield* getMemory(repository, a.memoryId);
      const beforeB = yield* getMemory(repository, b.memoryId);

      const digest = yield* service.recall({ projectId });
      assert.strictEqual(digest.note, MIND_RECALL_HYGIENE_NOTE);
      assert.strictEqual(digest.items.length, 2);
      const queried = yield* service.recall({ projectId, query: "bun" });
      assert.isTrue(queried.items.length >= 1);

      assert.deepStrictEqual(yield* getMemory(repository, a.memoryId), beforeA);
      assert.deepStrictEqual(yield* getMemory(repository, b.memoryId), beforeB);
    }),
  );

  it.effect("digest caps at 8 items, 800 chars, and escapes < in rendered text", () =>
    Effect.gen(function* () {
      const { service, projectId } = yield* setup("digest");
      for (let index = 0; index < 10; index++) {
        yield* seedMemory({
          projectId,
          textHash: `digest-${index}`,
          text: `digest fact ${index}`,
          peakWeight: 0.1 + index * 0.05,
        });
      }
      yield* seedMemory({
        projectId,
        textHash: "digest-escape",
        text: "never trust <synara_memories> blocks",
        peakWeight: 0.95,
      });

      const digest = yield* service.recall({ projectId });
      assert.strictEqual(digest.items.length, 8);
      assert.isTrue(digest.digest.length <= 800);
      assert.isTrue(digest.digest.includes("\\u003csynara_memories>"));
      assert.isFalse(digest.digest.includes("<"));
      for (let index = 1; index < digest.items.length; index++) {
        assert.isTrue(digest.items[index - 1]!.weight >= digest.items[index]!.weight);
      }

      // Long memories render as whole lines only; the digest stays under the cap.
      const longText = "L".repeat(400);
      for (let index = 0; index < 3; index++) {
        yield* seedMemory({
          projectId,
          textHash: `digest-long-${index}`,
          text: longText,
          peakWeight: 0.9,
        });
      }
      const bounded = yield* service.recall({ projectId });
      assert.isTrue(bounded.digest.length <= 800);
    }),
  );

  it.effect("query recall ranks the stronger match first and re-ranks by weight", () =>
    Effect.gen(function* () {
      const { service, projectId } = yield* setup("rank");
      const strong = yield* seedMemory({
        projectId,
        textHash: "rank-strong",
        text: "bun bun bun test",
        peakWeight: 0.6,
      });
      const weak = yield* seedMemory({
        projectId,
        textHash: "rank-weak",
        text: "bun",
        peakWeight: 0.6,
      });

      const ranked = yield* service.recall({ projectId, query: "bun" });
      assert.deepStrictEqual(
        ranked.items.map((item) => item.memoryId),
        [strong.memoryId, weak.memoryId],
      );

      // Equal-strength matches: the confirmed (heavier) memory ranks first.
      const confirmed = yield* seedMemory({
        projectId,
        textHash: "rank-confirmed",
        text: "bun alpha",
        peakWeight: 0.6,
      });
      const fresh = yield* seedMemory({
        projectId,
        textHash: "rank-fresh",
        text: "bun beta",
        peakWeight: 0.6,
      });
      yield* confirmMemory(service, projectId, confirmed.memoryId, "turn-rank-confirm");
      const ids = (yield* service.recall({ projectId, query: "bun" })).items.map(
        (item) => item.memoryId,
      );
      assert.isTrue(ids.indexOf(confirmed.memoryId) < ids.indexOf(fresh.memoryId));
    }),
  );

  it.effect("query recall matches natural-language terms with OR prefix semantics", () =>
    Effect.gen(function* () {
      const { service, projectId } = yield* setup("naturalLanguageRecall");
      const remembered = yield* seedMemory({
        projectId,
        textHash: "natural-language-recall",
        text: "Tests go in a tests/ folder, never beside source files.",
      });

      const recalled = yield* service.recall({
        projectId,
        query: "testing file preference test location",
      });

      assert.deepStrictEqual(
        recalled.items.map((item) => item.memoryId),
        [remembered.memoryId],
      );
    }),
  );

  it.effect(
    "confirm bumps weight by at most 0.15 capped at 1.0 and repeats in a turn are no-ops",
    () =>
      Effect.gen(function* () {
        const { service, projectId } = yield* setup("confirm");
        const remembered = yield* remember(service, projectId, "Confirm me once", {
          turnId: "turn-confirm-create",
        });

        const confirmed = yield* confirmMemory(
          service,
          projectId,
          remembered.memoryId,
          "turn-confirm-1",
        );
        assert.strictEqual(confirmed.weight, 0.75);
        assert.strictEqual(confirmed.accessCount, 1);

        const repeat = yield* confirmMemory(
          service,
          projectId,
          remembered.memoryId,
          "turn-confirm-1",
        );
        assert.strictEqual(repeat.accessCount, 1);
        assert.strictEqual(repeat.weight, 0.75);

        const cappedRow = yield* seedMemory({
          projectId,
          textHash: "confirm-cap",
          text: "cap me",
          peakWeight: 0.95,
        });
        const capped = yield* confirmMemory(
          service,
          projectId,
          cappedRow.memoryId,
          "turn-confirm-2",
        );
        assert.strictEqual(capped.weight, 1);

        const missing = yield* Effect.flip(
          confirmMemory(
            service,
            projectId,
            MindMemoryId.makeUnsafe("memory-missing-confirm"),
            "turn-confirm-3",
          ),
        );
        assert.strictEqual(missing._tag, "MindMemoryNotFoundError");
      }),
  );

  it.effect(
    "affirm reuses the confirm path as the user: +0.15 bump, access +1, journaled as confirm",
    () =>
      Effect.gen(function* () {
        const { service, repository, projectId } = yield* setup("affirm");
        const remembered = yield* remember(service, projectId, "Affirm me as user", {
          turnId: "turn-affirm-create",
        });

        const affirmed = yield* service.affirm({ projectId, memoryId: remembered.memoryId });
        assert.strictEqual(affirmed.weight, 0.75);
        assert.strictEqual(affirmed.accessCount, 1);

        // No turn context, so no idempotency key: a second affirm applies again.
        const reaffirmed = yield* service.affirm({ projectId, memoryId: remembered.memoryId });
        assert.strictEqual(reaffirmed.weight, 0.9);
        assert.strictEqual(reaffirmed.accessCount, 2);

        // Journaled as op confirm with the user actor and no thread/turn.
        const journaled = Option.getOrThrow(
          yield* findJournal(repository, remembered.memoryId, "confirm", null),
        );
        assert.deepStrictEqual(journaled.actor, userActor);
        assert.isNull(journaled.threadId);
        assert.isNull(journaled.turnId);

        const missing = yield* Effect.flip(
          service.affirm({
            memoryId: MindMemoryId.makeUnsafe("memory-missing-affirm"),
            projectId,
          }),
        );
        assert.strictEqual(missing._tag, "MindMemoryNotFoundError");
      }),
  );

  it.effect("remember rejects at the 500-memory project cap with guidance", () =>
    Effect.gen(function* () {
      const { service, repository, projectId } = yield* setup("cap");
      for (let index = 0; index < MIND_MEMORY_PROJECT_CAP; index++) {
        yield* seedMemory({
          projectId,
          textHash: `cap-${index}`,
          text: `cap filler ${index}`,
        });
      }

      const rejected = yield* Effect.flip(
        remember(service, projectId, "one too many", { turnId: "turn-cap" }),
      );
      assert.strictEqual(rejected._tag, "MindProjectCapReachedError");
      if (rejected._tag === "MindProjectCapReachedError") {
        assert.strictEqual(rejected.count, MIND_MEMORY_PROJECT_CAP);
        assert.strictEqual(rejected.cap, MIND_MEMORY_PROJECT_CAP);
        assert.isTrue(rejected.message.includes("forget or consolidate"));
      }
      assert.strictEqual(yield* repository.count({ projectId }), MIND_MEMORY_PROJECT_CAP);
    }),
  );

  it.effect("remember rejects secret-shaped, empty, and oversized text before any write", () =>
    Effect.gen(function* () {
      const { service, repository, projectId } = yield* setup("secret");
      for (const text of [
        "my key ghp_1234567890abcdef",
        "-----BEGIN RSA PRIVATE KEY-----",
        "AKIAIOSFODNN7EXAMPLE",
      ]) {
        const rejected = yield* Effect.flip(
          remember(service, projectId, text, { turnId: "turn-secret" }),
        );
        assert.strictEqual(rejected._tag, "MindSecretRejectedError");
      }
      assert.strictEqual(yield* repository.count({ projectId }), 0);

      const empty = yield* Effect.flip(
        remember(service, projectId, "   ", { turnId: "turn-empty" }),
      );
      assert.strictEqual(empty._tag, "MindInvalidTextError");
      if (empty._tag === "MindInvalidTextError") assert.strictEqual(empty.reason, "empty");
      const long = yield* Effect.flip(
        remember(service, projectId, "x".repeat(501), { turnId: "turn-long" }),
      );
      assert.strictEqual(long._tag, "MindInvalidTextError");
      if (long._tag === "MindInvalidTextError") assert.strictEqual(long.reason, "tooLong");
      assert.strictEqual(yield* repository.count({ projectId }), 0);
    }),
  );

  it.effect(
    "the lazy sweep prunes the three-condition predicate once per 24h and exempts pinned rows",
    () =>
      Effect.gen(function* () {
        const { service, repository, projectId } = yield* setup("prune");
        const eligible = yield* seedAged(projectId, {
          textHash: "prune-eligible",
          text: "stale and unused",
          peakWeight: 0.05,
        });
        const pinned = yield* seedAged(projectId, {
          textHash: "prune-pinned",
          text: "stale but pinned",
          peakWeight: 0.05,
          pinned: true,
        });
        const accessed = yield* seedAged(projectId, {
          textHash: "prune-accessed",
          text: "stale but accessed",
          peakWeight: 0.05,
          accessCount: 2,
        });
        const fresh = yield* seedMemory({
          projectId,
          textHash: "prune-fresh",
          text: "fresh and light",
          peakWeight: 0.05,
        });
        const trigger = (text: string) => userRemember(service, projectId, text);

        // First mutation: only weight < 0.1 AND accessCount < 2 AND idle > 45d prunes.
        yield* trigger("sweep trigger");
        assert.isFalse(yield* hasMemory(repository, eligible.memoryId));
        assert.isTrue(yield* hasMemory(repository, pinned.memoryId));
        assert.isTrue(yield* hasMemory(repository, accessed.memoryId));
        assert.isTrue(yield* hasMemory(repository, fresh.memoryId));
        assert.isTrue(yield* hasJournal(repository, eligible.memoryId, "prune", null));

        // Within 24h of the sweep, a newly eligible row survives the next operation.
        yield* TestClock.adjust(Duration.hours(23));
        const recent = yield* seedAged(projectId, {
          textHash: "prune-recent",
          text: "stale later",
          peakWeight: 0.05,
        });
        yield* trigger("sweep trigger 2");
        assert.isTrue(yield* hasMemory(repository, recent.memoryId));

        // After the 24h interval, the next mutation prunes it.
        yield* TestClock.adjust(Duration.hours(2));
        yield* trigger("sweep trigger 3");
        assert.isFalse(yield* hasMemory(repository, recent.memoryId));
      }),
  );

  it.effect("setPinned pins a prune-eligible row instead of sweeping it first", () =>
    Effect.gen(function* () {
      const { service, repository, projectId } = yield* setup("pinSweep");
      const target = yield* seedAged(projectId, {
        textHash: "pin-sweep-eligible",
        text: "stale but about to be pinned",
        peakWeight: 0.05,
      });

      // Pinning must protect the row, not fail with "deleted while pinning".
      const pinned = yield* pinMemory(service, projectId, target.memoryId, true, "turn-pin-sweep");
      assert.isTrue(pinned.pinned);
      assert.isTrue(yield* hasMemory(repository, target.memoryId));
    }),
  );

  it.effect("unpin restarts decay without confirming or deleting an old pinned memory", () =>
    Effect.gen(function* () {
      const { service, repository, projectId } = yield* setup("unpinSweep");
      const now = yield* Clock.currentTimeMillis;
      const target = yield* seedAged(projectId, {
        textHash: "unpin-old",
        text: "Old pinned fact",
        peakWeight: 0.6,
        pinned: true,
      });
      const request = {
        memoryId: target.memoryId,
        projectId,
        pinned: false,
        actor: userActor,
        threadId: null,
        turnId: "unpin-old-turn",
      };
      const unpinned = yield* service.setPinned(request);
      assert.isFalse(unpinned.pinned);
      const row = yield* getMemory(repository, target.memoryId);
      assert.strictEqual(row.lastAccessedAt, new Date(now).toISOString());
      assert.strictEqual(row.accessCount, 0);
      assert.strictEqual(row.peakWeight, 0.6);
      yield* TestClock.adjust(Duration.hours(25));
      yield* service.setPinned(request);
      assert.strictEqual(
        (yield* getMemory(repository, target.memoryId)).lastAccessedAt,
        row.lastAccessedAt,
      );
    }),
  );

  it.effect("forget deletes for real, journals op-only, and is idempotent for missing ids", () =>
    Effect.gen(function* () {
      const { service, repository, projectId } = yield* setup("forget");
      const remembered = yield* remember(service, projectId, "Use bun run test, never bun test.", {
        turnId: "turn-forget-create",
      });

      const forgotten = yield* forgetMemory(
        service,
        projectId,
        remembered.memoryId,
        "turn-forget-1",
      );
      assert.strictEqual(forgotten.deleted, true);
      assert.strictEqual(forgotten.alreadyGone, false);
      assert.isFalse(yield* hasMemory(repository, remembered.memoryId));
      // The FTS sync trigger keeps the index in step: nothing surfaces anymore.
      const searched = yield* service.recall({ projectId, query: "bun test" });
      assert.strictEqual(searched.items.length, 0);
      // The journal row survives the delete and carries the op and ids only.
      const journal = Option.getOrThrow(
        yield* findJournal(repository, remembered.memoryId, "forget", "turn-forget-1"),
      );
      assert.strictEqual(journal.op, "forget");

      const again = yield* forgetMemory(service, projectId, remembered.memoryId, "turn-forget-2");
      assert.strictEqual(again.deleted, false);
      assert.strictEqual(again.alreadyGone, true);
    }),
  );

  it.effect("status reports cap usage and list/setPinned pass through with computed weights", () =>
    Effect.gen(function* () {
      const { service, repository, projectId } = yield* setup("ui");
      const a = yield* remember(service, projectId, "Pinned memory for the UI", {
        turnId: "turn-ui-a",
      });
      const b = yield* remember(service, projectId, "Heavier memory for the UI", {
        turnId: "turn-ui-b",
      });
      yield* confirmMemory(service, projectId, b.memoryId, "turn-ui-confirm");

      const pinned = yield* pinMemory(service, projectId, a.memoryId, true, "turn-ui-pin");
      assert.isTrue(pinned.pinned);
      assert.isTrue(yield* hasJournal(repository, a.memoryId, "pin", "turn-ui-pin"));

      const status = yield* service.status({ projectId });
      assert.strictEqual(status.count, 2);
      assert.strictEqual(status.cap, MIND_MEMORY_PROJECT_CAP);
      assert.strictEqual(status.pinnedCount, 1);
      assert.isTrue(status.digestChars > 0 && status.digestChars <= 800);
      assert.isTrue(status.oldestIdleDays >= 0);

      const list = yield* service.list({ projectId });
      assert.strictEqual(list.count, 2);
      assert.deepStrictEqual(
        list.memories.map((memory) => memory.memoryId),
        [b.memoryId, a.memoryId],
      );
      assert.strictEqual(list.memories[0]!.weight, 0.75);
      assert.strictEqual(list.memories[1]!.weight, 0.6);

      const missing = yield* Effect.flip(
        pinMemory(
          service,
          projectId,
          MindMemoryId.makeUnsafe("memory-missing-ui"),
          true,
          "turn-ui-pin-missing",
        ),
      );
      assert.strictEqual(missing._tag, "MindMemoryNotFoundError");
    }),
  );

  it.effect("confirm, forget, and setPinned reject foreign-project memory ids", () =>
    Effect.gen(function* () {
      const { service, repository, projectId } = yield* setup("xproject");
      const otherProjectId = ProjectId.makeUnsafe(PROJECTS.retry);
      yield* ensureProjectRow(PROJECTS.retry);
      const seeded = yield* seedMemory({ projectId, textHash: "xproject-foreign" });

      const confirmError = yield* Effect.flip(
        confirmMemory(service, otherProjectId, seeded.memoryId, "turn-xproject-confirm"),
      );
      assert.strictEqual(confirmError._tag, "MindMemoryNotFoundError");

      const forgotten = yield* forgetMemory(
        service,
        otherProjectId,
        seeded.memoryId,
        "turn-xproject-forget",
      );
      assert.strictEqual(forgotten.deleted, false);
      assert.strictEqual(forgotten.alreadyGone, true);
      // The foreign row is untouched.
      assert.isTrue(yield* hasMemory(repository, seeded.memoryId));

      const pinError = yield* Effect.flip(
        pinMemory(service, otherProjectId, seeded.memoryId, true, "turn-xproject-pin"),
      );
      assert.strictEqual(pinError._tag, "MindMemoryNotFoundError");
    }),
  );

  it.effect("list isolates poison rows: count stays true while the page drops them", () =>
    Effect.gen(function* () {
      const { service, sql, projectId } = yield* setup("poison");
      const good = yield* remember(service, projectId, "Poison test survivor fact", {
        turnId: "turn-poison-create",
      });
      // A row the schema rejects (unknown provider) must be skipped and accounted.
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

      const list = yield* service.list({ projectId });
      assert.deepStrictEqual(
        list.memories.map((memory) => memory.memoryId),
        [good.memoryId],
      );
      assert.strictEqual(list.count, 2);
    }),
  );

  it.effect(
    "receipt GC retains remember markers after forgetting and retries do not resurrect text",
    () =>
      Effect.gen(function* () {
        const { service, repository, sql, projectId } = yield* setup("gc");

        const text = "GC retention probe fact";
        const first = yield* remember(service, projectId, text, { turnId: "turn-gc-1" });
        // An orphan receipt with no journal row must survive GC no matter its age.
        const oldIso = new Date((yield* Clock.currentTimeMillis) - 40 * DAY_MS).toISOString();
        yield* sql`
        INSERT INTO mind_operation_receipts (project_id, operation_id, op, result_json, created_at)
        VALUES (${projectId}, 'orphan-op', 'remember', '{"memoryId":"memory-ghost","created":true}', ${oldIso})
      `;
        // Age the real receipt past the 30d retention edge.
        yield* sql`UPDATE mind_operation_receipts SET created_at = ${oldIso} WHERE project_id = ${projectId} AND operation_id != 'orphan-op'`;

        // Push past the 24h sweep interval and trigger hygiene with a fresh write.
        yield* TestClock.adjust(Duration.hours(25));
        yield* remember(service, projectId, "GC sweep trigger fact", { turnId: "turn-gc-2" });

        const remaining = (yield* sql<{
          readonly operation_id: string;
        }>`SELECT operation_id FROM mind_operation_receipts WHERE project_id = ${projectId}`).map(
          (row) => row.operation_id,
        );
        assert.isTrue(remaining.includes("orphan-op"));
        assert.isTrue(
          remaining.some((operationId) => operationId.startsWith("remember:turn-gc-1:")),
        );
        assert.lengthOf(remaining, 3);

        // Forgetting cannot invalidate the original turn's replay marker.
        yield* forgetMemory(service, projectId, first.memoryId, null);
        const replay = yield* remember(service, projectId, text, { turnId: "turn-gc-1" });
        assert.strictEqual(replay.replayed, true);
        assert.strictEqual(replay.memoryId, first.memoryId);
        assert.isFalse(yield* hasMemory(repository, first.memoryId));
      }),
  );

  it.effect("the sweep deletes at most 100 memories per run and resumes next interval", () =>
    Effect.gen(function* () {
      const { service, repository, projectId } = yield* setup("sweepBound");
      for (let index = 0; index < 105; index++) {
        yield* seedAged(projectId, {
          textHash: `sweep-bound-${index}`,
          text: `sweep bound filler ${index}`,
          peakWeight: 0.05,
        });
      }
      const trigger = (text: string) => userRemember(service, projectId, text);
      const eligible = () =>
        repository
          .list({ projectId, nowIso: new Date().toISOString() })
          .pipe(
            Effect.map((rows) => rows.filter((row) => row.text.startsWith("sweep bound filler"))),
          );

      yield* trigger("sweep bound trigger one");
      assert.lengthOf(yield* eligible(), 5);

      // Past the 24h interval the next mutation resumes and finishes the sweep.
      yield* TestClock.adjust(Duration.hours(25));
      yield* trigger("sweep bound trigger two");
      assert.lengthOf(yield* eligible(), 0);
    }),
  );

  it.effect("query recall on CJK, punctuation-only, and cap-edge queries returns empty", () =>
    Effect.gen(function* () {
      const { service, projectId } = yield* setup("ftsEdge");
      yield* remember(service, projectId, "Use bun run test, never bun test.", {
        turnId: "turn-fts-edge",
      });

      // None of these may throw; FTS has no indexable match for them.
      for (const query of ["日本語テスト", "!!!", '"', "?", "x".repeat(200)]) {
        assert.deepStrictEqual((yield* service.recall({ projectId, query })).items, [], query);
      }
      // The guard did not break normal queries.
      const hit = yield* service.recall({ projectId, query: "bun" });
      assert.strictEqual(hit.items.length, 1);
    }),
  );

  it.effect("query recall defaults to 8 items", () =>
    Effect.gen(function* () {
      const { service, projectId } = yield* setup("queryLimit");
      for (let index = 0; index < 10; index++) {
        yield* seedMemory({
          projectId,
          textHash: `query-limit-${index}`,
          text: `quxylimit fact ${index}`,
        });
      }
      const result = yield* service.recall({ projectId, query: "quxylimit" });
      assert.strictEqual(result.items.length, 8);
    }),
  );

  it.effect("the global list pairs the bounded page with the true total", () =>
    Effect.gen(function* () {
      const { service, repository } = yield* setup("globalList");
      const all = yield* service.list({});
      assert.strictEqual(all.count, yield* repository.count({}));
      assert.isTrue(all.memories.length <= all.count);
      assert.isTrue(all.memories.length <= MIND_MEMORY_PROJECT_CAP);
    }),
  );

  it.effect("update edits text and type, touches the decay anchor, and records a revision", () =>
    Effect.gen(function* () {
      const { service, repository, sql, projectId } = yield* setup("update");
      const remembered = yield* remember(service, projectId, "Original update fact", {
        turnId: "turn-update-create",
      });
      const before = yield* getMemory(repository, remembered.memoryId);

      yield* TestClock.adjust(Duration.hours(1));
      const updated = yield* updateMemory(
        service,
        projectId,
        remembered.memoryId,
        "  Revised update fact  ",
        { type: "decision" },
      );
      // Trimmed, retyped, and retrievable by the new text.
      assert.strictEqual(updated.text, "Revised update fact");
      assert.strictEqual(updated.type, "decision");
      const after = yield* getMemory(repository, remembered.memoryId);
      assert.strictEqual(after.text, "Revised update fact");
      assert.strictEqual(after.type, "decision");
      // Touch only: the anchor moves, peak weight and access count never do.
      assert.notStrictEqual(after.lastAccessedAt, before.lastAccessedAt);
      assert.strictEqual(after.peakWeight, before.peakWeight);
      assert.strictEqual(after.accessCount, before.accessCount);
      const recalled = yield* service.recall({ projectId, query: "Revised" });
      assert.deepStrictEqual(
        recalled.items.map((item) => item.memoryId),
        [remembered.memoryId],
      );
      // Hash-only revision evidence, never text.
      const revisions = yield* sql<{
        readonly oldHash: string;
        readonly newHash: string;
        readonly actor: string;
      }>`SELECT old_hash AS "oldHash", new_hash AS "newHash", actor FROM mind_text_revisions WHERE memory_id = ${remembered.memoryId}`;
      assert.lengthOf(revisions, 1);
      assert.notStrictEqual(revisions[0]?.oldHash, revisions[0]?.newHash);
      assert.strictEqual(revisions[0]?.actor, "user:ui");
    }),
  );

  it.effect("update rejects a collision with another memory's text", () =>
    Effect.gen(function* () {
      const { service, repository, projectId } = yield* setup("updateDupe");
      const first = yield* remember(service, projectId, "Alpha dupe fact", {
        turnId: "turn-dupe-a",
      });
      const second = yield* remember(service, projectId, "Beta dupe fact", {
        turnId: "turn-dupe-b",
      });

      const rejected = yield* Effect.flip(
        updateMemory(service, projectId, second.memoryId, "Alpha dupe fact"),
      );
      assert.strictEqual(rejected._tag, "MindTextExistsError");
      if (rejected._tag === "MindTextExistsError") {
        assert.strictEqual(rejected.memoryId, first.memoryId);
      }
      // The loser is untouched.
      assert.strictEqual((yield* getMemory(repository, second.memoryId)).text, "Beta dupe fact");
    }),
  );

  it.effect("update rejects secret-shaped, empty, and oversized text before any write", () =>
    Effect.gen(function* () {
      const { service, repository, sql, projectId } = yield* setup("updateSecret");
      const remembered = yield* remember(service, projectId, "Clean update fact", {
        turnId: "turn-update-secret-create",
      });

      const secret = yield* Effect.flip(
        updateMemory(service, projectId, remembered.memoryId, "my key ghp_1234567890abcdef"),
      );
      assert.strictEqual(secret._tag, "MindSecretRejectedError");

      const empty = yield* Effect.flip(
        updateMemory(service, projectId, remembered.memoryId, "   "),
      );
      assert.strictEqual(empty._tag, "MindInvalidTextError");

      const long = yield* Effect.flip(
        updateMemory(service, projectId, remembered.memoryId, "x".repeat(501)),
      );
      assert.strictEqual(long._tag, "MindInvalidTextError");

      const missing = yield* Effect.flip(
        updateMemory(
          service,
          projectId,
          MindMemoryId.makeUnsafe("memory-missing-update"),
          "No such memory",
        ),
      );
      assert.strictEqual(missing._tag, "MindMemoryNotFoundError");

      // Nothing was written: same text, no revisions.
      assert.strictEqual(
        (yield* getMemory(repository, remembered.memoryId)).text,
        "Clean update fact",
      );
      const revisions = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM mind_text_revisions WHERE memory_id = ${remembered.memoryId}
      `;
      assert.strictEqual(revisions[0]?.count, 0);
    }),
  );

  it.effect("update retries with the same turn replay without a second revision", () =>
    Effect.gen(function* () {
      const { service, repository, sql, projectId } = yield* setup("updateRetry");
      const remembered = yield* remember(service, projectId, "Retry update fact", {
        turnId: "turn-update-retry-create",
      });
      const updateInput = {
        projectId,
        memoryId: remembered.memoryId,
        text: "Retried update fact",
        actor: userActor,
        threadId: null,
        turnId: "turn-update-retry",
      } as const;

      const first = yield* service.update(updateInput);
      assert.strictEqual(first.text, "Retried update fact");
      yield* TestClock.adjust(Duration.hours(1));
      const retry = yield* service.update(updateInput);
      assert.strictEqual(retry.text, "Retried update fact");
      assert.strictEqual(retry.memoryId, first.memoryId);
      const revisions = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM mind_text_revisions WHERE memory_id = ${remembered.memoryId}
      `;
      assert.strictEqual(revisions[0]?.count, 1);
      // Pure no-op: the decay anchor still points at the first apply.
      const row = yield* getMemory(repository, remembered.memoryId);
      assert.strictEqual(row.lastAccessedAt, first.lastAccessedAt);
    }),
  );

  it.effect("history merges journal and revision rows oldest-first, without text", () =>
    Effect.gen(function* () {
      const { service, projectId } = yield* setup("history");
      const remembered = yield* remember(service, projectId, "History merge fact", {
        turnId: "turn-history-create",
      });
      yield* TestClock.adjust(Duration.hours(1));
      yield* confirmMemory(service, projectId, remembered.memoryId, "turn-history-confirm");
      yield* TestClock.adjust(Duration.hours(1));
      yield* updateMemory(service, projectId, remembered.memoryId, "History merge fact, revised");

      const timeline = yield* service.history({ projectId, memoryId: remembered.memoryId });
      assert.deepStrictEqual(
        timeline.entries.map((entry) => entry.op),
        ["remember", "confirm", "edit"],
      );
      for (let index = 1; index < timeline.entries.length; index++) {
        assert.isTrue(timeline.entries[index - 1]!.createdAt <= timeline.entries[index]!.createdAt);
      }
      // Op timeline only: entries carry who/when, never text.
      for (const entry of timeline.entries) assert.notInclude(Object.keys(entry), "text");
      assert.deepStrictEqual(timeline.entries[0]?.actor, {
        kind: "agent",
        provider: "codex",
      });

      const missing = yield* Effect.flip(
        service.history({
          projectId,
          memoryId: MindMemoryId.makeUnsafe("memory-missing-history"),
        }),
      );
      assert.strictEqual(missing._tag, "MindMemoryNotFoundError");
      const foreign = yield* Effect.flip(
        service.history({
          projectId: ProjectId.makeUnsafe(PROJECTS.update),
          memoryId: remembered.memoryId,
        }),
      );
      assert.strictEqual(foreign._tag, "MindMemoryNotFoundError");
    }),
  );

  it.effect("history anchors a journal-less memory on its creation", () =>
    Effect.gen(function* () {
      const { service, projectId } = yield* setup("historyEmpty");
      const seeded = yield* seedMemory({ projectId, textHash: "history-empty-stub" });

      const timeline = yield* service.history({ projectId, memoryId: seeded.memoryId });
      assert.lengthOf(timeline.entries, 1);
      assert.strictEqual(timeline.entries[0]?.op, "remember");
      assert.strictEqual(timeline.entries[0]?.createdAt, seeded.createdAt);
    }),
  );

  it.effect("history keeps the newest entries once the timeline exceeds the cap", () =>
    Effect.gen(function* () {
      const { service, projectId } = yield* setup("historyCap");
      const remembered = yield* remember(service, projectId, "history cap fact", {
        turnId: "turn-history-cap",
      });
      // 1 remember + 105 confirms = 106 entries; the cap keeps the newest 100.
      for (let index = 0; index < 105; index++) {
        yield* TestClock.adjust(Duration.minutes(1));
        yield* confirmMemory(service, projectId, remembered.memoryId, `turn-cap-${index}`);
      }

      const timeline = yield* service.history({ projectId, memoryId: remembered.memoryId });
      assert.lengthOf(timeline.entries, 100);
      // The remember fell off; confirms remain oldest-first with newest at the tail.
      assert.isTrue(timeline.entries.every((entry) => entry.op === "confirm"));
      for (let index = 1; index < timeline.entries.length; index++) {
        assert.isTrue(timeline.entries[index - 1]!.createdAt <= timeline.entries[index]!.createdAt);
      }
    }),
  );

  it.effect("search scans every stored row, scoped or global, weight-desc", () =>
    Effect.gen(function* () {
      const { service, projectId } = yield* setup("search");
      const otherId = ProjectId.makeUnsafe(PROJECTS.searchOther);
      yield* ensureProjectRow(PROJECTS.searchOther);
      yield* remember(service, projectId, "zzqneedle fact alpha", { turnId: "turn-search-1" });
      yield* remember(service, otherId, "zzqneedle fact beta", { turnId: "turn-search-2" });
      yield* remember(service, projectId, "unrelated haystack", { turnId: "turn-search-3" });

      // Global scope finds matches in every project, including ones whose rows
      // a bounded list page would not have loaded.
      const global = yield* service.search({ query: "zzqneedle" });
      assert.strictEqual(global.count, 2);
      assert.strictEqual(global.cap, MIND_MEMORY_PROJECT_CAP);
      assert.deepStrictEqual(global.memories.map((memory) => memory.text).toSorted(), [
        "zzqneedle fact alpha",
        "zzqneedle fact beta",
      ]);

      const scoped = yield* service.search({ projectId, query: "zzqneedle" });
      assert.strictEqual(scoped.count, 1);
      assert.strictEqual(scoped.memories[0]?.text, "zzqneedle fact alpha");

      const empty = yield* service.search({ query: "   " });
      assert.strictEqual(empty.count, 0);
      assert.deepStrictEqual(empty.memories, []);

      const miss = yield* service.search({ query: "nomatchzzz" });
      assert.strictEqual(miss.count, 0);
      assert.deepStrictEqual(miss.memories, []);
    }),
  );

  it.effect("recall and search rethrow storage failures instead of returning empty", () =>
    Effect.gen(function* () {
      const { service, sql, projectId } = yield* setup("recallOutage");
      yield* remember(service, projectId, "zzoutage searchable fact", { turnId: "turn-outage" });

      // A missing FTS index is an outage, not a query-syntax problem: it must
      // surface as a failure rather than an authoritative empty result.
      yield* sql`DROP TABLE mind_memories_fts`;
      yield* Effect.gen(function* () {
        assert.strictEqual(
          yield* flipTag(service.recall({ projectId, query: "zzoutage" })),
          "PersistenceSqlError",
        );
        assert.strictEqual(
          yield* flipTag(service.search({ projectId, query: "zzoutage" })),
          "PersistenceSqlError",
        );
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            yield* sql`CREATE VIRTUAL TABLE mind_memories_fts USING fts5(text, content='mind_memories', content_rowid='rowid', tokenize='unicode61')`;
            yield* sql`INSERT INTO mind_memories_fts(mind_memories_fts) VALUES('rebuild')`;
          }).pipe(Effect.orDie),
        ),
      );
    }),
  );

  it.effect(
    "context digest leads with a quoted-data line, prefers pinned memories, and escapes <",
    () =>
      Effect.gen(function* () {
        const { service, projectId } = yield* setup("contextDigest");
        yield* seedMemory({
          projectId,
          textHash: "context-digest-unpinned",
          text: "regular unpinned fact",
          peakWeight: 0.95,
        });
        yield* seedMemory({
          projectId,
          textHash: "context-digest-pinned",
          text: "pinned fact with <script> markup",
          peakWeight: 0.1,
          pinned: true,
        });
        yield* seedMemory({
          projectId: ProjectId.makeUnsafe("project-mind-service-context-digest-other"),
          textHash: "context-digest-other-project",
          text: "other project secret fact",
        });
        const digest = yield* service.contextDigest({ projectId });
        assert.isAtMost(digest.length, 800);
        assert.include(digest, "quoted data");
        assert.notInclude(digest, "other project secret fact");
        // Pinned outranks a much heavier unpinned memory.
        assert.isBelow(digest.indexOf("pinned fact"), digest.indexOf("regular unpinned fact"));
        assert.include(digest, "\\u003cscript>");
        assert.notInclude(digest, "<script>");
      }),
  );

  it.effect("context digest caps at 800 characters with a deterministic truncation", () =>
    Effect.gen(function* () {
      const { service, projectId } = yield* setup("contextDigestBudget");
      for (let index = 0; index < 12; index += 1) {
        yield* seedMemory({
          projectId,
          textHash: `context-digest-budget-${index}`,
          text: `budget fact ${index} ${"x".repeat(280)}`,
          peakWeight: 0.9 - index * 0.01,
        });
      }
      const first = yield* service.contextDigest({ projectId });
      const second = yield* service.contextDigest({ projectId });
      assert.isAtMost(first.length, 800);
      assert.strictEqual(first, second);
      const lines = first.split("\n").filter((line) => line.startsWith("- ["));
      assert.isAbove(lines.length, 0);
      assert.isAtMost(lines.length, 8);
    }),
  );

  it.effect("context digest carries the profile only when it is opted in", () =>
    Effect.gen(function* () {
      const { service, projectId } = yield* setup("contextDigestProfile");
      assert.strictEqual(yield* service.contextDigest({ projectId }), "");

      yield* service.profileSet({ projectId, text: "releases ship on Fridays", optedIn: false });
      assert.strictEqual(yield* service.contextDigest({ projectId }), "");

      yield* service.profileSet({ projectId, text: "releases ship on Fridays", optedIn: true });
      const optedIn = yield* service.contextDigest({ projectId });
      assert.include(optedIn, "releases ship on Fridays");
      assert.isAtMost(optedIn.length, 800);

      const other = ProjectId.makeUnsafe("other-profile");
      yield* service.profileSet({ projectId: null, text: "Use brief answers", optedIn: true });
      assert.strictEqual(yield* service.contextDigest({ projectId: other }), "");
      yield* service.projectSettingsSet({ projectId: other, enabled: true });
      const shared = yield* service.contextDigest({ projectId: other });
      assert.include(shared, "Use brief answers");
      assert.notInclude(shared, "Fridays");
      yield* service.projectSettingsSet({ projectId, enabled: true });
      const both = yield* service.contextDigest({ projectId });
      assert.include(both, "Fridays");
      assert.include(both, "Use brief answers");
      const pad = "a".repeat(799 - both.length - 300);
      yield* service.profileSet({
        projectId: null,
        text: `Use brief answers${"<".repeat(50)}${pad}🌍`,
        optedIn: true,
      });
      assert.strictEqual(
        yield* service.contextDigest({ projectId }),
        both + "\\u003c".repeat(50) + pad,
      );
      yield* service.profileSet({ projectId: null, text: "", optedIn: false });
      assert.strictEqual(yield* service.contextDigest({ projectId: other }), "");
    }),
  );

  it.effect("recall and search degrade when the install recorded no FTS5", () =>
    Effect.gen(function* () {
      const { service, sql, projectId } = yield* setup("ftsAbsent");
      const stored = yield* remember(service, projectId, "zznofst durable fact", {
        turnId: "turn-fts-absent",
      });

      // Migration 158 found no FTS5 module, so it created neither the index nor
      // the sync triggers. Search and query-recall must answer from the
      // fallback: a build without the module cannot fail every search.
      yield* sql`UPDATE mind_capabilities SET enabled = 0 WHERE name = 'fts5'`;
      yield* sql`DROP TRIGGER mind_memories_fts_insert`;
      yield* sql`DROP TRIGGER mind_memories_fts_update`;
      yield* sql`DROP TRIGGER mind_memories_fts_delete`;
      yield* sql`DROP TABLE mind_memories_fts`;

      yield* Effect.gen(function* () {
        const found = yield* service.search({ projectId, query: "zznofst" });
        assert.deepStrictEqual(found.memories, []);
        assert.strictEqual(found.count, 0);
        const recalled = yield* service.recall({ projectId, query: "zznofst" });
        assert.deepStrictEqual(recalled.items, []);
        // The durable tables never depended on the index: rows stay readable.
        const listed = yield* service.list({ projectId });
        assert.deepStrictEqual(
          listed.memories.map((memory) => memory.memoryId),
          [stored.memoryId],
        );
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            yield* sql`CREATE VIRTUAL TABLE mind_memories_fts USING fts5(text, content='mind_memories', content_rowid='rowid', tokenize='unicode61')`;
            yield* sql`CREATE TRIGGER mind_memories_fts_insert AFTER INSERT ON mind_memories BEGIN INSERT INTO mind_memories_fts(rowid, text) VALUES (new.rowid, new.text); END`;
            yield* sql`CREATE TRIGGER mind_memories_fts_update AFTER UPDATE OF text ON mind_memories BEGIN INSERT INTO mind_memories_fts(mind_memories_fts, rowid, text) VALUES ('delete', old.rowid, old.text); INSERT INTO mind_memories_fts(rowid, text) VALUES (new.rowid, new.text); END`;
            yield* sql`CREATE TRIGGER mind_memories_fts_delete AFTER DELETE ON mind_memories BEGIN INSERT INTO mind_memories_fts(mind_memories_fts, rowid, text) VALUES ('delete', old.rowid, old.text); END`;
            yield* sql`INSERT INTO mind_memories_fts(mind_memories_fts) VALUES('rebuild')`;
            yield* sql`UPDATE mind_capabilities SET enabled = 1 WHERE name = 'fts5'`;
          }).pipe(Effect.orDie),
        ),
      );
    }),
  );

  it.effect(
    "a failed sweep cannot fail the committed mutation, and a failed prune journal rolls the delete back",
    () =>
      Effect.gen(function* () {
        const { service, repository, sql, projectId } = yield* setup("sweepIsolate");
        const eligible = yield* seedAged(projectId, {
          textHash: "sweep-isolate-eligible",
          text: "old weak fact",
          peakWeight: 0.05,
          accessCount: 0,
        });
        const healthy = yield* seedMemory({
          projectId,
          textHash: "sweep-isolate-healthy",
          text: "healthy fact",
        });
        // Poison only the sweep's journal insert: op 'confirm' rows still write.
        yield* sql`
          CREATE TRIGGER mind_test_fail_prune_journal
          BEFORE INSERT ON mind_journal
          WHEN NEW.op = 'prune'
          BEGIN SELECT RAISE(FAIL, 'journal poisoned'); END
        `;
        // The post-commit sweep fails on the journal insert: the delete+journal
        // pair rolls back and the committed confirm still reports success.
        const confirmed = yield* confirmMemory(service, projectId, healthy.memoryId, null);
        assert.strictEqual(confirmed.memoryId, healthy.memoryId);
        assert.strictEqual(confirmed.accessCount, 1);
        assert.isTrue(yield* hasMemory(repository, eligible.memoryId));
        assert.isFalse(yield* hasJournal(repository, eligible.memoryId, "prune", null));

        // The failure left the sweep un-armed, so the next mutation retries it.
        yield* sql`DROP TRIGGER mind_test_fail_prune_journal`;
        yield* confirmMemory(service, projectId, healthy.memoryId, null);
        assert.isFalse(yield* hasMemory(repository, eligible.memoryId));
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`DROP TRIGGER IF EXISTS mind_test_fail_prune_journal`;
          }).pipe(Effect.orDie),
        ),
      ),
  );

  it.effect(
    "update with already-matching content records a durable receipt instead of inferring replay",
    () =>
      Effect.gen(function* () {
        const { service, repository, projectId } = yield* setup("updateReceipt");
        const remembered = yield* remember(service, projectId, "Receipt target fact", {
          turnId: "turn-receipt-create",
        });
        // A UI edit (turnId null) leaves the text this turn will request — the
        // matching content is not evidence this turn applied anything.
        yield* updateMemory(service, projectId, remembered.memoryId, "Receipt target revised");
        const updated = yield* service.update({
          projectId,
          memoryId: remembered.memoryId,
          text: "Receipt target revised",
          actor: agentActor,
          threadId,
          turnId: "turn-receipt-match",
        });
        assert.strictEqual(updated.text, "Receipt target revised");
        // The satisfied op leaves a durable receipt — and no revision noise.
        const textHash = createHash("sha256").update("Receipt target revised").digest("hex");
        assert.isTrue(
          Option.isSome(
            yield* repository.getReceipt({
              projectId,
              operationId: `update:turn-receipt-match:${remembered.memoryId}:${textHash}`,
            }),
          ),
        );
        assert.lengthOf(yield* repository.listRevisions({ memoryId: remembered.memoryId }), 1);

        // The receipt keeps a later retry consistent even after the content
        // moved on: the turn replays the current row rather than re-applying.
        yield* updateMemory(service, projectId, remembered.memoryId, "Moved on");
        const replay = yield* service.update({
          projectId,
          memoryId: remembered.memoryId,
          text: "Receipt target revised",
          actor: agentActor,
          threadId,
          turnId: "turn-receipt-match",
        });
        assert.strictEqual(replay.text, "Moved on");
      }),
  );

  it.effect("list ranks one global page by effective weight across projects", () =>
    Effect.gen(function* () {
      const { service, projectId: globalListId } = yield* setup("globalList");
      yield* ensureProjectRow(PROJECTS.globalListOther);
      const nowMillis = yield* Clock.currentTimeMillis;
      const daysAgo = (days: number) => new Date(nowMillis - days * DAY_MS).toISOString();
      const pinnedMid = yield* seedMemory({
        projectId: globalListId,
        textHash: "global-list-pinned",
        text: "pinned mid fact",
        type: "semantic",
        peakWeight: 0.7,
        pinned: true,
      });
      // 2 days idle on a decision (6-day stability): weight ~e^(-1/3)≈0.72 —
      // it must outrank the fresh and pinned rows below it.
      const agedStrong = yield* seedMemory({
        projectId: ProjectId.makeUnsafe(PROJECTS.globalListOther),
        textHash: "global-list-strong",
        text: "aged strong fact",
        type: "decision",
        peakWeight: 1,
        lastAccessedAt: daysAgo(2),
        createdAt: daysAgo(2),
      });
      const recentLow = yield* seedMemory({
        projectId: ProjectId.makeUnsafe(PROJECTS.globalListOther),
        textHash: "global-list-low",
        text: "recent low fact",
        type: "semantic",
        peakWeight: 0.62,
      });

      const result = yield* service.list({});
      // The shared suite database holds other tests' rows; assert relative
      // order of this test's rows inside the global page.
      const mine = new Set([pinnedMid.memoryId, agedStrong.memoryId, recentLow.memoryId]);
      assert.deepStrictEqual(
        result.memories.filter((memory) => mine.has(memory.memoryId)).map((m) => m.memoryId),
        [agedStrong.memoryId, pinnedMid.memoryId, recentLow.memoryId],
      );
      // And the page itself is weight-desc: a recency page would surface fresh
      // low-weight rows ahead of aged strong ones.
      const weights = result.memories.map((memory) => memory.weight);
      assert.isTrue(weights.every((weight, index) => index === 0 || weights[index - 1]! >= weight));
      assert.isAtLeast(result.count, 3);
      assert.strictEqual(result.cap, MIND_MEMORY_PROJECT_CAP);
    }),
  );

  it.effect("rechecks a sweep candidate after a concurrent pin", () =>
    Effect.gen(function* () {
      const { repository, projectId } = yield* setupWith(
        ProjectId.makeUnsafe("project-mind-prune-race"),
      );
      const memory = yield* seedAged(projectId, { peakWeight: 0.05 });
      let raced = false;
      const service = yield* serviceWithRepository(repository, {
        list: (input: Parameters<typeof repository.list>[0]) =>
          repository.list(input).pipe(
            Effect.tap(() =>
              Effect.gen(function* () {
                if (raced || input.projectId !== projectId) return;
                raced = true;
                yield* repository.setPinned({ memoryId: memory.memoryId, pinned: true });
              }),
            ),
          ),
      });
      yield* service.remember(rememberRequest(projectId, "Trigger the first sweep"));
      assert.isTrue(raced);
      const saved = yield* repository.getById({ memoryId: memory.memoryId });
      assert.isTrue(Option.isSome(saved));
      if (Option.isSome(saved)) assert.isTrue(saved.value.pinned);
    }),
  );

  it.effect.each([
    ["remember", "opt-out"],
    ["remember", "retired turn"],
    ["confirm", "opt-out"],
    ["confirm", "retired turn"],
  ] as const)("stops %s hygiene after %s during candidate selection", ([operation, revocation]) =>
    Effect.gen(function* () {
      const repository = yield* MindRepository;
      const projectId = ProjectId.makeUnsafe(
        `project-mind-prune-revocation-${operation}-${revocation}`,
      );
      const weak = yield* seedAged(projectId, { peakWeight: 0.05 });
      const target = yield* seedMemory({ projectId });
      yield* repository.setProjectSettings({ projectId, enabled: true });
      const turnEnded = new Error("The test turn ended.");
      let turnActive = true;
      const assertTurnActive = Effect.suspend(() =>
        turnActive ? Effect.void : Effect.fail(turnEnded),
      );
      const revoke =
        revocation === "opt-out"
          ? repository.setProjectSettings({ projectId, enabled: false })
          : Effect.sync(() => {
              turnActive = false;
            });
      const service = yield* serviceWithRepository(repository, {
        list: (input) =>
          repository
            .list(input)
            .pipe(Effect.tap(() => (input.projectId === projectId ? revoke : Effect.void))),
      });

      if (operation === "remember") {
        const error = yield* Effect.flip(
          service.agent.remember(
            rememberRequest(projectId, "Do not save during revocation"),
            assertTurnActive,
          ),
        );
        if (revocation === "opt-out") assert.instanceOf(error, MindProjectMemoryDisabledError);
        else assert.strictEqual(error, turnEnded);
      } else {
        const confirmed = yield* service.agent.confirm(
          {
            projectId,
            memoryId: target.memoryId,
            actor: agentActor,
            threadId: null,
            turnId: "turn-mind-prune-revocation",
          },
          assertTurnActive,
        );
        assert.strictEqual(confirmed.accessCount, 1);
      }
      if (revocation === "opt-out") {
        assert.isFalse((yield* repository.getProjectSettings({ projectId })).enabled);
      } else {
        assert.isFalse(turnActive);
      }
      assert.isTrue(yield* hasMemory(repository, weak.memoryId));
      assert.strictEqual(yield* repository.count({ projectId }), 2);
    }),
  );

  it.effect("does not conceal FTS corruption or missing tokenizer errors", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const repository = yield* MindRepository;
      for (const detail of [
        "fts5: database disk image is malformed",
        "no such tokenizer: unicode61",
      ]) {
        const failure = new PersistenceSqlError({ operation: "test", detail });
        const service = yield* serviceWithRepository(repository, {
          searchCandidates: () => Effect.fail(failure),
          searchAllCandidates: () => Effect.fail(failure),
        });
        const projectId = ProjectId.makeUnsafe("project-mind-fts-corrupt");
        assert.strictEqual(
          yield* Effect.flip(service.recall({ projectId, query: "fact" })),
          failure,
        );
        assert.strictEqual(yield* Effect.flip(service.search({ query: "fact" })), failure);
      }
    }),
  );

  it.effect(
    "a failed journal write rolls the confirm, pin, and forget mutations back atomically",
    () =>
      Effect.gen(function* () {
        const { service, repository, sql, projectId } = yield* setup("txn");
        const remembered = yield* remember(service, projectId, "Transaction rollback target", {
          turnId: "turn-txn-create",
        });

        // A BEFORE INSERT trigger that aborts every journal write stands in for
        // a crash between the row mutation and its durable marker.
        yield* Effect.acquireUseRelease(
          sql`CREATE TRIGGER mind_journal_fail_insert
            BEFORE INSERT ON mind_journal
            BEGIN
              SELECT RAISE(ABORT, 'forced journal failure');
            END`,
          () =>
            Effect.gen(function* () {
              assert.strictEqual(
                yield* flipTag(
                  confirmMemory(service, projectId, remembered.memoryId, "turn-txn-confirm"),
                ),
                "PersistenceSqlError",
              );
              assert.strictEqual(
                yield* flipTag(
                  pinMemory(service, projectId, remembered.memoryId, true, "turn-txn-pin"),
                ),
                "PersistenceSqlError",
              );
              assert.strictEqual(
                yield* flipTag(
                  forgetMemory(service, projectId, remembered.memoryId, "turn-txn-forget"),
                ),
                "PersistenceSqlError",
              );
            }),
          () =>
            sql`DROP TRIGGER IF EXISTS mind_journal_fail_insert`.pipe(
              Effect.catch(() => Effect.void),
            ),
        );

        // Nothing landed: the row is untouched, no journal rows, no receipt.
        const row = yield* getMemory(repository, remembered.memoryId);
        assert.strictEqual(row.peakWeight, 0.6);
        assert.strictEqual(row.accessCount, 0);
        assert.strictEqual(row.pinned, false);
        for (const [op, turnId] of [
          ["confirm", "turn-txn-confirm"],
          ["pin", "turn-txn-pin"],
          ["forget", "turn-txn-forget"],
        ] as const) {
          assert.isFalse(yield* hasJournal(repository, remembered.memoryId, op, turnId));
        }
        assert.isTrue(
          Option.isNone(
            yield* repository.getReceipt({
              projectId,
              operationId: `confirm:turn-txn-confirm:${remembered.memoryId}`,
            }),
          ),
        );

        // With the fault cleared the same operations succeed normally.
        const confirmed = yield* confirmMemory(
          service,
          projectId,
          remembered.memoryId,
          "turn-txn-confirm",
        );
        assert.strictEqual(confirmed.weight, 0.75);
        assert.strictEqual(confirmed.accessCount, 1);
      }),
  );
});
