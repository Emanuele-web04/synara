// FILE: apps/analytics/worker.ts
// Purpose: Cloudflare Worker ingest + dashboard API for Synara desktop diagnostics
// (Synara Remote today; retired Synara Beta history stays readable).
//
// Endpoints:
//   POST /v1/events   — NDJSON Remote diagnostics events -> D1 `events` table
//                       (retired Beta-flavor events are acknowledged and dropped)
//   POST /v1/reliability-events — anonymous reliability receipts -> D1 daily totals
//   POST /v1/crash    — permanently retired; body is never consumed
//   POST /api/login   — password login -> signed session cookie
//   GET  /api/*       — dashboard reads (session cookie required)
//   GET  /healthz     — liveness
//   GET  /*           — dashboard SPA (session required; /login is public)
//
// The worker is deliberately allowlist-shaped: unknown event names, unexpected
// field types, and oversized payloads are dropped rather than stored. Every flavor
// keeps fixed technical metadata only, including old clients and historical reads.
// Deploy: `cd apps/analytics && wrangler deploy`

import {
  decodeAnonymousProductRecord,
  isProductAnalyticsCommand,
  PRODUCT_COHORT_WINDOWS,
  PRODUCT_CONNECTION_EVENTS,
  PRODUCT_CONNECTION_FAILURES,
  PRODUCT_CONNECTION_NETWORKS,
  PRODUCT_CONNECTION_ROUTES,
  PRODUCT_TURN_FAILURES,
  ANONYMOUS_PRODUCT_RETRY_DAYS,
  type ProductAnalyticsCohortStage,
  type AnonymousProductRecord,
} from "@synara/contracts/productAnalytics";

import {
  decodeReliabilityRecord,
  RELIABILITY_MAX_BODY_BYTES,
  RELIABILITY_MAX_EVENTS_PER_POST,
  RELIABILITY_MAX_RECORD_AGE_DAYS,
  type ReliabilityRecord,
} from "@synara/contracts/reliability";

import {
  diagnosticErrorFingerprint,
  diagnosticPayloadKind,
  sanitizeDiagnosticCrash,
  sanitizeDesktopUpdateFailureReason,
  sanitizeDiagnosticError,
} from "@synara/shared/diagnosticsRedaction";

import {
  PRODUCT_COMMAND_CATEGORY_SQL,
  USAGE_PROVIDER_CATEGORY_SQL,
  USAGE_TURN_CATEGORIES_SQL,
} from "./usagePrivacySql";

import { diagnosticMetadataSql, diagnosticReadCteSql } from "./diagnosticsPrivacySql";
import { HOST_USAGE_RECEIPT_DAYS, HOST_USAGE_RETENTION_DAYS } from "@synara/contracts/hostUsage";
import { normalizeHostUsageWindow } from "@synara/shared/hostUsage";
import { readHostUsage, storeHostUsage } from "./hostUsage";
import {
  readReliabilityTotals,
  RELIABILITY_RECEIPT_RETENTION_DAYS,
  RELIABILITY_TOTAL_RETENTION_DAYS,
  storeReliabilityRecords,
} from "./reliability";
import { captureInstallerDownloads, loadInstallerDownloads } from "./installerDownloads";

export interface Env {
  DB: D1Database;
  /** Existing objects are used only by the explicit bounded cleanup job. */
  CRASH_DUMPS?: R2Bucket;
  /** Operator opt-in after receiver retirement; never enabled by deploying this source alone. */
  PURGE_LEGACY_DIAGNOSTICS?: string;
  ASSETS: Fetcher;
  /** Per-IP rate limit for ingest endpoints (120 req / 60 s). */
  INGEST_RATE_LIMITER?: RateLimit;
  /** Per-IP rate limit for the dashboard login (10 req / 60 s). */
  LOGIN_RATE_LIMITER?: RateLimit;
  /** Shared proof used only to trust the host-forwarded client IP on the
   *  diagnostics ingest routes. Product events remain directly rate-limited. */
  FORWARDER_SECRET?: string;
  DASHBOARD_PASSWORD?: string;
  /** Optional second dashboard password, e.g. for a teammate. */
  DASHBOARD_PASSWORD_2?: string;
  DASHBOARD_SESSION_KEY?: string;
  /** Cloudflare Access app AUD tag. When set, dashboard auth comes from the
   *  Cf-Access-Jwt-Assertion header instead of the password session. */
  POLICY_AUD?: string;
  /** Access team domain, e.g. "https://synara.cloudflareaccess.com". */
  TEAM_DOMAIN?: string;
  /** Comma-separated email allowlist checked against the Access JWT's email
   *  claim. Defense in depth on top of the Access app policy. */
  ALLOWED_EMAILS?: string;
  /** Optional shared ingest secret; required when set (Authorization: Bearer). */
  INGEST_TOKEN?: string;
}

const PRODUCT_EVENTS = new Set([
  "app.open",
  "app.active",
  "feature.used",
  "command.used",
  "connection.pair",
  "connection.connect",
  "connection.reconnect",
  "chat.request",
  "turn.completed",
  "performance.startup",
]);
const PRODUCT_OUTCOMES = new Set(["started", "succeeded", "failed", "cancelled"]);
const PRODUCT_FEATURES = new Set([
  "chat",
  "connections",
  "inbox",
  "tasks",
  "hubs",
  "browser",
  "settings",
  "search",
  "project",
]);
const PRODUCT_MODES = new Set(["local", "remote"]);
const PRODUCT_PROVIDERS = new Set(["codex", "claude", "other"]);
const PRODUCT_CHANNELS = new Set(["stable", "beta", "remote"]);
const PRODUCT_REASONS = new Set([
  "unreachable",
  "not_accepting",
  "account_unavailable",
  "host_unlinked",
  "pairing_required",
  "incompatible",
  "timeout",
  "invalid_code",
  "rejected",
  "other",
]);
const PRODUCT_TURN_FAILURE_SET = new Set<string>(PRODUCT_TURN_FAILURES);
const PRODUCT_CONNECTION_EVENT_SET = new Set<string>(PRODUCT_CONNECTION_EVENTS);
const PRODUCT_CONNECTION_FAILURE_SET = new Set<string>(PRODUCT_CONNECTION_FAILURES);
const PRODUCT_CONNECTION_NETWORK_SET = new Set<string>(PRODUCT_CONNECTION_NETWORKS);
const PRODUCT_CONNECTION_ROUTE_SET = new Set<string>(PRODUCT_CONNECTION_ROUTES);
const PRODUCT_SURFACES = new Set(["desktop", "ios", "ipados"]);
const PRODUCT_PLATFORMS = new Set(["darwin", "win32", "linux", "ios", "ipados", "other"]);
const PRODUCT_MAX_EVENTS_PER_POST = 50;
const PRODUCT_MAX_BODY_BYTES = 64 * 1024;
const PRODUCT_MAX_EVENT_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const PRODUCT_MAX_EVENT_FUTURE_MS = 5 * 60 * 1000;
const PRODUCT_RETENTION_DAYS = 30;
const COHORT_RETENTION_DAYS = 90;
const RETENTION_DELETE_BATCH_SIZE = 10_000;
const RETENTION_MAX_BATCHES = 10;
const PRODUCT_MAX_DURATION_MS = 86_400_000;
const PRODUCT_MAX_TOKEN_COUNT = 1_000_000_000_000;
const PRODUCT_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRODUCT_VERSION_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PRODUCT_ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

interface NormalizedProductEvent {
  id: string;
  ts: string;
  installId: string;
  cohortDay: string | null;
  cohortStage: ProductAnalyticsCohortStage | null;
  channel: string;
  surface: string;
  platform: string;
  appVersion: string;
  event: string;
  outcome: string;
  feature: string | null;
  mode: string | null;
  provider: string | null;
  reason: string | null;
  failure: string | null;
  httpStatus: number | null;
  network: string | null;
  route: string | null;
  command: string | null;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
}

const INSERT_PRODUCT_EVENT_SQL = `INSERT OR IGNORE INTO product_events (
  event_id, ts, received_at, install_id, channel, surface, platform, app_version,
  event, outcome, feature, mode, provider, reason, command, duration_ms,
  input_tokens, output_tokens, cached_input_tokens, cohort_day, cohort_stage, failure, http_status,
  network, route
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(event_id) DO UPDATE SET cohort_day = excluded.cohort_day, cohort_stage = excluded.cohort_stage
WHERE product_events.cohort_stage IS NULL AND excluded.cohort_stage IS NOT NULL
  AND product_events.install_id = excluded.install_id AND julianday(product_events.ts) = julianday(excluded.ts)
  AND product_events.channel = excluded.channel AND product_events.surface = excluded.surface
  AND product_events.event = 'app.active' AND product_events.outcome = 'succeeded'`;

function productEventStatement(
  env: Env,
  event: NormalizedProductEvent,
  receivedAt: string,
): D1PreparedStatement {
  return env.DB.prepare(INSERT_PRODUCT_EVENT_SQL).bind(
    event.id,
    event.ts,
    receivedAt,
    event.installId,
    event.channel,
    event.surface,
    event.platform,
    event.appVersion,
    event.event,
    event.outcome,
    event.feature,
    event.mode,
    event.provider,
    event.reason,
    event.command,
    event.durationMs,
    event.inputTokens,
    event.outputTokens,
    event.cachedInputTokens,
    event.cohortDay,
    event.cohortStage,
    event.failure,
    event.httpStatus,
    event.network,
    event.route,
  );
}

interface ProductFilters {
  from: string;
  to: string;
  fromTimestamp: string;
  beforeTimestamp: string;
  channel: string | null;
  surface: string | null;
  clause: string;
  binds: (string | number)[];
  /** Channel + surface only, leading " AND ..."; for windows independent of the range. */
  scopeClause: string;
  scopeBinds: (string | number)[];
}

function validCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function parseProductFilters(url: URL, now = Date.now()): ProductFilters | null {
  const today = new Date(now).toISOString().slice(0, 10);
  const defaultFrom = new Date(now - 6 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const from = url.searchParams.get("from") ?? defaultFrom;
  const to = url.searchParams.get("to") ?? today;
  if (!validCalendarDate(from) || !validCalendarDate(to) || from > to) return null;
  const fromMs = Date.parse(`${from}T00:00:00.000Z`);
  const toExclusiveMs = Date.parse(`${to}T00:00:00.000Z`) + DAY_MS;
  if (toExclusiveMs - fromMs > PRODUCT_RETENTION_DAYS * DAY_MS) return null;

  const rawChannel = url.searchParams.get("channel");
  const rawSurface = url.searchParams.get("surface");
  if (rawChannel && !PRODUCT_CHANNELS.has(rawChannel)) return null;
  if (rawSurface && !PRODUCT_SURFACES.has(rawSurface)) return null;
  const channel = rawChannel || null;
  const surface = rawSurface || null;
  const scopeClauses: string[] = [];
  const scopeBinds: (string | number)[] = [];
  if (channel) {
    scopeClauses.push("channel = ?");
    scopeBinds.push(channel);
  }
  if (surface) {
    scopeClauses.push("surface = ?");
    scopeBinds.push(surface);
  }
  const clauses = ["ts >= ?", "ts < ?", ...scopeClauses];
  const binds: (string | number)[] = [
    new Date(fromMs).toISOString(),
    new Date(toExclusiveMs).toISOString(),
    ...scopeBinds,
  ];
  return {
    from,
    to,
    fromTimestamp: new Date(fromMs).toISOString(),
    beforeTimestamp: new Date(toExclusiveMs).toISOString(),
    channel,
    surface,
    clause: clauses.join(" AND "),
    binds,
    scopeClause: scopeClauses.map((clause) => ` AND ${clause}`).join(""),
    scopeBinds,
  };
}

/** Product events intentionally have a separate, closed schema and table. */
export function normalizeProductEvent(
  raw: unknown,
  now = Date.now(),
): NormalizedProductEvent | null {
  if (!isRecord(raw) || raw.v !== 1) return null;
  if (typeof raw.id !== "string" || !PRODUCT_UUID_PATTERN.test(raw.id)) return null;
  if (typeof raw.installId !== "string" || !PRODUCT_UUID_PATTERN.test(raw.installId)) return null;
  if (typeof raw.channel !== "string" || !PRODUCT_CHANNELS.has(raw.channel)) return null;
  if (!PRODUCT_SURFACES.has(String(raw.surface)) || !PRODUCT_PLATFORMS.has(String(raw.platform))) {
    return null;
  }
  if (
    typeof raw.appVersion !== "string" ||
    raw.appVersion.length > 64 ||
    !PRODUCT_VERSION_PATTERN.test(raw.appVersion)
  ) {
    return null;
  }
  if (typeof raw.event !== "string" || !PRODUCT_EVENTS.has(raw.event)) return null;
  if (typeof raw.outcome !== "string" || !PRODUCT_OUTCOMES.has(raw.outcome)) return null;
  if (typeof raw.ts !== "string" || !PRODUCT_ISO_TIMESTAMP_PATTERN.test(raw.ts)) return null;
  const tsMs = Date.parse(raw.ts);
  if (
    !Number.isFinite(tsMs) ||
    new Date(tsMs).toISOString().slice(0, 10) !== raw.ts.slice(0, 10) ||
    tsMs < now - PRODUCT_MAX_EVENT_AGE_MS ||
    tsMs > now + PRODUCT_MAX_EVENT_FUTURE_MS
  ) {
    return null;
  }

  const optionalEnum = (key: "feature" | "mode" | "provider" | "reason", allowed: Set<string>) => {
    const value = raw[key];
    if (value === undefined) return null;
    return typeof value === "string" && allowed.has(value) ? value : undefined;
  };
  const feature = optionalEnum("feature", PRODUCT_FEATURES);
  const mode = optionalEnum("mode", PRODUCT_MODES);
  const provider = optionalEnum("provider", PRODUCT_PROVIDERS);
  const reason = optionalEnum("reason", PRODUCT_REASONS);
  if (
    feature === undefined ||
    mode === undefined ||
    provider === undefined ||
    reason === undefined ||
    // Only a failure has a cause.
    (reason !== null && raw.outcome !== "failed")
  ) {
    return null;
  }
  // A turn that ended badly, or a failed connection attempt, may name a fixed
  // failure category from its own set; its status needs one.
  const connectionEvent = PRODUCT_CONNECTION_EVENT_SET.has(raw.event);
  const failure =
    raw.failure === undefined
      ? null
      : typeof raw.failure === "string" &&
          ((raw.event === "turn.completed" &&
            PRODUCT_TURN_FAILURE_SET.has(raw.failure) &&
            (raw.outcome === "failed" || raw.outcome === "cancelled")) ||
            (connectionEvent &&
              PRODUCT_CONNECTION_FAILURE_SET.has(raw.failure) &&
              raw.outcome === "failed"))
        ? raw.failure
        : undefined;
  const httpStatus =
    raw.httpStatus === undefined
      ? null
      : typeof raw.httpStatus === "number" &&
          Number.isInteger(raw.httpStatus) &&
          raw.httpStatus >= 100 &&
          raw.httpStatus <= 599 &&
          typeof failure === "string"
        ? raw.httpStatus
        : undefined;
  if (failure === undefined || httpStatus === undefined) return null;
  // Network kind and route describe connection attempts only.
  const connectionDetail = (key: "network" | "route", allowed: Set<string>) => {
    const value = raw[key];
    if (value === undefined) return null;
    return connectionEvent && typeof value === "string" && allowed.has(value) ? value : undefined;
  };
  const network = connectionDetail("network", PRODUCT_CONNECTION_NETWORK_SET);
  const route = connectionDetail("route", PRODUCT_CONNECTION_ROUTE_SET);
  if (network === undefined || route === undefined) return null;
  const command =
    raw.command === undefined
      ? null
      : isProductAnalyticsCommand(raw.command)
        ? raw.command
        : undefined;
  if (command === undefined || (command === null) === (raw.event === "command.used")) return null;

  const optionalCount = (
    key: "durationMs" | "inputTokens" | "outputTokens" | "cachedInputTokens",
    max: number,
  ) => {
    const value = raw[key];
    if (value === undefined) return null;
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max
      ? value
      : undefined;
  };
  const durationMs = optionalCount("durationMs", PRODUCT_MAX_DURATION_MS);
  const inputTokens = optionalCount("inputTokens", PRODUCT_MAX_TOKEN_COUNT);
  const outputTokens = optionalCount("outputTokens", PRODUCT_MAX_TOKEN_COUNT);
  const cachedInputTokens = optionalCount("cachedInputTokens", PRODUCT_MAX_TOKEN_COUNT);
  if (
    durationMs === undefined ||
    inputTokens === undefined ||
    outputTokens === undefined ||
    cachedInputTokens === undefined
  ) {
    return null;
  }

  let cohortDay: string | null = null;
  let cohortStage: ProductAnalyticsCohortStage | null = null;
  if (raw.cohortDay !== undefined || raw.cohortStage !== undefined) {
    if (
      typeof raw.cohortDay !== "string" ||
      !validCalendarDate(raw.cohortDay) ||
      typeof raw.cohortStage !== "string" ||
      !Object.hasOwn(PRODUCT_COHORT_WINDOWS, raw.cohortStage) ||
      raw.event !== "app.active" ||
      raw.outcome !== "succeeded"
    )
      return null;
    cohortStage = raw.cohortStage as ProductAnalyticsCohortStage;
    const ageDays = (Date.parse(raw.ts.slice(0, 10)) - Date.parse(raw.cohortDay)) / DAY_MS;
    const [first, last] = PRODUCT_COHORT_WINDOWS[cohortStage];
    if (ageDays < first || ageDays > last) return null;
    cohortDay = raw.cohortDay;
  }

  // Reconstruct without unknown fields, including all legacy account identifiers.
  return {
    id: raw.id,
    ts: new Date(tsMs).toISOString(),
    installId: raw.installId,
    cohortDay,
    cohortStage,
    channel: raw.channel,
    surface: raw.surface as string,
    platform: raw.platform as string,
    appVersion: raw.appVersion,
    event: raw.event,
    outcome: raw.outcome,
    feature,
    mode,
    provider,
    reason,
    failure,
    httpStatus,
    network,
    route,
    command,
    durationMs,
    inputTokens,
    outputTokens,
    cachedInputTokens,
  };
}

// Only day/scope aggregates survive raw retention; maturity includes the seven-day upload grace.
async function loadProductCohorts(env: Env, filters: ProductFilters, now = Date.now()) {
  const today = new Date(now).toISOString().slice(0, 10);
  const through = new Date(Date.parse(today) - DAY_MS).toISOString().slice(0, 10);
  const from = new Date(Date.parse(today) - COHORT_RETENTION_DAYS * DAY_MS)
    .toISOString()
    .slice(0, 10);
  const result = await env.DB.prepare(`SELECT cohort_day AS day, SUM(entries) AS entries,
    SUM(week1_returns) AS week1Returns, SUM(month1_returns) AS month1Returns
    FROM product_cohorts WHERE cohort_day >= ? AND cohort_day <= ?${filters.scopeClause}
    GROUP BY cohort_day ORDER BY cohort_day DESC`)
    .bind(from, through, ...filters.scopeBinds)
    .all<{ day: string; entries: number; week1Returns: number; month1Returns: number }>();
  const rows = result.results.map((row) => ({
    ...row,
    week1Mature: now >= Date.parse(row.day) + 21 * DAY_MS,
    month1Mature: now >= Date.parse(row.day) + 44 * DAY_MS,
  }));
  const summary = (stage: "week1" | "month1") => {
    const mature = rows.filter((row) => row[`${stage}Mature`]);
    const entries = mature.reduce((sum, row) => sum + row.entries, 0);
    const returned = mature.reduce((sum, row) => sum + row[`${stage}Returns`], 0);
    return {
      entries,
      returned,
      ratePct: entries > 0 ? Math.round((returned / entries) * 1000) / 10 : null,
    };
  };
  return {
    from,
    to: through,
    rows,
    newReportingInstallations: rows.reduce((sum, row) => sum + row.entries, 0),
    week1: summary("week1"),
    month1: summary("month1"),
  };
}

const KNOWN_EVENTS = new Set([
  "app.start",
  "app.exit",
  "app.error",
  "app.renderer-crash",
  "app.child-process-crash",
  "update.check",
  "update.available",
  "update.downloaded",
  "update.installed",
  "update.error",
  "usage.daily",
  // Historical name: Synara Remote sends it once on first launch, always with outcome "fresh".
  "beta.installed",
]);
/** Retired Synara Beta leave-flow event: never ingested, kept readable in stored history. */
const LEGACY_BETA_EVENTS = new Set(["beta.left"]);

const MAX_NDJSON_BYTES = 256 * 1024;
const MAX_EVENTS_PER_POST = 400;
const LOGIN_BODY_MAX_BYTES = 4 * 1024;
// Client timestamps this far ahead are clock skew, not data.
const MAX_EVENT_FUTURE_MS = 24 * 60 * 60 * 1000;
const MAX_EVENT_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const VERSION_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(?:-(?:beta|remote|canary)\.[0-9]+)?$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_COOKIE = "synara_beta_dash";
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
// General diagnostics and minidumps retain their existing policy; raw usage
// samples expire separately. The widest dashboard range is capped here.
const MAX_RANGE_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;
const OS_VERSION_PATTERN = /^\d{1,4}(\.\d{1,4})?$/;
const LOCALE_PATTERN = /^[a-z]{2,3}$/;
const USAGE_RETENTION_DAYS = 90;
const USAGE_COUNT_MAX = 100_000;

/** Usage counts are floored, non-negative, and capped — never free text. */
function clampUsageCount(value: unknown): number {
  const count = typeof value === "number" ? Math.floor(value) : Number.NaN;
  if (!Number.isFinite(count) || count < 0) return 0;
  return Math.min(count, USAGE_COUNT_MAX);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

interface NormalizedEvent {
  /** Client-generated event id; unique in the events table for idempotency. */
  clientId: string | null;
  ts: string;
  installId: string;
  flavor: "remote";
  appVersion: string;
  platform: string;
  arch: string;
  event: string;
  kind: string;
  outcome: string;
  processType: string;
  reason: string;
  errorContext: string;
  targetVersion: string;
  durationMs: number | null;
  source: string;
  fingerprint: string;
  message: string | null;
  stack: string | null;
  logTail: string | null;
  osVersion: string;
  locale: string;
  projects: number | null;
  activeThreads: number | null;
}

/** Returns a normalized row for the `events` table, or null to drop. */
export function normalizeEvent(raw: unknown, now = Date.now()): NormalizedEvent | null {
  if (!isRecord(raw)) return null;
  if (raw.v !== 1 || typeof raw.event !== "string" || !KNOWN_EVENTS.has(raw.event)) {
    return null;
  }
  if (typeof raw.installId !== "string" || !UUID_PATTERN.test(raw.installId)) return null;
  // Synara Beta diagnostics are retired. Beta-flavor events are dropped here, so the
  // batch still gets a 2xx and installed Beta apps clear their queue instead of retrying.
  if (raw.flavor !== "remote") return null;
  const flavor: "remote" = raw.flavor;
  if (typeof raw.platform !== "string" || raw.platform.length > 16) return null;
  if (typeof raw.arch !== "string" || raw.arch.length > 16) return null;
  if (
    typeof raw.appVersion !== "string" ||
    raw.appVersion.length > 32 ||
    !VERSION_PATTERN.test(raw.appVersion)
  ) {
    return null;
  }
  if (typeof raw.ts !== "string" || raw.ts.length > 64) return null;
  const tsMs = Date.parse(raw.ts);
  if (Number.isNaN(tsMs)) return null;
  if (tsMs > now + MAX_EVENT_FUTURE_MS || tsMs < now - MAX_EVENT_AGE_MS) return null;
  const clientId = typeof raw.id === "string" && UUID_PATTERN.test(raw.id) ? raw.id : null;

  const payload = isRecord(raw.payload) ? raw.payload : {};
  const kind = diagnosticPayloadKind(raw.event);
  if (!kind || payload.kind !== kind) return null;
  // update.* uses ok/error. beta.installed (sent by Remote, which never imports) accepts
  // only "fresh"; any other outcome drops the whole event.
  let outcome = payload.outcome === "error" ? "error" : "ok";
  if (raw.event === "beta.installed") {
    if (payload.outcome !== "fresh") return null;
    outcome = "fresh";
  }
  const crash = kind === "crash" ? sanitizeDiagnosticCrash(payload) : null;
  const processType = crash?.processType ?? "";
  // Update reasons use the existing column, but accept only fixed failure categories.
  const reason =
    kind === "update" || raw.event.startsWith("update.")
      ? raw.event === "update.error" && kind === "update" && outcome === "error"
        ? (sanitizeDesktopUpdateFailureReason(payload.reason) ?? "")
        : ""
      : (crash?.reason ?? "");
  const errorContext =
    payload.errorContext === "check" ||
    payload.errorContext === "download" ||
    payload.errorContext === "install"
      ? payload.errorContext
      : "";
  const targetVersion =
    typeof payload.targetVersion === "string" && VERSION_PATTERN.test(payload.targetVersion)
      ? payload.targetVersion
      : "";
  const source =
    payload.source === "renderer" ? "renderer" : payload.source === "main" ? "main" : "";
  // Rebuild old and handcrafted diagnostics; a flavor is never a content exemption.
  const technical =
    kind === "error"
      ? sanitizeDiagnosticError({
          source: source === "renderer" ? "renderer" : "main",
          message: typeof payload.message === "string" ? payload.message : "",
          ...(typeof payload.stack === "string" ? { stack: payload.stack } : {}),
        })
      : null;
  const message = technical?.message ?? null;
  const stack = technical?.stack ?? null;
  const logTail = null;
  const fingerprint = technical
    ? diagnosticErrorFingerprint({
        source: source === "renderer" ? "renderer" : "main",
        ...technical,
      })
    : "";

  // lifecycle (app.start): OS major.minor and UI language only.
  const osVersion =
    kind === "lifecycle" &&
    typeof payload.osVersion === "string" &&
    OS_VERSION_PATTERN.test(payload.osVersion)
      ? payload.osVersion
      : "";
  const locale =
    kind === "lifecycle" &&
    typeof payload.locale === "string" &&
    LOCALE_PATTERN.test(payload.locale)
      ? payload.locale
      : "";

  // Legacy provider/model execution payloads are ignored; only fixed health counts remain.
  let projects: number | null = null;
  let activeThreads: number | null = null;
  if (raw.event === "usage.daily") {
    projects = payload.projects === undefined ? null : clampUsageCount(payload.projects);
    activeThreads =
      payload.activeThreads === undefined ? null : clampUsageCount(payload.activeThreads);
  }

  return {
    clientId,
    ts: new Date(tsMs).toISOString(),
    installId: raw.installId,
    flavor,
    appVersion: raw.appVersion,
    platform: ["darwin", "win32", "linux"].includes(raw.platform) ? raw.platform : "unknown",
    arch: ["arm64", "x64", "ia32", "arm"].includes(raw.arch) ? raw.arch : "unknown",
    event: raw.event,
    kind,
    outcome,
    processType,
    reason,
    errorContext,
    targetVersion,
    durationMs:
      isFiniteNumber(payload.durationMs) && payload.durationMs >= 0 ? payload.durationMs : null,
    source,
    fingerprint,
    message,
    stack,
    logTail,
    osVersion,
    locale,
    projects,
    activeThreads,
  };
}

// INSERT OR IGNORE + the unique index on client_id make retried flushes
// idempotent: the same client event id is stored at most once.
const INSERT_EVENT_SQL = `INSERT OR IGNORE INTO events (
  client_id, ts, received_at, install_id, app_version, platform, arch, event,
  kind, outcome, process_type, reason, error_context, target_version,
  duration_ms, source, fingerprint, message, stack, log_tail,
  os_version, locale, projects, active_threads, flavor
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

function eventStatement(env: Env, event: NormalizedEvent, receivedAt: string): D1PreparedStatement {
  return env.DB.prepare(INSERT_EVENT_SQL).bind(
    event.clientId,
    event.ts,
    receivedAt,
    event.installId,
    event.appVersion,
    event.platform,
    event.arch,
    event.event,
    event.kind,
    event.outcome,
    event.processType,
    event.reason,
    event.errorContext,
    event.targetVersion,
    event.durationMs,
    event.source,
    event.fingerprint,
    event.message,
    event.stack,
    event.logTail,
    event.osVersion,
    event.locale,
    event.projects,
    event.activeThreads,
    event.flavor,
  );
}

/**
 * Reads a request body with a hard byte cap that does not trust
 * Content-Length. The stream is drained (never cancelled — workerd proxies
 * may drop the connection on mid-upload cancel) but at most maxBytes is
 * retained. Returns null when the cap is exceeded.
 */
async function readBodyBytes(request: Request, maxBytes: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total <= maxBytes) chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total > maxBytes) return null;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Per-IP rate-limit check; a missing/failing limiter must not break ingest. */
async function overRateLimit(
  limiter: RateLimit | undefined,
  request: Request,
  forwarderSecret?: string,
): Promise<boolean> {
  if (!limiter) return false;
  try {
    let key = request.headers.get("cf-connecting-ip") ?? "anonymous";
    const forwardedIp = request.headers.get("x-synara-client-ip");
    const proof = request.headers.get("x-synara-forwarder-secret");
    if (
      forwarderSecret &&
      proof &&
      forwardedIp &&
      forwardedIp.length <= 45 &&
      /^[0-9a-f:.]+$/i.test(forwardedIp) &&
      timingSafeEqual(new TextEncoder().encode(proof), new TextEncoder().encode(forwarderSecret))
    ) {
      key = forwardedIp;
    }
    const outcome = await limiter.limit({ key });
    return !outcome.success;
  } catch {
    return false;
  }
}

function authorizedIngest(request: Request, env: Env): boolean {
  if (!env.INGEST_TOKEN) return true;
  return request.headers.get("authorization") === `Bearer ${env.INGEST_TOKEN}`;
}

// --- Dashboard session -------------------------------------------------------

function encodeBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (const b of view) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signSession(secret: string, expiresAtSeconds: number): Promise<string> {
  const payload = `${expiresAtSeconds}`;
  const signature = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret),
    new TextEncoder().encode(payload),
  );
  return `${payload}.${encodeBase64Url(signature)}`;
}

/** Constant-time compare over fixed-length buffers (hashes/signatures). */
function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

export async function verifySessionCookie(
  cookieHeader: string | null,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!cookieHeader) return false;
  const match = /(?:^|;\s*)synara_beta_dash=([0-9]+\.[A-Za-z0-9_-]+)/.exec(cookieHeader);
  if (!match) return false;
  const [expiryText, signature] = match[1]!.split(".");
  const expiresAt = Number(expiryText);
  if (!Number.isFinite(expiresAt) || expiresAt < nowSeconds) return false;
  const expected = encodeBase64Url(
    await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(expiryText!)),
  );
  return timingSafeEqual(new TextEncoder().encode(signature!), new TextEncoder().encode(expected));
}

async function passwordMatches(input: string, env: Env): Promise<boolean> {
  // Both sides are SHA-256 digests, so the compare is constant-time over equal
  // lengths regardless of the inputs. Every configured password is checked
  // without early exit so timing does not reveal which entry matched.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  let matched = false;
  for (const expected of [env.DASHBOARD_PASSWORD, env.DASHBOARD_PASSWORD_2]) {
    if (!expected) continue;
    const b = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(expected)),
    );
    if (timingSafeEqual(new Uint8Array(digest), b)) matched = true;
  }
  return matched;
}

function sessionConfigured(env: Env): boolean {
  return Boolean((env.DASHBOARD_PASSWORD || env.DASHBOARD_PASSWORD_2) && env.DASHBOARD_SESSION_KEY);
}

// --- Cloudflare Access JWT -------------------------------------------------

function decodeBase64UrlJson(part: string): Record<string, unknown> | null {
  try {
    return JSON.parse(new TextDecoder().decode(base64UrlBytes(part)));
  } catch {
    return null;
  }
}

function base64UrlBytes(part: string): Uint8Array<ArrayBuffer> {
  const bin = atob(part.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

let accessKeysCache: { fetchedAt: number; keys: Map<string, CryptoKey> } | null = null;

async function accessPublicKeys(teamDomain: string): Promise<Map<string, CryptoKey>> {
  // Access rotates signing keys; a 6h cache refetches on unknown kid anyway.
  if (accessKeysCache && Date.now() - accessKeysCache.fetchedAt < 6 * 60 * 60 * 1000) {
    return accessKeysCache.keys;
  }
  const res = await fetch(`${teamDomain}/cdn-cgi/access/certs`, {
    cf: { cacheTtl: 3600, cacheEverything: true },
  });
  if (!res.ok) throw new Error(`access certs fetch failed: ${res.status}`);
  const body = (await res.json()) as { public_certs?: Array<Record<string, unknown>> };
  const rsaCerts = (body.public_certs ?? []).filter(
    (jwk): jwk is Record<string, unknown> & { kid: string } =>
      typeof jwk.kid === "string" && jwk.kty === "RSA",
  );
  const keys = new Map<string, CryptoKey>(
    await Promise.all(
      rsaCerts.map(
        async (jwk) =>
          [
            jwk.kid,
            await crypto.subtle.importKey(
              "jwk",
              jwk as JsonWebKey,
              { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
              false,
              ["verify"],
            ),
          ] as const,
      ),
    ),
  );
  accessKeysCache = { fetchedAt: Date.now(), keys };
  return keys;
}

/** Verify the Access-injected JWT: RS256 signature by the team's cert, our app
 *  AUD, unexpired, and (when configured) an allowlisted email claim. */
export async function verifyAccessJwt(
  token: string,
  env: Pick<Env, "POLICY_AUD" | "TEAM_DOMAIN" | "ALLOWED_EMAILS">,
  nowSeconds = Math.floor(Date.now() / 1000),
  getKeys: (teamDomain: string) => Promise<Map<string, CryptoKey>> = accessPublicKeys,
): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 3 || !env.TEAM_DOMAIN || !env.POLICY_AUD) return false;
  const header = decodeBase64UrlJson(parts[0]!);
  const payload = decodeBase64UrlJson(parts[1]!);
  if (!header || !payload || header.alg !== "RS256" || typeof header.kid !== "string") {
    return false;
  }
  if (payload.iss !== env.TEAM_DOMAIN) return false;
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(env.POLICY_AUD)) return false;
  if (typeof payload.exp !== "number" || payload.exp < nowSeconds) return false;
  if (env.ALLOWED_EMAILS) {
    const allowed = env.ALLOWED_EMAILS.split(",").map((e) => e.trim().toLowerCase());
    if (!allowed.includes(String(payload.email ?? "").toLowerCase())) return false;
  }
  let keys = await getKeys(env.TEAM_DOMAIN);
  let key = keys.get(header.kid);
  if (!key) {
    accessKeysCache = null; // rotate-safe: refetch once for an unknown kid
    keys = await getKeys(env.TEAM_DOMAIN);
    key = keys.get(header.kid);
    if (!key) return false;
  }
  const data = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  return crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, key, base64UrlBytes(parts[2]!), data);
}

async function hasSession(request: Request, env: Env): Promise<boolean> {
  if (env.POLICY_AUD) {
    const jwt = request.headers.get("cf-access-jwt-assertion");
    if (!jwt) return false;
    return verifyAccessJwt(jwt, env);
  }
  if (!env.DASHBOARD_SESSION_KEY) return false;
  return verifySessionCookie(request.headers.get("cookie"), env.DASHBOARD_SESSION_KEY);
}

// --- Dashboard API -----------------------------------------------------------

// Issue keys are bound into SQL, never interpolated, so any printable text
// keys contain only fixed categories or validated technical fingerprints.
const ISSUE_KEY_PATTERN = /^(?:err:[0-9a-f]{8,32}|update:(?:check|download|install)?)$/i;

/** Validate legacy crash keys through the same fixed-category boundary as ingestion. */
function safeIssueKey(key: string): string {
  if (ISSUE_KEY_PATTERN.test(key)) return key;
  if (key.startsWith("crash:")) {
    const rest = key.slice(6);
    const split = rest.indexOf(":");
    const crash = sanitizeDiagnosticCrash({
      processType: rest.slice(0, split),
      reason: rest.slice(split + 1),
    });
    return `crash:${crash.processType}:${crash.reason}`;
  }
  return "err:0000000000000000";
}
const PLATFORM_OPTIONS = new Set(["darwin", "win32", "linux"]);
/** Desktop build lanes with stored diagnostics; "beta" is retired history, only Remote still sends. */
const DIAGNOSTICS_FLAVORS = new Set(["beta", "remote"]);
const KIND_OPTIONS = new Set(["error", "crash", "update"]);
const SOURCE_OPTIONS = new Set(["main", "renderer"]);
const ISSUE_STATUSES = new Set(["resolved", "ignored"]);
const QUERY_MAX_LEN = 100;
const STATUS_BODY_MAX_BYTES = 1024;

interface ApiFilters {
  days: number;
  /** ISO cutoff for `ts >= since` — rolling `days`x24h before `now`. */
  since: string;
  /** Equal-length rolling window before `since` for "previous" deltas. */
  prevSince: string;
  /** ISO cutoff for day-bucketed queries — UTC midnight of today-days+1. */
  bucketSince: string;
  /** Single request instant so every bucket lands consistently. */
  now: number;
  version: string | null;
  platform: string | null;
  flavor: "beta" | "remote" | null;
  kind: "error" | "crash" | "update" | null;
  source: "main" | "renderer" | null;
  q: string | null;
  /** Non-time predicates over `events`, leading " AND ..."; pair with binds. */
  clause: string;
  binds: string[];
  /**
   * Version + platform only — used for install-level metrics (active installs,
   * crash-free %) where kind/source/q would distort the denominator.
   */
  scopeClause: string;
  scopeBinds: string[];
  /** scopeClause qualified with the `e.` events alias, for joins with usage tables. */
  eventScopeClause: string;
  /** Flavor + platform — for the per-version releases table. */
  platformClause: string;
  platformBinds: string[];
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** Parses dashboard query params; invalid values are dropped, never stored. */
export function parseApiFilters(url: URL, now = Date.now()): ApiFilters {
  const daysParam = Number(url.searchParams.get("days") ?? "7");
  const days = Number.isFinite(daysParam)
    ? Math.min(MAX_RANGE_DAYS, Math.max(1, Math.floor(daysParam)))
    : 7;
  // Stats and deltas use a rolling window [now - days*24h, now) so "24h" and
  // "last 7 days" stay honest at any hour. Charts and sparklines bucket on
  // calendar days instead: exactly `days` UTC days ending today.
  const since = new Date(now - days * DAY_MS).toISOString();
  const prevSince = new Date(now - 2 * days * DAY_MS).toISOString();
  const todayUtc = Date.parse(new Date(now).toISOString().slice(0, 10));
  const bucketSince = new Date(todayUtc - (days - 1) * DAY_MS).toISOString();

  const versionParam = url.searchParams.get("version");
  const version = versionParam && VERSION_PATTERN.test(versionParam) ? versionParam : null;

  const platformParam = url.searchParams.get("platform");
  const platform = platformParam && PLATFORM_OPTIONS.has(platformParam) ? platformParam : null;

  const flavorParam = url.searchParams.get("flavor");
  const flavor =
    flavorParam && DIAGNOSTICS_FLAVORS.has(flavorParam) ? (flavorParam as "beta" | "remote") : null;

  const kindParam = url.searchParams.get("kind");
  const kind = kindParam && KIND_OPTIONS.has(kindParam) ? (kindParam as ApiFilters["kind"]) : null;

  const sourceParam = url.searchParams.get("source");
  const source =
    sourceParam && SOURCE_OPTIONS.has(sourceParam) ? (sourceParam as ApiFilters["source"]) : null;

  const qParam = url.searchParams.get("q")?.trim() ?? "";
  const q = qParam.length > 0 ? qParam.slice(0, QUERY_MAX_LEN) : null;

  const scopeParts: string[] = [];
  const scopeBinds: string[] = [];
  if (version) {
    scopeParts.push("app_version = ?");
    scopeBinds.push(version);
  }
  if (platform) {
    scopeParts.push("platform = ?");
    scopeBinds.push(platform);
  }
  if (flavor) {
    scopeParts.push("flavor = ?");
    scopeBinds.push(flavor);
  }
  const parts = [...scopeParts];
  const binds = [...scopeBinds];
  if (kind === "error") parts.push("event = 'app.error'");
  else if (kind === "crash") {
    parts.push("event IN ('app.renderer-crash','app.child-process-crash')");
  } else if (kind === "update") parts.push("event = 'update.error'");
  // source only applies to error events; crashes and update rows keep no source.
  if (source) {
    parts.push("(event <> 'app.error' OR source = ?)");
    binds.push(source);
  }
  if (q) {
    parts.push("(message LIKE ? ESCAPE '\\' OR issue_key LIKE ? ESCAPE '\\')");
    const like = `%${escapeLike(q)}%`;
    binds.push(like, like);
  }
  return {
    days,
    since,
    prevSince,
    bucketSince,
    now,
    version,
    platform,
    flavor,
    kind,
    source,
    q,
    clause: parts.length > 0 ? ` AND ${parts.join(" AND ")}` : "",
    binds,
    scopeClause: scopeParts.length > 0 ? ` AND ${scopeParts.join(" AND ")}` : "",
    scopeBinds,
    eventScopeClause:
      scopeParts.length > 0 ? ` AND ${scopeParts.map((part) => `e.${part}`).join(" AND ")}` : "",
    platformClause: `${platform ? " AND platform = ?" : ""}${flavor ? " AND flavor = ?" : ""}`,
    platformBinds: [...(platform ? [platform] : []), ...(flavor ? [flavor] : [])],
  };
}

function versionSegments(v: string): (string | number)[] {
  return v.split(/[.-]/).map((s) => (/^\d+$/.test(s) ? Number(s) : s));
}

/** Semver-aware descending sort (numeric segments first; beta.10 > beta.9). */
export function compareVersionsDesc(a: string, b: string): number {
  const pa = versionSegments(a);
  const pb = versionSegments(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i];
    const y = pb[i];
    if (x === undefined) return 1; // shorter (no prerelease) sorts newer
    if (y === undefined) return -1;
    if (typeof x === "number" && typeof y === "number") {
      if (x !== y) return y - x;
    } else if (typeof x === "number") {
      return -1; // numeric prerelease ids rank below alpha ones
    } else if (typeof y === "number") {
      return 1;
    } else if (x !== y) {
      return String(y).localeCompare(String(x));
    }
  }
  return 0;
}

interface IssueRow {
  key: string;
  kind: "error" | "crash" | "update";
  title: string;
  events: number;
  users: number;
  firstSeen: string;
  lastSeen: string;
  versions: string[];
  firstVersion: string;
  status: "open" | "resolved" | "ignored" | "regressed";
  isNew: boolean;
  trend: number[];
}

/** Public kind name for an issue key (`err:` -> `error`). */
function issueKind(key: string): IssueRow["kind"] {
  if (key.startsWith("err:")) return "error";
  if (key.startsWith("crash:")) return "crash";
  return "update";
}

const PROCESS_LABELS: Record<string, string> = {
  renderer: "App window",
  backend: "Backend",
  server: "Backend",
  GPU: "GPU process",
  Utility: "Utility process",
};

const REASON_LABELS: Record<string, string> = {
  killed: "was killed",
  oom: "ran out of memory",
  crashed: "crashed",
  "launch-failed": "failed to launch",
  "abnormal-exit": "exited abnormally",
  "integrity-failure": "failed integrity check",
};

function crashTitle(key: string): string {
  const rest = key.slice("crash:".length);
  const sep = rest.indexOf(":");
  const { processType, reason } = sanitizeDiagnosticCrash({
    processType: sep === -1 ? rest : rest.slice(0, sep),
    reason: sep === -1 ? "" : rest.slice(sep + 1),
  });
  const process = PROCESS_LABELS[processType] ?? processType;
  if (!reason) return process;
  const mapped = REASON_LABELS[reason];
  if (mapped) return `${process} ${mapped}`;
  const code = /^code=(\d+)$/.exec(reason);
  if (code) return `${process} exited with code ${code[1]}`;
  return `${process} · ${reason}`;
}

function issueTitle(key: string, latestMessage: string | null): string {
  if (key.startsWith("crash:")) return crashTitle(key);
  if (key.startsWith("update:")) return `Update failed: ${key.slice("update:".length)}`;
  return latestMessage
    ? sanitizeDiagnosticError({ source: "main", message: latestMessage }).message
    : "(no message)";
}

interface ReleaseRowData {
  version: string;
  firstSeen: string;
  installs: number;
  crashFreePct: number | null;
  errors: number;
  crashes: number;
  updateFailures: number;
  newIssues: number;
}

/** Release health bands — same thresholds the Releases badges use. */
export function releaseHealth(
  crashFreePct: number | null,
): "healthy" | "watch" | "unhealthy" | null {
  if (crashFreePct === null) return null;
  return crashFreePct >= 99.5 ? "healthy" : crashFreePct >= 98 ? "watch" : "unhealthy";
}

// Bound once per query, before aggregation/ordering: old persisted metadata is untrusted too.
const DIAGNOSTIC_METADATA_SQL = diagnosticMetadataSql(
  new Set([...KNOWN_EVENTS, ...LEGACY_BETA_EVENTS]),
);
const DIAGNOSTIC_READ_CTE_SQL = diagnosticReadCteSql(DIAGNOSTIC_METADATA_SQL);
function prepareDiagnosticRead(env: Env, sql: string): D1PreparedStatement {
  const query = sql.trimStart();
  return env.DB.prepare(
    query.startsWith("WITH ")
      ? `${DIAGNOSTIC_READ_CTE_SQL}, ${query.slice(5)}`
      : `${DIAGNOSTIC_READ_CTE_SQL} ${query}`,
  );
}

/** Per-version aggregate rows, semver-descending. Platform filter only. */
async function loadReleases(env: Env, f: ApiFilters): Promise<ReleaseRowData[]> {
  const [perVersion, firsts] = await Promise.all([
    prepareDiagnosticRead(
      env,
      `SELECT app_version AS version, MIN(ts) AS firstSeen,
              COUNT(DISTINCT install_id) AS installs,
              SUM(CASE WHEN event = 'app.error' THEN 1 ELSE 0 END) AS errors,
              SUM(CASE WHEN event IN ('app.renderer-crash','app.child-process-crash') THEN 1 ELSE 0 END) AS crashes,
              SUM(CASE WHEN event = 'update.error' THEN 1 ELSE 0 END) AS updateFailures,
              COUNT(DISTINCT CASE WHEN event IN ('app.renderer-crash','app.child-process-crash')
                   THEN install_id END) AS crashInstalls
       FROM diagnostic_events WHERE ts >= ?${f.platformClause} GROUP BY app_version`,
    )
      .bind(f.since, ...f.platformBinds)
      .all<{
        version: string;
        firstSeen: string;
        installs: number;
        errors: number;
        crashes: number;
        updateFailures: number;
        crashInstalls: number;
      }>(),
    // Issues whose first-ever event ran this version. DISTINCT guards
    // against two events tying on MIN(ts).
    prepareDiagnosticRead(
      env,
      `SELECT e.app_version AS version, COUNT(DISTINCT e.issue_key) AS n FROM diagnostic_events e
       INNER JOIN (
         SELECT issue_key, MIN(ts) AS mts FROM diagnostic_events
         WHERE issue_key IS NOT NULL GROUP BY issue_key
       ) m ON m.issue_key = e.issue_key AND e.ts = m.mts
       GROUP BY e.app_version`,
    ).all<{ version: string; n: number }>(),
  ]);
  const newIssuesByVersion = new Map(firsts.results.map((r) => [r.version, r.n]));
  return perVersion.results
    .map((r) => ({
      version: r.version,
      firstSeen: r.firstSeen,
      installs: r.installs,
      crashFreePct:
        r.installs > 0
          ? Math.round(((r.installs - r.crashInstalls) / r.installs) * 1000) / 10
          : null,
      errors: r.errors,
      crashes: r.crashes,
      updateFailures: r.updateFailures,
      newIssues: newIssuesByVersion.get(r.version) ?? 0,
    }))
    .toSorted((a, b) => compareVersionsDesc(a.version, b.version));
}

/** Day labels for a range: the UTC date of `since` through `now`'s date. */
export function rangeDays(since: string, now: number): string[] {
  const start = Date.parse(since.slice(0, 10));
  const today = Date.parse(new Date(now).toISOString().slice(0, 10));
  const labels: string[] = [];
  for (let day = start; day <= today; day += DAY_MS) {
    labels.push(new Date(day).toISOString().slice(0, 10));
  }
  return labels;
}

/** Day index within the range: 0 = `since`'s date, last = today. */
function dayIndex(ts: string, since: string, dayCount: number): number {
  const sinceDay = Date.parse(since.slice(0, 10));
  const rowDay = Date.parse(ts.slice(0, 10));
  const offset = Math.round((rowDay - sinceDay) / DAY_MS);
  return Math.min(dayCount - 1, Math.max(0, offset));
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(",");
}

/**
 * Loads issue aggregates for `key` (or all issues with in-range events when
 * null). D1 caps bound parameters at 100 per query, so no IN lists of keys —
 * each facet query is `issue_key = ?` or `issue_key IS NOT NULL`.
 * Enrichment is one grouped query per facet — no per-issue round trips.
 */
async function loadIssues(env: Env, f: ApiFilters, key: string | null): Promise<IssueRow[]> {
  const keyWhere = key === null ? "issue_key IS NOT NULL" : "issue_key = ?";
  const keyBinds = key === null ? [] : [key];

  const [agg, firsts, latest, statuses, trendRows] = await Promise.all([
    prepareDiagnosticRead(
      env,
      `SELECT issue_key AS key, COUNT(*) AS events, COUNT(DISTINCT install_id) AS users,
              MAX(ts) AS lastSeen, GROUP_CONCAT(DISTINCT app_version) AS versionsCsv
       FROM diagnostic_events
       WHERE ${keyWhere} AND ts >= ?${f.clause}
       GROUP BY issue_key`,
    )
      .bind(...keyBinds, f.since, ...f.binds)
      .all<{
        key: string;
        events: number;
        users: number;
        lastSeen: string;
        versionsCsv: string | null;
      }>(),
    // First-ever event per issue — deliberately unfiltered: firstSeen and
    // firstVersion describe the issue, not the current view.
    prepareDiagnosticRead(
      env,
      `SELECT e.issue_key AS key, e.ts AS firstSeen, e.app_version AS firstVersion
       FROM diagnostic_events e
       INNER JOIN (
         SELECT issue_key, MIN(ts) AS mts FROM diagnostic_events
         WHERE ${keyWhere} GROUP BY issue_key
       ) m ON m.issue_key = e.issue_key AND e.ts = m.mts`,
    )
      .bind(...keyBinds)
      .all<{ key: string; firstSeen: string; firstVersion: string }>(),
    // Latest in-range event per issue (title text for errors).
    prepareDiagnosticRead(
      env,
      `SELECT e.issue_key AS key, e.message AS message
       FROM diagnostic_events e
       INNER JOIN (
         SELECT issue_key, MAX(ts) AS xts FROM diagnostic_events
         WHERE ${keyWhere} AND ts >= ?${f.clause} GROUP BY issue_key
       ) m ON m.issue_key = e.issue_key AND e.ts = m.xts`,
    )
      .bind(...keyBinds, f.since, ...f.binds)
      .all<{ key: string; message: string | null }>(),
    // strftime normalizes client timestamps ("YYYY-MM-DD HH:MM:SS" or ISO) so
    // the regressed comparison works regardless of the stored format.
    prepareDiagnosticRead(
      env,
      `SELECT s.issue_key AS key, s.status,
              EXISTS(SELECT 1 FROM diagnostic_events e WHERE e.issue_key = s.issue_key
                     AND strftime('%Y-%m-%dT%H:%M:%fZ', e.ts) >
                         strftime('%Y-%m-%dT%H:%M:%fZ', s.updated_at)) AS regressed
       FROM issue_status s${key === null ? "" : " WHERE s.issue_key = ?"}`,
    )
      .bind(...keyBinds)
      .all<{ key: string; status: string; regressed: number }>(),
    prepareDiagnosticRead(
      env,
      `SELECT issue_key AS key, substr(ts, 1, 10) AS day, COUNT(*) AS n
       FROM diagnostic_events WHERE ${keyWhere} AND ts >= ?${f.clause}
       GROUP BY issue_key, day`,
    )
      .bind(...keyBinds, f.bucketSince, ...f.binds)
      .all<{ key: string; day: string; n: number }>(),
  ]);

  const firstByKey = new Map(firsts.results.map((r) => [r.key, r]));
  const messageByKey = new Map(latest.results.map((r) => [r.key, r.message]));
  const statusByKey = new Map(statuses.results.map((r) => [r.key, r]));
  const dayCount = rangeDays(f.bucketSince, f.now).length;
  const trendByKey = new Map<string, number[]>();
  for (const row of trendRows.results) {
    const arr = trendByKey.get(row.key) ?? Array.from({ length: dayCount }, () => 0);
    arr[dayIndex(row.day, f.bucketSince, dayCount)] += row.n;
    trendByKey.set(row.key, arr);
  }

  const issues: IssueRow[] = [];
  for (const row of agg.results) {
    const first = firstByKey.get(row.key);
    if (!first) continue; // every grouped key has a first event
    const statusRow = statusByKey.get(row.key);
    let status: IssueRow["status"] = "open";
    if (statusRow?.status === "ignored") status = "ignored";
    else if (statusRow?.status === "resolved") {
      status = statusRow.regressed ? "regressed" : "resolved";
    }
    issues.push({
      key: safeIssueKey(row.key),
      kind: issueKind(row.key),
      title: issueTitle(row.key, messageByKey.get(row.key) ?? null),
      events: row.events,
      users: row.users,
      firstSeen: first.firstSeen,
      lastSeen: row.lastSeen,
      versions: (row.versionsCsv ?? "").split(",").filter(Boolean).toSorted(compareVersionsDesc),
      firstVersion: first.firstVersion,
      status,
      isNew: f.version ? first.firstVersion === f.version : first.firstSeen >= f.since,
      trend: trendByKey.get(row.key) ?? Array.from({ length: dayCount }, () => 0),
    });
  }
  return issues;
}

function sortIssues(issues: IssueRow[], sort: string | null): IssueRow[] {
  const by = {
    events: (a: IssueRow, b: IssueRow) => b.events - a.events,
    last: (a: IssueRow, b: IssueRow) => b.lastSeen.localeCompare(a.lastSeen),
    first: (a: IssueRow, b: IssueRow) => b.firstSeen.localeCompare(a.firstSeen),
    users: (a: IssueRow, b: IssueRow) => b.users - a.users || b.events - a.events,
  }[sort ?? "users"];
  return issues.toSorted(by ?? ((a, b) => b.users - a.users));
}

function statusMatches(issue: IssueRow, status: string): boolean {
  if (status === "all") return true;
  if (status === "resolved") return issue.status === "resolved";
  if (status === "ignored") return issue.status === "ignored";
  return issue.status === "open" || issue.status === "regressed";
}

function jsonResponse(data: unknown, init?: ResponseInit): Response {
  return Response.json(data, init);
}

function countBy(rows: readonly { outcome: string; n: number }[], key: string): number {
  return rows.find((r) => r.outcome === key)?.n ?? 0;
}

async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  if (url.pathname === "/api/login" && request.method === "POST") {
    if (await overRateLimit(env.LOGIN_RATE_LIMITER, request)) {
      return new Response("rate limited", { status: 429 });
    }
    if (!sessionConfigured(env)) return new Response("dashboard not configured", { status: 503 });
    const bodyBytes = await readBodyBytes(request, LOGIN_BODY_MAX_BYTES);
    if (!bodyBytes) return new Response("payload too large", { status: 413 });
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(bodyBytes));
    } catch {
      return new Response("bad request", { status: 400 });
    }
    const password = isRecord(body) && typeof body.password === "string" ? body.password : "";
    if (!(await passwordMatches(password, env))) {
      return new Response("unauthorized", { status: 401 });
    }
    const expiresAt = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
    const token = await signSession(env.DASHBOARD_SESSION_KEY!, expiresAt);
    return new Response("ok", {
      status: 200,
      headers: {
        "set-cookie": `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}`,
      },
    });
  }

  if (url.pathname === "/api/logout" && request.method === "POST") {
    return new Response("ok", {
      headers: {
        "set-cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
      },
    });
  }

  if (url.pathname === "/api/session") {
    return jsonResponse({ authenticated: await hasSession(request, env) });
  }

  // Everything below requires a valid session.
  if (!(await hasSession(request, env))) {
    return new Response("unauthorized", { status: 401 });
  }

  if (url.pathname === "/api/reliability" && request.method === "GET") {
    return readReliabilityTotals(env.DB, url);
  }

  const f = parseApiFilters(url);

  if (url.pathname === "/api/filters" && request.method === "GET") {
    const rangeSince = new Date(Date.now() - MAX_RANGE_DAYS * DAY_MS).toISOString();
    const [versions, platforms, flavors] = await Promise.all([
      prepareDiagnosticRead(
        env,
        `SELECT DISTINCT app_version AS version FROM diagnostic_events WHERE received_at >= ?`,
      )
        .bind(rangeSince)
        .all<{ version: string }>(),
      prepareDiagnosticRead(
        env,
        `SELECT DISTINCT platform FROM diagnostic_events WHERE received_at >= ? AND platform <> ''`,
      )
        .bind(rangeSince)
        .all<{ platform: string }>(),
      prepareDiagnosticRead(
        env,
        `SELECT DISTINCT flavor FROM diagnostic_events WHERE received_at >= ?`,
      )
        .bind(rangeSince)
        .all<{ flavor: string }>(),
    ]);
    return jsonResponse({
      versions: versions.results.map((r) => r.version).toSorted(compareVersionsDesc),
      platforms: platforms.results.map((r) => r.platform).toSorted(),
      flavors: flavors.results.map((r) => r.flavor).toSorted(),
    });
  }

  if (url.pathname === "/api/overview" && request.method === "GET") {
    const dayAgo = new Date(Date.now() - DAY_MS).toISOString();
    const [active24h, activeRange, crashInstalls, updateFailures, series] = await Promise.all([
      // Install metrics use scopeClause only: kind/source/q would distort the
      // install denominator and make crash-free meaningless.
      prepareDiagnosticRead(
        env,
        `SELECT COUNT(DISTINCT install_id) AS n FROM diagnostic_events WHERE ts >= ?${f.scopeClause}`,
      )
        .bind(dayAgo, ...f.scopeBinds)
        .first<{ n: number }>(),
      prepareDiagnosticRead(
        env,
        `SELECT COUNT(DISTINCT install_id) AS n FROM diagnostic_events WHERE ts >= ?${f.scopeClause}`,
      )
        .bind(f.since, ...f.scopeBinds)
        .first<{ n: number }>(),
      prepareDiagnosticRead(
        env,
        `SELECT COUNT(DISTINCT install_id) AS n FROM diagnostic_events
         WHERE ts >= ? AND event IN ('app.renderer-crash','app.child-process-crash')${f.scopeClause}`,
      )
        .bind(f.since, ...f.scopeBinds)
        .first<{ n: number }>(),
      prepareDiagnosticRead(
        env,
        `SELECT COUNT(*) AS n FROM diagnostic_events WHERE ts >= ? AND event = 'update.error'${f.clause}`,
      )
        .bind(f.since, ...f.binds)
        .first<{ n: number }>(),
      prepareDiagnosticRead(
        env,
        `SELECT substr(ts, 1, 10) AS day, event, COUNT(*) AS n FROM diagnostic_events
         WHERE ts >= ? AND event IN ('app.error','app.renderer-crash','app.child-process-crash','update.error')${f.clause}
         GROUP BY day, event`,
      )
        .bind(f.bucketSince, ...f.binds)
        .all<{ day: string; event: string; n: number }>(),
    ]);

    const timeseries: { day: string; errors: number; crashes: number; updateFailures: number }[] =
      [];
    const byDay = new Map<string, { errors: number; crashes: number; updateFailures: number }>();
    for (const row of series.results) {
      const bucket = byDay.get(row.day) ?? { errors: 0, crashes: 0, updateFailures: 0 };
      if (row.event === "app.error") bucket.errors += row.n;
      else if (row.event === "update.error") bucket.updateFailures += row.n;
      else bucket.crashes += row.n;
      byDay.set(row.day, bucket);
    }
    for (const day of rangeDays(f.bucketSince, f.now)) {
      const bucket = byDay.get(day) ?? { errors: 0, crashes: 0, updateFailures: 0 };
      timeseries.push({ day, ...bucket });
    }

    const active = activeRange?.n ?? 0;
    // "All" has no meaningful previous window — deltas stay null there. The
    // equal-length rolling window [prevSince, since) feeds the others.
    const hasPrevious = f.days < 365;
    const [activePrev, crashInstallsPrev, updatePrev, newIssuesPrev, lastEvent] = await Promise.all(
      [
        hasPrevious
          ? prepareDiagnosticRead(
              env,
              `SELECT COUNT(DISTINCT install_id) AS n FROM diagnostic_events
               WHERE ts >= ? AND ts < ?${f.scopeClause}`,
            )
              .bind(f.prevSince, f.since, ...f.scopeBinds)
              .first<{ n: number }>()
          : null,
        hasPrevious
          ? prepareDiagnosticRead(
              env,
              `SELECT COUNT(DISTINCT install_id) AS n FROM diagnostic_events
               WHERE ts >= ? AND ts < ?
                 AND event IN ('app.renderer-crash','app.child-process-crash')${f.scopeClause}`,
            )
              .bind(f.prevSince, f.since, ...f.scopeBinds)
              .first<{ n: number }>()
          : null,
        hasPrevious
          ? prepareDiagnosticRead(
              env,
              `SELECT COUNT(*) AS n FROM diagnostic_events
               WHERE ts >= ? AND ts < ? AND event = 'update.error'${f.clause}`,
            )
              .bind(f.prevSince, f.since, ...f.binds)
              .first<{ n: number }>()
          : null,
        // Issues first-ever inside the previous window that also had an
        // in-scope event there — the same isNew definition, shifted back.
        hasPrevious
          ? prepareDiagnosticRead(
              env,
              `SELECT COUNT(*) AS n FROM (
                 SELECT issue_key, MIN(ts) AS first FROM diagnostic_events
                 WHERE issue_key IS NOT NULL GROUP BY issue_key
               ) m
               WHERE m.first >= ? AND m.first < ?
                 AND EXISTS (
                   SELECT 1 FROM diagnostic_events e WHERE e.issue_key = m.issue_key
                     AND e.ts >= ? AND e.ts < ?${f.clause}
                 )`,
            )
              .bind(f.prevSince, f.since, f.prevSince, f.since, ...f.binds)
              .first<{ n: number }>()
          : null,
        prepareDiagnosticRead(env, `SELECT MAX(ts) AS ts FROM diagnostic_events`).first<{
          ts: string | null;
        }>(),
      ],
    );
    const prevActive = activePrev?.n ?? 0;
    // isNew uses the same definition as the issues list: first-ever event in
    // the selected version when a version filter is set, else inside the range.
    const issues = await loadIssues(env, f, null);
    const releases = await loadReleases(env, f);
    // Under a version filter the latest-release line describes that version,
    // keeping it consistent with the headline's scope.
    const latest = f.version
      ? (releases.find((r) => r.version === f.version) ?? null)
      : (releases[0] ?? null);
    return jsonResponse({
      activeInstalls24h: active24h?.n ?? 0,
      activeInstalls: active,
      crashFreePct:
        active > 0 ? Math.round(((active - (crashInstalls?.n ?? 0)) / active) * 1000) / 10 : null,
      newIssues: issues.filter((issue) => issue.isNew).length,
      updateFailures: updateFailures?.n ?? 0,
      timeseries,
      topIssues: sortIssues(issues, "users").slice(0, 5),
      previous: {
        activeInstalls: hasPrevious ? prevActive : null,
        crashFreePct:
          hasPrevious && prevActive > 0
            ? Math.round(((prevActive - (crashInstallsPrev?.n ?? 0)) / prevActive) * 1000) / 10
            : null,
        // "First seen in this version" has no meaningful previous window, so
        // a version filter suppresses the delta entirely.
        newIssues: hasPrevious && f.version === null ? (newIssuesPrev?.n ?? 0) : null,
        updateFailures: hasPrevious ? (updatePrev?.n ?? 0) : null,
      },
      lastEventAt: lastEvent?.ts ?? null,
      latestRelease:
        latest === null
          ? null
          : { ...latest, health: latest.installs > 0 ? releaseHealth(latest.crashFreePct) : null },
    });
  }

  if (url.pathname === "/api/status" && request.method === "GET") {
    const row = await prepareDiagnosticRead(
      env,
      `SELECT MAX(ts) AS ts FROM diagnostic_events`,
    ).first<{
      ts: string | null;
    }>();
    return jsonResponse({ lastEventAt: row?.ts ?? null });
  }

  if (url.pathname === "/api/activity" && request.method === "GET") {
    // The latest issue-class events plus installs (beta.installed, now sent by Remote) and the
    // retired Beta leave event (stored history only).
    const rows = await prepareDiagnosticRead(
      env,
      `SELECT id, ts, event, kind, issue_key AS issueKey, app_version AS appVersion,
              platform, outcome, message
       FROM diagnostic_events
       WHERE ts >= ?${f.clause}
         AND event IN ('app.error','app.renderer-crash','app.child-process-crash',
                       'update.error','beta.installed','beta.left')
       ORDER BY ts DESC LIMIT 15`,
    )
      .bind(f.since, ...f.binds)
      .all<{
        id: number;
        ts: string;
        event: string;
        kind: string;
        issueKey: string | null;
        appVersion: string;
        platform: string;
        outcome: string;
        message: string | null;
      }>();
    return jsonResponse({
      activity: rows.results.map((row) => ({
        id: row.id,
        ts: row.ts,
        event: row.event,
        kind: row.kind,
        issueKey: row.issueKey ? safeIssueKey(row.issueKey) : null,
        title:
          row.event === "beta.installed"
            ? row.outcome === "imported"
              ? "New install (copied from Synara)"
              : row.outcome === "import-failed"
                ? "New install (import failed)"
                : "New install"
            : row.event === "beta.left"
              ? row.outcome === "trash"
                ? "Left Beta (moved to Trash)"
                : "Left Beta"
              : row.issueKey
                ? issueTitle(row.issueKey, row.message)
                : issueTitle("err:", row.message),
        appVersion: row.appVersion,
        platform: row.platform,
        outcome: row.outcome,
      })),
    });
  }

  if (url.pathname === "/api/issues" && request.method === "GET") {
    const status = url.searchParams.get("status") ?? "open";
    const issues = sortIssues(await loadIssues(env, f, null), url.searchParams.get("sort"))
      .filter((issue) => statusMatches(issue, status))
      .slice(0, 200);
    return jsonResponse({ issues });
  }

  const issueMatch = /^\/api\/issues\/([^/]+)$/.exec(url.pathname);
  if (issueMatch) {
    let key: string;
    try {
      key = decodeURIComponent(issueMatch[1]!);
    } catch {
      return new Response("bad issue key", { status: 400 });
    }
    if (safeIssueKey(key) !== key) {
      return new Response("bad issue key", { status: 400 });
    }

    if (request.method === "GET") {
      const [issueRows, detailRow, seriesRows, byVersion, byPlatform, occurrences] =
        await Promise.all([
          loadIssues(env, f, key),
          prepareDiagnosticRead(
            env,
            `SELECT message, stack, log_tail AS logTail, process_type AS processType,
                    reason, error_context AS errorContext, source
             FROM diagnostic_events WHERE issue_key = ? AND ts >= ?${f.clause}
             ORDER BY ts DESC LIMIT 1`,
          )
            .bind(key, f.since, ...f.binds)
            .first<{
              message: string | null;
              stack: string | null;
              logTail: string | null;
              processType: string;
              reason: string;
              errorContext: string;
              source: string;
            }>(),
          prepareDiagnosticRead(
            env,
            `SELECT substr(ts, 1, 10) AS day, COUNT(*) AS n FROM diagnostic_events
             WHERE issue_key = ? AND ts >= ?${f.clause} GROUP BY day`,
          )
            .bind(key, f.bucketSince, ...f.binds)
            .all<{ day: string; n: number }>(),
          prepareDiagnosticRead(
            env,
            `SELECT app_version AS version, COUNT(*) AS events,
                    COUNT(DISTINCT install_id) AS users
             FROM diagnostic_events WHERE issue_key = ? AND ts >= ?${f.clause} GROUP BY app_version`,
          )
            .bind(key, f.since, ...f.binds)
            .all<{ version: string; events: number; users: number }>(),
          prepareDiagnosticRead(
            env,
            `SELECT platform, COUNT(*) AS events, COUNT(DISTINCT install_id) AS users
             FROM diagnostic_events WHERE issue_key = ? AND ts >= ?${f.clause} GROUP BY platform`,
          )
            .bind(key, f.since, ...f.binds)
            .all<{ platform: string; events: number; users: number }>(),
          prepareDiagnosticRead(
            env,
            `SELECT id, ts, app_version AS appVersion, platform, arch, source,
                    install_id AS installId
             FROM diagnostic_events WHERE issue_key = ? AND ts >= ?${f.clause}
             ORDER BY ts DESC LIMIT 50`,
          )
            .bind(key, f.since, ...f.binds)
            .all<{
              id: number;
              ts: string;
              appVersion: string;
              platform: string;
              arch: string;
              source: string;
              installId: string;
            }>(),
        ]);

      if (issueRows.length === 0) return new Response("not found", { status: 404 });
      const issue = issueRows[0]!;

      const dayCount = rangeDays(f.bucketSince, f.now).length;
      const dayCounts = Array.from({ length: dayCount }, () => 0);
      for (const row of seriesRows.results) {
        dayCounts[dayIndex(row.day, f.bucketSince, dayCount)] += row.n;
      }

      // Historical text is sanitized on read while operators prepare the storage scrub.
      const technical =
        detailRow && key.startsWith("err:")
          ? sanitizeDiagnosticError({
              source: detailRow.source === "renderer" ? "renderer" : "main",
              message: detailRow.message ?? "",
              ...(detailRow.stack ? { stack: detailRow.stack } : {}),
            })
          : null;
      const safeCrash = sanitizeDiagnosticCrash({
        processType: detailRow?.processType,
        reason: detailRow?.reason,
      });
      const safeDetail = detailRow
        ? {
            message: technical?.message ?? null,
            stack: technical?.stack ?? null,
            logTail: null,
            processType: key.startsWith("crash:") ? safeCrash.processType : "",
            reason: key.startsWith("crash:")
              ? safeCrash.reason
              : (sanitizeDesktopUpdateFailureReason(detailRow.reason) ?? ""),
            errorContext: ["check", "download", "install"].includes(detailRow.errorContext)
              ? detailRow.errorContext
              : "",
          }
        : null;
      const occ = occurrences.results;

      return jsonResponse({
        issue,
        detail: safeDetail,
        timeseries: dayCounts,
        byVersion: byVersion.results.toSorted((a, b) => compareVersionsDesc(a.version, b.version)),
        byPlatform: byPlatform.results,
        occurrences: occ.map((o) => ({
          ...o,
          installId: o.installId.slice(0, 8),
          dumps: [],
        })),
      });
    }
  }

  const issueStatusMatch = /^\/api\/issues\/([^/]+)\/status$/.exec(url.pathname);
  if (issueStatusMatch && request.method === "POST") {
    let key: string;
    try {
      key = decodeURIComponent(issueStatusMatch[1]!);
    } catch {
      return new Response("bad issue key", { status: 400 });
    }
    if (safeIssueKey(key) !== key) {
      return new Response("bad issue key", { status: 400 });
    }
    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.startsWith("application/json")) {
      return new Response("expected application/json", { status: 415 });
    }
    const bodyBytes = await readBodyBytes(request, STATUS_BODY_MAX_BYTES);
    if (!bodyBytes) return new Response("payload too large", { status: 413 });
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(bodyBytes));
    } catch {
      return new Response("bad request", { status: 400 });
    }
    const status = isRecord(body) && typeof body.status === "string" ? body.status : "";
    if (status === "open") {
      await env.DB.prepare(`DELETE FROM issue_status WHERE issue_key = ?`).bind(key).run();
      return jsonResponse({ status: "open" });
    }
    if (!ISSUE_STATUSES.has(status)) {
      return new Response("bad status", { status: 400 });
    }
    await env.DB.prepare(
      `INSERT INTO issue_status (issue_key, status, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(issue_key) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`,
    )
      .bind(key, status, new Date().toISOString())
      .run();
    return jsonResponse({ status });
  }

  if (url.pathname === "/api/usage" && request.method === "GET") {
    // Install-level metrics use scopeClause (version + platform) only.
    const [
      active,
      installsByDay,
      turnStats,
      newInstallRows,
      leftRows,
      providerRows,
      localeRows,
      turnBreakdownRows,
    ] = await Promise.all([
      prepareDiagnosticRead(
        env,
        `SELECT COUNT(DISTINCT install_id) AS n FROM diagnostic_events WHERE ts >= ?${f.scopeClause}`,
      )
        .bind(f.since, ...f.scopeBinds)
        .first<{ n: number }>(),
      prepareDiagnosticRead(
        env,
        `SELECT substr(ts, 1, 10) AS day, COUNT(DISTINCT install_id) AS n
           FROM diagnostic_events WHERE ts >= ?${f.scopeClause} GROUP BY day ORDER BY day`,
      )
        .bind(f.bucketSince, ...f.scopeBinds)
        .all<{ day: string; n: number }>(),
      prepareDiagnosticRead(
        env,
        `SELECT COALESCE(SUM(up.turns), 0) AS turns,
                  COALESCE(SUM(up.turns_failed), 0) AS failed
           FROM usage_providers up JOIN diagnostic_events e ON e.id = up.event_id
           WHERE e.ts >= ?${f.eventScopeClause}`,
      )
        .bind(f.since, ...f.scopeBinds)
        .first<{ turns: number; failed: number }>(),
      prepareDiagnosticRead(
        env,
        `SELECT outcome, COUNT(*) AS n FROM diagnostic_events
           WHERE event = 'beta.installed' AND ts >= ?${f.scopeClause} GROUP BY outcome`,
      )
        .bind(f.since, ...f.scopeBinds)
        .all<{ outcome: string; n: number }>(),
      prepareDiagnosticRead(
        env,
        `SELECT outcome, COUNT(*) AS n FROM diagnostic_events
           WHERE event = 'beta.left' AND ts >= ?${f.scopeClause} GROUP BY outcome`,
      )
        .bind(f.since, ...f.scopeBinds)
        .all<{ outcome: string; n: number }>(),
      prepareDiagnosticRead(
        env,
        `WITH categorized AS (
           SELECT up.install_id, up.threads, up.turns, up.turns_failed,
                  ${USAGE_PROVIDER_CATEGORY_SQL} AS provider
           FROM usage_providers up JOIN diagnostic_events e ON e.id = up.event_id
           WHERE e.ts >= ?${f.eventScopeClause}
         )
         SELECT provider, COUNT(DISTINCT install_id) AS installs,
                SUM(threads) AS threads, SUM(turns) AS turns, SUM(turns_failed) AS failed
         FROM categorized GROUP BY provider ORDER BY installs DESC`,
      )
        .bind(f.since, ...f.scopeBinds)
        .all<{
          provider: string;
          installs: number;
          threads: number;
          turns: number;
          failed: number;
        }>(),
      // Each install's latest app.start in range carries its OS and locale.
      prepareDiagnosticRead(
        env,
        `SELECT e.platform AS platform, e.os_version AS osVersion, e.locale AS locale,
                  COUNT(DISTINCT e.install_id) AS installs
           FROM diagnostic_events e
           INNER JOIN (
             SELECT install_id, MAX(ts) AS mts FROM diagnostic_events
             WHERE event = 'app.start' AND ts >= ?${f.scopeClause} GROUP BY install_id
           ) m ON m.install_id = e.install_id AND e.ts = m.mts
           WHERE e.event = 'app.start'
           GROUP BY e.platform, e.os_version, e.locale`,
      )
        .bind(f.since, ...f.scopeBinds)
        .all<{ platform: string; osVersion: string; locale: string; installs: number }>(),
      // usage_turns carries its own version, platform and flavor columns.
      env.DB.prepare(
        `WITH categorized AS (
           SELECT install_id, turns, outcome, duration_ms, duration_samples,
                  input_tokens, output_tokens, cached_input_tokens, token_samples,
                  ${USAGE_TURN_CATEGORIES_SQL}
           FROM usage_turns WHERE source = 'diagnostic' AND day >= ?${f.scopeClause}
         )
         SELECT provider, model, effort, interaction_mode AS interactionMode,
                  runtime_mode AS runtimeMode, origin,
                  COUNT(DISTINCT install_id) AS installs, SUM(turns) AS turns,
                  SUM(CASE WHEN outcome = 'succeeded' THEN turns ELSE 0 END) AS succeeded,
                  SUM(CASE WHEN outcome = 'failed' THEN turns ELSE 0 END) AS failed,
                  SUM(CASE WHEN outcome = 'cancelled' THEN turns ELSE 0 END) AS cancelled,
                  SUM(duration_ms) AS durationMs, SUM(duration_samples) AS durationSamples,
                  SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens,
                  SUM(cached_input_tokens) AS cachedInputTokens, SUM(token_samples) AS tokenSamples
           FROM categorized
           GROUP BY provider, model, effort, interaction_mode, runtime_mode, origin
           ORDER BY turns DESC LIMIT 100`,
      )
        .bind(f.bucketSince.slice(0, 10), ...f.scopeBinds)
        .all<{
          provider: string;
          model: string;
          effort: string;
          interactionMode: string;
          runtimeMode: string;
          origin: string;
          installs: number;
          turns: number;
          succeeded: number;
          failed: number;
          cancelled: number;
          durationMs: number;
          durationSamples: number;
          inputTokens: number;
          outputTokens: number;
          cachedInputTokens: number;
          tokenSamples: number;
        }>(),
    ]);
    const activeInstalls = active?.n ?? 0;
    const turns = turnStats?.turns ?? 0;
    const turnsFailed = turnStats?.failed ?? 0;
    const osMap = new Map<string, { platform: string; osVersion: string; installs: number }>();
    const localeMap = new Map<string, number>();
    for (const row of localeRows.results) {
      if (row.osVersion) {
        const key = `${row.platform}:${row.osVersion}`;
        const existing = osMap.get(key) ?? {
          platform: row.platform,
          osVersion: row.osVersion,
          installs: 0,
        };
        existing.installs += row.installs;
        osMap.set(key, existing);
      }
      if (row.locale) {
        localeMap.set(row.locale, (localeMap.get(row.locale) ?? 0) + row.installs);
      }
    }
    return jsonResponse({
      activeInstalls,
      installsByDay: installsByDay.results,
      turns,
      turnsFailedPct: turns > 0 ? Math.round((turnsFailed / turns) * 1000) / 10 : 0,
      newInstalls: {
        imported: countBy(newInstallRows.results, "imported"),
        importFailed: countBy(newInstallRows.results, "import-failed"),
        fresh: countBy(newInstallRows.results, "fresh"),
      },
      left: {
        trash: countBy(leftRows.results, "trash"),
        keep: countBy(leftRows.results, "keep"),
      },
      providers: providerRows.results.map((r) => ({
        provider: r.provider,
        installs: r.installs,
        sharePct: activeInstalls > 0 ? Math.round((r.installs / activeInstalls) * 1000) / 10 : 0,
        threads: r.threads,
        turns: r.turns,
        failedPct: r.turns > 0 ? Math.round((r.failed / r.turns) * 1000) / 10 : 0,
      })),
      turnBreakdown: turnBreakdownRows.results.map((row) => ({
        provider: row.provider,
        model: row.model,
        effort: row.effort,
        interactionMode: row.interactionMode,
        runtimeMode: row.runtimeMode,
        origin: row.origin,
        installs: row.installs,
        turns: row.turns,
        succeeded: row.succeeded,
        failed: row.failed,
        cancelled: row.cancelled,
        meanDurationMs:
          row.durationSamples > 0 ? Math.round(row.durationMs / row.durationSamples) : null,
        meanInputTokens:
          row.tokenSamples > 0 ? Math.round(row.inputTokens / row.tokenSamples) : null,
        meanOutputTokens:
          row.tokenSamples > 0 ? Math.round(row.outputTokens / row.tokenSamples) : null,
        cachedInputTokens: row.cachedInputTokens,
      })),
      osVersions: [...osMap.values()].toSorted((a, b) => b.installs - a.installs),
      locales: [...localeMap.entries()]
        .map(([locale, installs]) => ({ locale, installs }))
        .toSorted((a, b) => b.installs - a.installs),
    });
  }

  if (url.pathname === "/api/product" && request.method === "GET") {
    const productFilters = parseProductFilters(url);
    if (!productFilters) return new Response("bad product filters", { status: 400 });
    const where = productFilters.clause;
    const binds = productFilters.binds;
    const terminalTurn =
      "event = 'turn.completed' AND surface = 'desktop' AND outcome IN ('succeeded', 'failed', 'cancelled')";
    const periodMs =
      Date.parse(productFilters.beforeTimestamp) - Date.parse(productFilters.fromTimestamp);
    const previousFrom = new Date(
      Date.parse(productFilters.fromTimestamp) - periodMs,
    ).toISOString();
    // Compare only full UTC days inside retention; a partial baseline is misleading.
    const comparisonAvailable =
      Date.parse(previousFrom) >= Date.now() - PRODUCT_RETENTION_DAYS * DAY_MS &&
      Date.parse(productFilters.beforeTimestamp) <=
        Date.parse(new Date().toISOString().slice(0, 10));
    const previousBinds = [previousFrom, productFilters.fromTimestamp, ...binds.slice(2)];

    const [
      totals,
      dailyRows,
      featureRows,
      outcomeRows,
      latencyRows,
      eventRows,
      tokenRows,
      providerRows,
      providerDailyRows,
      previousRows,
      activeRows,
      commandRows,
      platformRows,
      reasonRows,
      turnFailureRows,
      connectionFailureRows,
      hostExecutions,
      installerDownloads,
      anonymousEvents,
    ] = await Promise.all([
      env.DB.prepare(
        `SELECT COUNT(*) AS events, COUNT(DISTINCT install_id) AS installations
           FROM product_events WHERE ${where}`,
      )
        .bind(...binds)
        .first<{ events: number; installations: number }>(),
      env.DB.prepare(
        `SELECT substr(ts, 1, 10) AS day, COUNT(*) AS events,
                  COUNT(DISTINCT install_id) AS installations,
                  SUM(CASE WHEN ${terminalTurn} THEN 1 ELSE 0 END) AS turns
           FROM product_events WHERE ${where} GROUP BY day ORDER BY day`,
      )
        .bind(...binds)
        .all<{ day: string; events: number; installations: number; turns: number }>(),
      env.DB.prepare(
        `SELECT feature, COUNT(*) AS events, COUNT(DISTINCT install_id) AS installations
           FROM product_events WHERE ${where} AND event = 'feature.used' AND feature IS NOT NULL
           GROUP BY feature ORDER BY events DESC, feature`,
      )
        .bind(...binds)
        .all<{ feature: string; events: number; installations: number }>(),
      env.DB.prepare(
        `SELECT event, outcome, COUNT(*) AS events
           FROM product_events WHERE ${where}
           GROUP BY event, outcome ORDER BY event, outcome`,
      )
        .bind(...binds)
        .all<{ event: string; outcome: string; events: number }>(),
      env.DB.prepare(
        `SELECT event, AVG(duration_ms) AS meanDurationMs,
                  COUNT(duration_ms) AS samples
           FROM product_events WHERE ${where} AND duration_ms IS NOT NULL
           GROUP BY event ORDER BY event`,
      )
        .bind(...binds)
        .all<{ event: string; meanDurationMs: number; samples: number }>(),
      env.DB.prepare(
        `SELECT event, COUNT(*) AS events, COUNT(DISTINCT install_id) AS installations
           FROM product_events WHERE ${where} GROUP BY event ORDER BY events DESC, event`,
      )
        .bind(...binds)
        .all<{ event: string; events: number; installations: number }>(),
      env.DB.prepare(
        `SELECT SUM(input_tokens) AS inputTokens, COUNT(input_tokens) AS inputSamples,
                  SUM(output_tokens) AS outputTokens, COUNT(output_tokens) AS outputSamples,
                  SUM(cached_input_tokens) AS cachedInputTokens,
                  COUNT(cached_input_tokens) AS cachedInputSamples
           FROM product_events
           WHERE ${where} AND ${terminalTurn}`,
      )
        .bind(...binds)
        .first<{
          inputTokens: number | null;
          inputSamples: number;
          outputTokens: number | null;
          outputSamples: number;
          cachedInputTokens: number | null;
          cachedInputSamples: number;
        }>(),
      env.DB.prepare(
        `SELECT COALESCE(provider, 'unknown') AS provider, COUNT(*) AS turns,
                  SUM(outcome = 'succeeded') AS succeeded,
                  SUM(outcome = 'failed') AS failed,
                  SUM(outcome = 'cancelled') AS cancelled,
                  SUM(input_tokens) AS inputTokens, COUNT(input_tokens) AS inputSamples,
                  SUM(output_tokens) AS outputTokens, COUNT(output_tokens) AS outputSamples,
                  SUM(cached_input_tokens) AS cachedInputTokens,
                  COUNT(cached_input_tokens) AS cachedInputSamples
           FROM product_events WHERE ${where} AND ${terminalTurn}
           GROUP BY COALESCE(provider, 'unknown') ORDER BY turns DESC, provider`,
      )
        .bind(...binds)
        .all<{
          provider: string;
          turns: number;
          succeeded: number;
          failed: number;
          cancelled: number;
          inputTokens: number | null;
          inputSamples: number;
          outputTokens: number | null;
          outputSamples: number;
          cachedInputTokens: number | null;
          cachedInputSamples: number;
        }>(),
      env.DB.prepare(
        `SELECT substr(ts, 1, 10) AS day, COALESCE(provider, 'unknown') AS provider, COUNT(*) AS turns
           FROM product_events WHERE ${where} AND ${terminalTurn}
           GROUP BY day, COALESCE(provider, 'unknown') ORDER BY day, provider`,
      )
        .bind(...binds)
        .all<{ day: string; provider: string; turns: number }>(),
      comparisonAvailable
        ? env.DB.prepare(
            `SELECT COALESCE(provider, 'unknown') AS provider, COUNT(*) AS turns
           FROM product_events WHERE ${where} AND ${terminalTurn}
           GROUP BY COALESCE(provider, 'unknown') ORDER BY provider`,
          )
            .bind(...previousBinds)
            .all<{ provider: string; turns: number }>()
        : Promise.resolve(null),
      // Rolling windows ending now, independent of the selected range. An
      // installation is active on any event; engaged when it sent a chat request.
      env.DB.prepare(
        `SELECT
           COUNT(DISTINCT CASE WHEN ts >= ? THEN install_id END) AS day,
           COUNT(DISTINCT CASE WHEN ts >= ? THEN install_id END) AS week,
           COUNT(DISTINCT install_id) AS month,
           COUNT(DISTINCT CASE WHEN ts >= ? AND event = 'chat.request' THEN install_id END) AS engagedDay,
           COUNT(DISTINCT CASE WHEN ts >= ? AND event = 'chat.request' THEN install_id END) AS engagedWeek,
           COUNT(DISTINCT CASE WHEN event = 'chat.request' THEN install_id END) AS engagedMonth
         FROM product_events WHERE ts >= ?${productFilters.scopeClause}`,
      )
        .bind(
          new Date(Date.now() - DAY_MS).toISOString(),
          new Date(Date.now() - 7 * DAY_MS).toISOString(),
          new Date(Date.now() - DAY_MS).toISOString(),
          new Date(Date.now() - 7 * DAY_MS).toISOString(),
          new Date(Date.now() - PRODUCT_RETENTION_DAYS * DAY_MS).toISOString(),
          ...productFilters.scopeBinds,
        )
        .first<{
          day: number;
          week: number;
          month: number;
          engagedDay: number;
          engagedWeek: number;
          engagedMonth: number;
        }>(),
      env.DB.prepare(
        `WITH categorized AS (
           SELECT install_id, ${PRODUCT_COMMAND_CATEGORY_SQL} AS command
           FROM product_events WHERE ${where} AND event = 'command.used' AND command IS NOT NULL
         )
         SELECT command, COUNT(*) AS events, COUNT(DISTINCT install_id) AS installations
         FROM categorized GROUP BY command ORDER BY events DESC, command LIMIT 60`,
      )
        .bind(...binds)
        .all<{ command: string; events: number; installations: number }>(),
      env.DB.prepare(
        `SELECT surface, platform, COUNT(DISTINCT install_id) AS installations, COUNT(*) AS events,
                  SUM(event = 'chat.request' AND outcome = 'failed') AS failedRequests,
                  SUM(event IN ('connection.connect', 'connection.reconnect') AND outcome = 'failed')
                    AS failedConnections
           FROM product_events WHERE ${where}
           GROUP BY surface, platform ORDER BY installations DESC, surface, platform`,
      )
        .bind(...binds)
        .all<{
          surface: string;
          platform: string;
          installations: number;
          events: number;
          failedRequests: number;
          failedConnections: number;
        }>(),
      env.DB.prepare(
        `SELECT event, reason, surface,
                  CASE WHEN event = 'connection.pair' THEN mode END AS pairingMode,
                  CASE WHEN event = 'connection.pair' AND mode = 'remote' THEN failure END AS failureStage,
                  CASE WHEN event = 'connection.pair' AND mode = 'remote' THEN http_status END AS httpStatus,
                  COUNT(*) AS events,
                  COUNT(DISTINCT install_id) AS installations
           FROM product_events WHERE ${where} AND outcome = 'failed' AND reason IS NOT NULL
           GROUP BY event, reason, surface, pairingMode, failureStage, httpStatus
           ORDER BY events DESC, event, reason, surface, pairingMode, failureStage, httpStatus`,
      )
        .bind(...binds)
        .all<{
          event: string;
          reason: string;
          surface: string;
          pairingMode: string | null;
          failureStage: string | null;
          httpStatus: number | null;
          events: number;
          installations: number;
        }>(),
      env.DB.prepare(
        `SELECT provider, failure, http_status AS httpStatus, outcome, channel,
                  COUNT(*) AS turns, COUNT(DISTINCT install_id) AS installations,
                  MAX(ts) AS lastSeen
           FROM product_events
           WHERE ${where} AND event = 'turn.completed' AND failure IS NOT NULL
           GROUP BY provider, failure, http_status, outcome, channel
           ORDER BY turns DESC, provider, failure LIMIT 200`,
      )
        .bind(...binds)
        .all<{
          provider: string | null;
          failure: string;
          httpStatus: number | null;
          outcome: string;
          channel: string;
          turns: number;
          installations: number;
          lastSeen: string;
        }>(),
      // Failed connection attempts by where they stopped. Older clients leave the
      // category, route and network NULL; those rows still count as failures.
      env.DB.prepare(
        `SELECT substr(ts, 1, 10) AS day, surface, app_version AS appVersion, mode, route,
                  network, failure, http_status AS httpStatus, COUNT(*) AS attempts,
                  COUNT(DISTINCT install_id) AS installations
           FROM product_events
           WHERE ${where} AND outcome = 'failed'
             AND event IN (${PRODUCT_CONNECTION_EVENTS.map(() => "?").join(", ")})
           GROUP BY day, surface, app_version, mode, route, network, failure, http_status
           ORDER BY day DESC, attempts DESC, failure LIMIT 500`,
      )
        .bind(...binds, ...PRODUCT_CONNECTION_EVENTS)
        .all<{
          day: string;
          surface: string;
          appVersion: string;
          mode: string | null;
          route: string | null;
          network: string | null;
          failure: string | null;
          httpStatus: number | null;
          attempts: number;
          installations: number;
        }>(),
      readHostUsage(env.DB, productFilters.from, productFilters.to, productFilters.channel),
      loadInstallerDownloads(env.DB, productFilters),
      productFilters.surface && productFilters.surface !== "desktop"
        ? null
        : env.DB.prepare(
            `SELECT day,
                    SUM(CASE WHEN event = 'remote.pairing-approved' THEN count ELSE 0 END) AS pairings,
                    SUM(CASE WHEN event = 'remote.connection-succeeded' THEN count ELSE 0 END) AS connections,
                    SUM(CASE WHEN event = 'remote.reconnection-succeeded' THEN count ELSE 0 END) AS reconnections,
                    SUM(CASE WHEN event = 'remote.connection-timeout' THEN count ELSE 0 END) AS timeouts,
                    SUM(CASE WHEN event = 'app.crash' THEN count ELSE 0 END) AS crashes
             FROM anonymous_product_daily
             WHERE day BETWEEN ? AND ? AND (? IS NULL OR channel = ?)
             GROUP BY day ORDER BY day DESC`,
          )
            .bind(
              productFilters.from,
              productFilters.to,
              productFilters.channel,
              productFilters.channel,
            )
            .all<{
              day: string;
              pairings: number;
              connections: number;
              reconnections: number;
              timeouts: number;
              crashes: number;
            }>(),
    ]);

    const dayCount = Math.floor(
      (Date.parse(productFilters.beforeTimestamp) - Date.parse(productFilters.fromTimestamp)) /
        DAY_MS,
    );
    const dailyByDay = new Map(dailyRows.results.map((row) => [row.day, row]));
    const daily = Array.from({ length: dayCount }, (_, index) => {
      const day = new Date(Date.parse(productFilters.fromTimestamp) + index * DAY_MS)
        .toISOString()
        .slice(0, 10);
      return dailyByDay.get(day) ?? { day, events: 0, installations: 0, turns: 0 };
    });
    return jsonResponse({
      cohorts: await loadProductCohorts(env, productFilters),
      from: productFilters.from,
      to: productFilters.to,
      channel: productFilters.channel,
      surface: productFilters.surface,
      events: totals?.events ?? 0,
      activeInstallations: totals?.installations ?? 0,
      hostExecutions,
      installerDownloads,
      anonymousEvents: anonymousEvents?.results ?? null,
      activeUsers: {
        day: activeRows?.day ?? 0,
        week: activeRows?.week ?? 0,
        month: activeRows?.month ?? 0,
        engagedDay: activeRows?.engagedDay ?? 0,
        engagedWeek: activeRows?.engagedWeek ?? 0,
        engagedMonth: activeRows?.engagedMonth ?? 0,
      },
      platforms: platformRows.results,
      failureReasons: reasonRows.results,
      turnFailures: turnFailureRows.results,
      connectionFailures: connectionFailureRows.results,
      commands: commandRows.results,
      daily,
      features: featureRows.results,
      outcomes: outcomeRows.results,
      latency: latencyRows.results.map((row) => ({
        event: row.event,
        meanDurationMs: Math.round(row.meanDurationMs * 10) / 10,
        samples: row.samples,
      })),
      observedDesktopTurns: {
        ...providerRows.results.reduce(
          (total, row) => ({
            total: total.total + row.turns,
            succeeded: total.succeeded + row.succeeded,
            failed: total.failed + row.failed,
            cancelled: total.cancelled + row.cancelled,
          }),
          { total: 0, succeeded: 0, failed: 0, cancelled: 0 },
        ),
        providers: providerRows.results,
        daily: providerDailyRows.results,
        previous: previousRows
          ? {
              from: previousFrom.slice(0, 10),
              to: new Date(Date.parse(productFilters.fromTimestamp) - DAY_MS)
                .toISOString()
                .slice(0, 10),
              providers: previousRows.results,
            }
          : null,
      },
      observedDesktopCompletions: {
        inputTokens: {
          total: tokenRows?.inputTokens ?? null,
          samples: tokenRows?.inputSamples ?? 0,
        },
        outputTokens: {
          total: tokenRows?.outputTokens ?? null,
          samples: tokenRows?.outputSamples ?? 0,
        },
        cachedInputTokens: {
          total: tokenRows?.cachedInputTokens ?? null,
          samples: tokenRows?.cachedInputSamples ?? 0,
        },
      },
      eventTypes: eventRows.results,
    });
  }

  if (url.pathname === "/api/releases" && request.method === "GET") {
    return jsonResponse({ releases: await loadReleases(env, f) });
  }

  // Raw memory is never returned, including historical objects awaiting cleanup.
  if (url.pathname.startsWith("/api/dumps/"))
    return new Response("raw crash downloads retired", { status: 410 });

  return new Response("not found", { status: 404 });
}

/** Scrub at most 100 legacy events and triage keys; checkpoint advances in the same D1 batch. */
export async function purgeLegacyDiagnosticContent(
  env: Env,
): Promise<{ eventsScrubbed: number; statusRowsDeleted: number; complete: boolean }> {
  const checkpoint = await env.DB.prepare(
    "SELECT through_event_id AS throughEventId, last_event_id AS lastEventId, through_status_rowid AS throughStatusRowid, status_complete AS statusComplete FROM diagnostic_content_cleanup WHERE id = 1",
  ).first<{
    throughEventId: number;
    lastEventId: number;
    throughStatusRowid: number;
    statusComplete: number;
  }>();
  if (!checkpoint) throw new Error("diagnostic cleanup checkpoint missing");
  const rows = await env.DB.prepare(
    "SELECT id FROM events WHERE id > ? AND id <= ? ORDER BY id LIMIT 100",
  )
    .bind(checkpoint.lastEventId, checkpoint.throughEventId)
    .all<{ id: number }>();
  const ids = rows.results.map((row) => row.id);
  const next = ids.at(-1) ?? checkpoint.throughEventId;
  const statements: D1PreparedStatement[] = [];
  if (ids.length > 0)
    statements.push(
      env.DB.prepare(`UPDATE events SET
  message = NULL,
  stack = NULL,
  log_tail = NULL,
  fingerprint = CASE WHEN event = 'app.error' THEN '0000000000000000' ELSE '' END,
  ${Object.entries(DIAGNOSTIC_METADATA_SQL)
    .map(([column, expression]) => `${column} = ${expression}`)
    .join(",\n  ")} WHERE id IN (${placeholders(ids.length)})`).bind(...ids),
    );
  statements.push(
    env.DB.prepare("UPDATE diagnostic_content_cleanup SET last_event_id = ? WHERE id = 1").bind(
      next,
    ),
  );
  await env.DB.batch(statements);
  let statusRowsDeleted = 0;
  let statusComplete = checkpoint.statusComplete === 1;
  if (next >= checkpoint.throughEventId && !statusComplete) {
    const results = await env.DB.batch([
      env.DB.prepare(
        "DELETE FROM issue_status WHERE rowid IN (SELECT rowid FROM issue_status WHERE rowid <= ? ORDER BY rowid LIMIT 100)",
      ).bind(checkpoint.throughStatusRowid),
      env.DB.prepare(
        "UPDATE diagnostic_content_cleanup SET status_complete = NOT EXISTS (SELECT 1 FROM issue_status WHERE rowid <= ?) WHERE id = 1",
      ).bind(checkpoint.throughStatusRowid),
    ]);
    statusRowsDeleted = results[0]?.meta?.changes ?? 0;
    statusComplete =
      (
        await env.DB.prepare(
          "SELECT status_complete AS complete FROM diagnostic_content_cleanup WHERE id = 1",
        ).first<{ complete: number }>()
      )?.complete === 1;
  }
  return {
    eventsScrubbed: ids.length,
    statusRowsDeleted,
    complete: next >= checkpoint.throughEventId && statusComplete,
  };
}

/** Delete one bounded prefix page, then its index rows; retries also find orphan objects. */
export async function purgeLegacyDiagnosticDumps(
  env: Env,
): Promise<{ objectsDeleted: number; rowsDeleted: number }> {
  if (!env.CRASH_DUMPS) return { objectsDeleted: 0, rowsDeleted: 0 };
  const page = await env.CRASH_DUMPS.list({ prefix: "dumps/", limit: 100 });
  const keys = page.objects.map((object) => object.key);
  if (keys.length > 0) {
    // Delete objects first. Failed deletion never erases the only indexed evidence.
    await env.CRASH_DUMPS.delete(keys);
    const result = await env.DB.prepare(
      `DELETE FROM crash_dumps WHERE r2_key IN (${placeholders(keys.length)})`,
    )
      .bind(...keys)
      .run();
    return { objectsDeleted: keys.length, rowsDeleted: result.meta?.changes ?? 0 };
  }
  if (page.truncated) return { objectsDeleted: 0, rowsDeleted: 0 };
  // An empty prefix proves remaining index rows point to absent objects; clear a bounded batch.
  const result = await env.DB.prepare(
    "DELETE FROM crash_dumps WHERE id IN (SELECT id FROM crash_dumps ORDER BY id LIMIT 100)",
  ).run();
  return { objectsDeleted: 0, rowsDeleted: result.meta?.changes ?? 0 };
}

// --- Request routing ----------------------------------------------------------

// The SPA is same-origin only: self-hosted scripts/styles, canvas charts, no
// framing. style-src needs 'unsafe-inline' for ECharts' inline styles.
const SPA_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "font-src 'self'; img-src 'self' data:; connect-src 'self'; " +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

/** Serves the SPA shell with hardening headers. */
async function serveSpa(_request: Request, env: Env, url: URL): Promise<Response> {
  const response = await env.ASSETS.fetch(new URL("/index.html", url));
  const headers = new Headers(response.headers);
  headers.set("content-security-policy", SPA_CSP);
  headers.set("cache-control", "no-store");
  return new Response(response.body, { status: response.status, headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/healthz") {
      return new Response("ok", { status: 200 });
    }

    if (url.pathname === "/v1/reliability-events") {
      if (request.method !== "POST") {
        return new Response("method not allowed", { status: 405, headers: { allow: "POST" } });
      }
      if (await overRateLimit(env.INGEST_RATE_LIMITER, request)) {
        return new Response("rate limited", { status: 429 });
      }
      if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") {
        return new Response("unsupported media type", { status: 415 });
      }
      const bodyBytes = await readBodyBytes(request, RELIABILITY_MAX_BODY_BYTES);
      if (!bodyBytes) return new Response("payload too large", { status: 413 });
      let records: ReliabilityRecord[];
      try {
        const body: unknown = JSON.parse(new TextDecoder().decode(bodyBytes));
        if (
          !isRecord(body) ||
          Object.keys(body).length !== 1 ||
          !Array.isArray(body.events) ||
          body.events.length === 0
        ) {
          return new Response("bad reliability batch", { status: 400 });
        }
        if (body.events.length > RELIABILITY_MAX_EVENTS_PER_POST) {
          return new Response("too many events", { status: 413 });
        }
        records = body.events.map((record) => decodeReliabilityRecord(record));
      } catch {
        return new Response("bad reliability record", { status: 400 });
      }
      const now = Date.now();
      const today = new Date(now).toISOString().slice(0, 10);
      const cutoff = new Date(now - RELIABILITY_MAX_RECORD_AGE_DAYS * DAY_MS)
        .toISOString()
        .slice(0, 10);
      if (records.some((record) => record.day < cutoff || record.day > today)) {
        return new Response("reliability day out of range", { status: 400 });
      }
      try {
        const acknowledged = await storeReliabilityRecords(env.DB, records, today);
        return Response.json({ stored: true, acknowledged });
      } catch {
        return new Response("reliability intake unavailable", { status: 503 });
      }
    }

    if (url.pathname === "/v1/product-events" && request.method === "POST") {
      if (await overRateLimit(env.INGEST_RATE_LIMITER, request)) {
        return new Response("rate limited", { status: 429 });
      }
      if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") {
        return new Response("unsupported media type", { status: 415 });
      }
      const bodyBytes = await readBodyBytes(request, PRODUCT_MAX_BODY_BYTES);
      if (!bodyBytes) return new Response("payload too large", { status: 413 });
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder().decode(bodyBytes));
      } catch {
        return new Response("bad request", { status: 400 });
      }
      if (isRecord(body) && Object.hasOwn(body, "anonymousEvents")) {
        if (
          Object.keys(body).length !== 1 ||
          !Array.isArray(body.anonymousEvents) ||
          body.anonymousEvents.length === 0 ||
          body.anonymousEvents.length > PRODUCT_MAX_EVENTS_PER_POST
        )
          return new Response("bad anonymous product batch", { status: 400 });
        let records: AnonymousProductRecord[];
        try {
          records = body.anonymousEvents.map((record) => decodeAnonymousProductRecord(record));
        } catch {
          return new Response("bad anonymous product record", { status: 400 });
        }
        const now = Date.now();
        const today = new Date(now).toISOString().slice(0, 10);
        const cutoff = new Date(now - ANONYMOUS_PRODUCT_RETRY_DAYS * DAY_MS)
          .toISOString()
          .slice(0, 10);
        if (records.some((record) => record.ts < cutoff || record.ts > today))
          return new Response("anonymous product day out of range", { status: 400 });
        await env.DB.batch(
          records.map((record) =>
            env.DB.prepare(
              "INSERT OR IGNORE INTO anonymous_product_receipts (receipt_id, day, channel, event) VALUES (?, ?, ?, ?)",
            ).bind(record.id.toLowerCase(), record.ts, record.channel, record.event),
          ),
        );
        return Response.json({ stored: true });
      }
      if (isRecord(body) && body.hostUsage !== undefined) {
        const window = normalizeHostUsageWindow(body.hostUsage);
        if (!window || body.events !== undefined)
          return new Response("bad host usage", { status: 400 });
        await storeHostUsage(env.DB, window, new Date().toISOString());
        return Response.json({ stored: true, windowId: window.windowId });
      }
      if (!isRecord(body) || !Array.isArray(body.events)) {
        return new Response("bad request", { status: 400 });
      }
      if (body.events.length > PRODUCT_MAX_EVENTS_PER_POST) {
        return new Response("too many events", { status: 413 });
      }
      const receivedAt = new Date().toISOString();
      const normalized = body.events
        .map((raw) => normalizeProductEvent(raw))
        .filter((event): event is NormalizedProductEvent => event !== null);
      const statements = normalized.map((event) => productEventStatement(env, event, receivedAt));
      const results = statements.length > 0 ? await env.DB.batch(statements) : [];
      const accepted = results.reduce((count, result) => count + (result.meta?.changes ?? 0), 0);
      const cohortEvents = normalized.filter((event) => event.cohortStage !== null);
      let cohortAcknowledged: string[] = [];
      if (cohortEvents.length > 0) {
        // A persisted logical stage remains acknowledged if lost local state changes only its timestamp.
        const persisted = await env.DB.prepare(`SELECT event_id AS id, install_id AS installId,
          channel, surface, event, outcome, cohort_day AS cohortDay, cohort_stage AS cohortStage
          FROM product_events WHERE event_id IN (${cohortEvents.map(() => "?").join(",")})`)
          .bind(...cohortEvents.map((event) => event.id))
          .all<
            Pick<
              NormalizedProductEvent,
              | "id"
              | "installId"
              | "channel"
              | "surface"
              | "event"
              | "outcome"
              | "cohortDay"
              | "cohortStage"
            >
          >();
        const byId = new Map(persisted.results.map((event) => [event.id, event]));
        const fields = [
          "installId",
          "channel",
          "surface",
          "event",
          "outcome",
          "cohortDay",
          "cohortStage",
        ] as const;
        cohortAcknowledged = [
          ...new Set(
            cohortEvents
              .filter((event) => {
                const stored = byId.get(event.id);
                return stored && fields.every((field) => stored[field] === event[field]);
              })
              .map((event) => event.id),
          ),
        ];
      }
      return Response.json(
        {
          accepted,
          received: body.events.length,
          ...(cohortEvents.length > 0 ? { cohortAcknowledged } : {}),
        },
        { headers: { "x-synara-product-cohorts": "1" } },
      );
    }

    if (url.pathname === "/v1/events" && request.method === "POST") {
      if (await overRateLimit(env.INGEST_RATE_LIMITER, request, env.FORWARDER_SECRET)) {
        return new Response("rate limited", { status: 429 });
      }
      if (!authorizedIngest(request, env)) {
        return new Response("unauthorized", { status: 401 });
      }
      const bodyBytes = await readBodyBytes(request, MAX_NDJSON_BYTES);
      if (!bodyBytes) {
        return new Response("payload too large", { status: 413 });
      }
      const body = new TextDecoder().decode(bodyBytes);
      const lines = body.split("\n").filter((line) => line.length > 0);
      if (lines.length > MAX_EVENTS_PER_POST) {
        return new Response("too many events", { status: 413 });
      }
      const receivedAt = new Date().toISOString();
      const statements: D1PreparedStatement[] = [];
      for (const line of lines) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue;
        }
        const normalized = normalizeEvent(parsed);
        if (!normalized) continue;
        statements.push(eventStatement(env, normalized, receivedAt));
      }
      let written = 0;
      if (statements.length > 0) {
        // One D1 round trip for the whole batch.
        const results = await env.DB.batch(statements);
        written = results.reduce((n, r) => n + (r.meta?.changes ?? 0), 0);
      }
      return Response.json({ accepted: written, received: lines.length });
    }

    // Reject before body parsing, auth/rate-limit services or any storage access.
    if (/^\/v1\/crash(?:\/|$)/.test(url.pathname))
      return new Response("raw crash uploads retired", { status: 410 });

    if (url.pathname.startsWith("/api/")) {
      // API responses are never cacheable: they carry session-scoped data.
      const response = await handleApi(request, env, url);
      const headers = new Headers(response.headers);
      headers.set("cache-control", "no-store");
      return new Response(response.body, { status: response.status, headers });
    }

    // Dashboard SPA. Hashed static assets and the two public root files
    // (app icon, favicon) skip the session gate; pages require a session
    // except /login, which the SPA renders from its own session probe.
    if (
      url.pathname.startsWith("/assets/") ||
      ((request.method === "GET" || request.method === "HEAD") &&
        (url.pathname === "/beta.png" || url.pathname === "/favicon.ico"))
    ) {
      return env.ASSETS.fetch(request);
    }
    if (request.method !== "GET") {
      return new Response("not found", { status: 404 });
    }
    if (url.pathname === "/login") {
      return serveSpa(request, env, url);
    }
    if (!(await hasSession(request, env))) {
      return Response.redirect(`${url.origin}/login`, 302);
    }
    return serveSpa(request, env, url);
  },

  async scheduled(controller, env) {
    try {
      await captureInstallerDownloads(env.DB);
    } catch {
      // A source outage, rate limit or stale writer preserves every last-good counter.
      console.warn("Installer download snapshot unavailable; preserving the last observation");
    }
    if (env.PURGE_LEGACY_DIAGNOSTICS === "true") {
      // Optional storage repair must not block ordinary retention; never log object keys/errors.
      for (const purge of [purgeLegacyDiagnosticContent, purgeLegacyDiagnosticDumps]) {
        try {
          await purge(env);
        } catch {
          console.warn("optional diagnostic cleanup failed; retry on next scheduled run");
        }
      }
    }
    const before = (days: number) =>
      new Date(controller.scheduledTime - days * DAY_MS).toISOString();
    const retention = [
      {
        table: "product_events",
        key: "event_id",
        where: "received_at < ?",
        cutoffs: [before(PRODUCT_RETENTION_DAYS)],
      },
      {
        table: "usage_providers",
        key: "rowid",
        where: "received_at < ?",
        cutoffs: [before(USAGE_RETENTION_DAYS)],
      },
      {
        table: "usage_turns",
        key: "rowid",
        where: "(source = 'diagnostic' AND received_at < ?) OR (source = 'product' AND day < ?)",
        cutoffs: [before(USAGE_RETENTION_DAYS), before(HOST_USAGE_RETENTION_DAYS).slice(0, 10)],
      },
      {
        table: "product_cohorts",
        key: "rowid",
        orderBy: "cohort_day",
        where: "cohort_day < ?",
        cutoffs: [before(COHORT_RETENTION_DAYS).slice(0, 10)],
      },
      {
        table: "host_usage_receipts",
        key: "window_id",
        where: "received_at < ?",
        cutoffs: [before(HOST_USAGE_RECEIPT_DAYS)],
      },
      {
        table: "host_usage_daily_quality",
        key: "rowid",
        where: "day < ?",
        cutoffs: [before(HOST_USAGE_RETENTION_DAYS).slice(0, 10)],
      },
      {
        table: "anonymous_product_receipts",
        key: "receipt_id",
        orderBy: "day",
        where: "day < ?",
        cutoffs: [before(ANONYMOUS_PRODUCT_RETRY_DAYS).slice(0, 10)],
      },
      {
        table: "anonymous_product_daily",
        key: "rowid",
        orderBy: "day",
        where: "day < ?",
        cutoffs: [before(PRODUCT_RETENTION_DAYS).slice(0, 10)],
      },
      {
        table: "reliability_receipts",
        key: "receipt_id",
        orderBy: "received_day",
        where: "received_day < ?",
        cutoffs: [before(RELIABILITY_RECEIPT_RETENTION_DAYS).slice(0, 10)],
      },
      {
        table: "reliability_daily",
        key: "rowid",
        orderBy: "day",
        where: "day < ?",
        cutoffs: [before(RELIABILITY_TOTAL_RETENTION_DAYS).slice(0, 10)],
      },
    ];
    for (const { table, key, where, cutoffs, orderBy = "received_at" } of retention) {
      for (let batch = 0; batch < RETENTION_MAX_BATCHES; batch += 1) {
        const result = await env.DB.prepare(
          `DELETE FROM ${table} WHERE ${key} IN (
             SELECT ${key} FROM ${table} WHERE ${where} ORDER BY ${orderBy} LIMIT ?
           )`,
        )
          .bind(...cutoffs, RETENTION_DELETE_BATCH_SIZE)
          .run();
        if ((result.meta?.changes ?? 0) < RETENTION_DELETE_BATCH_SIZE) break;
      }
    }
  },
} satisfies ExportedHandler<Env>;
