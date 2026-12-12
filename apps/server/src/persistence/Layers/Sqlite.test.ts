import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { afterEach, describe, expect, it, vi } from "vitest";

import { makeSqlitePersistenceLive } from "./Sqlite.ts";
import { resolveSqliteMemoryBudget } from "../sqliteMemoryBudget.ts";
import {
  reclaimFreedSqlitePages,
  reclaimLegacySqliteDatabase,
  shrinkSqliteMemory,
} from "../SqliteReclamation.ts";
import { runProcess } from "../../processRunner.ts";

const tempDirectories: Array<string> = [];

async function makeDbPath(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "synara-sqlite-live-"));
  tempDirectories.push(directory);
  return path.join(directory, "state.sqlite");
}

async function createNormalWalSnapshot(dbPath: string): Promise<Buffer> {
  const seedPath = `${dbPath}.seed`;
  const seed = new DatabaseSync(seedPath);
  try {
    seed.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA wal_autocheckpoint = 0;
      CREATE TABLE recovery_probe(value TEXT NOT NULL);
    `);
    seed.prepare("INSERT INTO recovery_probe(value) VALUES (?)").run("survives-recovery");
    await Promise.all(
      ["", "-wal", "-shm"].map((suffix) =>
        fs.copyFile(`${seedPath}${suffix}`, `${dbPath}${suffix}`),
      ),
    );
    return fs.readFile(`${dbPath}-shm`);
  } finally {
    seed.close();
  }
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    tempDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true })),
  );
});

describe("SQLite persistence", () => {
  it("reclaims a bounded batch of deleted pages without removing retained rows", async () => {
    const dbPath = await makeDbPath();
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const [mode] = yield* sql<{ readonly auto_vacuum: number }>`PRAGMA auto_vacuum`;
        expect(mode?.auto_vacuum).toBe(2);
        yield* sql`CREATE TABLE reclaim_probe(id INTEGER PRIMARY KEY, payload BLOB)`;
        yield* sql`
          WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<512)
          INSERT INTO reclaim_probe SELECT x, zeroblob(16384) FROM n
        `;
        yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`;
        yield* sql`DELETE FROM reclaim_probe WHERE id>32`;
        const [before] = yield* sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`;
        expect(before!.freelist_count).toBeGreaterThan(256);
        const sizeBefore = yield* Effect.promise(() => fs.stat(dbPath));
        yield* reclaimFreedSqlitePages(sql);
        const [after] = yield* sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`;
        expect(after!.freelist_count).toBeGreaterThan(0);
        expect(before!.freelist_count - after!.freelist_count).toBe(256);
        const sizeAfter = yield* Effect.promise(() => fs.stat(dbPath));
        expect(sizeAfter.size).toBeLessThan(sizeBefore.size);
        const rows = yield* sql<{ readonly count: number; readonly bytes: number }>`
          SELECT count(*) AS count, sum(length(payload)) AS bytes FROM reclaim_probe
        `;
        expect(rows).toEqual([{ count: 32, bytes: 32 * 16384 }]);
        expect(yield* sql`PRAGMA integrity_check`).toEqual([{ integrity_check: "ok" }]);
      }).pipe(
        Effect.provide(makeSqlitePersistenceLive(dbPath).pipe(Layer.provide(NodeServices.layer))),
      ),
    );
  });

  it("enables incremental reclamation before Bun's client can create a WAL database", async () => {
    const dbPath = await makeDbPath();
    const source = `
      import { Effect, Layer } from "effect";
      import * as NodeServices from "@effect/platform-node/NodeServices";
      import * as SqlClient from "effect/unstable/sql/SqlClient";
      import { makeSqlitePersistenceLive } from ${JSON.stringify(new URL("./Sqlite.ts", import.meta.url).href)};
      await Effect.runPromise(Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const [mode] = yield* sql\x60PRAGMA auto_vacuum\x60;
        if (mode.auto_vacuum !== 2) throw new Error("New Bun database did not enable incremental reclamation");
      }).pipe(Effect.provide(makeSqlitePersistenceLive(process.argv[1]).pipe(Layer.provide(NodeServices.layer)))));
    `;
    await runProcess("bun", ["--eval", source, dbPath], { timeoutMs: 10_000 });
  });

  it.each([
    { runtime: "Bun", executable: "bun", legacyNode: false },
    { runtime: "Node", executable: "node", legacyNode: false },
    { runtime: "Node without the transaction getter", executable: "node", legacyNode: true },
  ])(
    "fences writes after an automatic rollback on $runtime",
    async ({ executable, legacyNode }) => {
      const dbPath = await makeDbPath();
      const source = `
      import assert from "node:assert/strict";
      import { Effect } from "effect";
      import * as SqlClient from "effect/unstable/sql/SqlClient";
      const { layer } = await import(process.versions.bun
        ? "@effect/sql-sqlite-bun/SqliteClient"
        : ${JSON.stringify(new URL("../NodeSqliteClient.ts", import.meta.url).href)});
      if (${legacyNode}) {
        const { DatabaseSync } = await import("node:sqlite");
        Object.defineProperty(DatabaseSync.prototype, "isTransaction", {
          configurable: true,
          get: () => undefined,
        });
      }

      await Effect.runPromise(Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql\x60CREATE TABLE recovery_probe(id INTEGER PRIMARY KEY, payload BLOB)\x60;
        const [{ page_count }] = yield* sql\x60PRAGMA page_count\x60;
        yield* sql.unsafe("PRAGMA max_page_count = " + (page_count + 1));

        const oversized = sql\x60INSERT INTO recovery_probe VALUES (2, zeroblob(1048576))\x60;
        for (const failure of [
          oversized,
          oversized.raw,
          oversized.values,
          oversized.unprepared,
          sql.withTransaction(oversized),
        ]) {
          let original;
          const error = yield* sql.withTransaction(Effect.gen(function* () {
            yield* sql\x60INSERT INTO recovery_probe VALUES (1, x'01')\x60;
            original = yield* failure.pipe(Effect.flip);
            assert.equal(original.cause.errcode ?? original.cause.errno, 13);

            const later = sql\x60INSERT INTO recovery_probe VALUES (3, x'03') RETURNING id\x60;
            for (const statement of [later, later.raw, later.values, later.unprepared]) {
              assert.equal(yield* statement.pipe(Effect.flip), original);
            }
            assert.equal(yield* sql.withTransaction(Effect.void).pipe(Effect.flip), original);
          })).pipe(Effect.flip);
          assert.equal(error, original);
          assert.deepEqual(yield* sql\x60SELECT id FROM recovery_probe\x60, []);
        }

        const explicitRollback = yield* sql\x60ROLLBACK\x60.unprepared.pipe(Effect.flip);
        assert.match(explicitRollback.cause.message, /no transaction is active/);
        const syntax = yield* sql\x60SELEC nonsense\x60.pipe(Effect.flip);
        assert.match(syntax.message, /^Failed to (prepare|execute) statement$/);
        yield* sql.withTransaction(Effect.gen(function* () {
          yield* sql\x60INSERT INTO recovery_probe VALUES (4, x'04')\x60;
          const missingSavepoint = yield* sql\x60ROLLBACK TO SAVEPOINT missing\x60.unprepared.pipe(Effect.flip);
          assert.match(missingSavepoint.cause.message, /no such savepoint/);
          const unique = yield* sql.withTransaction(Effect.gen(function* () {
            yield* sql\x60INSERT INTO recovery_probe VALUES (5, x'05')\x60;
            yield* sql\x60INSERT INTO recovery_probe VALUES (4, x'04')\x60;
          })).pipe(Effect.flip);
          assert.match(unique.cause.message, /UNIQUE constraint failed/);
          yield* sql\x60INSERT INTO recovery_probe VALUES (6, x'06')\x60;
        }));
        const [{ integrity_check }] = yield* sql\x60PRAGMA integrity_check\x60;
        assert.equal(integrity_check, "ok");
      }).pipe(Effect.provide(layer({ filename: process.argv[1] }))));
    `;
      await runProcess(executable, ["--input-type=module", "--eval", source, dbPath], {
        timeoutMs: 10_000,
      });
      const reopened = new DatabaseSync(dbPath);
      try {
        expect(reopened.prepare("SELECT id FROM recovery_probe ORDER BY id").all()).toEqual([
          { id: 4 },
          { id: 6 },
        ]);
      } finally {
        reopened.close();
      }
    },
  );

  it.each([
    { runtime: "Bun", executable: "bun", legacyNode: false },
    { runtime: "Node", executable: "node", legacyNode: false },
    { runtime: "Node without the transaction getter", executable: "node", legacyNode: true },
  ])(
    "never reports an implicitly rolled back transaction as committed on $runtime",
    async ({ executable, legacyNode }) => {
      const dbPath = await makeDbPath();
      const source = `
      import assert from "node:assert/strict";
      import { Effect } from "effect";
      import * as SqlClient from "effect/unstable/sql/SqlClient";
      const { layer } = await import(process.versions.bun
        ? "@effect/sql-sqlite-bun/SqliteClient"
        : ${JSON.stringify(new URL("../NodeSqliteClient.ts", import.meta.url).href)});
      if (${legacyNode}) {
        const { DatabaseSync } = await import("node:sqlite");
        Object.defineProperty(DatabaseSync.prototype, "isTransaction", {
          configurable: true,
          get: () => undefined,
        });
      }

      await Effect.runPromise(Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql\x60CREATE TABLE commit_probe(id INTEGER PRIMARY KEY, payload BLOB)\x60;
        const [{ page_count }] = yield* sql\x60PRAGMA page_count\x60;
        yield* sql.unsafe("PRAGMA max_page_count = " + (page_count + 1));

        // SQLite abandons the transaction on its own when the write cannot fit.
        const failure = yield* sql.withTransaction(Effect.gen(function* () {
          yield* sql\x60INSERT INTO commit_probe VALUES (1, x'01')\x60;
          yield* sql\x60INSERT INTO commit_probe VALUES (2, zeroblob(1048576))\x60;
        })).pipe(Effect.flip);
        assert.equal(failure.cause.errcode ?? failure.cause.errno, 13);

        // Rows come from different drivers, so compare ids rather than shapes.
        const ids = (rows) => rows.map((row) => row.id);
        // The abandoned transaction must not be reported as saved.
        assert.deepEqual(ids(yield* sql\x60SELECT id FROM commit_probe\x60), []);

        // Nor may its failure leak into the next transaction on this connection.
        yield* sql.withTransaction(sql\x60INSERT INTO commit_probe VALUES (3, x'03')\x60);
        assert.deepEqual(ids(yield* sql\x60SELECT id FROM commit_probe\x60), [3]);
      }).pipe(Effect.provide(layer({ filename: process.argv[1] }))));
    `;
      await runProcess(executable, ["--input-type=module", "--eval", source, dbPath], {
        timeoutMs: 10_000,
      });
      const reopened = new DatabaseSync(dbPath);
      try {
        expect(reopened.prepare("SELECT id FROM commit_probe ORDER BY id").all()).toEqual([
          { id: 3 },
        ]);
      } finally {
        reopened.close();
      }
    },
  );

  it.each([0, 1])(
    "reclaims legacy free space on close and preserves existing mode %s",
    async (mode) => {
      const dbPath = await makeDbPath();
      const seeded = new DatabaseSync(dbPath);
      seeded.exec(`
      PRAGMA auto_vacuum=${mode};
      CREATE TABLE reclaim_probe(id INTEGER PRIMARY KEY, payload BLOB);
      WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<2048)
      INSERT INTO reclaim_probe SELECT x, zeroblob(16384) FROM n;
      DELETE FROM reclaim_probe WHERE id>32;
    `);
      seeded.close();
      const marker = path.join(path.dirname(dbPath), "maintenance-lock-owner");
      const preload = path.join(path.dirname(dbPath), "lock-owner.mjs");
      await fs.writeFile(
        preload,
        `
      import { existsSync, writeFileSync } from "node:fs";
      writeFileSync(${JSON.stringify(marker)}, existsSync(process.argv[1] + ".lifecycle-lock") ? "owned" : "missing");
    `,
      );
      vi.stubEnv("NODE_OPTIONS", `--import=${preload}`);
      await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const [liveMode] = yield* sql<{ readonly auto_vacuum: number }>`PRAGMA auto_vacuum`;
          expect(liveMode?.auto_vacuum).toBe(mode);
        }).pipe(
          Effect.provide(makeSqlitePersistenceLive(dbPath).pipe(Layer.provide(NodeServices.layer))),
        ),
      );
      const reopened = new DatabaseSync(dbPath);
      try {
        expect(reopened.prepare("PRAGMA auto_vacuum").get()).toEqual({ auto_vacuum: mode || 2 });
        expect(
          reopened
            .prepare("SELECT count(*) AS count, sum(length(payload)) AS bytes FROM reclaim_probe")
            .get(),
        ).toEqual({ count: 32, bytes: 32 * 16384 });
        expect(reopened.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
        expect((await fs.stat(dbPath)).size).toBeLessThan(4 * 1024 * 1024);
      } finally {
        reopened.close();
      }
      if (mode === 0) expect(await fs.readFile(marker, "utf8")).toBe("owned");
      await expect(fs.stat(`${dbPath}.lifecycle-lock`)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it("leaves a legacy database unchanged when the disk cannot hold the rebuild", async () => {
    const dbPath = await makeDbPath();
    const database = new DatabaseSync(dbPath);
    database.exec(`
      CREATE TABLE reclaim_probe(id INTEGER PRIMARY KEY, payload BLOB);
      INSERT INTO reclaim_probe VALUES(1, zeroblob(32*1024*1024));
      INSERT INTO reclaim_probe VALUES(2, x'cafe');
      DELETE FROM reclaim_probe WHERE id=1;
    `);
    database.close();
    const original = createHash("sha256")
      .update(await fs.readFile(dbPath))
      .digest("hex");
    const preload = path.join(path.dirname(dbPath), "low-space.mjs");
    await fs.writeFile(
      preload,
      `
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      fs.statfs = async () => ({ bavail: 0, bsize: 4096 });
      syncBuiltinESMExports();
    `,
    );
    vi.stubEnv("NODE_OPTIONS", `--import=${preload}`);
    await Effect.runPromise(reclaimLegacySqliteDatabase(dbPath));
    expect(
      createHash("sha256")
        .update(await fs.readFile(dbPath))
        .digest("hex"),
    ).toBe(original);
  });

  it("waits for a timed-out native SQL child to exit and recovers its uncommitted writes", async () => {
    const dbPath = await makeDbPath();
    const database = new DatabaseSync(dbPath);
    database.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE reclaim_probe(id INTEGER PRIMARY KEY, payload BLOB);
      INSERT INTO reclaim_probe VALUES(1, zeroblob(32*1024*1024));
      INSERT INTO reclaim_probe VALUES(2, x'cafe');
      DELETE FROM reclaim_probe WHERE id=1;
    `);
    database.close();
    const marker = path.join(path.dirname(dbPath), "native-sql-started");
    const preload = path.join(path.dirname(dbPath), "interrupted-sql.mjs");
    await fs.writeFile(
      preload,
      `
      import { DatabaseSync } from "node:sqlite";
      import { writeFileSync } from "node:fs";
      const original = DatabaseSync.prototype.exec;
      DatabaseSync.prototype.exec = function(sql) {
        if (sql.includes("VACUUM;")) {
          original.call(this, "PRAGMA cache_size=1; BEGIN EXCLUSIVE; DELETE FROM reclaim_probe;");
          writeFileSync(${JSON.stringify(marker)}, "started");
          original.call(this, "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<1000) SELECT count(*) FROM n a,n b,n c");
        }
        return original.call(this, sql);
      };
    `,
    );
    vi.stubEnv("NODE_OPTIONS", `--import=${preload}`);
    await Effect.runPromise(reclaimLegacySqliteDatabase(dbPath));
    expect(await fs.readFile(marker, "utf8")).toBe("started");
    const reopened = new DatabaseSync(dbPath);
    try {
      expect(
        reopened.prepare("SELECT id, hex(payload) AS payload FROM reclaim_probe").all(),
      ).toEqual([{ id: 2, payload: "CAFE" }]);
      expect(reopened.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
      expect(reopened.prepare("PRAGMA auto_vacuum").get()).toEqual({ auto_vacuum: 0 });
    } finally {
      reopened.close();
    }
  });

  it("owns the live WAL exclusively without exposing a shared-memory sidecar", async () => {
    const dbPath = await makeDbPath();

    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const [lockingMode] = yield* sql<{ readonly locking_mode: string }>`
          PRAGMA locking_mode;
        `;
        const [journalMode] = yield* sql<{ readonly journal_mode: string }>`
          PRAGMA journal_mode;
        `;

        expect(lockingMode?.locking_mode).toBe("exclusive");
        expect(journalMode?.journal_mode).toBe("wal");

        // Large-database tuning must actually take effect, not silently
        // no-op: a reverted or ignored cache_size reintroduces multi-minute
        // startups on multi-GB event logs. mmap_size may be capped by the
        // runtime build, so only require that mapping is enabled at all.
        const [cacheSize] = yield* sql<{ readonly cache_size: number }>`
          PRAGMA cache_size;
        `;
        const [mmapSize] = yield* sql<{ readonly mmap_size: number }>`
          PRAGMA mmap_size;
        `;
        expect(cacheSize?.cache_size).toBe(
          resolveSqliteMemoryBudget(os.totalmem()).cacheSizePragma,
        );
        expect(mmapSize?.mmap_size).toBeGreaterThan(0);

        yield* sql`CREATE TABLE ownership_probe(value TEXT NOT NULL)`;
        yield* sql`INSERT INTO ownership_probe(value) VALUES ('owned-by-synara')`;
        yield* Effect.promise(async () => {
          await expect(fs.stat(`${dbPath}-shm`)).rejects.toMatchObject({ code: "ENOENT" });
        });

        let external: DatabaseSync | undefined;
        expect(() => {
          external = new DatabaseSync(dbPath, { readOnly: true });
          external.prepare("SELECT value FROM ownership_probe").get();
        }).toThrow(/database is locked/i);
        external?.close();

        const rows = yield* sql<{ readonly value: string }>`
          SELECT value FROM ownership_probe
        `;
        expect(rows).toEqual([{ value: "owned-by-synara" }]);
        yield* Effect.promise(async () => {
          await expect(fs.stat(`${dbPath}-shm`)).rejects.toMatchObject({ code: "ENOENT" });
        });
      }).pipe(
        Effect.provide(makeSqlitePersistenceLive(dbPath).pipe(Layer.provide(NodeServices.layer))),
      ),
    );
  });

  it("recovers an existing WAL without touching its stale shared-memory sidecar", async () => {
    const dbPath = await makeDbPath();
    const staleShm = await createNormalWalSnapshot(dbPath);

    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{ readonly value: string }>`
          SELECT value FROM recovery_probe
        `;
        const [lockingMode] = yield* sql<{ readonly locking_mode: string }>`
          PRAGMA locking_mode;
        `;

        expect(rows).toEqual([{ value: "survives-recovery" }]);
        expect(lockingMode?.locking_mode).toBe("exclusive");
        yield* Effect.promise(async () => {
          expect(await fs.readFile(`${dbPath}-shm`)).toEqual(staleShm);
        });
      }).pipe(
        Effect.provide(makeSqlitePersistenceLive(dbPath).pipe(Layer.provide(NodeServices.layer))),
      ),
    );

    expect(await fs.readFile(`${dbPath}-shm`)).toEqual(staleShm);
  });

  it("shrinks SQLite page-cache memory cleanly even when no freelist pages exist", async () => {
    const dbPath = await makeDbPath();
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE TABLE shrink_probe(id INTEGER PRIMARY KEY, payload TEXT)`;
        yield* sql`INSERT INTO shrink_probe(id, payload) VALUES (1, 'retained')`;
        yield* shrinkSqliteMemory(sql);
        yield* reclaimFreedSqlitePages(sql);
        const rows = yield* sql<{ readonly payload: string }>`
          SELECT payload FROM shrink_probe WHERE id = 1
        `;
        expect(rows).toEqual([{ payload: "retained" }]);
      }).pipe(
        Effect.provide(makeSqlitePersistenceLive(dbPath).pipe(Layer.provide(NodeServices.layer))),
      ),
    );
  });
});
