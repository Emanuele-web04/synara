// FILE: usageAnalyticsStats.ts
// Purpose: Usage analytics for Settings → Usage → Analytics from Synara's local
// projection DB: token deltas, turns, and cost at API rates as UTC-hour rows by
// provider, model, project, and origin. Cost is the provider's own figure when it
// reports one (Claude's SDK, Cursor, OpenCode); otherwise (Codex) the tokens are
// priced at API list prices (usagePricing.ts). The "This Mac" scope reads Claude
// Code and Codex from their own session files instead (transcriptUsage.ts), so
// sessions run outside Synara count too, and adds the agy conversations Synara did
// not start. Antigravity reports only its context size to Synara, so both scopes take
// each of its threads' tokens from agy's own record of that conversation when this
// machine has it. The client buckets the rows into its own local days and hours.
// Shares the token SQL with profileStats.ts and the model naming with recapStats.ts.
// Available in all builds.
// Layer: server stats query service (SqlClient).

import {
  type ProviderKind,
  STATS_USAGE_ANALYTICS_MAX_WINDOW_MS,
  type StatsGetUsageAnalyticsInput,
  type StatsGetUsageAnalyticsResult,
  type StatsUsageAnalyticsCostRow,
  type StatsUsageAnalyticsOrigin,
  type StatsUsageAnalyticsProject,
  type StatsUsageAnalyticsScope,
  type StatsUsageAnalyticsTokenRow,
  type StatsUsageAnalyticsTurnRow,
  WsRpcError,
} from "@synara/contracts";
import { Effect, Layer, ServiceMap } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import {
  nonEmptyString,
  normalizeProviderKind,
  num,
  tokenDeltaCtes,
  turnModelSelectionCte,
} from "./profileStats";
import nodePath from "node:path";

import { antigravityUsageModel } from "./antigravityConversationUsage";
import { recapModelName } from "./recapStats";
import { antigravitySessionDigest } from "./provider/antigravityCli";
import { ServerConfig } from "./config";
import {
  defaultTranscriptRoots,
  makeTranscriptUsageReader,
  type TranscriptScan,
  type TranscriptUsageReader,
} from "./transcriptUsage";
import {
  type TranscriptRecord,
  type TranscriptUsageRecord,
  transcriptTokenTotal,
} from "./transcriptUsageParsers";
import {
  makeUsagePricingSource,
  type PriceTable,
  priceTokens,
  priceTranscriptUsage,
  type UsagePricingSource,
} from "./usagePricing";

const DAY_MS = 86_400_000;

interface AnalyticsWindow {
  readonly from: string;
  readonly to: string;
}

interface TokenHourRow {
  readonly costUsd: null;
  readonly hour: string | null;
  readonly origin: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly projectId: string | null;
  readonly title: string | null;
  readonly tokens: number;
  readonly cacheTokens: number;
  /** Tokens whose output part is known, and that part's cache reads. */
  readonly splitTokens: number;
  readonly reported: number;
  readonly promptTokens: number | null;
  readonly splitCacheTokens: number;
  readonly outputTokens: number;
  readonly cacheWriteTokens: number;
  /** The agy conversation of an Antigravity thread, from its resume cursor. */
  readonly conversationId?: string | null;
  readonly archivedAntigravityDigest?: string | null;
  readonly hasLegacyAntigravityArchive?: number;
}

interface TurnHourRow {
  readonly hour: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly projectId: string | null;
  readonly title: string | null;
  readonly turns: number;
  readonly failedTurns: number;
  readonly completedTurns: number;
}

interface CostHourRow {
  readonly modelUsage: string | null;
  readonly hour: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly projectId: string | null;
  readonly title: string | null;
  readonly costUsd: number;
  readonly turns: number;
}

/** Rows read from providers' own session files. */
export interface SessionFileRows {
  /** Providers whose session files replace Synara's rows for them. */
  readonly providers: ReadonlyArray<ProviderKind>;
  /** Providers with rows from session files, listed as such ("This Mac" only). */
  readonly listedProviders: ReadonlyArray<ProviderKind>;
  readonly tokens: ReadonlyArray<StatsUsageAnalyticsTokenRow>;
  readonly turns: ReadonlyArray<StatsUsageAnalyticsTurnRow>;
  readonly costs: ReadonlyArray<StatsUsageAnalyticsCostRow>;
  readonly projects: ReadonlyArray<StatsUsageAnalyticsProject>;
}

// ── Pure helpers ───────────────────────────────────────────────────────

/** The window as canonical ISO instants, or why it is refused. */
export function resolveUsageAnalyticsWindow(
  input: StatsGetUsageAnalyticsInput,
): AnalyticsWindow | { readonly error: string } {
  const fromMs = Date.parse(input.from);
  const toMs = Date.parse(input.to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) {
    return { error: "The analytics window must start before it ends." };
  }
  if (toMs - fromMs > STATS_USAGE_ANALYTICS_MAX_WINDOW_MS) {
    return {
      error: `The analytics window can span at most ${STATS_USAGE_ANALYTICS_MAX_WINDOW_MS / DAY_MS} days.`,
    };
  }
  return { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() };
}

function analyticsOrigin(value: string | null): StatsUsageAnalyticsOrigin {
  return value === "automation" || value === "agent" ? value : "user";
}

/**
 * Rows are bucketed by UTC quarter hour: every time zone's offset is a multiple
 * of 15 minutes, so a client in UTC+5:30 can still split them at its own midnight.
 */
const QUARTER_HOUR = (column: string) =>
  `substr(${column}, 1, 14) || printf('%02d', (CAST(substr(${column}, 15, 2) AS INTEGER) / 15) * 15)`;

/** `YYYY-MM-DDTHH:MM` (see QUARTER_HOUR) to the quarter hour's start instant. */
function hourInstant(value: string | null): string | null {
  const slot = nonEmptyString(value);
  if (!slot || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(slot)) return null;
  return `${slot}:00.000Z`;
}

/** Sums rows that land on the same key once provider and model names are normalized. */
function mergeInto<Row>(
  map: Map<string, Row>,
  key: string,
  row: Row,
  merge: (existing: Row, next: Row) => void,
): void {
  const existing = map.get(key);
  if (existing) merge(existing, row);
  else map.set(key, row);
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * API list-price cost of one token row. Only tokens with a known output part
 * are priced: without it, output (the dearest part) would be priced as input.
 */
export function estimateCost(
  prices: PriceTable,
  model: string,
  total: number,
  row: Pick<
    TokenHourRow,
    "splitTokens" | "splitCacheTokens" | "outputTokens" | "cacheWriteTokens" | "promptTokens"
  >,
): { readonly costUsd: number; readonly unpricedTokens: number; readonly unsplitTokens: number } {
  const split = Math.min(total, Math.max(0, Math.round(num(row.splitTokens))));
  const cacheRead = Math.min(split, Math.max(0, Math.round(num(row.splitCacheTokens))));
  const output = Math.min(split - cacheRead, Math.max(0, Math.round(num(row.outputTokens))));
  const cacheWrite = Math.min(
    split - cacheRead - output,
    Math.max(0, Math.round(num(row.cacheWriteTokens))),
  );
  const costUsd =
    split > 0
      ? priceTokens(
          prices.table,
          model,
          {
            inputTokens: split - cacheRead - output - cacheWrite,
            cacheReadTokens: cacheRead,
            cacheWriteTokens: cacheWrite,
            outputTokens: output,
          },
          row.promptTokens,
        )
      : null;
  return {
    costUsd: costUsd ?? 0,
    unpricedTokens: costUsd === null ? split : 0,
    unsplitTokens: total - split,
  };
}

// Keep the total authoritative. Older multi-model turns have only one amount,
// so never invent a split from token shares or today's rates.
function reportedModelCosts(row: CostHourRow, fallback: string) {
  if (row.modelUsage) {
    const models = Object.entries(
      JSON.parse(row.modelUsage) as Record<string, { costUSD?: number } | null>,
    );
    if (models.length === 1) return [[models[0]![0], row.costUsd] as const];
    const parts = models.flatMap(([model, entry]) =>
      typeof entry?.costUSD === "number" && Number.isFinite(entry.costUSD) && entry.costUSD >= 0
        ? [[model, entry.costUSD] as const]
        : [],
    );
    const sum = parts.reduce((total, [, cost]) => total + cost, 0);
    if (parts.length === models.length && sum > 0 && Math.abs(sum - row.costUsd) < 1e-8) {
      return parts.filter(([, cost]) => cost > 0);
    }
  }
  return [[fallback, row.costUsd] as const];
}

export function buildUsageAnalytics(input: {
  readonly window: AnalyticsWindow;
  readonly tokenRows: ReadonlyArray<TokenHourRow>;
  readonly turnRows: ReadonlyArray<TurnHourRow>;
  readonly costRows: ReadonlyArray<CostHourRow>;
  readonly prices: PriceTable;
  readonly nowMs: number;
  readonly scope?: StatsUsageAnalyticsScope;
  readonly sessionFiles?: SessionFileRows;
}): StatsGetUsageAnalyticsResult {
  const files = input.sessionFiles;
  const projects = new Map<string, StatsUsageAnalyticsProject>();
  const projectFor = (projectId: string | null, title: string | null): string | null => {
    const id = nonEmptyString(projectId);
    const name = nonEmptyString(title);
    if (!id || !name) return null;
    if (!projects.has(id)) projects.set(id, { projectId: id, title: name });
    return id;
  };
  const identity = (provider: string | null, model: string | null) => {
    const normalizedProvider = normalizeProviderKind(provider);
    const name =
      normalizedProvider === "antigravity" && model ? antigravityUsageModel(model) : model;
    return { provider: normalizedProvider, model: recapModelName(normalizedProvider, name) };
  };

  const costs = new Map<string, Mutable<StatsUsageAnalyticsCostRow>>();
  const addCost = (row: StatsUsageAnalyticsCostRow) =>
    mergeInto(
      costs,
      [row.hour, row.provider, row.model, row.projectId ?? "", row.source].join("\u0000"),
      { ...row },
      (existing, next) => {
        existing.costUsd += next.costUsd;
        existing.turns += next.turns;
      },
    );

  // Providers read from session files are left out of Synara's rows, which
  // would count the same sessions again.
  const fromFiles = new Set<string>(files?.providers ?? []);

  const tokens = new Map<string, Mutable<StatsUsageAnalyticsTokenRow>>();
  const providersWithTokens = new Set<ProviderKind>();
  for (const row of input.tokenRows) {
    const hour = hourInstant(row.hour);
    const total = Math.round(num(row.tokens));
    if (!hour || total <= 0) continue;
    const { provider, model } = identity(row.provider, row.model);
    if (fromFiles.has(provider)) continue;
    if (provider !== "unknown") providersWithTokens.add(provider);
    const projectId = projectFor(row.projectId, row.title);
    const origin = analyticsOrigin(row.origin);
    const estimate = row.reported
      ? { costUsd: 0, unpricedTokens: 0, unsplitTokens: 0 }
      : estimateCost(input.prices, model, total, row);
    if (estimate.costUsd > 0) {
      addCost({
        hour,
        provider,
        model,
        projectId,
        source: "estimated",
        costUsd: estimate.costUsd,
        turns: 0,
      });
    }
    mergeInto(
      tokens,
      [hour, provider, model, projectId ?? "", origin].join("\u0000"),
      {
        hour,
        provider,
        model,
        projectId,
        origin,
        tokens: total,
        cacheReadTokens: Math.min(total, Math.max(0, Math.round(num(row.cacheTokens)))),
        unpricedTokens: estimate.unpricedTokens,
        unsplitTokens: estimate.unsplitTokens,
      },
      (existing, next) => {
        existing.tokens += next.tokens;
        existing.cacheReadTokens += next.cacheReadTokens;
        existing.unpricedTokens += next.unpricedTokens;
        existing.unsplitTokens += next.unsplitTokens;
      },
    );
  }

  for (const row of files?.tokens ?? []) {
    if (row.provider !== "unknown") providersWithTokens.add(row.provider);
  }

  const turns = new Map<string, Mutable<StatsUsageAnalyticsTurnRow>>();
  const providersWithCompletedTurns = new Set<ProviderKind>();
  for (const row of input.turnRows) {
    const hour = hourInstant(row.hour);
    const count = Math.round(num(row.turns));
    if (!hour || count <= 0) continue;
    const { provider, model } = identity(row.provider, row.model);
    if (fromFiles.has(provider)) continue;
    // Only a completed turn proves that a provider reports no usage: a running
    // turn has none yet, and one that failed early may never have emitted any.
    if (provider !== "unknown" && num(row.completedTurns) > 0) {
      providersWithCompletedTurns.add(provider);
    }
    const projectId = projectFor(row.projectId, row.title);
    mergeInto(
      turns,
      [hour, provider, model, projectId ?? ""].join("\u0000"),
      {
        hour,
        provider,
        model,
        projectId,
        turns: count,
        failedTurns: Math.min(count, Math.max(0, Math.round(num(row.failedTurns)))),
      },
      (existing, next) => {
        existing.turns += next.turns;
        existing.failedTurns += next.failedTurns;
      },
    );
  }

  for (const row of input.costRows) {
    const hour = hourInstant(row.hour);
    const costUsd = num(row.costUsd);
    if (!hour || !(costUsd > 0)) continue;
    const { provider, model } = identity(row.provider, row.model);
    if (fromFiles.has(provider)) continue;
    const projectId = projectFor(row.projectId, row.title);
    for (const [index, [name, amount]] of reportedModelCosts(row, model).entries()) {
      addCost({
        hour,
        provider,
        model: recapModelName(provider, name),
        projectId,
        source: "reported",
        costUsd: amount,
        turns: index === 0 ? row.turns : 0,
      });
    }
  }

  return {
    generatedAt: new Date(input.nowMs).toISOString(),
    from: input.window.from,
    to: input.window.to,
    tokens: [...tokens.values(), ...(files?.tokens ?? [])],
    turns: [...turns.values(), ...(files?.turns ?? [])],
    costs: [...costs.values(), ...(files?.costs ?? [])],
    pricing: { status: input.prices.status, fetchedAt: input.prices.fetchedAt },
    scope: input.scope ?? "synara",
    sessionFileProviders: [...(files?.listedProviders ?? [])].toSorted(),
    projects: [
      ...new Map(
        [...projects.values(), ...(files?.projects ?? [])].map((project) => [
          project.projectId,
          project,
        ]),
      ).values(),
    ].toSorted((left, right) => left.title.localeCompare(right.title)),
    unavailableProviders: [...providersWithCompletedTurns]
      .filter((provider) => !providersWithTokens.has(provider))
      .toSorted(),
  };
}

// ── Session files (the "This Mac" scope) ─────────────────────────────

/** A folder Synara knows: a real project (id and title) or a chat container (null). */
export interface ProjectRoot {
  readonly path: string;
  readonly project: StatsUsageAnalyticsProject | null;
}

/** A Claude Code worktree (`<repo>/.claude/worktrees/<name>`) counts as its repo. */
function repoDirectory(cwd: string): string {
  const marker = `${nodePath.sep}.claude${nodePath.sep}worktrees${nodePath.sep}`;
  const index = cwd.indexOf(marker);
  return index > 0 ? cwd.slice(0, index) : cwd;
}

/** The project a session's directory belongs to, else its own folder as a project. */
function projectForDirectory(
  cwd: string,
  roots: ReadonlyArray<ProjectRoot>,
): StatsUsageAnalyticsProject | null {
  if (!cwd) return null;
  let best: ProjectRoot | null = null;
  for (const root of roots) {
    // A chat container can sit at the home folder, so only its own folder is a chat.
    const inside =
      cwd === root.path || (root.project !== null && cwd.startsWith(`${root.path}${nodePath.sep}`));
    if (inside && (!best || root.path.length > best.path.length)) best = root;
  }
  if (best) return best.project;
  // Clones and worktrees of one repo share its folder name, so they count as one.
  const name = nodePath.basename(repoDirectory(cwd));
  return name ? { projectId: `folder:${name}`, title: name } : null;
}

/** Start of the UTC quarter hour, as the SQL rows use (see QUARTER_HOUR). */
function utcHour(timestampMs: number): string {
  const quarter = 15 * 60 * 1000;
  return new Date(Math.floor(timestampMs / quarter) * quarter).toISOString();
}

/** The Synara thread a session file belongs to. */
export interface SessionFileContext {
  readonly project: StatsUsageAnalyticsProject | null;
  readonly origin: StatsUsageAnalyticsOrigin;
}

function mergeClaudeResponse(
  first: TranscriptUsageRecord,
  next: TranscriptUsageRecord,
): TranscriptUsageRecord {
  const a = first.tokens;
  const b = next.tokens;
  const writes = Math.max(
    a.cacheWrite5mTokens + a.cacheWrite1hTokens,
    b.cacheWrite5mTokens + b.cacheWrite1hTokens,
  );
  const oneHour = Math.max(a.cacheWrite1hTokens, b.cacheWrite1hTokens);
  return {
    ...first,
    tokens: {
      inputTokens: Math.max(a.inputTokens, b.inputTokens),
      outputTokens: Math.max(a.outputTokens, b.outputTokens),
      cacheReadTokens: Math.max(a.cacheReadTokens, b.cacheReadTokens),
      cacheWrite5mTokens: writes - oneHour,
      cacheWrite1hTokens: oneHour,
    },
    fast: first.fast || next.fast,
    reportedCostUsd:
      first.reportedCostUsd === null || next.reportedCostUsd === null
        ? (first.reportedCostUsd ?? next.reportedCostUsd)
        : Math.max(first.reportedCostUsd, next.reportedCostUsd),
  };
}

/**
 * Rows for the usage and turns in Claude Code's, Codex's and agy's own session files,
 * de-duplicated across files and priced per response.
 */
export function buildTranscriptRows(input: {
  readonly scan: TranscriptScan;
  readonly window: AnalyticsWindow;
  readonly prices: PriceTable;
  readonly projectRoots: ReadonlyArray<ProjectRoot>;
  /** Per file, the thread it belongs to; such a file's project and origin are its thread's. */
  readonly fileContexts?: ReadonlyArray<SessionFileContext | undefined>;
  /** Providers whose session files add to Synara's rows instead of replacing them. */
  readonly additive?: ReadonlySet<ProviderKind>;
}): SessionFileRows {
  const fromMs = Date.parse(input.window.from);
  const toMs = Date.parse(input.window.to);
  const seen = new Set<string>();
  const claudeResponses = new Map<string, TranscriptUsageRecord>();
  const codexLedgerTurns = new Map<number, Set<string>>();
  for (const [fileIndex, file] of input.scan.files.entries()) {
    for (const row of file) {
      if (row.kind !== "usage" || row.dedupeKey === null) continue;
      if (row.provider === "claudeAgent") {
        // Streamed blocks are cumulative and may be repeated after resume.
        const first = claudeResponses.get(row.dedupeKey);
        claudeResponses.set(row.dedupeKey, first ? mergeClaudeResponse(first, row) : row);
      } else if (row.provider === "codex" && row.codexTurnId) {
        const turns = codexLedgerTurns.get(fileIndex) ?? new Set<string>();
        turns.add(row.codexTurnId);
        codexLedgerTurns.set(fileIndex, turns);
      }
    }
  }
  const projects = new Map<string, StatsUsageAnalyticsProject>();
  const projectByCwd = new Map<string, StatsUsageAnalyticsProject | null>();
  const projectIdFor = (cwd: string): string | null => {
    let project = projectByCwd.get(cwd);
    if (project === undefined) {
      project = projectForDirectory(cwd, input.projectRoots);
      projectByCwd.set(cwd, project);
    }
    if (project && !projects.has(project.projectId)) projects.set(project.projectId, project);
    return project?.projectId ?? null;
  };
  const tokens = new Map<string, Mutable<StatsUsageAnalyticsTokenRow>>();
  const turns = new Map<string, Mutable<StatsUsageAnalyticsTurnRow>>();
  const costs = new Map<string, Mutable<StatsUsageAnalyticsCostRow>>();
  const turnRow = (
    hour: string,
    provider: ProviderKind,
    model: string,
    projectId: string | null,
  ) => {
    const key = [hour, provider, model, projectId ?? ""].join("\u0000");
    let row = turns.get(key);
    if (!row) {
      row = { hour, provider, model, projectId, turns: 0, failedTurns: 0 };
      turns.set(key, row);
    }
    return row;
  };

  for (const [fileIndex, file] of input.scan.files.entries()) {
    const context = input.fileContexts?.[fileIndex];
    if (context?.project && !projects.has(context.project.projectId)) {
      projects.set(context.project.projectId, context.project);
    }
    const projectOf = (cwd: string) =>
      context ? (context.project?.projectId ?? null) : projectIdFor(cwd);
    // A Claude prompt names no model; it takes the model of the response after it.
    type ClaudeTurn = {
      hour: string;
      cwd: string;
      row?: Mutable<StatsUsageAnalyticsTurnRow>;
      failed?: boolean;
    };
    let waiting: ClaudeTurn[] = [];
    let activeClaudeTurn: ClaudeTurn | undefined;
    let lastModel = "unknown";
    const settle = (rawModel: string) => {
      const model = recapModelName("claudeAgent", rawModel);
      for (const turn of waiting) {
        turn.row = turnRow(turn.hour, "claudeAgent", model, projectOf(turn.cwd));
        turn.row.turns += 1;
      }
      waiting = [];
    };
    const ledgerTurns = codexLedgerTurns.get(fileIndex);
    for (const original of file) {
      // A late ledger record supersedes the earlier snapshot in this same turn.
      if (
        original.kind === "usage" &&
        original.provider === "codex" &&
        original.dedupeKey === null &&
        original.codexTurnId &&
        ledgerTurns?.has(original.codexTurnId)
      )
        continue;
      const record =
        original.kind === "usage" && original.provider === "claudeAgent" && original.dedupeKey
          ? (claudeResponses.get(original.dedupeKey) ?? original)
          : original;
      if (record.dedupeKey !== null) {
        if (seen.has(record.dedupeKey)) continue;
        seen.add(record.dedupeKey);
      }
      if (
        record.kind === "usage" &&
        record.provider === "claudeAgent" &&
        record.model === "<synthetic>"
      ) {
        if (record.failed && activeClaudeTurn && !activeClaudeTurn.failed) {
          if (!activeClaudeTurn.row) settle("unknown");
          if (activeClaudeTurn.row) activeClaudeTurn.row.failedTurns += 1;
          activeClaudeTurn.failed = true;
        }
        continue;
      }
      if (record.kind === "usage" && record.model) lastModel = record.model;
      if (record.kind === "usage" && record.provider === "claudeAgent" && waiting.length > 0) {
        settle(record.model || lastModel);
      }
      if (record.kind === "turn" && record.provider === "claudeAgent") {
        activeClaudeTurn =
          record.timestampMs >= fromMs && record.timestampMs < toMs
            ? { hour: utcHour(record.timestampMs), cwd: record.cwd }
            : undefined;
        if (activeClaudeTurn) waiting.push(activeClaudeTurn);
        continue;
      }
      if (record.timestampMs < fromMs || record.timestampMs >= toMs) continue;
      const hour = utcHour(record.timestampMs);
      if (record.kind === "turn") {
        turnRow(
          hour,
          record.provider,
          recapModelName(record.provider, record.model),
          projectOf(record.cwd),
        ).turns += 1;
        continue;
      }
      const model = recapModelName(record.provider, record.model);
      const projectId = projectOf(record.cwd);
      if (record.failed) {
        turnRow(hour, record.provider, model, projectId).failedTurns += 1;
        continue;
      }
      const total = transcriptTokenTotal(record.tokens);
      if (total <= 0) continue;
      const cost = priceTranscriptUsage(input.prices.table, record);
      const tokenKey = [hour, record.provider, model, projectId ?? ""].join("\u0000");
      const origin = context?.origin ?? null;
      const tokenRowKey = `${tokenKey}\u0000${origin ?? ""}`;
      const tokenRow = tokens.get(tokenRowKey) ?? {
        hour,
        provider: record.provider,
        model,
        projectId,
        origin,
        tokens: 0,
        cacheReadTokens: 0,
        unpricedTokens: 0,
        unsplitTokens: 0,
      };
      tokenRow.tokens += total;
      tokenRow.cacheReadTokens += record.tokens.cacheReadTokens;
      if (cost === null) tokenRow.unpricedTokens += total;
      tokens.set(tokenRowKey, tokenRow);
      if (cost !== null && cost > 0) {
        const source = record.reportedCostUsd === null ? "estimated" : "reported";
        const costKey = `${tokenKey}\u0000${source}`;
        const costRow = costs.get(costKey) ?? {
          hour,
          provider: record.provider,
          model,
          projectId,
          source,
          costUsd: 0,
          turns: 0,
        };
        costRow.costUsd += cost;
        costs.set(costKey, costRow);
      }
    }
    if (waiting.length > 0) settle(lastModel);
  }

  // An error can land in an hour whose prompt was in the hour before.
  for (const row of turns.values()) row.turns = Math.max(row.turns, row.failedTurns);
  // Prompts alone do not prove a readable usage history.
  const listed = new Set<ProviderKind>();
  for (const row of tokens.values()) {
    if (row.provider !== "unknown") listed.add(row.provider);
  }
  const kept = <Row extends { readonly provider: ProviderKind | "unknown" }>(
    rows: Iterable<Row>,
  ): Row[] => [...rows].filter((row) => row.provider !== "unknown" && listed.has(row.provider));
  return {
    providers: [...listed].filter((provider) => !input.additive?.has(provider)).toSorted(),
    listedProviders: [...listed].toSorted(),
    tokens: kept(tokens.values()),
    turns: kept(turns.values()),
    costs: kept(costs.values()),
    projects: [...projects.values()],
  };
}

const isAntigravityRow = (row: Pick<TokenHourRow, "provider">) =>
  normalizeProviderKind(row.provider) === "antigravity";

/** The agy conversations behind the Antigravity rows. */
export function antigravityConversationIds(
  tokenRows: ReadonlyArray<TokenHourRow>,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const row of tokenRows) {
    const id = nonEmptyString(row.conversationId ?? null);
    if (id && isAntigravityRow(row)) ids.add(id);
  }
  return ids;
}

/**
 * The "Synara" scope with agy's own counts: rows of Antigravity threads whose
 * conversation this machine has are replaced by that conversation's usage, under the
 * thread's project and its most used origin. Turns stay Synara's own.
 */
export function replaceAntigravityRows(input: {
  readonly tokenRows: ReadonlyArray<TokenHourRow>;
  readonly conversations: ReadonlyMap<string, ReadonlyArray<TranscriptRecord>>;
  readonly window: AnalyticsWindow;
  readonly prices: PriceTable;
}): {
  readonly tokenRows: ReadonlyArray<TokenHourRow>;
  readonly sessionFiles: SessionFileRows;
} {
  // A file has no Synara turn ids. Keep a conversation with a reported cost
  // intact instead of estimating the same requests a second time.
  const reported = antigravityConversationIds(input.tokenRows.filter((row) => row.reported));
  const from = Date.parse(input.window.from);
  const to = Date.parse(input.window.to);
  const usable = new Set<string>();
  for (const [id, file] of input.conversations) {
    if (
      !reported.has(id) &&
      file.some(
        (row) =>
          row.kind === "usage" &&
          !row.failed &&
          row.timestampMs >= from &&
          row.timestampMs < to &&
          transcriptTokenTotal(row.tokens) > 0,
      )
    )
      usable.add(id);
  }
  const kept: TokenHourRow[] = [];
  const threads = new Map<
    string,
    { project: StatsUsageAnalyticsProject | null; origins: Map<StatsUsageAnalyticsOrigin, number> }
  >();
  for (const row of input.tokenRows) {
    const id = nonEmptyString(row.conversationId ?? null);
    if (!id || !isAntigravityRow(row) || !usable.has(id)) {
      kept.push(row);
      continue;
    }
    const thread = threads.get(id) ?? { project: null, origins: new Map() };
    const projectId = nonEmptyString(row.projectId);
    const title = nonEmptyString(row.title);
    if (!thread.project && projectId && title) thread.project = { projectId, title };
    const origin = analyticsOrigin(row.origin);
    thread.origins.set(origin, (thread.origins.get(origin) ?? 0) + Math.max(0, num(row.tokens)));
    threads.set(id, thread);
  }
  const files: Array<ReadonlyArray<TranscriptRecord>> = [];
  const fileContexts: SessionFileContext[] = [];
  for (const [id, thread] of threads) {
    files.push(input.conversations.get(id) ?? []);
    const [origin] = [...thread.origins].reduce((best, entry) =>
      entry[1] > best[1] ? entry : best,
    );
    fileContexts.push({ project: thread.project, origin });
  }
  const rows = buildTranscriptRows({
    scan: { files },
    window: input.window,
    prices: input.prices,
    projectRoots: [],
    fileContexts,
  });
  return {
    tokenRows: kept,
    sessionFiles: {
      providers: [],
      listedProviders: [],
      tokens: rows.tokens,
      turns: [],
      costs: rows.costs,
      projects: rows.projects,
    },
  };
}

/** True when a session-file response needs the price list. */
function scanNeedsPrices(scan: TranscriptScan): boolean {
  return scan.files.some((file) =>
    file.some((record) => record.kind === "usage" && record.reportedCostUsd === null),
  );
}

// ── Service ────────────────────────────────────────────────────────────

export interface UsageAnalyticsQueryShape {
  readonly getUsageAnalytics: (
    input: StatsGetUsageAnalyticsInput,
  ) => Effect.Effect<StatsGetUsageAnalyticsResult, unknown>;
}

export class UsageAnalyticsQuery extends ServiceMap.Service<
  UsageAnalyticsQuery,
  UsageAnalyticsQueryShape
>()("synara/usageAnalyticsStats/UsageAnalyticsQuery") {}

// agy's conversations add to Synara's rows: an account with its own home folder keeps its
// conversations where they are not read, so its chats keep Synara's figure.
const ADDITIVE_SESSION_FILES: ReadonlySet<ProviderKind> = new Set(["antigravity"]);

const NOT_NEEDED: PriceTable = { table: new Map(), status: "unavailable", fetchedAt: null };
const NO_PRICES: UsagePricingSource = { load: async () => NOT_NEEDED };

const NO_SESSION_FILES: TranscriptUsageReader = {
  scan: async () => ({ files: [] }),
};

export const makeUsageAnalyticsQuery = (
  options: {
    readonly now?: () => number;
    readonly pricing?: UsagePricingSource;
    readonly sessionFiles?: TranscriptUsageReader;
  } = {},
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = options.now ?? Date.now;
    const pricing = options.pricing ?? NO_PRICES;
    const sessionFiles = options.sessionFiles ?? NO_SESSION_FILES;

    // Folders Synara knows, to put session-file usage under its projects.
    const queryProjectRoots = () => sql<{
      readonly path: string | null;
      readonly projectId: string;
      readonly title: string | null;
      readonly kind: string | null;
    }>`
      SELECT p.workspace_root AS path, p.project_id AS projectId, p.title AS title, p.kind AS kind
      FROM projection_projects p
      WHERE p.deleted_at IS NULL
      UNION
      SELECT t.worktree_path, p.project_id, p.title, p.kind
      FROM projection_threads t
      JOIN projection_projects p ON p.project_id = t.project_id AND p.deleted_at IS NULL
      WHERE t.worktree_path IS NOT NULL
    `;

    // Same provider/model attribution as the recap's turns: the turn's selection
    // first, then the thread's current selection and session as fallbacks.
    const providerColumn = sql.literal(`
      COALESCE(
        tm.provider,
        CASE WHEN tm.instanceId = s.provider_instance_id THEN s.provider_name ELSE tm.instanceId END,
        CASE WHEN json_valid(th.model_selection_json)
          THEN json_extract(th.model_selection_json, '$.provider') END,
        CASE WHEN json_valid(th.model_selection_json) THEN
          CASE
            WHEN json_extract(th.model_selection_json, '$.instanceId') = s.provider_instance_id
            THEN s.provider_name
            ELSE json_extract(th.model_selection_json, '$.instanceId')
          END
        END,
        s.provider_name
      )
    `);
    const modelColumn = sql.literal(`
      COALESCE(
        tm.model,
        CASE WHEN json_valid(th.model_selection_json)
          THEN json_extract(th.model_selection_json, '$.model') END
      )
    `);
    // Only real projects get a row; per-chat and Studio containers do not rank.
    const realProjectJoin = (projectIdColumn: string) =>
      sql.literal(`
        LEFT JOIN projection_projects p
          ON p.project_id = ${projectIdColumn}
         AND p.kind = 'project'
         AND p.deleted_at IS NULL
      `);

    // Deltas need each thread's full history (see tokenDeltaCtes), so the scope is
    // every thread with token activity in the window and the time filter applies to
    // the computed delta rows. Purged threads count from the deletion archive.
    // Both branches share the turn attribution and Claude resume checks.
    // A non-null costUsd discriminates the reported-cost rows.
    const queryUsage = (window: AnalyticsWindow) => sql<TokenHourRow | CostHourRow>`
      WITH analytics_threads AS (
        SELECT DISTINCT thread_id
        FROM projection_thread_activities
        WHERE kind IN ('context-window.updated', 'turn.completed')
          AND created_at >= ${window.from}
          AND created_at < ${window.to}
      ),
      ${tokenDeltaCtes(sql, { threadIdsQuery: sql`SELECT thread_id FROM analytics_threads` })},
      completed AS (
        SELECT
          a.thread_id AS thread_id,
          a.turn_id AS turn_id,
          a.created_at AS created_at,
          a.sequence AS sequence,
          a.activity_id AS activity_id,
          CASE WHEN json_valid(a.payload_json)
            THEN json_extract(a.payload_json, '$.totalCostUsd') END AS turn_cost,
          CASE WHEN json_valid(a.payload_json)
            THEN json_extract(a.payload_json, '$.cumulativeCostUsd') END AS cumulative_cost,
          CASE WHEN json_valid(a.payload_json)
            THEN json_extract(a.payload_json, '$.provider') END AS payload_provider,
          CASE WHEN json_valid(a.payload_json)
            THEN json_extract(a.payload_json, '$.tokenAccountingVersion') END AS accounting_version,
          CASE WHEN json_valid(a.payload_json) THEN
            CASE WHEN json_type(a.payload_json, '$.modelUsage') = 'object'
              THEN json_extract(a.payload_json, '$.modelUsage') END END AS model_usage
        FROM projection_thread_activities a
        WHERE a.kind = 'turn.completed'
          AND a.thread_id IN (SELECT thread_id FROM analytics_threads)
      ),
      cumulative AS (
        SELECT
          thread_id,
          turn_id,
          created_at,
          cumulative_cost, payload_provider, accounting_version,
          -- Each provider keeps its own running total, so a thread that goes
          -- Cursor → Grok → Cursor compares each total with its own last one.
          LAG(cumulative_cost) OVER (
            PARTITION BY thread_id, COALESCE(payload_provider, '')
            ORDER BY
              CASE WHEN sequence IS NULL THEN 0 ELSE 1 END ASC,
              sequence ASC,
              created_at ASC,
              activity_id ASC
          ) AS previous_cost
        FROM completed
        WHERE typeof(cumulative_cost) IN ('integer', 'real')
      ),
      cost_rows AS (
        SELECT thread_id, turn_id, created_at, turn_cost AS cost, payload_provider, accounting_version, model_usage
        FROM completed
        WHERE typeof(cumulative_cost) NOT IN ('integer', 'real')
          AND typeof(turn_cost) IN ('integer', 'real')
        UNION ALL
        SELECT
          thread_id,
          turn_id,
          created_at,
          CASE
            WHEN previous_cost IS NULL OR cumulative_cost < previous_cost THEN cumulative_cost
            ELSE cumulative_cost - previous_cost
          END,
          payload_provider, accounting_version, NULL
        FROM cumulative
      ),
      -- A completion belongs to the provider that emitted it, even after a
      -- handoff or loss of the turn-start link. Never borrow another provider's model.
      reported_costs AS (
        SELECT c.thread_id, c.turn_id, c.created_at, c.cost, th.project_id,
          COALESCE(c.payload_provider, ${providerColumn}) AS provider,
          CASE
            WHEN tm.turn_id IS NOT NULL AND (c.payload_provider IS NULL OR c.payload_provider = ${providerColumn})
              THEN tm.model
            WHEN tm.turn_id IS NULL AND c.model_usage IS NOT NULL
              THEN (SELECT CASE WHEN COUNT(*) = 1 THEN MAX(key) END FROM json_each(c.model_usage))
          END AS model,
          CASE WHEN COALESCE(c.payload_provider, ${providerColumn}) = 'claudeAgent'
            THEN c.model_usage END AS model_usage
        FROM cost_rows c
        JOIN projection_threads th ON th.thread_id = c.thread_id
        LEFT JOIN turn_model tm ON tm.thread_id = c.thread_id AND tm.turn_id = c.turn_id
        LEFT JOIN projection_thread_sessions s ON s.thread_id = c.thread_id
        LEFT JOIN claude_resumed_first_turns resumed
          ON resumed.thread_id = c.thread_id AND resumed.turn_id = c.turn_id
        WHERE c.cost >= 0 AND (
          COALESCE(c.payload_provider, ${providerColumn}, '') != 'claudeAgent'
          OR (c.accounting_version = 1 AND resumed.turn_id IS NULL)
        )
      ),
      -- Cost belongs to the entire turn, even when it spans several time buckets.
      covered_turns AS (
        SELECT DISTINCT thread_id, turn_id, provider
        FROM reported_costs WHERE turn_id IS NOT NULL
      ),
      -- Historical turns can be missing their start event. Attribute their
      -- tokens using only model evidence from that turn's completion.
      unlinked_completions AS (
        SELECT c.thread_id, c.turn_id, MIN(c.payload_provider) AS provider,
          CASE WHEN COUNT(DISTINCT c.payload_provider) <= 1 AND COUNT(DISTINCT m.key) = 1
            THEN MIN(m.key) END AS model
        FROM completed c
        LEFT JOIN turn_model tm ON tm.thread_id = c.thread_id AND tm.turn_id = c.turn_id
        LEFT JOIN json_each(c.model_usage) m
        WHERE c.turn_id IS NOT NULL AND tm.turn_id IS NULL
        GROUP BY c.thread_id, c.turn_id
      ),
      -- An Antigravity thread's resume cursor is its agy conversation ID: a JSON
      -- string, or an object in older rows (see readAntigravityResumeSessionId).
      agy_conversations AS (
        SELECT
          thread_id,
          CASE json_type(resume_cursor_json)
            WHEN 'text' THEN json_extract(resume_cursor_json, '$')
            WHEN 'object' THEN COALESCE(
              json_extract(resume_cursor_json, '$.sessionId'),
              json_extract(resume_cursor_json, '$.conversationId'),
              json_extract(resume_cursor_json, '$.providerThreadId'),
              json_extract(resume_cursor_json, '$.id')
            )
          END AS conversation_id
        FROM provider_session_runtime
        WHERE provider_name = 'antigravity'
          AND json_valid(resume_cursor_json)
          AND thread_id IN (SELECT thread_id FROM analytics_threads)
      ),
      analytics_token_rows AS (
        SELECT
          r.created_at AS created_at,
          r.dispatch_origin AS origin,
          r.provider AS provider,
          CASE
            WHEN completion.turn_id IS NULL THEN r.model
            WHEN completion.provider IS NULL OR completion.provider = r.provider
              THEN COALESCE(completion.model, 'unknown')
            ELSE 'unknown'
          END AS model,
          t.project_id AS project_id,
          r.tokens AS tokens,
          r.cache_tokens AS cache_tokens,
          r.output_tokens AS output_tokens,
          r.cache_write_tokens AS cache_write_tokens,
          r.split_cache_tokens AS split_cache_tokens,
          agy.conversation_id AS conversation_id,
          NULL AS archived_antigravity_digest,
          0 AS is_archived,
          covered.turn_id IS NOT NULL AS reported,
          CASE WHEN covered.turn_id IS NULL THEN r.prompt_tokens END AS prompt_tokens
        FROM token_delta_rows r
        JOIN projection_threads t ON t.thread_id = r.thread_id
        LEFT JOIN covered_turns covered ON covered.thread_id = r.thread_id
          AND covered.turn_id = r.turn_id AND covered.provider = r.provider
        LEFT JOIN unlinked_completions completion ON completion.thread_id = r.thread_id
          AND completion.turn_id = r.turn_id
        LEFT JOIN agy_conversations agy ON agy.thread_id = r.thread_id
        WHERE r.created_at >= ${window.from} AND r.created_at < ${window.to}
        UNION ALL
        -- The deletion archive keeps totals only, so its cache share is unknown.
        SELECT
          d.created_at,
          'user',
          COALESCE(d.provider, 'unknown'),
          COALESCE(d.model, 'unknown'),
          dt.project_id,
          d.tokens,
          0,
          NULL,
          NULL,
          NULL,
          NULL,
          d.antigravity_session_digest,
          1, 0, NULL
        FROM profile_stats_deleted_tokens d
        LEFT JOIN profile_stats_deleted_threads dt ON dt.thread_id = d.thread_id
        WHERE d.created_at >= ${window.from}
          AND d.created_at < ${window.to}
          AND (COALESCE(d.provider, 'unknown') != 'claudeAgent' OR d.token_accounting_version = 1)
        UNION ALL
        SELECT
          d.created_at, d.dispatch_origin, d.provider, d.model, d.project_id, d.tokens,
          0, NULL, NULL, NULL, NULL, d.antigravity_session_digest, 1, 0, NULL
        FROM usage_analytics_deleted_tokens d
        WHERE d.created_at >= ${window.from} AND d.created_at < ${window.to}
      )
      SELECT
        ${sql.literal(QUARTER_HOUR("r.created_at"))} AS hour,
        r.origin AS origin,
        r.provider AS provider,
        r.model AS model,
        p.project_id AS projectId,
        p.title AS title,
        SUM(r.tokens) AS tokens,
        SUM(r.cache_tokens) AS cacheTokens,
        SUM(CASE WHEN r.output_tokens IS NOT NULL THEN r.tokens ELSE 0 END) AS splitTokens,
        SUM(CASE WHEN r.output_tokens IS NOT NULL THEN COALESCE(r.split_cache_tokens, 0) ELSE 0 END)
          AS splitCacheTokens,
        SUM(COALESCE(r.output_tokens, 0)) AS outputTokens,
        SUM(CASE WHEN r.output_tokens IS NOT NULL THEN COALESCE(r.cache_write_tokens, 0) ELSE 0 END)
          AS cacheWriteTokens,
        r.conversation_id AS conversationId,
        r.archived_antigravity_digest AS archivedAntigravityDigest,
        MAX(CASE WHEN r.is_archived = 1 AND r.provider = 'antigravity'
          AND r.archived_antigravity_digest IS NULL THEN 1 ELSE 0 END) AS hasLegacyAntigravityArchive,
        r.reported AS reported, r.prompt_tokens AS promptTokens,
        NULL AS costUsd, NULL AS turns, NULL AS modelUsage
      FROM analytics_token_rows r
      ${realProjectJoin("r.project_id")}
      GROUP BY hour, r.origin, r.provider, r.model, p.project_id, p.title, r.conversation_id, r.archived_antigravity_digest, r.reported, r.prompt_tokens
      UNION ALL
      SELECT ${sql.literal(QUARTER_HOUR("c.created_at"))}, NULL, c.provider, c.model,
        p.project_id, p.title,
        NULL AS tokens, NULL AS cacheTokens, NULL AS splitTokens, NULL AS splitCacheTokens,
        NULL AS outputTokens, NULL AS cacheWriteTokens, NULL AS conversationId,
        NULL AS archivedAntigravityDigest, NULL AS hasLegacyAntigravityArchive, NULL AS reported,
        NULL AS promptTokens, c.cost, 1, c.model_usage
      FROM reported_costs c
      ${realProjectJoin("c.project_id")}
      WHERE c.created_at >= ${window.from} AND c.created_at < ${window.to} AND c.cost > 0
    `;

    // Turns requested in the window. Subagent (provider-native child) threads are
    // left out: their parent turn already covers that work.
    const queryTurns = (window: AnalyticsWindow) => sql<TurnHourRow>`
      WITH turn_model AS (
        ${turnModelSelectionCte(sql, {
          threadIdsQuery: sql`
            SELECT scoped.thread_id
            FROM projection_turns scoped
            WHERE scoped.turn_id IS NOT NULL
              AND scoped.requested_at >= ${window.from}
              AND scoped.requested_at < ${window.to}
          `,
        })}
      ),
      -- Imported and interrupted turns can lose their turn-start link. The
      -- completion still identifies the provider before a later handoff.
      finished AS (
        SELECT thread_id, turn_id, MAX(json_extract(payload_json, '$.provider')) AS provider,
          CASE WHEN COUNT(*) = 1 AND json_type(payload_json, '$.modelUsage') = 'object'
            THEN (SELECT CASE WHEN COUNT(*) = 1 THEN MAX(key) END
                  FROM json_each(payload_json, '$.modelUsage')) END AS model
        FROM projection_thread_activities
        WHERE kind = 'turn.completed' AND json_valid(payload_json)
          AND created_at >= ${window.from}
          AND turn_id IS NOT NULL
        GROUP BY thread_id, turn_id
      )
      -- Attribute first, then group: grouping by an alias that shares a name with a
      -- joined column would group by that column instead.
      SELECT
        hour,
        provider,
        model,
        projectId,
        title,
        COUNT(*) AS turns,
        SUM(CASE WHEN state = 'error' THEN 1 ELSE 0 END) AS failedTurns,
        SUM(CASE WHEN state = 'completed' THEN 1 ELSE 0 END) AS completedTurns
      FROM (
        SELECT
          ${sql.literal(QUARTER_HOUR("pt.requested_at"))} AS hour,
          COALESCE(f.provider, ${providerColumn}) AS provider,
          CASE WHEN f.turn_id IS NOT NULL THEN f.model ELSE ${modelColumn} END AS model,
          p.project_id AS projectId,
          p.title AS title,
          pt.state AS state
        FROM projection_turns pt
        JOIN projection_threads th ON th.thread_id = pt.thread_id
        LEFT JOIN turn_model tm ON tm.thread_id = pt.thread_id AND tm.turn_id = pt.turn_id
        LEFT JOIN finished f ON tm.turn_id IS NULL AND f.thread_id = pt.thread_id AND f.turn_id = pt.turn_id
        LEFT JOIN projection_thread_sessions s ON s.thread_id = pt.thread_id
        ${realProjectJoin("th.project_id")}
        WHERE pt.turn_id IS NOT NULL
          AND pt.requested_at >= ${window.from}
          AND pt.requested_at < ${window.to}
          AND COALESCE(th.creation_source, '') != 'provider_native'
      )
      GROUP BY hour, provider, model, projectId, title
    `;

    const getUsageAnalytics: UsageAnalyticsQueryShape["getUsageAnalytics"] = (input) =>
      Effect.gen(function* () {
        const window = resolveUsageAnalyticsWindow(input);
        const scope = input.scope ?? "synara";
        if ("error" in window) {
          return yield* Effect.fail(
            new WsRpcError({ message: window.error, code: "INVALID_INPUT", retryable: false }),
          );
        }
        // One transaction so every part reads the same snapshot.
        const rows = yield* sql.withTransaction(
          Effect.all({
            usage: queryUsage(window),
            turnRows: queryTurns(window),
            projectRoots: scope === "mac" ? queryProjectRoots() : Effect.succeed([]),
          }),
        );
        const tokenRows: TokenHourRow[] = [];
        const costRows: CostHourRow[] = [];
        for (const row of rows.usage) {
          if (row.costUsd === null) tokenRows.push(row);
          else costRows.push(row);
        }
        const scan =
          scope === "mac"
            ? yield* Effect.promise(() => sessionFiles.scan(Date.parse(window.from)))
            : null;
        // Synara's Antigravity chats take agy's counts in both scopes.
        const conversationIds = antigravityConversationIds(tokenRows);
        const readConversations = sessionFiles.readAntigravityConversations;
        const conversations =
          conversationIds.size > 0 && readConversations
            ? yield* Effect.promise(() => readConversations(conversationIds))
            : new Map<string, ReadonlyArray<TranscriptRecord>>();

        // The price list is only needed, and only downloaded, when something
        // without a reported cost has tokens to price.
        const prices =
          tokenRows.some((row) => !row.reported && row.splitTokens > 0) ||
          (scan !== null && scanNeedsPrices(scan)) ||
          conversations.size > 0
            ? yield* Effect.promise(() => pricing.load())
            : NOT_NEEDED;
        const projectRoots: ProjectRoot[] = [];
        for (const root of rows.projectRoots) {
          const path = nonEmptyString(root.path);
          const title = nonEmptyString(root.title);
          if (!path) continue;
          projectRoots.push({
            path: nodePath.resolve(path),
            project: root.kind === "project" && title ? { projectId: root.projectId, title } : null,
          });
        }
        const replaced =
          conversations.size > 0
            ? replaceAntigravityRows({
                tokenRows,
                conversations,
                window,
                prices,
              })
            : null;
        let files = replaced?.sessionFiles;
        if (scan) {
          // On this Mac, agy adds the conversations Synara did not start; its own chats
          // are counted above, with Synara's figure where agy has no record of them.
          const archivedDigests = new Set(
            tokenRows.map((row) => row.archivedAntigravityDigest).filter(Boolean),
          );
          // A legacy archive has no session association. In that window keep
          // Synara's historical counts instead of guessing which files overlap.
          const hasLegacyArchive = tokenRows.some((row) => row.hasLegacyAntigravityArchive === 1);
          const others = scan.files.filter((_, index) => {
            const id = scan.sessionIds?.[index];
            return (
              !id ||
              (!hasLegacyArchive &&
                !conversationIds.has(id) &&
                !archivedDigests.has(antigravitySessionDigest(id)))
            );
          });
          const fromScan = buildTranscriptRows({
            scan: { files: others },
            window,
            prices,
            projectRoots,
            additive: ADDITIVE_SESSION_FILES,
          });
          files = replaced
            ? {
                ...fromScan,
                listedProviders: [
                  ...new Set([
                    ...fromScan.listedProviders,
                    ...(replaced.sessionFiles.tokens.length > 0 ? ["antigravity" as const] : []),
                  ]),
                ],
                tokens: [...fromScan.tokens, ...replaced.sessionFiles.tokens],
                costs: [...fromScan.costs, ...replaced.sessionFiles.costs],
                projects: [...fromScan.projects, ...replaced.sessionFiles.projects],
              }
            : fromScan;
        }
        return buildUsageAnalytics({
          window,
          turnRows: rows.turnRows,
          costRows,
          tokenRows: replaced?.tokenRows ?? tokenRows,
          prices,
          nowMs: now(),
          scope,
          ...(files ? { sessionFiles: files } : {}),
        });
      });

    return { getUsageAnalytics } satisfies UsageAnalyticsQueryShape;
  });

export const UsageAnalyticsQueryLive = Layer.effect(
  UsageAnalyticsQuery,
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    return yield* makeUsageAnalyticsQuery({
      pricing: makeUsagePricingSource({ stateDir: config.stateDir }),
      sessionFiles: makeTranscriptUsageReader(
        defaultTranscriptRoots(config.homeDir, config.stateDir),
      ),
    });
  }),
);
