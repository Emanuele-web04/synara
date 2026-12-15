// Integration boundary: synthetic requests, SQLite-backed D1, migrations and retention.
// No network, credentials or production data are used.
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import worker, {
  purgeLegacyDiagnosticContent,
  purgeLegacyDiagnosticDumps,
  signSession,
} from "./worker.ts";
import { captureInstallerDownloads } from "./installerDownloads.ts";
import { BetaDiagnostics } from "../desktop/src/betaDiagnostics.ts";
import { ProductAnalytics } from "../desktop/src/productAnalytics.ts";
import {
  createInitialDesktopUpdateState,
  reduceDesktopUpdateStateOnCheckFailure,
  reduceDesktopUpdateStateOnCheckStart,
} from "../desktop/src/updateMachine.ts";

import { SQLiteD1 } from "./testing/sqliteD1.mjs";

// Run the real ordered SQL migrations, optionally stopping at a deployed schema.
function applyMigrations(database, through = "9999") {
  const files = readdirSync(new URL("./migrations/", import.meta.url))
    .filter((name) => /^\d{4}_.*\.sql$/.test(name) && name.slice(0, 4) <= through)
    .toSorted();
  for (const name of files)
    database.exec(readFileSync(new URL(`./migrations/${name}`, import.meta.url), "utf8"));
}

const releaseFixture = (tag, assets = []) => ({ tag_name: tag, draft: false, assets });

const isoDate = (at) => new Date(at).toISOString();

const sourceAssetFixture = (
  id,
  downloads,
  name = "Synara.dmg",
  createdAt = "2026-01-01T00:00:00Z",
) => ({
  id,
  name,
  download_count: downloads,
  created_at: createdAt,
  browser_download_url: "https://example.invalid/never-fetch-installer",
  uploader: { login: "unused-public-profile" },
});

const pairFailureRow = (pairingMode, failureStage, httpStatus, events = 1) => ({
  event: "connection.pair",
  reason: "rejected",
  surface: "ios",
  pairingMode,
  failureStage,
  httpStatus,
  events,
  installations: 1,
});

describe("analytics ingest and D1 storage", () => {
  let db;
  let env;
  let now;
  let day;

  beforeEach(() => {
    // Scheduled jobs must never reach the public network from a local fixture.
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Fixture network disabled")));
    db = new SQLiteD1();
    applyMigrations(db.database);
    env = { DB: db, DASHBOARD_SESSION_KEY: "test-session-key" };
    now = Date.now();
    day = new Date(now).toISOString().slice(0, 10);
  });

  afterEach(() => {
    db.close();
    vi.useRealTimers();

    vi.unstubAllGlobals();
  });

  const envelope = (overrides = {}) => ({
    v: 1,
    id: crypto.randomUUID(),
    ts: new Date(now).toISOString(),
    installId: "00000000-0000-4000-8000-000000000001",
    channel: "stable",
    surface: "desktop",
    platform: "darwin",
    appVersion: "1.2.3",
    event: "feature.used",
    outcome: "succeeded",
    feature: "settings",
    durationMs: 120,
    ...overrides,
  });

  const postEvents = (events, headers = { "content-type": "application/json" }) =>
    worker.fetch(
      new Request("https://worker.invalid/v1/product-events", {
        method: "POST",
        headers,
        body: JSON.stringify({ events }),
      }),
      env,
    );

  const reliabilityRecord = (overrides = {}) => ({
    v: 1,
    id: crypto.randomUUID(),
    day,
    code: "recovery.crash_resume_accepted",
    channel: "stable",
    appVersion: "1.5.1",
    platform: "darwin",
    ...overrides,
  });

  const postReliability = (body, headers = { "content-type": "application/json" }) =>
    worker.fetch(
      new Request("https://worker.invalid/v1/reliability-events", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      }),
      env,
    );

  it("compares reported UTC days, keeping Other, missing measurements and disappeared models distinct", async () => {
    const date = (offset) => isoDate(now - offset * 86400000).slice(0, 10);
    const insert = db.database.prepare(`INSERT INTO usage_turns
      (event_id,install_id,day,app_version,provider,model,effort,interaction_mode,runtime_mode,origin,
       outcome,received_at,source,channel,turns,input_samples)
      VALUES (0,'aggregate',?,'','codex',?,?,'default','auto','user','succeeded',?,'product',?,?,?)`);
    const add = (offset, model, turns, samples = 0, channel = "stable", effort = "high") =>
      insert.run(date(offset), model, effort, isoDate(now), channel, turns, samples);
    const quality = (offset) =>
      db.database
        .prepare(`INSERT INTO host_usage_daily_quality
      (day,channel,report_windows,received_at) VALUES (?,'stable',1,?)`)
        .run(date(offset), isoDate(now));
    add(4, "gpt-6.3-astra", 20);
    add(3, "gpt-6.2-sol", 80);
    add(2, "gpt-6.3-astra", 25, 5);
    add(2, "gpt-6.3-astra", 5, 0, "stable", "low");
    add(1, "gpt-6.3-astra", 30);
    add(1, "private-model", 140);
    add(1, "gpt-6.3-astra", 1000, 0, "remote");
    for (const offset of [1, 2, 3]) quality(offset);
    const token = await signSession(env.DASHBOARD_SESSION_KEY, Math.floor(now / 1000) + 3600);
    const read = async () => {
      const response = await worker.fetch(
        new Request(
          `https://worker.invalid/api/product?from=${date(2)}&to=${date(1)}&channel=stable`,
          { headers: { cookie: `synara_beta_dash=${token}` } },
        ),
        env,
      );
      expect(response.status).toBe(200);
      return (await response.json()).hostExecutions.modelTrends;
    };
    const gap = await read();
    expect(gap.previousFrom).toBeNull();
    expect(gap.rows.every((row) => row.previous === null && row.changePoints === null)).toBe(true);
    quality(4);
    const comparison = await read();
    expect(comparison.previousFrom).toBe(date(4));
    expect(JSON.stringify(comparison)).not.toContain("private-model");
    expect(comparison.rows).toMatchObject([
      { model: "other", turns: 140, previous: 0, share: 70, changePoints: 70 },
      {
        model: "gpt-6.3-astra",
        daily: [30, 30],
        turns: 60,
        previous: 20,
        share: 30,
        changePoints: 10,
        inputTokens: 0,
        inputSamples: 5,
        outputTokens: null,
        outputSamples: 0,
      },
      { model: "gpt-6.2-sol", turns: 0, previous: 80, daily: [0, 0], changePoints: -80 },
    ]);
  });

  it("acknowledges committed reliability receipts once and exposes only authenticated aggregates", async () => {
    const first = reliabilityRecord();
    const second = reliabilityRecord();
    const unrelated = reliabilityRecord({
      channel: "beta",
      appVersion: "1.6.0-beta.2",
      platform: "linux",
      code: "provider.event_quarantined",
    });
    const events = [first, second, unrelated];
    for (const batch of [events, [...events, first]]) {
      const response = await postReliability({ events: batch });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        stored: true,
        acknowledged: events.map((event) => event.id),
      });
    }

    const url = new URL("https://worker.invalid/api/reliability");
    url.search = new URLSearchParams({
      day,
      channel: first.channel,
      platform: first.platform,
      version: first.appVersion,
      code: first.code,
    }).toString();
    expect((await worker.fetch(new Request(url), env)).status).toBe(401);

    const token = await signSession(env.DASHBOARD_SESSION_KEY, Math.floor(now / 1000) + 3600);
    const dashboard = (url) =>
      worker.fetch(new Request(url, { headers: { cookie: `synara_beta_dash=${token}` } }), env);
    const response = await dashboard(url);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      from: day,
      to: day,
      truncated: false,
      rows: [
        {
          day,
          code: first.code,
          channel: first.channel,
          appVersion: first.appVersion,
          platform: first.platform,
          count: 2,
        },
      ],
    });
    url.searchParams.set("version", "1.5.1+private-build");
    expect((await dashboard(url)).status).toBe(400);
    expect(db.database.prepare("SELECT count(*) AS n FROM product_events").get().n).toBe(0);
  });

  it("stores new host reliability codes only for Beta and keeps legacy Stable ingress totals", async () => {
    const codes = [
      "remote.admission_refused",
      "remote.pairing_invitation_failed",
      "remote.pairing_proof_rejected",
      "remote.pairing_clock_skew",
      "remote.pairing_approval_failed",
      "remote.pairing_handshake_timeout",
      "remote.authorization_failed",
      "remote.authorization_denied",
      "remote.authorization_subscription_required",
      "remote.tunnel_provision_failed",
      "remote.connector_exited",
    ];
    for (const channel of ["stable", "remote"]) {
      const events = codes.map((code) => reliabilityRecord({ channel, code }));
      expect((await postReliability({ events })).status).toBe(400);
    }
    const stable = reliabilityRecord({ code: "remote.ingress_socket_error" });
    const events = [
      stable,
      ...codes.map((code) =>
        reliabilityRecord({ channel: "beta", appVersion: "1.6.4-beta.1", code }),
      ),
    ];
    const response = await postReliability({ events });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      stored: true,
      acknowledged: events.map((event) => event.id),
    });
    expect(
      db.database
        .prepare(
          "SELECT code, count FROM reliability_daily WHERE code LIKE 'remote.%' ORDER BY code",
        )
        .all(),
    ).toEqual([...codes, stable.code].toSorted().map((code) => ({ code, count: 1 })));
    const invalid = reliabilityRecord({ code: "remote.authorization_failed: 503 from host" });
    expect((await postReliability({ events: [invalid] })).status).toBe(400);
  });

  it("rejects private, invalid, oversize or conflicting reliability batches without partial writes", async () => {
    const original = reliabilityRecord();
    env.INGEST_RATE_LIMITER = { limit: async () => ({ success: false }) };
    expect((await postReliability({ events: [original] })).status).toBe(429);
    delete env.INGEST_RATE_LIMITER;
    expect(
      (await postReliability({ events: [original] }, { "content-type": "text/plain" })).status,
    ).toBe(415);
    const invalidRecords = [
      { ...original, accountId: "fixture-account" },
      { ...original, installId: crypto.randomUUID() },
      { ...original, threadId: "fixture-thread", error: "private failure" },
      { ...original, code: "free form error or path" },
      { ...original, appVersion: "1.5.1+private-build" },
      { ...original, platform: "private-platform" },
      { ...original, id: "00000000-0000-1000-8000-000000000001" },
      { ...original, day: new Date(now).toISOString() },
      { ...original, day: "2026-02-30" },
      { ...original, day: new Date(now - 8 * 86_400_000).toISOString().slice(0, 10) },
      { ...original, day: new Date(now + 86_400_000).toISOString().slice(0, 10) },
    ];
    for (const invalid of invalidRecords) {
      const response = await postReliability({ events: [reliabilityRecord(), invalid] });
      expect(response.status).toBe(400);
    }
    expect((await postReliability({ events: [original], metadata: "private" })).status).toBe(400);
    expect(
      (await postReliability({ events: Array.from({ length: 51 }, () => original) })).status,
    ).toBe(413);
    expect(
      (await postReliability({ events: [original], metadata: "x".repeat(64 * 1024) })).status,
    ).toBe(413);
    expect(db.database.prepare("SELECT count(*) AS n FROM reliability_receipts").get().n).toBe(0);

    expect((await postReliability({ events: [original] })).status).toBe(200);
    const conflict = { ...original, code: "chat.settlement_unavailable" };
    const rejected = await postReliability({ events: [reliabilityRecord(), conflict] });
    expect(rejected.status).toBe(503);
    expect(db.database.prepare("SELECT count(*) AS n FROM reliability_receipts").get().n).toBe(1);
    expect(db.database.prepare("SELECT sum(count) AS n FROM reliability_daily").get().n).toBe(1);
  });

  it("expires reliability receipts before aggregates while keeping the legacy product lane", async () => {
    const record = reliabilityRecord();
    expect((await postReliability({ events: [record] })).status).toBe(200);
    await worker.scheduled({ scheduledTime: now + 15 * 86_400_000 }, env);
    expect(db.database.prepare("SELECT count(*) AS n FROM reliability_receipts").get().n).toBe(0);
    expect(db.database.prepare("SELECT sum(count) AS n FROM reliability_daily").get().n).toBe(1);
    await worker.scheduled({ scheduledTime: now + 91 * 86_400_000 }, env);
    expect(db.database.prepare("SELECT count(*) AS n FROM reliability_daily").get().n).toBe(0);
    const product = await postEvents([envelope()]);
    expect(product.status).toBe(200);
    expect(await product.json()).toMatchObject({ accepted: 1 });
  });

  it("counts anonymous Remote receipts once and rejects identity fields and mixed batches", async () => {
    const record = {
      id: crypto.randomUUID(),
      ts: day,
      channel: "stable",
      event: "remote.pairing-approved",
    };
    const post = (body) =>
      worker.fetch(
        new Request("https://worker.invalid/v1/product-events", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        env,
      );
    for (const body of [
      { anonymousEvents: [{ ...record, installId: crypto.randomUUID() }] },
      { anonymousEvents: [{ ...record, ts: new Date(now).toISOString() }] },
      { anonymousEvents: [record], events: [envelope()] },
      {
        anonymousEvents: [
          { ...record, id: crypto.randomUUID() },
          { ...record, event: "private invalid event" },
        ],
      },
    ])
      expect((await post(body)).status).toBe(400);
    expect((await post({ anonymousEvents: [record, record] })).status).toBe(200);
    expect((await post({ anonymousEvents: [record] })).status).toBe(200);
    expect(
      (await post({ anonymousEvents: [{ ...record, id: record.id.toUpperCase() }] })).status,
    ).toBe(200);
    expect(db.database.prepare("SELECT * FROM anonymous_product_daily").all()).toEqual([
      expect.objectContaining({
        day,
        channel: "stable",
        event: "remote.pairing-approved",
        count: 1,
      }),
    ]);
    expect(db.database.prepare("SELECT count(*) AS n FROM product_events").get().n).toBe(0);
    const token = await signSession(env.DASHBOARD_SESSION_KEY, Math.floor(now / 1000) + 3600);
    const response = await worker.fetch(
      new Request(`https://worker.invalid/api/product?from=${day}&to=${day}&channel=stable`, {
        headers: { cookie: `synara_beta_dash=${token}` },
      }),
      env,
    );
    expect(response.status).toBe(200);
    expect((await response.json()).anonymousEvents).toEqual([
      { day, pairings: 1, connections: 0, reconnections: 0, timeouts: 0, crashes: 0 },
    ]);
    const later = now + 9 * 86_400_000;
    await worker.scheduled({ scheduledTime: later }, env);
    expect(
      db.database.prepare("SELECT count(*) AS n FROM anonymous_product_receipts").get().n,
    ).toBe(0);
    expect(db.database.prepare("SELECT count FROM anonymous_product_daily").get().count).toBe(1);
    vi.useFakeTimers();
    vi.setSystemTime(later);
    expect((await post({ anonymousEvents: [record] })).status).toBe(400);
    await worker.scheduled({ scheduledTime: now + 31 * 86_400_000 }, env);
    expect(db.database.prepare("SELECT count(*) AS n FROM anonymous_product_daily").get().n).toBe(
      0,
    );
  });

  it("delivers every anonymous desktop counter once after a lost receipt and restart", async () => {
    const homeDir = mkdtempSync(join(tmpdir(), "anonymous-desktop-delivery-"));
    const requests = [];
    const fetcher = async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      const response = await worker.fetch(
        new Request("https://worker.invalid/v1/product-events", init),
        env,
      );
      // The server committed, but the client did not receive the acknowledgement.
      if (requests.length === 1) {
        expect(response.status).toBe(200);
        return new Response(null, { status: 503 });
      }
      return response;
    };
    const makeAnalytics = () => {
      const analytics = new ProductAnalytics({
        homeDir,
        channel: "stable",
        appVersion: "1.5.1",
        platform: "darwin",
        fetcher,
      });
      analytics.initialize();
      return analytics;
    };
    let analytics = makeAnalytics();
    try {
      analytics.track({ event: "app.crash", outcome: "failed" });
      await analytics.flush();
      expect(requests).toHaveLength(0);
      analytics.setEnabled(true);
      for (const input of [
        { event: "remote.pairing-approved", outcome: "succeeded" },
        { event: "remote.connection-succeeded", outcome: "succeeded" },
        { event: "remote.reconnection-succeeded", outcome: "succeeded" },
        { event: "remote.connection-timeout", outcome: "failed" },
        { event: "app.crash", outcome: "failed" },
      ])
        analytics.track({ ...input, email: "private@example.invalid", message: "private failure" });
      analytics.track({ event: "app.open", outcome: "succeeded" });
      await analytics.flush();
      analytics.dispose();
      analytics = makeAnalytics();
      await analytics.flush();
      await vi.waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(3));
      expect(requests[1]).toEqual(requests[0]);
      expect(requests[0].anonymousEvents).toHaveLength(5);
      expect(JSON.stringify(requests[0])).not.toMatch(/private|installId|appVersion|platform/);
      expect(requests[2].events).toHaveLength(1);
      const token = await signSession(env.DASHBOARD_SESSION_KEY, Math.floor(now / 1000) + 3600);
      const response = await worker.fetch(
        new Request(`https://worker.invalid/api/product?from=${day}&to=${day}&channel=stable`, {
          headers: { cookie: `synara_beta_dash=${token}` },
        }),
        env,
      );
      expect((await response.json()).anonymousEvents).toEqual([
        { day, pairings: 1, connections: 1, reconnections: 1, timeouts: 1, crashes: 1 },
      ]);
      const requestsBeforeOptOut = requests.length;
      analytics.setEnabled(false);
      analytics.track({ event: "app.crash", outcome: "failed" });
      await analytics.flush();
      expect(requests).toHaveLength(requestsBeforeOptOut);
    } finally {
      analytics.dispose();
      rmSync(homeDir, { recursive: true, force: true });
    }
  });

  it("excludes diagnostic content from Remote queues, legacy uploads and stored rows", async () => {
    const root = mkdtempSync(join(tmpdir(), "diagnostic-canary-"));
    const canary = "violet kettle private draft";
    const diagnostics = new BetaDiagnostics({
      homeDir: root,
      appVersion: "1.2.3-remote.1",
      flavor: "remote",
      platform: "darwin",
      arch: "arm64",
      env: {},
    });
    try {
      const error = new TypeError(canary);
      error.stack = `TypeError: ${canary}\n    at privateDocument (violet-notes.txt:10:5)`;
      diagnostics.trackError("main", error);
      diagnostics.track("app.child-process-crash", {
        kind: "crash",
        processType: "backend",
        reason: "code=1 signal=null",
        logTail: canary,
      });
      diagnostics.track("update.error", {
        kind: "update",
        outcome: "error",
        reason: "network",
        message: canary,
      });
      const queue = join(root, "diagnostics", "events.jsonl");
      expect(readFileSync(queue, "utf8")).not.toContain(canary);
      const old = {
        v: 1,
        id: crypto.randomUUID(),
        ts: new Date(now).toISOString(),
        installId: diagnostics.installId,
        appVersion: "1.2.3-remote.1",
        flavor: "remote",
        platform: "darwin",
        arch: "arm64",
        event: "app.error",
        payload: {
          kind: "error",
          source: "renderer",
          message: canary,
          stack: `TypeError: ${canary}\n at privateFile (violet-notes.txt:20:7)`,
          fingerprint: "abcdef0123456789",
          privateExtra: canary,
        },
        privateExtra: canary,
      };
      appendFileSync(queue, `${JSON.stringify(old)}\n`);
      const bodies = [];
      vi.stubGlobal("fetch", async (_url, options) => {
        bodies.push(options.body);
        return bodies.length === 1
          ? new Response("synthetic offline", { status: 503 })
          : worker.fetch(new Request("https://worker.invalid/v1/events", options), env);
      });
      await diagnostics.flush();
      expect(readFileSync(queue, "utf8")).not.toMatch(/violet|private draft|privateExtra/);
      await diagnostics.flush();
      expect(bodies).toHaveLength(2);
      expect(bodies[0]).not.toMatch(/violet|private draft|privateExtra/);
      const rows = db.database.prepare("SELECT message, stack, log_tail, reason FROM events").all();
      expect(rows).toHaveLength(4);
      expect(JSON.stringify(rows)).not.toMatch(/violet|private draft/);
      expect(rows[0]).toMatchObject({
        message: "TypeError at main:10:5",
        stack: "at main:10:5",
        log_tail: null,
      });
      expect(rows[1]).toMatchObject({ reason: "code=1 signal=null", log_tail: null });
    } finally {
      await diagnostics.dispose(0);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(["beta", "remote"])(
    "guards historical and handcrafted %s diagnostic content at storage and read boundaries",
    async (flavor) => {
      const canary = "violet kettle private draft";
      const event = {
        v: 1,
        id: crypto.randomUUID(),
        ts: new Date(now).toISOString(),
        installId: "00000000-0000-4000-8000-000000000001",
        appVersion: flavor === "remote" ? "1.2.3-remote.1" : "1.2.3-beta.1",
        flavor,
        platform: "darwin",
        arch: "arm64",
        event: "app.error",
        payload: {
          kind: "error",
          source: "renderer",
          message: canary,
          stack: `TypeError: ${canary}\n at privateFile (violet-notes.txt:10:5)`,
          logTail: canary,
          fingerprint: "1234567812345678",
        },
      };
      const ingest = await worker.fetch(
        new Request("https://worker.invalid/v1/events", {
          method: "POST",
          body: JSON.stringify(event),
        }),
        env,
      );
      expect(ingest.status).toBe(200);
      if (flavor === "beta") {
        // Retired Beta uploads are acknowledged but never stored; seed a deployed Beta row instead.
        expect(db.database.prepare("SELECT COUNT(*) AS n FROM events").get()).toEqual({ n: 0 });
        const ts = new Date(now).toISOString();
        db.database
          .prepare(`INSERT INTO events
          (ts, received_at, install_id, app_version, platform, arch, event, kind, source, flavor)
          VALUES (?, ?, '00000000-0000-4000-8000-000000000001', '1.2.3-beta.1',
           'darwin', 'arm64', 'app.error', 'error', 'renderer', 'beta')`)
          .run(ts, ts);
      }
      const stored = db.database.prepare("SELECT * FROM events").get();
      expect(JSON.stringify(stored)).not.toMatch(/violet|private draft/);
      // Existing deployed rows must stay safe before the cleanup migration is applied.
      db.database
        .prepare("UPDATE events SET message = ?, stack = ?, log_tail = ?, fingerprint = ?")
        .run(
          canary,
          `TypeError: ${canary}\n at privateFile (violet-notes.txt:30:9)`,
          canary,
          "1234567812345678",
        );
      const token = await signSession("test-session-key", Math.floor(Date.now() / 1000) + 3600);
      const response = await worker.fetch(
        new Request("https://worker.invalid/api/issues/err:1234567812345678?days=7", {
          headers: { cookie: `synara_beta_dash=${token}` },
        }),
        env,
      );
      expect(response.status).toBe(200);
      expect(await response.text()).not.toMatch(/violet|private draft/);
    },
  );

  it("guards historical metadata before facets and limits and scrubs the same fields", async () => {
    const ts = new Date(now).toISOString();
    db.database
      .prepare(`INSERT INTO events
      (ts, received_at, install_id, app_version, target_version, platform, arch,
       event, kind, outcome, source, fingerprint, flavor)
      VALUES (?, ?, '00000000-0000-4000-8000-000000000001', '1.2.3-private-project',
       '2.0.0-private-project', 'private-project', 'private-arch', 'app.error',
       'private-note', 'private-note', 'private-note', '1234567812345678', 'beta')`)
      .run(new Date(now).toUTCString() + " (private-note)", ts);
    db.database
      .prepare(`INSERT INTO events
      (ts, received_at, install_id, app_version, platform, arch, event, kind, flavor)
      VALUES (?, ?, '00000000-0000-4000-8000-000000000002', '1.2.3-beta.1',
       'darwin', 'arm64', 'app.start', 'lifecycle', 'beta')`)
      .run(ts, ts);
    const token = await signSession("test-session-key", Math.floor(now / 1000) + 3600);
    const get = (path) =>
      worker.fetch(
        new Request(`https://worker.invalid${path}`, {
          headers: { cookie: `synara_beta_dash=${token}` },
        }),
        env,
      );
    for (const path of [
      "/api/filters",
      "/api/activity",
      "/api/issues?status=all",
      "/api/issues/err:1234567812345678",
      "/api/releases",
      "/api/status",
    ]) {
      const response = await get(path);
      expect(response.status, path).toBe(200);
      expect(await response.text(), path).not.toContain("private-");
    }
    const filters = await (await get("/api/filters")).json();
    expect(filters.versions).toEqual(["1.2.3-beta.1", "0.0.0"]);
    const activity = await (await get("/api/activity")).json();
    expect(activity.activity[0]).toMatchObject({
      ts,
      kind: "error",
      appVersion: "0.0.0",
      platform: "unknown",
      outcome: "unknown",
    });
    // Reads protect old rows without silently mutating history; cleanup is opt-in and bounded.
    expect(db.database.prepare("SELECT app_version FROM events WHERE id = 1").get()).toEqual({
      app_version: "1.2.3-private-project",
    });
    db.database.exec("UPDATE diagnostic_content_cleanup SET through_event_id = 2");
    await purgeLegacyDiagnosticContent(env);
    const rows = db.database
      .prepare(
        "SELECT ts, app_version, target_version, platform, arch, kind, outcome, source FROM events",
      )
      .all();
    expect(JSON.stringify(rows)).not.toContain("private-");
    expect(rows[0]).toMatchObject({ ts, app_version: "0.0.0", target_version: "", kind: "error" });
    expect(rows).toHaveLength(2);
  });

  it("groups historical crash keys before listing and opens the complete canonical issue", async () => {
    const ts = new Date(now).toISOString();
    for (const process of ["Unknown", "private-project"]) {
      db.database
        .prepare(`INSERT INTO events
        (ts, received_at, install_id, app_version, event, kind, process_type, reason, flavor)
        VALUES (?, ?, '00000000-0000-4000-8000-000000000001', '1.2.3-beta.1',
         'app.child-process-crash', 'crash', ?, 'crashed', 'beta')`)
        .run(ts, ts, process);
    }
    const token = await signSession("test-session-key", Math.floor(now / 1000) + 3600);
    const get = (path) =>
      worker.fetch(
        new Request(`https://worker.invalid${path}`, {
          headers: { cookie: `synara_beta_dash=${token}` },
        }),
        env,
      );
    const { issues } = await (await get("/api/issues?status=all")).json();
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ key: "crash:unknown:crashed", events: 2, users: 1 });
    const detail = await get(`/api/issues/${encodeURIComponent(issues[0].key)}`);
    expect(detail.status).toBe(200);
    const body = await detail.json();
    expect(body.issue.events).toBe(2);
    expect(body.occurrences).toHaveLength(2);
    expect(JSON.stringify(body)).not.toContain("private-");
  });

  it("continues ordinary retention when optional diagnostic dump cleanup fails", async () => {
    await postEvents([envelope()]);
    db.database
      .prepare("UPDATE product_events SET received_at = ?")
      .run(new Date(now - 31 * 86_400_000).toISOString());
    env.PURGE_LEGACY_DIAGNOSTICS = "true";
    env.CRASH_DUMPS = {
      list: async () => ({ objects: [{ key: "dumps/private-project.dmp" }], truncated: false }),
      delete: async () => {
        throw new Error("private-note storage failure");
      },
    };
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(worker.scheduled({ scheduledTime: now }, env)).resolves.toBeUndefined();
      expect(db.database.prepare("SELECT COUNT(*) AS n FROM product_events").get()).toEqual({
        n: 0,
      });
      expect(warning).toHaveBeenCalled();
      expect(JSON.stringify(warning.mock.calls)).not.toContain("private-");
    } finally {
      warning.mockRestore();
    }
  });

  it("rejects raw dump uploads and downloads without consuming content or accessing storage", async () => {
    const put = vi.fn();
    const get = vi.fn();
    env.CRASH_DUMPS = { put, get };
    const form = new FormData();
    form.set("upload_file_minidump", new File(["violet kettle private draft"], "synthetic.dmp"));
    const request = new Request("https://worker.invalid/v1/crash", { method: "POST", body: form });
    const response = await worker.fetch(request, env);
    expect(response.status).toBe(410);
    expect(request.bodyUsed).toBe(false);
    expect(put).not.toHaveBeenCalled();
    expect(db.database.prepare("SELECT COUNT(*) AS n FROM crash_dumps").get()).toEqual({ n: 0 });
    const token = await signSession("test-session-key", Math.floor(Date.now() / 1000) + 3600);
    const download = await worker.fetch(
      new Request("https://worker.invalid/api/dumps/dumps/synthetic.dmp", {
        headers: { cookie: `synara_beta_dash=${token}` },
      }),
      env,
    );
    expect(download.status).toBe(410);
    expect(get).not.toHaveBeenCalled();
  });

  it("scrubs historical diagnostic content and safely retries bounded dump cleanup including orphans", async () => {
    db.close();
    db = new SQLiteD1();
    applyMigrations(db.database, "0008");
    env.DB = db;
    const canary = "violet kettle private draft";
    db.database
      .prepare(
        `INSERT INTO events (ts, received_at, install_id, app_version, event, kind, message, stack, log_tail, fingerprint, process_type, reason) VALUES (?, ?, 'synthetic-install', '1.2.3-beta.1', 'app.error', 'error', ?, ?, ?, '1234567812345678', ?, ?)`,
      )
      .run(
        new Date(now).toISOString(),
        new Date(now).toISOString(),
        canary,
        canary,
        canary,
        canary,
        canary,
      );
    for (let index = 0; index < 100; index++) {
      db.database
        .prepare(
          "INSERT INTO events (ts, received_at, install_id, app_version, event, kind, message) SELECT ts, received_at, install_id, app_version, event, kind, message FROM events WHERE id = 1",
        )
        .run();
    }
    db.database
      .prepare("INSERT INTO issue_status VALUES (?, 'resolved', ?)")
      .run(`err:${canary}`, new Date(now).toISOString());
    db.database.exec(
      readFileSync(
        new URL("./migrations/0009_diagnostics_content_boundary.sql", import.meta.url),
        "utf8",
      ),
    );
    expect(await purgeLegacyDiagnosticContent(env)).toEqual({
      eventsScrubbed: 100,
      statusRowsDeleted: 0,
      complete: false,
    });
    expect(await purgeLegacyDiagnosticContent(env)).toEqual({
      eventsScrubbed: 1,
      statusRowsDeleted: 1,
      complete: true,
    });
    expect(await purgeLegacyDiagnosticContent(env)).toEqual({
      eventsScrubbed: 0,
      statusRowsDeleted: 0,
      complete: true,
    });
    const rows = db.database
      .prepare("SELECT message, stack, log_tail, process_type, reason, fingerprint FROM events")
      .all();
    expect(rows).toHaveLength(101);
    for (const row of rows)
      expect(row).toEqual({
        message: null,
        stack: null,
        log_tail: null,
        process_type: "",
        reason: "",
        fingerprint: "0000000000000000",
      });
    expect(db.database.prepare("SELECT COUNT(*) AS n FROM issue_status").get()).toEqual({ n: 0 });
    const objects = new Set([
      "dumps/indexed.dmp",
      "dumps/orphan.dmp",
      ...Array.from({ length: 100 }, (_, index) => `dumps/orphan-${index}.dmp`),
      "unrelated/keep",
    ]);
    db.database
      .prepare(
        "INSERT INTO crash_dumps (r2_key, install_id, ts, received_at) VALUES ('dumps/indexed.dmp', 'synthetic-install', ?, ?)",
      )
      .run(new Date(now).toISOString(), new Date(now).toISOString());
    db.database
      .prepare(
        "INSERT INTO crash_dumps (r2_key, install_id, ts, received_at) VALUES ('dumps/already-absent.dmp', 'synthetic-install', ?, ?)",
      )
      .run(new Date(now).toISOString(), new Date(now).toISOString());
    let fail = true;
    env.CRASH_DUMPS = {
      list: vi.fn(async ({ prefix, limit }) => ({
        objects: [...objects]
          .filter((key) => key.startsWith(prefix))
          .slice(0, limit)
          .map((key) => ({ key })),
        truncated: false,
      })),
      delete: async (keys) => {
        if (fail) {
          fail = false;
          throw new Error("synthetic deletion failure");
        }
        for (const key of keys) objects.delete(key);
      },
    };
    db.database.exec(
      readFileSync(new URL("./migrations/0010_product_host_usage.sql", import.meta.url), "utf8"),
    );
    db.database.exec(
      readFileSync(new URL("./migrations/0012_anonymous_product.sql", import.meta.url), "utf8"),
    );
    db.database.exec(
      readFileSync(new URL("./migrations/0013_reliability.sql", import.meta.url), "utf8"),
    );
    await worker.scheduled({ scheduledTime: now }, env);
    expect(env.CRASH_DUMPS.list).not.toHaveBeenCalled();
    await expect(purgeLegacyDiagnosticDumps(env)).rejects.toThrow("synthetic deletion failure");
    expect(db.database.prepare("SELECT COUNT(*) AS n FROM crash_dumps").get()).toEqual({ n: 2 });
    expect(await purgeLegacyDiagnosticDumps(env)).toEqual({ objectsDeleted: 100, rowsDeleted: 1 });
    expect(await purgeLegacyDiagnosticDumps(env)).toEqual({ objectsDeleted: 2, rowsDeleted: 0 });
    expect(await purgeLegacyDiagnosticDumps(env)).toEqual({ objectsDeleted: 0, rowsDeleted: 1 });
    expect(await purgeLegacyDiagnosticDumps(env)).toEqual({ objectsDeleted: 0, rowsDeleted: 0 });
    expect([...objects]).toEqual(["unrelated/keep"]);
  });

  it("upgrades the legacy D1 schema by removing account linkage and preserving product fields", () => {
    const legacy = new SQLiteD1();
    try {
      applyMigrations(legacy.database, "0006");
      legacy.database
        .prepare(`INSERT INTO product_events (
        event_id, ts, received_at, install_id, account_hash, channel, surface, platform, app_version,
        event, outcome, feature, mode, provider, reason, command, duration_ms, input_tokens, output_tokens, cached_input_tokens
      ) VALUES ('synthetic-event', ?, ?, 'synthetic-install', ?, 'remote', 'desktop', 'darwin', '1.2.3',
        'command.used', 'failed', 'chat', 'remote', 'codex', 'timeout', 'slash:plan', 9, 11, 12, 13)`)
        .run(new Date(now).toISOString(), new Date(now).toISOString(), "f".repeat(32));
      const { account_hash, ...preserved } = legacy.database
        .prepare("SELECT * FROM product_events")
        .get();
      expect(account_hash).toBe("f".repeat(32));
      legacy.database.exec(
        readFileSync(
          new URL("./migrations/0007_installation_privacy.sql", import.meta.url),
          "utf8",
        ),
      );
      expect(legacy.database.prepare("SELECT * FROM product_events").get()).toEqual(preserved);
      expect(
        legacy.database
          .prepare("PRAGMA table_info(product_events)")
          .all()
          .map((column) => column.name),
      ).not.toContain("account_hash");
      // Existing rows still participate in the installation-only aggregates.
      expect(
        legacy.database
          .prepare("SELECT COUNT(DISTINCT install_id) AS installations FROM product_events")
          .get(),
      ).toEqual({ installations: 1 });
    } finally {
      legacy.close();
    }
  });

  it("sanitizes historical categories before migration and preserves their aggregates after migration", async () => {
    const legacy = new SQLiteD1();
    try {
      applyMigrations(legacy.database, "0006");
      legacy.database.exec(
        readFileSync(new URL("./migrations/0008_product_cohorts.sql", import.meta.url), "utf8"),
      );
      // The current receiver also writes the turn-failure and connection-detail columns
      // (0014 and 0015 deploy first).
      for (const name of ["0014_product_turn_failures.sql", "0015_product_connection_detail.sql"])
        legacy.database.exec(
          readFileSync(new URL(`./migrations/${name}`, import.meta.url), "utf8"),
        );
      const at = new Date(now).toISOString();
      const installId = "00000000-0000-4000-8000-0000000000f1";
      const eventId = Number(
        legacy.database
          .prepare(`INSERT INTO events
        (ts, received_at, install_id, app_version, platform, arch, event, kind, flavor)
        VALUES (?, ?, ?, '1.2.3', 'darwin', 'arm64', 'usage.daily', 'usage', 'beta')`)
          .run(at, at, installId).lastInsertRowid,
      );
      for (const [provider, turns] of [
        ["codex", 2],
        ["other", 7],
        ["privateProviderA", 3],
        ["privateProviderB", 5],
      ]) {
        legacy.database
          .prepare(`INSERT INTO usage_providers
          (event_id, install_id, day, app_version, platform, provider, threads, turns, turns_failed, received_at)
          VALUES (?, ?, ?, '1.2.3', 'darwin', ?, 1, ?, 1, ?)`)
          .run(eventId, installId, day, provider, turns, at);
      }
      for (const [provider, model, effort, interaction, runtime, origin, outcome, turns] of [
        ["claudeAgent", "claude-fable-5-1", "high", "plan", "full-access", "user", "succeeded", 2],
        [
          "privateProviderA",
          "privateModelA",
          "privateEffort",
          "privateMode",
          "privateRuntime",
          "privateOrigin",
          "failed",
          3,
        ],
        [
          "privateProviderB",
          "privateModelB",
          "privateEffort",
          "privateMode",
          "privateRuntime",
          "privateOrigin",
          "cancelled",
          5,
        ],
        // A catalog model is safe only for its own provider.
        ["codex", "claude-fable-5-1", "high", "plan", "full-access", "user", "succeeded", 1],
      ]) {
        legacy.database
          .prepare(`INSERT INTO usage_turns
          (event_id, install_id, day, app_version, platform, flavor, provider, model, effort,
           interaction_mode, runtime_mode, origin, outcome, turns, duration_ms, duration_samples,
           input_tokens, output_tokens, cached_input_tokens, token_samples, received_at)
          VALUES (?, ?, ?, '1.2.3', 'darwin', 'beta', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 1, ?)`)
          .run(
            eventId,
            installId,
            day,
            provider,
            model,
            effort,
            interaction,
            runtime,
            origin,
            outcome,
            turns,
            turns * 1000,
            turns * 10,
            turns * 2,
            turns,
            at,
          );
      }
      for (const [index, command] of [
        "slash:plan",
        "slash:privateCustomerA",
        "slash:privateCustomerB",
        "shortcut:privateCustomer",
      ].entries()) {
        legacy.database
          .prepare(`INSERT INTO product_events
          (event_id, ts, received_at, install_id, channel, surface, platform, app_version, event, outcome, command)
          VALUES (?, ?, ?, ?, 'beta', 'desktop', 'darwin', '1.2.3', 'command.used', 'succeeded', ?)`)
          .run(`legacy-command-${index}`, at, at, installId, command);
      }
      const totals = () => ({
        product: legacy.database.prepare("SELECT COUNT(*) AS events FROM product_events").get(),
        providers: legacy.database
          .prepare(
            "SELECT SUM(threads) AS threads, SUM(turns) AS turns, SUM(turns_failed) AS failed FROM usage_providers",
          )
          .get(),
        turns: legacy.database
          .prepare(`SELECT SUM(turns) AS turns, SUM(duration_ms) AS durationMs,
          SUM(duration_samples) AS durationSamples, SUM(input_tokens) AS inputTokens,
          SUM(output_tokens) AS outputTokens, SUM(cached_input_tokens) AS cachedInputTokens,
          SUM(token_samples) AS tokenSamples FROM usage_turns`)
          .get(),
      });
      const originalTotals = totals();
      const token = await signSession("test-session-key", Math.floor(Date.now() / 1000) + 3600);
      const read = async (path) => {
        const response = await worker.fetch(
          new Request(`https://worker.invalid${path}`, {
            headers: { cookie: `synara_beta_dash=${token}` },
          }),
          { DB: legacy, DASHBOARD_SESSION_KEY: "test-session-key" },
        );
        expect(response.status).toBe(200);
        return response.json();
      };
      // Prepare additive API tables while leaving the privacy migration under test unapplied.
      for (const migration of [
        "0010_product_host_usage.sql",
        "0011_installer_downloads.sql",
        "0012_anonymous_product.sql",
      ])
        legacy.database.exec(
          readFileSync(new URL(`./migrations/${migration}`, import.meta.url), "utf8"),
        );
      const usagePath = "/api/usage?days=7&flavor=beta&version=1.2.3&platform=darwin";
      const productPath = `/api/product?from=${day}&to=${day}&channel=beta&surface=desktop`;
      const before = { usage: await read(usagePath), product: await read(productPath) };
      expect(JSON.stringify(before)).not.toContain("private");
      expect(before.usage.providers).toHaveLength(2);
      expect(before.usage.providers).toContainEqual(
        expect.objectContaining({ provider: "other", installs: 1, threads: 3, turns: 15 }),
      );
      expect(before.usage.turnBreakdown).toHaveLength(3);
      expect(before.usage.turnBreakdown).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            provider: "claudeAgent",
            model: "claude-fable-5-1",
            effort: "high",
            turns: 2,
            installs: 1,
          }),
          expect.objectContaining({ provider: "codex", model: "other", turns: 1, installs: 1 }),
          expect.objectContaining({
            provider: "other",
            model: "other",
            effort: "other",
            interactionMode: "other",
            runtimeMode: "other",
            origin: "other",
            turns: 8,
            failed: 3,
            cancelled: 5,
            installs: 1,
            meanDurationMs: 4000,
            meanInputTokens: 40,
          }),
        ]),
      );
      expect(before.product.commands).toEqual(
        expect.arrayContaining([
          { command: "slash:plan", events: 1, installations: 1 },
          { command: "slash:custom", events: 2, installations: 1 },
          { command: "shortcut:custom", events: 1, installations: 1 },
        ]),
      );
      legacy.database.exec(
        readFileSync(
          new URL("./migrations/0007_installation_privacy.sql", import.meta.url),
          "utf8",
        ),
      );
      expect(totals()).toEqual(originalTotals);
      expect({ usage: await read(usagePath), product: await read(productPath) }).toEqual(before);
      const stored = ["usage_providers", "usage_turns", "product_events"].map((table) =>
        legacy.database.prepare(`SELECT * FROM ${table}`).all(),
      );
      expect(JSON.stringify(stored)).not.toContain("private");
      expect(
        legacy.database
          .prepare("SELECT provider, turns FROM usage_providers ORDER BY provider")
          .all(),
      ).toEqual([
        { provider: "codex", turns: 2 },
        { provider: "other", turns: 15 },
      ]);
    } finally {
      legacy.close();
    }
  });

  it("accepts legacy clients with cohort columns before and after account-column removal", async () => {
    const legacy = new SQLiteD1();
    try {
      applyMigrations(legacy.database, "0006");
      // The cohort receiver requires its additive columns; account removal is independent.
      legacy.database.exec(
        readFileSync(new URL("./migrations/0008_product_cohorts.sql", import.meta.url), "utf8"),
      );
      // The current receiver also writes the turn-failure and connection-detail columns
      // (0014 and 0015 deploy first).
      for (const name of ["0014_product_turn_failures.sql", "0015_product_connection_detail.sql"])
        legacy.database.exec(
          readFileSync(new URL(`./migrations/${name}`, import.meta.url), "utf8"),
        );
      const send = () =>
        worker.fetch(
          new Request("https://worker.invalid/v1/product-events", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ events: [envelope({ accountHash: "f".repeat(32) })] }),
          }),
          { DB: legacy },
        );
      expect(await (await send()).json()).toEqual({ accepted: 1, received: 1 });
      expect(legacy.database.prepare("SELECT account_hash FROM product_events").get()).toEqual({
        account_hash: null,
      });
      legacy.database.exec(
        readFileSync(
          new URL("./migrations/0007_installation_privacy.sql", import.meta.url),
          "utf8",
        ),
      );
      expect(await (await send()).json()).toEqual({ accepted: 1, received: 1 });
      expect(legacy.database.prepare("SELECT COUNT(*) AS n FROM product_events").get()).toEqual({
        n: 2,
      });
    } finally {
      legacy.close();
    }
  });

  it("validates, strips unknown fields, deduplicates, and serves aggregate data behind dashboard auth", async () => {
    const stable = envelope({ privateValue: "must not persist" });
    const beta = envelope({
      id: crypto.randomUUID(),
      installId: "00000000-0000-4000-8000-000000000002",
      channel: "beta",
      event: "connection.connect",
      outcome: "failed",
      feature: undefined,
      mode: "remote",
      durationMs: 300,
    });
    const desktopTurnA = envelope({
      id: crypto.randomUUID(),
      event: "turn.completed",
      feature: undefined,
      inputTokens: 10,
      outputTokens: 5,
      cachedInputTokens: 2,
      durationMs: undefined,
    });
    const desktopTurnB = envelope({
      id: crypto.randomUUID(),
      event: "turn.completed",
      feature: undefined,
      inputTokens: 20,
      durationMs: undefined,
    });
    const mobileTurn = envelope({
      id: crypto.randomUUID(),
      surface: "ios",
      platform: "ios",
      event: "turn.completed",
      feature: undefined,
      inputTokens: 1000,
      outputTokens: 1000,
      durationMs: undefined,
    });
    const response = await postEvents([
      stable,
      stable,
      beta,
      desktopTurnA,
      desktopTurnB,
      mobileTurn,
      { ...stable, event: "unknown" },
    ]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accepted: 5, received: 7 });

    const stored = db.database.prepare("SELECT * FROM product_events ORDER BY channel").all();
    expect(stored).toHaveLength(5);
    expect(Object.keys(stored[0])).not.toContain("privateValue");
    expect(stored.find((row) => row.channel === "stable")).toMatchObject({
      event: "feature.used",
      feature: "settings",
      duration_ms: 120,
    });

    const unauthorized = await worker.fetch(
      new Request(`https://worker.invalid/api/product?from=${day}&to=${day}`),
      env,
    );
    expect(unauthorized.status).toBe(401);

    const token = await signSession("test-session-key", Math.floor(Date.now() / 1000) + 3600);
    const dashboard = await worker.fetch(
      new Request(
        `https://worker.invalid/api/product?from=${day}&to=${day}&channel=stable&surface=desktop`,
        {
          headers: { cookie: `synara_beta_dash=${token}` },
        },
      ),
      env,
    );
    expect(dashboard.status).toBe(200);
    expect(await dashboard.json()).toMatchObject({
      channel: "stable",
      surface: "desktop",
      events: 3,
      activeInstallations: 1,
      daily: [{ events: 3, installations: 1 }],
      features: [{ feature: "settings", events: 1, installations: 1 }],
      outcomes: [
        { event: "feature.used", outcome: "succeeded", events: 1 },
        { event: "turn.completed", outcome: "succeeded", events: 2 },
      ],
      latency: [{ event: "feature.used", meanDurationMs: 120, samples: 1 }],
      observedDesktopCompletions: {
        inputTokens: { total: 30, samples: 2 },
        outputTokens: { total: 5, samples: 1 },
        cachedInputTokens: { total: 2, samples: 1 },
      },
      eventTypes: [
        { event: "turn.completed", events: 2, installations: 1 },
        { event: "feature.used", events: 1, installations: 1 },
      ],
    });
  });

  it("stores the Remote lane and reports active installations, platforms and failure reasons", async () => {
    const remote = (patch) =>
      envelope({
        id: crypto.randomUUID(),
        channel: "remote",
        feature: undefined,
        durationMs: undefined,
        ...patch,
      });
    const mac = "00000000-0000-4000-8000-0000000000a1";
    const phone = "00000000-0000-4000-8000-0000000000a2";
    const windows = "00000000-0000-4000-8000-0000000000a3";
    // Legacy account fields never join the Mac and phone installations.
    const person = "0123456789abcdef0123456789abcdef";
    const response = await postEvents([
      remote({ installId: mac, accountHash: person, event: "app.active", outcome: "succeeded" }),
      remote({ installId: mac, event: "chat.request", outcome: "succeeded" }),
      remote({
        installId: phone,
        accountHash: person,
        surface: "ios",
        platform: "ios",
        event: "connection.connect",
        outcome: "failed",
        mode: "remote",
        reason: "not_accepting",
      }),
      remote({
        installId: windows,
        platform: "win32",
        event: "chat.request",
        outcome: "failed",
        reason: "timeout",
      }),
      // A cause on a success is malformed and dropped.
      remote({ installId: mac, event: "chat.request", outcome: "succeeded", reason: "timeout" }),
      remote({ installId: mac, event: "chat.request", outcome: "failed", reason: "made_up" }),
      remote({
        installId: mac,
        accountHash: "not-a-hash",
        event: "app.open",
        outcome: "succeeded",
      }),
      remote({
        installId: mac,
        event: "command.used",
        outcome: "succeeded",
        command: "slash:plan",
      }),
      remote({
        installId: windows,
        platform: "win32",
        event: "command.used",
        outcome: "succeeded",
        command: "shortcut:terminal.toggle",
      }),
      // Free text, a missing command, or a command on another event is dropped.
      remote({
        installId: mac,
        event: "command.used",
        outcome: "succeeded",
        command: "slash:my secret",
      }),
      remote({ installId: mac, event: "command.used", outcome: "succeeded" }),
      remote({ installId: mac, event: "app.open", outcome: "succeeded", command: "slash:plan" }),
    ]);
    expect(await response.json()).toEqual({ accepted: 7, received: 12 });

    const token = await signSession("test-session-key", Math.floor(Date.now() / 1000) + 3600);
    const dashboard = await worker.fetch(
      new Request(`https://worker.invalid/api/product?from=${day}&to=${day}&channel=remote`, {
        headers: { cookie: `synara_beta_dash=${token}` },
      }),
      env,
    );
    const body = await dashboard.json();
    expect(body.activeUsers).toEqual({
      day: 3,
      week: 3,
      month: 3,
      engagedDay: 2,
      engagedWeek: 2,
      engagedMonth: 2,
    });
    expect(body.platforms).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ surface: "desktop", platform: "darwin", installations: 1 }),
        expect.objectContaining({
          surface: "desktop",
          platform: "win32",
          installations: 1,
          failedRequests: 1,
        }),
        expect.objectContaining({
          surface: "ios",
          platform: "ios",
          installations: 1,
          failedConnections: 1,
        }),
      ]),
    );
    expect(body.commands).toEqual(
      expect.arrayContaining([
        { command: "slash:plan", events: 1, installations: 1 },
        { command: "shortcut:terminal.toggle", events: 1, installations: 1 },
      ]),
    );
    expect(body.failureReasons).toEqual(
      expect.arrayContaining([
        {
          event: "connection.connect",
          reason: "not_accepting",
          surface: "ios",
          pairingMode: null,
          failureStage: null,
          httpStatus: null,
          events: 1,
          installations: 1,
        },
        {
          event: "chat.request",
          reason: "timeout",
          surface: "desktop",
          pairingMode: null,
          failureStage: null,
          httpStatus: null,
          events: 1,
          installations: 1,
        },
      ]),
    );
  });

  it("adds turn failure columns to a populated product table without changing its rows", () => {
    const deployed = new SQLiteD1();
    try {
      applyMigrations(deployed.database, "0013");
      const columns = () =>
        deployed.database
          .prepare("PRAGMA table_info(product_events)")
          .all()
          .map((column) => column.name);
      expect(columns()).not.toContain("failure");
      deployed.database
        .prepare(
          `INSERT INTO product_events (event_id, ts, received_at, install_id, channel, surface,
             platform, app_version, event, outcome, provider)
           VALUES (?, ?, ?, ?, 'stable', 'desktop', 'darwin', '1.0.0', 'turn.completed', 'failed', 'claude')`,
        )
        .run(
          crypto.randomUUID(),
          new Date(now).toISOString(),
          new Date(now).toISOString(),
          "00000000-0000-4000-8000-0000000000c1",
        );
      const before = deployed.database.prepare("SELECT * FROM product_events").get();
      deployed.database.exec(
        readFileSync(
          new URL("./migrations/0014_product_turn_failures.sql", import.meta.url),
          "utf8",
        ),
      );
      expect(columns()).toEqual(expect.arrayContaining(["failure", "http_status"]));
      expect(deployed.database.prepare("SELECT * FROM product_events").get()).toEqual({
        ...before,
        failure: null,
        http_status: null,
      });
    } finally {
      deployed.close();
    }
  });

  it("stores turn failure categories and serves them grouped behind dashboard auth", async () => {
    const turn = (patch) =>
      envelope({
        id: crypto.randomUUID(),
        event: "turn.completed",
        feature: undefined,
        durationMs: undefined,
        ...patch,
      });
    const mac = "00000000-0000-4000-8000-0000000000b1";
    const linux = "00000000-0000-4000-8000-0000000000b2";
    const response = await postEvents([
      turn({
        installId: mac,
        outcome: "failed",
        provider: "claude",
        failure: "edge_blocked",
        httpStatus: 403,
      }),
      turn({
        installId: linux,
        platform: "linux",
        outcome: "failed",
        provider: "claude",
        failure: "edge_blocked",
        httpStatus: 403,
      }),
      turn({ installId: mac, outcome: "cancelled", provider: "codex", failure: "network" }),
      turn({ installId: mac, outcome: "succeeded", provider: "claude" }),
      // Free text, a category on a success, or a status without a category is dropped.
      turn({ installId: mac, outcome: "failed", provider: "claude", failure: "API Error: 403" }),
      turn({ installId: mac, outcome: "succeeded", provider: "claude", failure: "auth" }),
      turn({ installId: mac, outcome: "failed", provider: "claude", httpStatus: 401 }),
    ]);
    expect(await response.json()).toEqual({ accepted: 4, received: 7 });

    const token = await signSession("test-session-key", Math.floor(Date.now() / 1000) + 3600);
    const dashboard = await worker.fetch(
      new Request(`https://worker.invalid/api/product?from=${day}&to=${day}`, {
        headers: { cookie: `synara_beta_dash=${token}` },
      }),
      env,
    );
    const body = await dashboard.json();
    expect(body.turnFailures).toEqual([
      expect.objectContaining({
        provider: "claude",
        failure: "edge_blocked",
        httpStatus: 403,
        outcome: "failed",
        turns: 2,
        installations: 2,
      }),
      expect.objectContaining({
        provider: "codex",
        failure: "network",
        httpStatus: null,
        outcome: "cancelled",
        turns: 1,
        installations: 1,
      }),
    ]);
    expect(body.turnFailures[0].lastSeen).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("adds connection network and route columns to a populated product table without changing its rows", () => {
    const deployed = new SQLiteD1();
    try {
      applyMigrations(deployed.database, "0014");
      const columns = () =>
        deployed.database
          .prepare("PRAGMA table_info(product_events)")
          .all()
          .map((column) => column.name);
      expect(columns()).not.toContain("network");
      deployed.database
        .prepare(
          `INSERT INTO product_events (event_id, ts, received_at, install_id, channel, surface,
             platform, app_version, event, outcome, mode, failure)
           VALUES (?, ?, ?, ?, 'stable', 'ios', 'ios', '1.0.0', 'connection.connect', 'failed',
             'remote', 'timeout')`,
        )
        .run(
          crypto.randomUUID(),
          new Date(now).toISOString(),
          new Date(now).toISOString(),
          "00000000-0000-4000-8000-0000000000c2",
        );
      const before = deployed.database.prepare("SELECT * FROM product_events").get();
      deployed.database.exec(
        readFileSync(
          new URL("./migrations/0015_product_connection_detail.sql", import.meta.url),
          "utf8",
        ),
      );
      expect(columns()).toEqual(expect.arrayContaining(["network", "route"]));
      expect(deployed.database.prepare("SELECT * FROM product_events").get()).toEqual({
        ...before,
        network: null,
        route: null,
      });
      // The columns hold only the fixed values.
      for (const [column, value] of [
        ["network", "5g"],
        ["route", "relay"],
      ])
        expect(() =>
          deployed.database.prepare(`UPDATE product_events SET ${column} = ?`).run(value),
        ).toThrow(/CHECK/);
    } finally {
      deployed.close();
    }
  });

  it("stores connection failure detail and serves it grouped behind dashboard auth", async () => {
    const attempt = (patch) =>
      envelope({
        id: crypto.randomUUID(),
        surface: "ios",
        platform: "ios",
        event: "connection.connect",
        outcome: "failed",
        mode: "remote",
        feature: undefined,
        durationMs: undefined,
        ...patch,
      });
    const first = "00000000-0000-4000-8000-0000000000e1";
    const second = "00000000-0000-4000-8000-0000000000e2";
    const tunnelUpgrade = {
      failure: "route_upgrade",
      httpStatus: 502,
      network: "cellular",
      route: "tunnel",
    };
    const response = await postEvents([
      attempt({ installId: first, ...tunnelUpgrade }),
      attempt({ installId: second, event: "connection.reconnect", ...tunnelUpgrade }),
      attempt({ installId: second, ...tunnelUpgrade }),
      attempt({ installId: first, failure: "no_route", network: "cellular" }),
      // An older client without detail still counts as a failure.
      attempt({ installId: first }),
      attempt({ installId: first, outcome: "succeeded", network: "wifi", route: "local" }),
      // Free text, a category on a success, a turn category or a stray dimension is dropped.
      attempt({ installId: first, failure: "getaddrinfo ENOTFOUND host.example.test" }),
      attempt({ installId: first, outcome: "succeeded", failure: "timeout" }),
      attempt({ installId: first, failure: "edge_blocked" }),
      attempt({ installId: first, route: "relay" }),
      envelope({ id: crypto.randomUUID(), network: "wifi" }),
    ]);
    expect(await response.json()).toEqual({ accepted: 6, received: 11 });

    const token = await signSession("test-session-key", Math.floor(Date.now() / 1000) + 3600);
    const dashboard = await worker.fetch(
      new Request(`https://worker.invalid/api/product?from=${day}&to=${day}`, {
        headers: { cookie: `synara_beta_dash=${token}` },
      }),
      env,
    );
    const body = await dashboard.json();
    const row = (patch) => ({
      day,
      surface: "ios",
      appVersion: "1.2.3",
      mode: "remote",
      route: null,
      network: null,
      failure: null,
      httpStatus: null,
      ...patch,
    });
    expect(body.connectionFailures).toEqual([
      row({ ...tunnelUpgrade, attempts: 3, installations: 2 }),
      row({ failure: null, attempts: 1, installations: 1 }),
      row({ failure: "no_route", network: "cellular", attempts: 1, installations: 1 }),
    ]);
  });

  it("reports remote pairing failures separately by stage and status", async () => {
    const pair = (details) =>
      envelope({
        id: crypto.randomUUID(),
        channel: "remote",
        surface: "ios",
        platform: "ios",
        event: "connection.pair",
        outcome: "failed",
        reason: "rejected",
        feature: undefined,
        durationMs: undefined,
        ...details,
      });
    await postEvents([
      pair({ mode: "remote", failure: "route_upgrade", httpStatus: 403 }),
      pair({ mode: "remote", failure: "route_upgrade", httpStatus: 403 }),
      pair({ mode: "remote", failure: "other", httpStatus: 400 }),
      pair({ mode: "remote", failure: "other" }),
      pair({ mode: "local" }),
      pair({}),
      pair({ mode: "remote", outcome: "cancelled", reason: undefined }),
    ]);
    const token = await signSession("test-session-key", Math.floor(Date.now() / 1000) + 3600);
    const response = await worker.fetch(
      new Request(`https://worker.invalid/api/product?from=${day}&to=${day}&surface=ios`, {
        headers: { cookie: `synara_beta_dash=${token}` },
      }),
      env,
    );
    const { failureReasons } = await response.json();
    expect(failureReasons).toHaveLength(5);
    expect(failureReasons).toEqual(
      expect.arrayContaining([
        pairFailureRow("remote", "route_upgrade", 403, 2),
        pairFailureRow("remote", "other", 400),
        pairFailureRow("remote", "other", null),
        pairFailureRow("local", null, null),
        pairFailureRow(null, null, null),
      ]),
    );
  });

  it("discards valid and malformed legacy account identifiers without linking installations", async () => {
    const desktop = "00000000-0000-4000-8000-0000000000d1";
    const phone = "00000000-0000-4000-8000-0000000000d2";
    const before = "f".repeat(32);
    const after = "1".repeat(32);
    const at = (minutesAgo) => new Date(now - minutesAgo * 60_000).toISOString();
    const event = (installId, accountHash, minutesAgo) =>
      envelope({
        id: crypto.randomUUID(),
        ts: at(minutesAgo),
        installId,
        accountHash,
        channel: "remote",
        event: "app.active",
        feature: undefined,
        durationMs: undefined,
      });
    await postEvents([
      event(desktop, before, 30),
      event(desktop, after, 10),
      event(phone, after, 5),
      event(phone, { privateIdentity: "synthetic-account" }, 1),
    ]);
    const stored = db.database.prepare("SELECT * FROM product_events").all();
    expect(stored).toHaveLength(4);
    expect(stored.every((row) => !("account_hash" in row))).toBe(true);
    expect(JSON.stringify(stored)).not.toContain("synthetic-account");
    const token = await signSession("test-session-key", Math.floor(Date.now() / 1000) + 3600);
    const body = await worker
      .fetch(
        new Request(`https://worker.invalid/api/product?from=${day}&to=${day}&channel=remote`, {
          headers: { cookie: `synara_beta_dash=${token}` },
        }),
        env,
      )
      .then((response) => response.json());
    expect(body.activeUsers).toEqual({
      day: 2,
      week: 2,
      month: 2,
      engagedDay: 0,
      engagedWeek: 0,
      engagedMonth: 0,
    });
  });

  it("accepts Remote diagnostics, discards retired Beta uploads and keeps Beta history filterable", async () => {
    const diagnostic = (flavor, installId) => ({
      v: 1,
      id: crypto.randomUUID(),
      ts: new Date(now).toISOString(),
      installId,
      appVersion: flavor === "remote" ? "1.0.6-remote.17" : "1.0.6-beta.1",
      flavor,
      platform: "darwin",
      arch: "arm64",
      event: "app.start",
      payload: { kind: "lifecycle" },
    });
    const remoteId = "00000000-0000-4000-8000-0000000000b1";
    const betaId = "00000000-0000-4000-8000-0000000000b2";
    const response = await worker.fetch(
      new Request("https://worker.invalid/v1/events", {
        method: "POST",
        headers: { "content-type": "application/x-ndjson" },
        body: [
          {
            ...diagnostic("remote", remoteId),
            event: "app.error",
            payload: {
              kind: "error",
              source: "renderer",
              message: "PrivateCustomerError: customer renewal draft",
              stack: "at customer renewal draft\n    at PrivateCustomer (secret-project.js:10:5)",
              logTail: "customer renewal draft",
              fingerprint: "12345678",
            },
          },
          {
            ...diagnostic("remote", remoteId),
            event: "beta.installed",
            payload: { kind: "beta", outcome: "fresh" },
          },
          // beta.left belonged to the retired leave-Beta flow and is dropped for every flavor.
          {
            ...diagnostic("remote", remoteId),
            event: "beta.left",
            payload: { kind: "beta", outcome: "keep" },
          },
          diagnostic("beta", betaId),
          {
            ...diagnostic("beta", betaId),
            event: "beta.installed",
            payload: { kind: "beta", outcome: "imported" },
          },
          { ...diagnostic("stable", "00000000-0000-4000-8000-0000000000b3") },
        ]
          .map((event) => JSON.stringify(event))
          .join("\n"),
      }),
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accepted: 2, received: 6 });
    expect(
      db.database.prepare("SELECT flavor, event, outcome FROM events ORDER BY id").all(),
    ).toEqual([
      { flavor: "remote", event: "app.error", outcome: "ok" },
      { flavor: "remote", event: "beta.installed", outcome: "fresh" },
    ]);
    expect(
      db.database
        .prepare("SELECT message, stack, log_tail FROM events WHERE event = 'app.error'")
        .get(),
    ).toEqual({ message: "Error at renderer:10:5", stack: "at renderer:10:5", log_tail: null });

    // Already-stored Beta rows stay readable and filterable.
    const ts = new Date(now).toISOString();
    db.database
      .prepare(`INSERT INTO events (ts, received_at, install_id, app_version, platform, arch,
        event, kind, flavor) VALUES (?, ?, ?, '1.0.6-beta.1', 'darwin', 'arm64', 'app.start',
        'lifecycle', 'beta')`)
      .run(ts, ts, betaId);
    const token = await signSession("test-session-key", Math.floor(Date.now() / 1000) + 3600);
    const filters = await worker.fetch(
      new Request("https://worker.invalid/api/filters", {
        headers: { cookie: `synara_beta_dash=${token}` },
      }),
      env,
    );
    expect((await filters.json()).flavors).toEqual(["beta", "remote"]);
  });

  it("acknowledges an all-Beta diagnostics batch with 200 and stores nothing", async () => {
    const installId = "00000000-0000-4000-8000-0000000000c1";
    const event = (overrides) => ({
      v: 1,
      id: crypto.randomUUID(),
      ts: new Date(now).toISOString(),
      installId,
      appVersion: "1.0.6-beta.1",
      flavor: "beta",
      platform: "darwin",
      arch: "arm64",
      event: "app.start",
      payload: { kind: "lifecycle" },
      ...overrides,
    });
    const response = await worker.fetch(
      new Request("https://worker.invalid/v1/events", {
        method: "POST",
        headers: { "content-type": "application/x-ndjson" },
        body: `${[
          event({}),
          event({
            event: "usage.daily",
            payload: { kind: "usage", projects: 3, activeThreads: 1 },
          }),
          event({ event: "beta.left", payload: { kind: "beta", outcome: "trash" } }),
        ]
          .map((line) => JSON.stringify(line))
          .join("\n")}\n`,
      }),
      env,
    );
    // Installed Beta apps treat any 2xx as delivered and clear their queue.
    expect(response.ok).toBe(true);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accepted: 0, received: 3 });
    expect(db.database.prepare("SELECT COUNT(*) AS n FROM events").get()).toEqual({ n: 0 });
    expect(db.database.prepare("SELECT COUNT(*) AS n FROM usage_providers").get()).toEqual({
      n: 0,
    });
  });

  it("preserves Remote updater reasons from the desktop queue through ingest into D1 aggregates", async () => {
    const root = mkdtempSync(join(tmpdir(), "synara-updater-reasons-"));
    try {
      const events = [];
      for (const [platform, messages] of [
        ["darwin", ["Request timed out", "Request timed out", "net::ERR_INTERNET_DISCONNECTED"]],
        [
          "win32",
          [
            "Cannot find remote.yml in the latest release artifacts (https://private/customer?token=secret)",
            "customer-secret failure",
          ],
        ],
      ]) {
        const homeDir = join(root, platform);
        const diagnostics = new BetaDiagnostics({
          homeDir,
          appVersion: "1.0.6-remote.39",
          platform,
          arch: "x64",
          env: {},
          flavor: "remote",
        });
        const initial = createInitialDesktopUpdateState(
          "1.0.6-remote.39",
          { hostArch: "x64", appArch: "x64", runningUnderArm64Translation: false },
          "remote",
        );
        for (const message of messages) {
          const checking = reduceDesktopUpdateStateOnCheckStart(
            initial,
            new Date(now).toISOString(),
          );
          diagnostics.trackUpdateStateChange(
            checking,
            reduceDesktopUpdateStateOnCheckFailure(checking, message, new Date(now).toISOString()),
          );
        }
        events.push(
          ...readFileSync(join(homeDir, "diagnostics/events.jsonl"), "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line)),
        );
      }
      expect(events).toHaveLength(5);
      expect(events.every((event) => !("message" in event.payload))).toBe(true);
      expect(JSON.stringify(events)).not.toMatch(/private|customer|secret/);
      const response = await worker.fetch(
        new Request("https://worker.invalid/v1/events", {
          method: "POST",
          headers: { "content-type": "application/x-ndjson" },
          body: events.map((event) => JSON.stringify(event)).join("\n"),
        }),
        env,
      );
      expect(await response.json()).toEqual({ accepted: 5, received: 5 });
      expect(
        db.database
          .prepare(`
        SELECT platform, error_context AS context, reason, COUNT(*) AS n
        FROM events WHERE flavor = 'remote' AND event = 'update.error'
        GROUP BY platform, error_context, reason ORDER BY platform, reason
      `)
          .all(),
      ).toEqual([
        { platform: "darwin", context: "check", reason: "network", n: 1 },
        { platform: "darwin", context: "check", reason: "timeout", n: 2 },
        { platform: "win32", context: "check", reason: "manifest", n: 1 },
        { platform: "win32", context: "check", reason: "unknown", n: 1 },
      ]);
      expect(
        db.database
          .prepare(`
        SELECT COUNT(*) AS n FROM events
        WHERE message IS NOT NULL OR stack IS NOT NULL OR log_tail IS NOT NULL
      `)
          .get(),
      ).toEqual({ n: 0 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects invented command tokens and accepts only the built-in custom bucket", async () => {
    const commands = await postEvents([
      envelope({ event: "command.used", command: "slash:privateCustomer", feature: undefined }),
      envelope({ event: "command.used", command: "shortcut:privateCustomer", feature: undefined }),
      envelope({ event: "command.used", command: "slash:custom", feature: undefined }),
    ]);
    expect(await commands.json()).toEqual({ accepted: 1, received: 3 });
    expect(db.database.prepare("SELECT command FROM product_events").all()).toEqual([
      { command: "slash:custom" },
    ]);
  });

  it("counts terminal desktop observations by provider without treating requests or missing usage as completed turns", async () => {
    const turn = (patch) =>
      envelope({ event: "turn.completed", feature: undefined, durationMs: undefined, ...patch });
    const first = turn({ provider: "codex", inputTokens: 0, outputTokens: 3 });
    await postEvents([
      first,
      first,
      turn({ provider: "codex", outcome: "failed", inputTokens: 10 }),
      turn({ provider: "claude", outcome: "cancelled", cachedInputTokens: 4 }),
      turn({ provider: undefined }),
      turn({ provider: "codex", outcome: "started", inputTokens: 999 }),
      turn({ provider: "codex", event: "chat.request", inputTokens: 999 }),
      turn({ provider: "codex", surface: "ios", platform: "ios", inputTokens: 999 }),
      turn({ provider: "codex", channel: "beta", inputTokens: 999 }),
    ]);
    const token = await signSession("test-session-key", Math.floor(Date.now() / 1000) + 3600);
    const read = async (surface) =>
      (
        await worker.fetch(
          new Request(
            `https://worker.invalid/api/product?from=${day}&to=${day}&channel=stable&surface=${surface}`,
            { headers: { cookie: `synara_beta_dash=${token}` } },
          ),
          env,
        )
      ).json();
    const data = await read("desktop");
    expect(data.daily).toEqual([{ day, events: 6, installations: 1, turns: 4 }]);
    expect(data.observedDesktopTurns).toMatchObject({
      total: 4,
      succeeded: 2,
      failed: 1,
      cancelled: 1,
      providers: [
        {
          provider: "codex",
          turns: 2,
          succeeded: 1,
          failed: 1,
          cancelled: 0,
          inputTokens: 10,
          inputSamples: 2,
          outputTokens: 3,
          outputSamples: 1,
          cachedInputTokens: null,
          cachedInputSamples: 0,
        },
        {
          provider: "claude",
          turns: 1,
          succeeded: 0,
          failed: 0,
          cancelled: 1,
          inputTokens: null,
          inputSamples: 0,
          outputTokens: null,
          outputSamples: 0,
          cachedInputTokens: 4,
          cachedInputSamples: 1,
        },
        {
          provider: "unknown",
          turns: 1,
          succeeded: 1,
          failed: 0,
          cancelled: 0,
          inputTokens: null,
          inputSamples: 0,
          outputTokens: null,
          outputSamples: 0,
          cachedInputTokens: null,
          cachedInputSamples: 0,
        },
      ],
    });
    expect(data.observedDesktopCompletions.inputTokens).toEqual({ total: 10, samples: 2 });
    const mobile = await read("ios");
    expect(mobile.observedDesktopTurns).toMatchObject({
      total: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
      providers: [],
    });
    expect(mobile.observedDesktopCompletions.inputTokens).toEqual({ total: null, samples: 0 });
  });

  it("compares provider observations over equal complete UTC periods with the same filters", async () => {
    const date = (days) => new Date(now - days * 86_400_000).toISOString().slice(0, 10);
    const turn = (days, provider, patch = {}) =>
      envelope({
        ts: `${date(days)}T12:00:00.000Z`,
        event: "turn.completed",
        feature: undefined,
        provider,
        ...patch,
      });
    await postEvents([
      turn(1, "claude"),
      turn(1, "claude"),
      turn(2, "codex"),
      turn(3, "claude"),
      turn(4, "codex"),
      turn(3, "codex", { channel: "beta" }),
      turn(1, "codex", { surface: "ios", platform: "ios" }),
    ]);
    const token = await signSession("test-session-key", Math.floor(Date.now() / 1000) + 3600);
    const read = async (from, to) =>
      (
        await worker.fetch(
          new Request(
            `https://worker.invalid/api/product?from=${from}&to=${to}&channel=stable&surface=desktop`,
            { headers: { cookie: `synara_beta_dash=${token}` } },
          ),
          env,
        )
      ).json();
    const data = await read(date(2), date(1));
    expect(data.observedDesktopTurns.daily).toEqual([
      { day: date(2), provider: "codex", turns: 1 },
      { day: date(1), provider: "claude", turns: 2 },
    ]);
    expect(data.observedDesktopTurns.previous).toEqual({
      from: date(4),
      to: date(3),
      providers: [
        { provider: "claude", turns: 1 },
        { provider: "codex", turns: 1 },
      ],
    });
    expect((await read(date(1), date(0))).observedDesktopTurns.previous).toBeNull();
    expect((await read(date(29), date(1))).observedDesktopTurns.previous).toBeNull();
  });

  it("rejects malformed requests and bounds request size and dashboard date filters", async () => {
    expect((await postEvents([envelope()], { "content-type": "text/plain" })).status).toBe(415);
    const tooMany = await postEvents(Array.from({ length: 51 }, () => envelope()));
    expect(tooMany.status).toBe(413);
    const badBody = await worker.fetch(
      new Request("https://worker.invalid/v1/product-events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      }),
      env,
    );
    expect(badBody.status).toBe(400);
    const token = await signSession("test-session-key", Math.floor(Date.now() / 1000) + 3600);
    const badRange = await worker.fetch(
      new Request("https://worker.invalid/api/product?from=2026-09-01&to=2026-10-05", {
        headers: { cookie: `synara_beta_dash=${token}` },
      }),
      env,
    );
    expect(badRange.status).toBe(400);
  });

  describe("public installer download observations", () => {
    const DAY = 86_400_000;
    const snapshot = async (at, releases) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(at);
      fetch.mockResolvedValueOnce(Response.json(releases));
      await captureInstallerDownloads(db);
    };
    const readDownloads = async (query = "") => {
      const token = await signSession("test-session-key", Math.floor(Date.now() / 1000) + 3600);
      const response = await worker.fetch(
        new Request(
          `https://worker.invalid/api/product?from=${isoDate(now - 7 * DAY).slice(0, 10)}&to=${day}${query}`,
          { headers: { cookie: `synara_beta_dash=${token}` } },
        ),
        env,
      );
      expect(response.status).toBe(200);
      return (await response.json()).installerDownloads;
    };

    it("keeps public counters separate from installations and excludes App Store surfaces", async () => {
      expect(await readDownloads()).toEqual({
        status: "awaiting_snapshot",
        observedAt: null,
        total: null,
        history: [],
      });
      const at = now - 3 * DAY;
      await snapshot(at, [
        releaseFixture("v1.2.3", [
          sourceAssetFixture(1, 100),
          sourceAssetFixture(2, 50, "Synara.exe"),
          sourceAssetFixture(3, 999, "latest.yml"),
        ]),
        releaseFixture("v1.2.4-beta.1", [sourceAssetFixture(4, 20, "Synara.AppImage")]),
        releaseFixture("v1.2.4-remote.1", [sourceAssetFixture(5, 5)]),
        releaseFixture("historic-custom-tag", [sourceAssetFixture(6, 2)]),
      ]);
      expect(await readDownloads()).toEqual({
        status: "available",
        observedAt: isoDate(at),
        total: 177,
        history: [{ from: null, to: isoDate(at), total: 177, downloads: null }],
      });
      expect((await readDownloads("&channel=stable&surface=desktop")).total).toBe(150);
      expect((await readDownloads("&channel=beta")).total).toBe(20);
      expect((await readDownloads("&channel=remote")).total).toBe(5);
      for (const surface of ["ios", "ipados"]) {
        expect(await readDownloads(`&surface=${surface}`)).toEqual({
          status: "unsupported_store",
          observedAt: null,
          total: null,
          history: [],
        });
      }
      expect(
        db.database.prepare("SELECT * FROM installer_download_assets ORDER BY asset_id").all(),
      ).toEqual([
        { asset_id: 1, channel: "stable", platform: "darwin", downloads: 100 },
        { asset_id: 2, channel: "stable", platform: "win32", downloads: 50 },
        { asset_id: 4, channel: "beta", platform: "linux", downloads: 20 },
        { asset_id: 5, channel: "remote", platform: "darwin", downloads: 5 },
        { asset_id: 6, channel: "other", platform: "darwin", downloads: 2 },
      ]);
      expect(
        fetch.mock.calls.every(
          ([url, init]) =>
            url.startsWith("https://api.github.com/repos/Emanuele-web04/synara/releases?") &&
            !new Headers(init.headers).has("Authorization") &&
            init.redirect === "error",
        ),
      ).toBe(true);
    });

    it("records changes between successful observations, including newly created assets, without daily interpolation", async () => {
      const first = now - 6 * DAY;
      const second = now - 3 * DAY;
      await snapshot(first, [releaseFixture("v1.2.3", [sourceAssetFixture(1, 100)])]);
      await snapshot(second, [
        releaseFixture("v1.2.3", [
          sourceAssetFixture(1, 107),
          sourceAssetFixture(2, 3, "Synara.exe", isoDate(first + DAY).slice(0, 19) + "Z"),
        ]),
      ]);
      expect((await readDownloads()).history).toEqual([
        { from: isoDate(first), to: isoDate(second), total: 110, downloads: 10 },
        { from: null, to: isoDate(first), total: 100, downloads: null },
      ]);
      const token = await signSession("test-session-key", Math.floor(Date.now() / 1000) + 3600);
      const response = await worker.fetch(
        new Request(
          `https://worker.invalid/api/product?from=${isoDate(first + DAY).slice(0, 10)}&to=${isoDate(first + DAY).slice(0, 10)}`,
          { headers: { cookie: `synara_beta_dash=${token}` } },
        ),
        env,
      );
      expect((await response.json()).installerDownloads).toMatchObject({ total: 110, history: [] });
    });

    it.each(["reset", "missing", "older-discovery", "reclassified"])(
      "keeps %s coverage unknown for the affected scope and recovers on a comparable interval",
      async (kind) => {
        const first = now - 5 * DAY;
        const second = now - 4 * DAY;
        const third = now - 3 * DAY;
        await snapshot(first, [
          releaseFixture("v1.2.3", [sourceAssetFixture(1, 100)]),
          releaseFixture("v1.2.4-beta.1", [sourceAssetFixture(2, 10)]),
        ]);
        const current =
          kind === "missing" ? [] : [sourceAssetFixture(1, kind === "reset" ? 5 : 105)];
        if (kind === "older-discovery") current.push(sourceAssetFixture(3, 50));
        await snapshot(second, [
          releaseFixture(kind === "reclassified" ? "historic-tag" : "v1.2.3", current),
          releaseFixture("v1.2.4-beta.1", [sourceAssetFixture(2, 12)]),
        ]);
        expect((await readDownloads()).history[0].downloads).toBeNull();
        expect((await readDownloads("&channel=stable")).history[0].downloads).toBeNull();
        expect((await readDownloads("&channel=beta")).history[0].downloads).toBe(2);
        await snapshot(third, [
          releaseFixture(
            kind === "reclassified" ? "historic-tag" : "v1.2.3",
            current.map((asset) => ({ ...asset, download_count: asset.download_count + 1 })),
          ),
          releaseFixture("v1.2.4-beta.1", [sourceAssetFixture(2, 13)]),
        ]);
        expect((await readDownloads()).history[0].downloads).toBe(current.length + 1);
      },
    );

    it("paginates fully and leaves the last good snapshot/head untouched after partial or malformed source failures", async () => {
      const first = now - 3 * DAY;
      await snapshot(first, [releaseFixture("v1.2.3", [sourceAssetFixture(1, 100)])]);
      const fullPage = [
        releaseFixture("v1.2.3", [sourceAssetFixture(1, 105)]),
        ...Array.from({ length: 99 }, () => releaseFixture("v1.0.0")),
      ];
      vi.setSystemTime(now - 2 * DAY);
      fetch
        .mockResolvedValueOnce(Response.json(fullPage))
        .mockResolvedValueOnce(
          Response.json([releaseFixture("v1.2.3", [sourceAssetFixture(2, 50, "Synara.exe")])]),
        );
      await captureInstallerDownloads(db);
      expect(
        fetch.mock.calls.slice(-2).map(([url]) => new URL(url).searchParams.get("page")),
      ).toEqual(["1", "2"]);
      const good = await readDownloads();
      expect(good.total).toBe(155);
      const head = db.database
        .prepare("SELECT * FROM installer_download_assets ORDER BY asset_id")
        .all();
      const badResponses = [
        [Response.json(fullPage), new Response(null, { status: 429 })],
        [Response.json([releaseFixture("v1.2.3", [sourceAssetFixture(1, -1)])])],
        [
          Response.json([
            releaseFixture("v1.2.3", [sourceAssetFixture(1, 3), sourceAssetFixture(1, 4)]),
          ]),
        ],
        [
          Response.json([
            releaseFixture("v1.2.3", [
              { ...sourceAssetFixture(1, 4), created_at: "2026-02-30T00:00:00Z" },
            ]),
          ]),
        ],
        [new Response("[]", { headers: { "content-length": String(8 * 1024 * 1024 + 1) } })],
        [
          new Response("[]", {
            headers: { link: '<https://api.github.com/untrusted>; rel="next"' },
          }),
        ],
        [new Response(new Uint8Array(8 * 1024 * 1024 + 1))],
        [Response.json({ malformed: true })],
      ];
      vi.setSystemTime(now - DAY);
      for (const responses of badResponses) {
        for (const response of responses) fetch.mockResolvedValueOnce(response);
        await expect(captureInstallerDownloads(db)).rejects.toThrow();
        expect(await readDownloads()).toEqual(good);
        expect(
          db.database.prepare("SELECT * FROM installer_download_assets ORDER BY asset_id").all(),
        ).toEqual(head);
      }
      for (let page = 0; page < 10; page += 1)
        fetch.mockResolvedValueOnce(
          Response.json(fullPage.map((item) => ({ ...item, assets: [] }))),
        );
      await expect(captureInstallerDownloads(db)).rejects.toThrow("pagination bounds");
      expect(await readDownloads()).toEqual(good);
    });

    it("preserves a newer completed writer when an older source traversal finishes later", async () => {
      await snapshot(now - 5 * DAY, [releaseFixture("v1.2.3", [sourceAssetFixture(1, 100)])]);
      vi.setSystemTime(now - 4 * DAY);
      fetch.mockImplementationOnce(async () => {
        await snapshot(now - 3 * DAY, [releaseFixture("v1.2.3", [sourceAssetFixture(1, 110)])]);
        vi.setSystemTime(now - 2 * DAY);
        return Response.json([releaseFixture("v1.2.3", [sourceAssetFixture(1, 105)])]);
      });
      await expect(captureInstallerDownloads(db)).rejects.toThrow("Overlapping GitHub snapshot");
      expect(await readDownloads()).toMatchObject({
        observedAt: isoDate(now - 3 * DAY),
        total: 110,
        history: [
          { from: isoDate(now - 5 * DAY), to: isoDate(now - 3 * DAY), total: 110, downloads: 10 },
          { from: null, to: isoDate(now - 5 * DAY), total: 100, downloads: null },
        ],
      });
    });

    it("rejects duplicate/older observations atomically and prunes history after 90 days", async () => {
      const first = now - 95 * DAY;
      await snapshot(first, [releaseFixture("v1.2.3", [sourceAssetFixture(1, 100)])]);
      for (const at of [first, first - DAY]) {
        await expect(
          snapshot(at, [releaseFixture("v1.2.3", [sourceAssetFixture(1, 999)])]),
        ).rejects.toThrow();
        expect(
          db.database.prepare("SELECT downloads FROM installer_download_assets").get().downloads,
        ).toBe(100);
      }
      await snapshot(now - DAY, [releaseFixture("v1.2.3", [sourceAssetFixture(1, 120)])]);
      expect(db.database.prepare("SELECT * FROM installer_download_snapshots").all()).toEqual([
        { observed_at: isoDate(now - DAY), previous_observed_at: isoDate(first) },
      ]);
      expect((await readDownloads()).history).toEqual([
        { from: isoDate(first), to: isoDate(now - DAY), total: 120, downloads: 20 },
      ]);
      await expect(
        db.batch([
          db
            .prepare(
              "INSERT INTO installer_download_snapshots (observed_at, previous_observed_at) VALUES (?, ?)",
            )
            .bind(isoDate(now), isoDate(first)),
          db.prepare("DELETE FROM installer_download_assets"),
        ]),
      ).rejects.toThrow("stale installer download snapshot");
      expect(
        db.database.prepare("SELECT downloads FROM installer_download_assets").get().downloads,
      ).toBe(120);
    });
  });

  it("sweeps raw usage after 90 days and product after 30 without deleting general diagnostics", async () => {
    const oldReceived = new Date(now - 31 * 86_400_000).toISOString();
    const insertOldProduct = db.database.prepare(
      `INSERT INTO product_events (
        event_id, ts, received_at, install_id, channel, surface, platform, app_version,
        event, outcome
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    db.database.exec("BEGIN");
    for (let index = 0; index < 10_001; index += 1) {
      insertOldProduct.run(
        `old-${index}`,
        oldReceived,
        oldReceived,
        "00000000-0000-4000-8000-000000000003",
        "stable",
        "desktop",
        "darwin",
        "1.2.3",
        "app.open",
        "started",
      );
    }
    db.database.exec("COMMIT");
    await worker.fetch(
      new Request("https://worker.invalid/v1/product-events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ events: [envelope()] }),
      }),
      env,
    );
    db.database
      .prepare(
        `INSERT INTO events (ts, received_at, install_id, app_version, event)
       VALUES (?, ?, ?, ?, ?)`,
      )
      .run(oldReceived, oldReceived, "00000000-0000-4000-8000-000000000004", "1.2.3", "app.error");

    const usageCutoff = new Date(now - 90 * 86_400_000).toISOString();
    const expiredUsage = new Date(now - 91 * 86_400_000).toISOString();
    for (const [eventId, receivedAt] of [
      [1, expiredUsage],
      [2, usageCutoff],
      [3, oldReceived],
    ]) {
      db.database
        .prepare(`INSERT INTO usage_providers
        (event_id, install_id, day, app_version, provider, received_at)
        VALUES (?, 'synthetic-install', ?, '1.2.3', 'codex', ?)`)
        .run(eventId, receivedAt.slice(0, 10), receivedAt);
      db.database
        .prepare(`INSERT INTO usage_turns
        (event_id, install_id, day, app_version, provider, model, effort, interaction_mode, runtime_mode, origin, outcome, received_at)
        VALUES (?, 'synthetic-install', ?, '1.2.3', 'codex', 'other', 'default', 'default', 'full-access', 'user', 'succeeded', ?)`)
        .run(eventId, receivedAt.slice(0, 10), receivedAt);
    }
    await worker.scheduled({ scheduledTime: now }, env, {});

    expect(
      db.database.prepare("SELECT event_id FROM usage_providers ORDER BY event_id").all(),
    ).toEqual([{ event_id: 2 }, { event_id: 3 }]);
    expect(db.database.prepare("SELECT event_id FROM usage_turns ORDER BY event_id").all()).toEqual(
      [{ event_id: 2 }, { event_id: 3 }],
    );
    expect(db.database.prepare("SELECT COUNT(*) AS n FROM product_events").get().n).toBe(1);
    expect(db.database.prepare("SELECT COUNT(*) AS n FROM events").get().n).toBe(1);
  });
  it("validates stage windows, atomically deduplicates cohorts and repairs an older receiver's plain row", async () => {
    const entry = envelope({
      event: "app.active",
      feature: undefined,
      durationMs: undefined,
      ts: new Date(Math.floor(now / 1000) * 1000).toISOString().replace(".000Z", "Z"),
      cohortDay: day,
      cohortStage: "new",
    });
    const bad = [
      { ...entry, id: crypto.randomUUID(), cohortStage: "private-team" },
      { ...entry, id: crypto.randomUUID(), cohortDay: "2026-02-30" },
      { ...entry, id: crypto.randomUUID(), cohortStage: "week1" },
      { ...entry, id: crypto.randomUUID(), cohortDay: undefined },
      { ...entry, id: crypto.randomUUID(), event: "feature.used", feature: "settings" },
    ];
    expect(await (await postEvents(bad)).json()).toMatchObject({ accepted: 0 });
    const { cohortDay: _cohortDay, cohortStage: _cohortStage, ...plain } = entry;
    await postEvents([plain]);
    // An older native receiver persisted the equivalent UTC instant without milliseconds.
    db.database
      .prepare("UPDATE product_events SET ts = ? WHERE event_id = ?")
      .run(entry.ts, entry.id);
    const upgraded = await postEvents([entry]);
    expect(upgraded.headers.get("x-synara-product-cohorts")).toBe("1");
    expect(await upgraded.json()).toMatchObject({ accepted: 1, cohortAcknowledged: [entry.id] });
    expect(
      await (await postEvents([entry, entry, { ...entry, id: crypto.randomUUID() }])).json(),
    ).toMatchObject({ accepted: 0 });
    expect(
      db.database
        .prepare("SELECT entries, week1_returns, month1_returns FROM product_cohorts")
        .get(),
    ).toEqual({ entries: 1, week1_returns: 0, month1_returns: 0 });
    expect(
      db.database
        .prepare("PRAGMA table_info(product_cohorts)")
        .all()
        .map((row) => row.name),
    ).not.toEqual(expect.arrayContaining(["install_id", "event_id"]));

    db.database.exec(
      "CREATE TRIGGER synthetic_cohort_failure BEFORE INSERT ON product_cohorts WHEN NEW.channel = 'beta' BEGIN SELECT RAISE(ABORT, 'synthetic storage failure'); END;",
    );
    await expect(
      postEvents([
        { ...entry, id: crypto.randomUUID(), installId: crypto.randomUUID() },
        { ...entry, id: crypto.randomUUID(), channel: "beta" },
      ]),
    ).rejects.toThrow("synthetic storage failure");
    expect(db.database.prepare("SELECT entries FROM product_cohorts").get().entries).toBe(1);
    expect(db.database.prepare("SELECT COUNT(*) AS n FROM product_events").get().n).toBe(1);
  });

  it("keeps only aggregate 90-day history and excludes immature cohorts until upload grace ends", async () => {
    vi.useFakeTimers();
    const origin = Date.parse("2026-07-01T12:00:00.000Z");
    const setDay = (offset) => {
      now = origin + offset * 86400000;
      vi.setSystemTime(now);
    };
    setDay(0);
    const specs = [
      { installId: crypto.randomUUID(), channel: "remote", surface: "desktop" },
      { installId: crypto.randomUUID(), channel: "stable", surface: "desktop" },
      { installId: crypto.randomUUID(), channel: "remote", surface: "ios", platform: "ios" },
    ];
    const stage = (spec, cohortStage) =>
      envelope({
        ...spec,
        event: "app.active",
        feature: undefined,
        durationMs: undefined,
        cohortDay: "2026-07-01",
        cohortStage,
      });
    await postEvents(specs.map((spec) => stage(spec, "new")));
    setDay(7);
    const returns = [stage(specs[0], "week1")];
    await postEvents(returns);
    await postEvents(returns);
    setDay(13);
    const lateReturn = stage(specs[2], "week1");
    setDay(20);
    await postEvents([lateReturn]);
    const outsideWindow = {
      ...lateReturn,
      id: crypto.randomUUID(),
      ts: new Date(origin + 14 * 86400000).toISOString(),
    };
    expect(await (await postEvents([outsideWindow])).json()).toMatchObject({ accepted: 0 });
    setDay(30);
    await postEvents([stage(specs[0], "month1")]);
    setDay(31);
    await worker.scheduled({ scheduledTime: now }, env);
    expect(
      db.database
        .prepare("SELECT COUNT(*) AS n FROM product_events WHERE cohort_stage = 'new'")
        .get().n,
    ).toBe(0);
    const query = async (scope = "") => {
      const token = await signSession("test-session-key", Math.floor(Date.now() / 1000) + 3600);
      return (
        await worker.fetch(
          new Request(`https://worker.invalid/api/product?${scope}`, {
            headers: { cookie: `synara_beta_dash=${token}` },
          }),
          env,
        )
      ).json();
    };
    setDay(43);
    const pending = (await query()).cohorts;
    expect(pending.week1).toEqual({ entries: 3, returned: 2, ratePct: 66.7 });
    expect(pending.month1).toEqual({ entries: 0, returned: 0, ratePct: null });
    setDay(44);
    const mature = (await query()).cohorts;
    expect(mature.newReportingInstallations).toBe(3);
    expect(mature.month1).toEqual({ entries: 3, returned: 1, ratePct: 33.3 });
    expect((await query("channel=remote&surface=desktop")).cohorts.month1).toEqual({
      entries: 1,
      returned: 1,
      ratePct: 100,
    });
    expect((await query("surface=ios")).cohorts.month1).toEqual({
      entries: 1,
      returned: 0,
      ratePct: 0,
    });
    setDay(91);
    await worker.scheduled({ scheduledTime: now }, env);
    expect(db.database.prepare("SELECT COUNT(*) AS n FROM product_cohorts").get().n).toBe(0);
    expect(db.database.prepare("SELECT COUNT(*) AS n FROM product_events").get().n).toBe(0);
  });
  it("acknowledges only persisted matching cohort tuples and valid retries", async () => {
    const entry = () =>
      envelope({
        event: "app.active",
        feature: undefined,
        durationMs: undefined,
        cohortDay: day,
        cohortStage: "new",
      });
    for (const mismatch of [
      { installId: crypto.randomUUID() },
      { ts: new Date(now - 60_000).toISOString() },
      { channel: "beta" },
      { surface: "ios", platform: "ios" },
      { event: "app.open" },
      { outcome: "failed" },
    ]) {
      const candidate = entry();
      const { cohortDay: _cohortDay, cohortStage: _cohortStage, ...plain } = candidate;
      expect(await (await postEvents([{ ...plain, ...mismatch }])).json()).toMatchObject({
        accepted: 1,
      });
      expect(await (await postEvents([candidate])).json()).toMatchObject({
        accepted: 0,
        cohortAcknowledged: [],
      });
    }
    // Losing only cohort state can reconstruct the same stage UUID later that day.
    const counted = entry();
    expect(await (await postEvents([counted])).json()).toMatchObject({
      accepted: 1,
      cohortAcknowledged: [counted.id],
    });
    expect(
      await (await postEvents([{ ...counted, ts: new Date(now + 60_000).toISOString() }])).json(),
    ).toMatchObject({ accepted: 0, cohortAcknowledged: [counted.id] });
    expect(
      db.database.prepare("SELECT SUM(entries) AS entries FROM product_cohorts").get(),
    ).toEqual({
      entries: 1,
    });
    vi.useFakeTimers();
    now = Date.parse("2026-07-08T12:00:00.000Z");
    vi.setSystemTime(now);
    for (const existingDay of ["2026-06-30", "2026-07-01"]) {
      const stored = envelope({
        event: "app.active",
        feature: undefined,
        durationMs: undefined,
        cohortDay: existingDay,
        cohortStage: "week1",
      });
      expect(await (await postEvents([stored])).json()).toMatchObject({
        accepted: 1,
        cohortAcknowledged: [stored.id],
      });
      const changedDay = {
        ...stored,
        cohortDay: existingDay === "2026-06-30" ? "2026-07-01" : "2026-06-30",
      };
      expect(await (await postEvents([changedDay])).json()).toMatchObject({
        accepted: 0,
        cohortAcknowledged: [],
      });
      const candidate = { ...stored, cohortDay: "2026-07-08", cohortStage: "new" };
      expect(await (await postEvents([candidate])).json()).toMatchObject({
        accepted: 0,
        cohortAcknowledged: [],
      });
      expect(await (await postEvents([stored])).json()).toMatchObject({
        accepted: 0,
        cohortAcknowledged: [stored.id],
      });
    }
  });

  it("accepts the exact shared native cohort wire fixture at each event's clock", async () => {
    const fixture = JSON.parse(
      readFileSync(
        new URL(
          "../../packages/contracts/fixtures/product-analytics/cohort-v1.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    vi.useFakeTimers();
    for (const event of fixture.events) {
      vi.setSystemTime(new Date(event.ts));
      expect(await (await postEvents([event])).json()).toMatchObject({
        accepted: 1,
        cohortAcknowledged: [event.id],
      });
      expect(await (await postEvents([event])).json()).toMatchObject({
        accepted: 0,
        cohortAcknowledged: [event.id],
      });
      expect(
        db.database
          .prepare(`SELECT event_id AS id, ts, install_id AS installId, channel, surface, platform,
        app_version AS appVersion, event, outcome, cohort_day AS cohortDay, cohort_stage AS cohortStage
        FROM product_events WHERE event_id = ?`)
          .get(event.id),
      ).toEqual(
        (({ v: _v, ...stored }) => ({ ...stored, ts: new Date(event.ts).toISOString() }))(event),
      );
    }
  });
});
