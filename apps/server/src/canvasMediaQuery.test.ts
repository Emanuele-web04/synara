import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { artifactOwner, artifactOwnerScope } from "./artifacts";
import { CanvasMediaQuery, CanvasMediaQueryLive } from "./canvasMediaQuery";
import { SqlitePersistenceMemory } from "./persistence/Layers/Sqlite";
import { registerProEntitlement } from "./proEntitlementRegistry";

const hex = (digit: string, length = 32) => digit.repeat(length);
const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T09:00:00.000Z`;

const seedThread = (threadId: string, title: string, archivedAt: string | null = null) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO projection_threads (
        thread_id, project_id, title, model_selection_json, runtime_mode,
        interaction_mode, env_mode, created_at, updated_at, archived_at
      ) VALUES (
        ${threadId}, 'project', ${title}, '{"provider":"codex","model":"gpt-5-codex"}',
        'full-access', 'default', 'local', ${at(1)}, ${at(1)}, ${archivedAt}
      )
    `;
  });

const seedArtifact = (input: {
  readonly revision: string;
  readonly artifactId: string;
  readonly title: string;
  readonly day: number;
  readonly ownerScope?: string;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const payload = JSON.stringify({
      visualId: `vis_${hex(input.revision)}`,
      format: input.ownerScope ? "artifact" : "website",
      artifactId: hex(input.artifactId),
      ...(input.ownerScope ? { artifactOwnerScope: input.ownerScope } : {}),
      title: input.title,
      height: 320,
      byteLength: 10,
      sha256: hex("a", 64),
    });
    yield* sql`
      INSERT INTO projection_thread_activities (
        activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at
      ) VALUES (
        ${`activity-${input.revision}`}, 'live', NULL, 'info', 'visual.shown', ${input.title},
        ${payload}, ${input.day}, ${at(input.day)}
      )
    `;
  });

const seedAttachment = (
  id: string,
  threadId: string,
  kind: "image" | "file",
  mimeType: string,
  day: number,
  state: "claimed" | "staged" = "claimed",
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const claimed = state === "claimed";
    yield* sql`
      INSERT INTO managed_attachment_blobs (
        attachment_id, owner_thread_id, owner_kind, owner_id, kind, original_name, mime_type,
        reserved_bytes, size_bytes, sha256, relative_path, state, staging_expires_at,
        claim_command_id, claim_message_id, claimed_at, created_at, updated_at
      ) VALUES (
        ${id}, ${threadId}, 'local', 'local', ${kind}, ${`${id}.file`}, ${mimeType},
        10, 10, ${hex("b", 64)}, ${`objects/${id}`}, ${state}, ${at(30)},
        ${claimed ? "command" : null}, ${claimed ? "message" : null},
        ${claimed ? at(day) : null}, ${at(day)}, ${at(day)}
      )
    `;
  });

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const owned = artifactOwnerScope(artifactOwner()!);
  yield* sql`
    INSERT INTO projection_projects (
      project_id, title, workspace_root, scripts_json, kind, created_at, updated_at
    ) VALUES ('project', 'App', '/work/app', '{}', 'project', ${at(1)}, ${at(1)})
  `;
  yield* seedThread("live", "Launch page");
  yield* seedThread("archived", "Old chat", at(2));
  yield* seedArtifact({
    revision: "1",
    artifactId: "1",
    title: "Draft",
    day: 3,
    ownerScope: owned,
  });
  yield* seedArtifact({
    revision: "2",
    artifactId: "1",
    title: "Final",
    day: 9,
    ownerScope: owned,
  });
  yield* seedArtifact({ revision: "3", artifactId: "2", title: "Local site", day: 4 });
  yield* seedArtifact({
    revision: "4",
    artifactId: "3",
    title: "Another account",
    day: 10,
    ownerScope: hex("c", 64),
  });
  yield* seedAttachment("hero_100%", "live", "image", "image/png", 8);
  yield* seedAttachment("brief", "live", "file", "application/pdf", 7);
  yield* seedAttachment("notes", "live", "file", "text/plain", 11);
  yield* seedAttachment("unsent", "live", "image", "image/png", 12, "staged");
  yield* seedAttachment("hidden", "archived", "image", "image/png", 13);
});

type ListInput = Parameters<CanvasMediaQuery["Service"]["list"]>[0];
const list = (
  input: Partial<ListInput> = {},
  extra: Effect.Effect<void, unknown, SqlClient.SqlClient> = Effect.void,
) =>
  Effect.gen(function* () {
    yield* seed;
    yield* extra;
    const query = yield* CanvasMediaQuery;
    return yield* query.list({ limit: 50, ...input });
  }).pipe(
    Effect.provide(
      CanvasMediaQueryLive.pipe(
        Layer.provideMerge(SqlitePersistenceMemory),
        Layer.provide(NodeServices.layer),
      ),
    ),
    Effect.scoped,
    Effect.runPromise,
  );
const names = (result: Awaited<ReturnType<typeof list>>) =>
  result.items.map((item) => (item.kind === "artifact" ? item.visual.title : item.id));

describe("CanvasMediaQuery", () => {
  beforeEach(() => {
    registerProEntitlement({
      current: () => ({ pro: true, reason: "pro", validUntil: null }),
      identity: () => ({
        userId: "user",
        apiIssuer: "https://example.test",
        organizationId: null,
      }),
      refresh: async () => {},
      signedOut: () => {},
      observe: () => {},
    });
  });
  afterEach(() => registerProEntitlement(undefined));

  it("lists each owned artifact once at its latest revision, with sent images and PDFs", async () => {
    const result = await list();
    expect(names(result)).toEqual(["Final", "hero_100%", "brief", "Local site"]);
    expect(result.total).toBe(4);
    expect(result.items[0]).toMatchObject({
      kind: "artifact",
      id: hex("1"),
      threadId: "live",
      threadTitle: "Launch page",
      visual: { visualId: `vis_${hex("2")}` },
    });
  });

  it("filters by kind and counts past the page limit", async () => {
    expect(names(await list({ kind: "pdf" }))).toEqual(["brief"]);
    expect(names(await list({ kind: "image" }))).toEqual(["hero_100%"]);
    const firstArtifact = await list({ kind: "artifact", limit: 1 });
    expect(names(firstArtifact)).toEqual(["Final"]);
    expect(firstArtifact.total).toBe(2);
  });

  it("matches Unicode media and thread titles before applying the page limit", async () => {
    const extra = Effect.gen(function* () {
      yield* seedThread("report", "Отчёт");
      yield* seedAttachment("ÉTUDE", "report", "file", "application/pdf", 5);
      yield* seedAttachment("another", "report", "image", "image/png", 6);
    });
    expect(names(await list({ search: "étude" }, extra))).toEqual(["ÉTUDE"]);
    const byThread = await list({ search: "отЧЁт", limit: 1 }, extra);
    expect(names(byThread)).toEqual(["another"]);
    expect(byThread.total).toBe(2);
  });

  it("searches names literally and chat titles without case", async () => {
    expect(names(await list({ search: "0%" }))).toEqual(["hero_100%"]);
    expect(names(await list({ search: "LAUNCH" }))).toHaveLength(4);
    expect(names(await list({ search: "draft" }))).toEqual([]);
  });
});
