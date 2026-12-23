import nodePath from "node:path";

import type { StatsUsageAnalyticsPricingStatus } from "@synara/contracts";
import { downloadJsonDocument, makeRemoteJsonDocumentSource } from "./remoteJsonDocument";
import { type TranscriptUsageRecord, transcriptPromptTokens } from "./transcriptUsageParsers";

export const LITELLM_PRICES_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;
const RETRY_AFTER_MS = 15 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024;
const MIN_PRICED_MODELS = 100;

export interface Rates {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cacheWrite1h: number;
}

export interface ModelRate extends Rates {
  readonly tiers: ReadonlyArray<{ readonly aboveTokens: number; readonly rates: Rates }>;
  readonly fastMultiplier: number;
}

export type RateTable = ReadonlyMap<string, ModelRate>;

export interface PricedTokens {
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function bareName(key: string): string {
  const slash = key.lastIndexOf("/");
  return slash === -1 ? key : key.slice(slash + 1);
}

function sameRate(left: ModelRate, right: ModelRate): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

const TIER_KEY = /^(.+)_above_(\d+)k_tokens$/u;

function readRates(
  key: string,
  field: (name: string) => number | null,
  base?: Rates,
): Rates | null {
  const input = field("input_cost_per_token") ?? base?.input ?? null;
  const output = field("output_cost_per_token") ?? base?.output ?? null;
  if (input === null || output === null) return null;
  const cacheWrite = field("cache_creation_input_token_cost") ?? base?.cacheWrite ?? input;
  return {
    input,
    output,
    cacheRead: field("cache_read_input_token_cost") ?? base?.cacheRead ?? input,
    cacheWrite,
    // Anthropic bills 1-hour cache writes at twice the input rate.
    cacheWrite1h:
      field("cache_creation_input_token_cost_above_1hr") ??
      base?.cacheWrite1h ??
      (bareName(key).startsWith("claude") ? input * 2 : cacheWrite),
  };
}

function parseEntry(key: string, entry: Record<string, unknown>): ModelRate | null {
  const base = readRates(key, (name) => finite(entry[name]));
  if (!base) return null;
  const tierFields = new Map<number, Map<string, number>>();
  for (const [name, value] of Object.entries(entry)) {
    const match = TIER_KEY.exec(name);
    const rate = finite(value);
    if (!match || rate === null) continue;
    const threshold = Number(match[2]) * 1000;
    const fields = tierFields.get(threshold) ?? new Map<string, number>();
    fields.set(match[1]!, rate);
    tierFields.set(threshold, fields);
  }
  const tiers = [...tierFields.entries()]
    .toSorted(([left], [right]) => left - right)
    .flatMap(([aboveTokens, fields]) => {
      const rates = readRates(key, (name) => fields.get(name) ?? null, base);
      return rates ? [{ aboveTokens, rates }] : [];
    });
  const fast = finite(record(entry.provider_specific_entry)?.fast);
  return { ...base, tiers, fastMultiplier: fast !== null && fast > 0 ? fast : 1 };
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

export function parseRateTable(document: unknown): RateTable {
  const table = new Map<string, ModelRate>();
  if (typeof document !== "object" || document === null) return table;
  for (const [name, raw] of Object.entries(document as Record<string, unknown>)) {
    if (typeof raw !== "object" || raw === null) continue;
    const key = name.trim().toLowerCase();
    const rate = key ? parseEntry(key, raw as Record<string, unknown>) : null;
    if (rate) table.set(key, rate);
  }
  const aliases = new Map<string, ModelRate | null>();
  for (const [key, rate] of table) {
    const alias = bareName(key);
    if (!alias || alias === key || table.has(alias)) continue;
    const held = aliases.get(alias);
    if (held === undefined) aliases.set(alias, rate);
    else if (held !== null && !sameRate(held, rate)) aliases.set(alias, null);
  }
  for (const [alias, rate] of aliases) if (rate) table.set(alias, rate);
  return table;
}

const UNPRICEABLE = new Set(["<synthetic>", "synthetic", "opus", "sonnet", "haiku", "fable"]);

export function lookupRate(table: RateTable, model: string): ModelRate | null {
  let key = model.trim().toLowerCase();
  const bracket = key.indexOf("[");
  if (bracket !== -1) key = key.slice(0, bracket);
  if (!key || UNPRICEABLE.has(bareName(key))) return null;
  // A dated snapshot falls back to the undated name; a Gemini model priced differently by resellers uses Google's own gemini/ entry.
  const undated = key.replace(/-\d{8}$/u, "");
  return (
    table.get(key) ??
    table.get(undated) ??
    (undated.startsWith("gemini-") ? table.get(`gemini/${undated}`) : undefined) ??
    null
  );
}

function ratesForPrompt(rate: ModelRate, prompt: number | null): Rates {
  let rates: Rates = rate;
  if (prompt !== null) {
    for (const tier of rate.tiers) if (prompt > tier.aboveTokens) rates = tier.rates;
  }
  return rates;
}

export function priceTokens(
  table: RateTable,
  model: string,
  tokens: PricedTokens,
  promptTokens: number | null = null,
): number | null {
  const modelRate = lookupRate(table, model);
  if (!modelRate) return null;
  const rate = ratesForPrompt(modelRate, promptTokens);
  return (
    tokens.inputTokens * rate.input +
    tokens.cacheReadTokens * rate.cacheRead +
    tokens.cacheWriteTokens * rate.cacheWrite +
    tokens.outputTokens * rate.output
  );
}

export function priceTranscriptUsage(
  table: RateTable,
  usage: TranscriptUsageRecord,
): number | null {
  if (usage.reportedCostUsd !== null) return usage.reportedCostUsd;
  const rate = lookupRate(table, usage.priceModel ?? usage.model);
  if (!rate) return null;
  const rates = ratesForPrompt(rate, transcriptPromptTokens(usage.tokens));
  const tokens = usage.tokens;
  const cost =
    tokens.inputTokens * rates.input +
    tokens.cacheReadTokens * rates.cacheRead +
    tokens.cacheWrite5mTokens * rates.cacheWrite +
    tokens.cacheWrite1hTokens * rates.cacheWrite1h +
    tokens.outputTokens * rates.output;
  return cost * (usage.fast ? rate.fastMultiplier : 1);
}

export interface PriceTable {
  readonly table: RateTable;
  readonly status: StatsUsageAnalyticsPricingStatus;
  readonly fetchedAt: string | null;
}

export interface UsagePricingSource {
  readonly load: () => Promise<PriceTable>;
}

function parseUsableRateTable(document: unknown): RateTable | null {
  const table = parseRateTable(document);
  return table.size < MIN_PRICED_MODELS ? null : table;
}

export function makeUsagePricingSource(options: {
  readonly stateDir: string;
  readonly fetchDocument?: () => Promise<unknown>;
  readonly now?: () => number;
}): UsagePricingSource {
  const source = makeRemoteJsonDocumentSource({
    filePath: nodePath.join(options.stateDir, "usage-pricing", "litellm-prices.json"),
    fetchDocument:
      options.fetchDocument ??
      (() =>
        downloadJsonDocument({
          url: LITELLM_PRICES_URL,
          timeoutMs: FETCH_TIMEOUT_MS,
          maxBytes: MAX_DOCUMENT_BYTES,
        })),
    parse: parseUsableRateTable,
    refreshAfterMs: REFRESH_AFTER_MS,
    retryAfterMs: RETRY_AFTER_MS,
    ...(options.now ? { now: options.now } : {}),
  });
  return {
    load: async () => {
      const document = await source.load();
      return {
        table: document.value ?? new Map(),
        status: document.status,
        fetchedAt: document.fetchedAt,
      };
    },
  };
}
