import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sweepArtifactStorage } from "./artifactMigration";
import { ARTIFACT_SITE_ORIGIN } from "./artifactSite";
import type { ArtifactStorage } from "./artifactStorage";
import { createDb } from "./db";
import { runMigrations } from "./db/migrate";
import { registerArtifactRoutes } from "./routes/artifacts";
import { createIsolatedTestDatabase } from "./testing/isolatedDatabase";

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)("artifact storage lifecycle", () => {
  let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
  let database: ReturnType<typeof createDb>;
  let id: string;
  const html = "☀️ <h1>Published</h1>";
  beforeAll(async () => {
    isolated = await createIsolatedTestDatabase(url!);
    database = createDb(isolated.url);
  });
  afterAll(async () => {
    await database?.pool.end();
    await isolated?.close();
  });
  beforeEach(async () => {
    await database.pool.query(
      "TRUNCATE artifact_publications,artifact_object_cleanup,billing_accounts",
    );
    await database.pool.query(
      "INSERT INTO billing_accounts (user_id,access_granted) VALUES ('owner',true)",
    );
    const result = await database.pool.query<{ id: string }>(
      "INSERT INTO artifact_publications(user_id,artifact_id,revision,title,html) VALUES ('owner',md5('page'),'rev','Title',$1) RETURNING id",
      [html],
    );
    id = result.rows[0]!.id;
  });

  function fixture() {
    const objects = new Map<string, string>();
    const storage = {
      put: vi.fn(async (key: string, body: string) => {
        objects.set(key, body);
      }),
      get: vi.fn(async (key: string) => {
        const value = objects.get(key);
        if (value === undefined) throw new Error("Missing");
        return value;
      }),
      delete: vi.fn(async (key: string) => {
        objects.delete(key);
      }),
    } satisfies ArtifactStorage;
    const route = (hosted: boolean) => {
      const app = new Hono();
      registerArtifactRoutes(app, {
        db: database.db,
        storage,
        apiIssuer: "https://local.test",
        ...(hosted ? { publicOrigin: ARTIFACT_SITE_ORIGIN } : {}),
        session: async () => ({ userId: "owner" }),
        requireAlto: async () => null,
        initializeBilling: async () => {},
        callerIp: () => "test",
      });
      return app;
    };
    const app = route(true);
    const link = "/a/" + id;
    const view = (r2 = false) =>
      app.request(link, { headers: r2 ? { "x-synara-artifact-format": "r2-v1" } : {} });
    const sweep = (mode: Parameters<typeof sweepArtifactStorage>[2]) =>
      sweepArtifactStorage(database.db, storage, mode);
    return { objects, storage, view, sweep, local: () => route(false).request(link) };
  }
  async function row() {
    const result = await database.pool.query<{ html: string | null; object_key: string | null }>(
      "SELECT html,object_key FROM artifact_publications WHERE id=$1",
      [id],
    );
    return result.rows[0];
  }
  const due = () => database.pool.query("UPDATE artifact_object_cleanup SET delete_after=now()");
  const retry = () =>
    database.pool.query("UPDATE artifact_publications SET storage_attempt_at=NULL");

  it("replays safely, preserves both URL forms and restores from R2 before rollback", async () => {
    const { view, sweep, storage, local, objects } = fixture();
    expect(await (await view(true)).json()).toEqual({ title: "Title", html });
    await sweep("copy");
    const key = (await row())!.object_key!;
    expect(await (await view(true)).json()).toEqual({ title: "Title", html, objectKey: key });
    await runMigrations(isolated.url);
    await sweep("copy");
    expect(storage.put).toHaveBeenCalledTimes(1);
    objects.set(key, "damaged");
    await expect(sweep("migrate")).rejects.toThrow();
    expect((await row())?.html).toBe(html);
    objects.set(key, html);
    await retry();
    await sweep("migrate");
    expect(await row()).toEqual({ html: null, object_key: key });
    storage.get.mockClear();
    expect(await (await view(true)).json()).toEqual({ title: "Title", objectKey: key });
    expect(storage.get).not.toHaveBeenCalled();
    expect(await (await view()).json()).toEqual({ title: "Title", html });
    expect(await (await local()).text()).toContain("Published");
    objects.set(key, "bad");
    expect((await view()).status).toBe(503);
    await expect(sweep("restore")).rejects.toThrow();
    expect((await row())?.object_key).toBe(key);
    objects.set(key, html);
    await retry();
    await sweep("restore");
    await due();
    await sweep("read");
    expect(await row()).toEqual({ html, object_key: null });
    expect(objects.size).toBe(0);
    expect(await (await view(true)).json()).toEqual({ title: "Title", html });
  });

  it("keeps a legacy writer's new HTML and retries retired object deletion", async () => {
    const { view, sweep, storage, objects } = fixture();
    await sweep("copy");
    await database.pool.query("UPDATE artifact_publications SET html='replacement'");
    expect(await (await view(true)).json()).toEqual({ title: "Title", html: "replacement" });
    await sweep("read");
    expect(storage.delete).not.toHaveBeenCalled();
    await due();
    storage.delete.mockRejectedValueOnce(new Error("offline"));
    await expect(sweep("read")).rejects.toThrow();
    expect(objects.size).toBe(1);
    await due();
    await sweep("read");
    expect(objects.size).toBe(0);
  });

  it.each(["DELETE FROM artifact_publications", "UPDATE artifact_publications SET html='edited'"])(
    "never resurrects or overwrites a concurrent change during upload (%s)",
    async (sql) => {
      const { objects, storage, sweep } = fixture();
      storage.put.mockImplementationOnce(async (key, body) => {
        objects.set(key, body);
        await database.pool.query(sql);
      });
      await sweep("migrate");
      expect((await row())?.object_key).toBeFalsy();
      expect((await row())?.html).toBe(sql.startsWith("DELETE") ? undefined : "edited");
      await sweep("read");
      expect(objects.size).toBe(0);
    },
  );

  it("keeps SQL on interrupted uploads, collects expired tickets and backs off failures", async () => {
    const { objects, storage, sweep, view } = fixture();
    storage.get.mockRejectedValueOnce(new Error("network"));
    await expect(sweep("migrate")).rejects.toThrow();
    await sweep("migrate");
    expect(storage.put).toHaveBeenCalledTimes(1);
    expect((await view()).status).toBe(200);
    await due();
    await retry();
    await Promise.all([sweep("migrate"), sweep("migrate")]);
    expect(objects.size).toBe(1);
    expect(objects.get((await row())!.object_key!)).toBe(html);
    expect(storage.put).toHaveBeenCalledTimes(2);
  });

  it("never revives a reclaimed ticket while cleanup retries with a later deadline", async () => {
    const { objects, storage, sweep } = fixture();
    storage.get.mockImplementationOnce(async () => {
      await due();
      storage.delete.mockRejectedValueOnce(new Error("offline"));
      await expect(sweep("read")).rejects.toThrow();
      return html;
    });
    await sweep("migrate");
    expect(await row()).toEqual({ html, object_key: null });
    expect(objects.size).toBe(1);
    await due();
    await sweep("read");
    expect(objects.size).toBe(0);
  });

  it("denies lapsed or deleted accounts before any object read and queues erasure atomically", async () => {
    const { objects, storage, sweep, view } = fixture();
    await sweep("migrate");
    storage.get.mockClear();
    await database.pool.query("UPDATE billing_accounts SET access_granted=false");
    expect((await view(true)).status).toBe(404);
    await database.pool.query("UPDATE billing_accounts SET access_granted=true, deleted_at=now()");
    expect((await view()).status).toBe(404);
    expect(storage.get).not.toHaveBeenCalled();
    await database.pool.query("BEGIN; DELETE FROM artifact_publications; ROLLBACK;");
    await sweep("read");
    expect(objects.size).toBe(1);
    await database.pool.query("DELETE FROM artifact_publications WHERE user_id='owner'");
    await sweep("read");
    expect(objects.size).toBe(0);
  });
});
