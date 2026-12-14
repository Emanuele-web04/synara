// FILE: antigravityConversationUsage.ts
// Purpose: Reads the usage agy keeps for every request in its own conversation databases
// (~/.gemini/antigravity-cli/conversations/<id>.db), so Usage → Analytics counts what
// Antigravity really processed instead of how much its context grew.
// Layer: server usage reading (read-only SQLite). Rows become TranscriptRecords.
// Exports: readAntigravityConversation, antigravityConversationsDirectory, antigravityRateModel
//
// The databases are agy's own and undocumented: rows hold protobuf messages. The field map,
// the model ID table and the rate-model rules follow t3code's antigravityUsageReader
// (github.com/pingdotgg/t3code, MIT License, Copyright (c) T3 Tools Inc.), checked against
// conversations written by agy 1.5.24. A database this reader does not understand gives no
// records rather than wrong ones.

import { access } from "node:fs/promises";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";

import {
  openReadOnlyDatabase,
  type ReadonlyDatabase,
  readonlyStatement,
} from "./providerUsage/sqlite";
import type { TranscriptRecord, TranscriptTokenCounts } from "./transcriptUsageParsers";

/** Where agy keeps its conversations under a home folder. */
export function antigravityConversationsDirectory(homeDir: string): string {
  return nodePath.join(homeDir, ".gemini", "antigravity-cli", "conversations");
}

// ── Protobuf ─────────────────────────────────────────────────────────────

type FieldValue = number | Uint8Array;
type Fields = ReadonlyMap<number, ReadonlyArray<FieldValue>>;

const EMPTY: Fields = new Map();

/** The fields of one protobuf message. Throws on bytes that are not one. */
function fields(bytes: Uint8Array): Fields {
  let offset = 0;
  const result = new Map<number, FieldValue[]>();
  const varint = (): number => {
    let value = 0;
    for (let shift = 0; shift < 64; shift += 7) {
      const byte = bytes[offset++];
      if (byte === undefined) throw new Error("Truncated protobuf varint");
      // Counts and seconds fit; IDs above 2^53 are never read as numbers.
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    throw new Error("Invalid protobuf varint");
  };
  while (offset < bytes.length) {
    const tag = varint();
    const field = Math.floor(tag / 8);
    const wire = tag % 8;
    if (field === 0) throw new Error("Invalid protobuf field");
    let value: FieldValue;
    if (wire === 0) {
      value = varint();
    } else if (wire === 1 || wire === 2 || wire === 5) {
      const length = wire === 2 ? varint() : wire === 1 ? 8 : 4;
      if (length > bytes.length - offset) throw new Error("Truncated protobuf field");
      value = bytes.subarray(offset, offset + length);
      offset += length;
      if (wire !== 2) continue;
    } else {
      throw new Error("Unsupported protobuf wire type");
    }
    const entries = result.get(field) ?? [];
    entries.push(value);
    result.set(field, entries);
  }
  return result;
}

const numberAt = (message: Fields, field: number): number => {
  const value = message.get(field)?.[0];
  return typeof value === "number" ? value : 0;
};

const bytesAt = (message: Fields, field: number): Uint8Array | undefined => {
  const value = message.get(field)?.[0];
  return value instanceof Uint8Array ? value : undefined;
};

const nested = (message: Fields, field: number): Fields => {
  const bytes = bytesAt(message, field);
  return bytes === undefined ? EMPTY : fields(bytes);
};

const UTF8 = new TextDecoder("utf-8", { fatal: true });

const textAt = (message: Fields, field: number): string => {
  const bytes = bytesAt(message, field);
  if (bytes === undefined) return "";
  try {
    return UTF8.decode(bytes).trim();
  } catch {
    return "";
  }
};

/** A google.protobuf.Timestamp in epoch ms, or null when unset. */
const timestampMs = (message: Fields): number | null => {
  const seconds = numberAt(message, 1);
  return seconds > 0 ? seconds * 1000 + Math.floor(numberAt(message, 2) / 1_000_000) : null;
};

// ── Models ───────────────────────────────────────────────────────────────

// Names for model IDs, for records whose conversation never names its model.
// From t3code, which cross-checked them against ccusage and agent-cost-dashboard.
const MODEL_IDS: Readonly<Record<number, string>> = {
  246: "gemini-2.5-pro",
  312: "gemini-2.5-flash",
  313: "gemini-2.5-flash-thinking",
  329: "gemini-2.5-flash-thinking",
  330: "gemini-2.5-flash-lite",
  281: "claude-sonnet-4",
  282: "claude-sonnet-4",
  290: "claude-opus-4",
  291: "claude-opus-4",
  333: "claude-sonnet-4-5",
  334: "claude-sonnet-4-5",
  340: "claude-haiku-4-5",
  341: "claude-haiku-4-5",
  342: "gpt-oss-120b-medium",
  1016: "gemini-3.1-pro",
  1018: "gemini-3-flash-preview",
  1020: "gemini-3.5-flash-medium",
  1021: "gemini-3.1-flash-image",
  1026: "claude-opus-4-6",
  1035: "claude-sonnet-4-6",
  1036: "gemini-3.1-pro",
  1037: "gemini-3.1-pro",
  1047: "gemini-3-flash-preview",
  1050: "gemini-3.1-flash-lite",
  1071: "gemini-3.6-flash-high",
  1072: "gemini-3.6-flash-medium",
  1073: "gemini-3.6-flash-low",
  1084: "gemini-3-flash-preview",
  1132: "gemini-3.5-flash-high",
  1133: "gemini-3.5-flash-high",
  1187: "gemini-3.5-flash-extra-low",
  1196: "gemini-3.6-flash",
  1266: "gemini-3.6-flash",
  1298: "gemini-3.7-flash-high",
  1299: "gemini-3.7-flash-medium",
  1300: "gemini-3.7-flash-low",
  1301: "gemini-3.7-flash-tiered",
  1318: "gemini-3.8-flash-high",
  1319: "gemini-3.8-flash-medium",
  1320: "gemini-3.8-flash-low",
  1322: "gemini-3.8-flash-tiered",
  1402: "claude-opus-5-5",
  1417: "gemini-4-argon",
  1418: "gemini-4-argon",
  1419: "gemini-4-argon",
  1427: "gemini-4-carbon",
  1437: "gemini-4-carbon",
  1525: "gemini-4-hydrogen",
  1526: "gemini-4-hydrogen",
  1527: "gemini-4-hydrogen",
  1532: "gemini-4-neon",
  1533: "gemini-4-neon",
  1537: "gemini-pro-orchestrator-neon",
  1667: "gemini-pro-orchestrator",
  1669: "gemini-4-hydrogen-orchestrator",
  1681: "gemini-pro-orchestrator-argon",
};

/** The model whose API price a record takes: effort and routing variants share it. */
export function antigravityRateModel(model: string): string {
  const base = model.replace(
    /(?:-(?:extra-low|low|medium|high|tiered|control|thinking|agent|orchestrator|trial|n|r))+$/u,
    "",
  );
  if (/^gemini-3-flash-(?:agent(?:-[ab])?|[ab])$/u.test(model)) return "gemini-3.5-flash";
  if (model === "gemini-3.7-flash-safety-le") return "gemini-3.7-flash";
  if (model === "gemini-pro-orchestrator-neon") return "gemini-4-neon";
  if (model === "gemini-pro-orchestrator-argon" || model === "gemini-pro-orchestrator-g1-pro") {
    return "gemini-4-argon";
  }
  if (model === "gemini-pro-orchestrator") return "gemini-4-carbon";
  // Google's API still lists these under their preview names.
  if (base === "gemini-3.1-pro") return "gemini-3.1-pro-preview";
  return base === "gemini-3-flash" ? "gemini-3-flash-preview" : base;
}

const CONCRETE_MODEL = /^(?:gemini-\d|claude-(?:sonnet|opus|haiku)-\d|gpt-)/u;

/** `Gemini 4 Neon (High)` → `gemini-4-neon-high`. */
export function antigravityUsageModel(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/\s*\(([^)]*)\)\s*$/u, "-$1")
    .replace(/\s+/gu, "-");
  return CONCRETE_MODEL.test(slug) ? slug : name;
}

/** The model a generation names: its ID when concrete, else its display name. */
function generationModel(generation: Fields): string {
  const id = textAt(generation, 19);
  if (CONCRETE_MODEL.test(id)) return id;
  const display = antigravityUsageModel(textAt(generation, 21));
  return CONCRETE_MODEL.test(display) ? display : "";
}

// ── Records ──────────────────────────────────────────────────────────────

// agy's step types (Windsurf's CortexStepType): a message the user sent, and one model
// response. Other steps are tool calls and their results.
const USER_INPUT_STEP = 14;
const STEP_PAGE_ROWS = 256;
// Generation rows can hold megabytes of context, so they are read one at a time.
const GENERATION_PAGE_ROWS = 1;
// Generations read to name the models a conversation used, newest first.
const MAX_GENERATIONS_FOR_NAMES = 32;

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

interface Usage {
  readonly modelId: number;
  readonly tokens: TranscriptTokenCounts;
  /** agy's response ID: one response is one record, retries included. */
  readonly responseId: string;
}

/** The usage of one request (agy's ModelUsageStats), or null when it holds no tokens. */
function readUsage(message: Fields): Usage | null {
  const tokens: TranscriptTokenCounts = {
    inputTokens: numberAt(message, 2),
    cacheReadTokens: numberAt(message, 5),
    cacheWrite5mTokens: numberAt(message, 4),
    cacheWrite1hTokens: 0,
    // Thinking and response tokens, when the total is not reported.
    outputTokens: Math.max(numberAt(message, 3), numberAt(message, 9) + numberAt(message, 10)),
  };
  const total =
    tokens.inputTokens + tokens.cacheReadTokens + tokens.cacheWrite5mTokens + tokens.outputTokens;
  if (total <= 0) return null;
  return {
    modelId: numberAt(message, 1),
    tokens,
    responseId: textAt(message, 11) || textAt(message, 12) || textAt(message, 7),
  };
}

/** The request's usage, then a usage per retry. */
function usagesOf(message: Fields, usageField: number, retryField: number): Usage[] {
  const usages: Usage[] = [];
  const primary = bytesAt(message, usageField);
  if (primary) {
    const usage = readUsage(fields(primary));
    if (usage) usages.push(usage);
  }
  for (const retry of message.get(retryField) ?? []) {
    if (!(retry instanceof Uint8Array)) continue;
    const retryUsage = bytesAt(fields(retry), 2);
    const usage = retryUsage ? readUsage(fields(retryUsage)) : null;
    if (usage) usages.push(usage);
  }
  return usages;
}

interface Row {
  readonly rowId: number;
  readonly idx: number;
  readonly stepType: number;
  readonly data: Uint8Array | null;
}

function asRow(value: unknown): Row | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Record<string, unknown>;
  const rowId = Number(row.row_id);
  const idx = Number(row.idx);
  if (!Number.isFinite(rowId) || !Number.isFinite(idx)) return null;
  return {
    rowId,
    idx,
    stepType: Number(row.step_type ?? 0),
    data: row.data instanceof Uint8Array ? row.data : null,
  };
}

/** Every row of a query paged by rowid, yielding between pages. */
async function* pagedRows(
  database: ReadonlyDatabase,
  query: string,
  pageRows: number,
): AsyncGenerator<Row> {
  const statement = readonlyStatement(database, query);
  let after = Number.MIN_SAFE_INTEGER;
  for (;;) {
    const page = statement.all(after, pageRows);
    for (const value of page) {
      const row = asRow(value);
      if (row) yield row;
    }
    if (page.length < pageRows) return;
    const last = asRow(page[page.length - 1]);
    if (!last) return;
    after = last.rowId;
    await yieldToEventLoop();
  }
}

/** The folder the conversation worked in, from its first workspace. */
function workspaceOf(database: ReadonlyDatabase): {
  readonly cwd: string;
  readonly startedAtMs: number | null;
} {
  try {
    const row = readonlyStatement(database, "SELECT data FROM trajectory_metadata_blob").get() as
      | { data?: unknown }
      | undefined;
    if (!(row?.data instanceof Uint8Array)) return { cwd: "", startedAtMs: null };
    const metadata = fields(row.data);
    const uri = textAt(nested(metadata, 1), 1);
    let cwd = "";
    try {
      cwd = uri.startsWith("file:") ? fileURLToPath(uri) : "";
    } catch {
      cwd = "";
    }
    return { cwd, startedAtMs: timestampMs(nested(metadata, 2)) };
  } catch {
    return { cwd: "", startedAtMs: null };
  }
}

interface PendingUsage {
  readonly timestampMs: number | null;
  readonly usage: Usage;
  readonly key: string;
}

interface ConversationInput {
  readonly path: string;
  /** When the file last changed, for records that carry no time of their own. */
  readonly fallbackTimestampMs: number;
}

/**
 * The usage and user turns in one agy conversation database. Null when it cannot be read;
 * an empty list when it is not a conversation (agy's own search index sits next to them).
 */
export async function readAntigravityConversation(
  input: ConversationInput,
): Promise<ReadonlyArray<TranscriptRecord> | null> {
  // agy keeps its conversations in WAL mode and removes the log when it closes one. While
  // agy writes, the log holds the newest requests, so the reader goes through SQLite's
  // locks; otherwise it reads the file as it is and creates nothing in agy's folder.
  const writing = await access(`${input.path}-wal`).then(
    () => true,
    () => false,
  );
  if (writing) {
    const live = await readConversationDatabase(input, false);
    if (live !== null) return live;
  }
  return readConversationDatabase(input, true);
}

async function readConversationDatabase(
  input: ConversationInput,
  immutable: boolean,
): Promise<ReadonlyArray<TranscriptRecord> | null> {
  const conversationId = nodePath.basename(input.path, ".db");
  let database: ReadonlyDatabase;
  try {
    database = await openReadOnlyDatabase(input.path, { immutable });
  } catch {
    return null;
  }
  try {
    const tables = new Set(
      readonlyStatement(database, "SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => String((row as { name?: unknown }).name)),
    );
    if (!tables.has("steps")) return [];
    const workspace = tables.has("trajectory_metadata_blob")
      ? workspaceOf(database)
      : { cwd: "", startedAtMs: null };

    const turns: Array<{ idx: number; timestampMs: number | null; before: number }> = [];
    const usages: PendingUsage[] = [];
    for await (const row of pagedRows(
      database,
      "SELECT rowid AS row_id, idx, step_type, metadata AS data FROM steps WHERE rowid > ? ORDER BY rowid LIMIT ?",
      STEP_PAGE_ROWS,
    )) {
      if (row.data === null) continue;
      let metadata: Fields;
      try {
        metadata = fields(row.data);
      } catch {
        continue;
      }
      const at = timestampMs(nested(metadata, 8)) ?? timestampMs(nested(metadata, 1));
      if (row.stepType === USER_INPUT_STEP) {
        turns.push({ idx: row.idx, timestampMs: at, before: usages.length });
        continue;
      }
      let stepUsages: Usage[];
      try {
        stepUsages = usagesOf(metadata, 9, 28);
      } catch {
        continue;
      }
      for (const [retry, usage] of stepUsages.entries()) {
        usages.push({
          timestampMs: at,
          usage,
          key: usage.responseId || `${conversationId}:${row.idx}:${retry}`,
        });
      }
    }

    // Older agy versions keep usage only with the generations.
    const fromGenerations = usages.length === 0;
    const names = new Map<number, string>();
    if (tables.has("gen_metadata")) {
      const needed = new Set(usages.map((entry) => entry.usage.modelId));
      let read = 0;
      for await (const row of pagedRows(
        database,
        "SELECT rowid AS row_id, idx, 0 AS step_type, data FROM gen_metadata WHERE rowid > ? ORDER BY rowid LIMIT ?",
        GENERATION_PAGE_ROWS,
      )) {
        if (row.data === null) continue;
        let generation: Fields;
        try {
          generation = nested(fields(row.data), 1);
        } catch {
          continue;
        }
        const model = generationModel(generation);
        const usageBytes = bytesAt(generation, 4);
        const modelId =
          numberAt(generation, 3) || (usageBytes ? numberAt(fields(usageBytes), 1) : 0);
        if (model && modelId > 0 && !names.has(modelId)) names.set(modelId, model);
        if (fromGenerations) {
          const at = timestampMs(nested(nested(generation, 9), 4));
          try {
            for (const [retry, usage] of usagesOf(generation, 4, 17).entries()) {
              usages.push({
                timestampMs: at,
                usage,
                key: usage.responseId || `${conversationId}:gen:${row.idx}:${retry}`,
              });
            }
          } catch {
            continue;
          }
          continue;
        }
        read += 1;
        if ([...needed].every((id) => names.has(id)) || read >= MAX_GENERATIONS_FOR_NAMES) break;
      }
    }

    const modelOf = (modelId: number) => names.get(modelId) ?? MODEL_IDS[modelId] ?? "unknown";
    const fallback = workspace.startedAtMs ?? input.fallbackTimestampMs;
    const records: TranscriptRecord[] = [];
    // Generation-only databases do not have a step-level usage offset. Match
    // timestamped responses to the prompt interval and leave ambiguous turns unknown.
    const datedGenerations = fromGenerations
      ? usages
          .flatMap((entry) =>
            entry.timestampMs === null ? [] : [{ at: entry.timestampMs, usage: entry.usage }],
          )
          .toSorted((left, right) => left.at - right.at)
      : [];
    for (const [index, turn] of turns.entries()) {
      let modelId = usages[turn.before]?.usage.modelId;
      if (fromGenerations) {
        modelId = undefined;
        if (turn.timestampMs !== null) {
          const start = turn.timestampMs;
          const end = turns[index + 1]?.timestampMs ?? Infinity;
          let lo = 0;
          let hi = datedGenerations.length;
          while (lo < hi) {
            const mid = Math.floor((lo + hi) / 2);
            if (datedGenerations[mid]!.at < start) lo = mid + 1;
            else hi = mid;
          }
          const next = datedGenerations[lo];
          if (next && next.at < end) modelId = next.usage.modelId;
        }
      }
      records.push({
        kind: "turn",
        provider: "antigravity",
        timestampMs: turn.timestampMs ?? fallback,
        model: modelId === undefined ? "unknown" : modelOf(modelId),
        cwd: workspace.cwd,
        dedupeKey: `antigravity-turn:${conversationId}:${turn.idx}:${index}`,
      });
    }
    const recorded = new Set<string>();
    for (const entry of usages) {
      // agy sometimes lists one response under two steps.
      if (recorded.has(entry.key)) continue;
      recorded.add(entry.key);
      const model = modelOf(entry.usage.modelId);
      records.push({
        kind: "usage",
        provider: "antigravity",
        timestampMs: entry.timestampMs ?? fallback,
        model,
        priceModel: antigravityRateModel(model),
        cwd: workspace.cwd,
        tokens: entry.usage.tokens,
        reportedCostUsd: null,
        fast: false,
        failed: false,
        dedupeKey: `antigravity:${entry.key}`,
      });
    }
    return records.toSorted((left, right) => left.timestampMs - right.timestampMs);
  } catch {
    return null;
  } finally {
    try {
      database.close();
    } catch {
      // A failed close leaves nothing to undo.
    }
  }
}
