// FILE: providerUsageSnapshot.ts
// Purpose: Read provider-specific local usage archives for recent usage snapshots.

import { createHash, type Hash } from "node:crypto";
import type { Dirent, Stats } from "node:fs";
import fs from "node:fs/promises";
import nodePath from "node:path";

import type {
  ProviderKind,
  ServerGetProviderUsageSnapshotInput,
  ServerGetProviderUsageSnapshotResult,
  ServerProviderUsageLimit,
  ServerProviderUsageLine,
} from "@synara/contracts";
import { Effect } from "effect";

import { ServerConfig } from "./config";
import { readCodexCumulativeTokens } from "./transcriptUsageParsers";

const LOOKBACK_DAYS = 30;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const LOOKBACK_7D_MS = 7 * ONE_DAY_MS;
const LOOKBACK_30D_MS = LOOKBACK_DAYS * ONE_DAY_MS;
const USAGE_CACHE_TTL_MS = 30_000;
// Keep enough recent archives to make the 30d summary materially different from 7d
// for heavy local usage without scanning the full historical archive every refresh.
const MAX_RECENT_USAGE_FILES = 2_000;
const PROVIDER_USAGE_FILE_READ_CONCURRENCY = 16;
const CODEX_SESSION_READ_CHUNK_BYTES = 64 * 1024;
const MAX_CODEX_SESSION_LINE_BYTES = 1024 * 1024;
// Recent-window accounting reads past the last record. Bound both a single
// archive and the combined read so refresh and shutdown remain predictable.
const MAX_CODEX_SESSION_SCAN_BYTES = 64 * 1024 * 1024;
const MAX_CODEX_SNAPSHOT_SCAN_BYTES = 128 * 1024 * 1024;
const CODEX_TOKEN_COUNT_BYTES = Buffer.from('"token_count"');
const MAX_CLAUDE_TRANSCRIPT_LINE_BYTES = 1024 * 1024;
// Reads reuse one buffer of this size per transcript. A month of transcripts can be
// gigabytes, and a fresh buffer per read left that much garbage behind each snapshot.
const CLAUDE_TRANSCRIPT_READ_CHUNK_BYTES = 64 * 1024;
// Both Claude samplers read a `usage` object (`message.usage` or `toolUseResult.usage`).
// Claude Code writes transcripts with JSON.stringify, which emits that key verbatim, so
// a record without these bytes yields no sample. Most transcript bytes are tool output
// and prompts (over 90% of a measured 4 GB month). Testing the raw bytes first spares
// decoding and parsing them only to discard the result, which was most of the backend's
// allocation in the first minute after launch.
const CLAUDE_USAGE_KEY_BYTES = Buffer.from('"usage"');
// Usage samples kept across refreshes in the per-transcript cache. A sample plus its
// dedupe key costs roughly 200 bytes, so this bounds the cache near 20 MB. Newest
// transcripts are retained first; transcripts past the cap are re-read on every
// refresh instead of retained, which only costs time, never correctness.
const MAX_CACHED_CLAUDE_USAGE_SAMPLES = 100_000;

type UsageSnapshot = Exclude<ServerGetProviderUsageSnapshotResult, null>;

interface CachedUsageSnapshot {
  expiresAtMs: number;
  value: ServerGetProviderUsageSnapshotResult;
  pending: Promise<ServerGetProviderUsageSnapshotResult> | null;
}

interface CodexSessionSummary {
  timestampMs: number;
  totalTokens: number;
  limits: ReadonlyArray<ServerProviderUsageLimit>;
}

type CodexTokenCount = Omit<CodexSessionSummary, "totalTokens"> & {
  totalTokens: number | undefined;
};

interface ClaudeUsageSample {
  sessionId: string;
  timestampMs: number;
  totalTokens: number;
  model: string | null;
}

interface ClaudeTranscriptFile {
  readonly path: string;
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
}

/**
 * What one transcript contributed on its last read. `offset` sits just past the last
 * newline that was parsed, so a later read resumes there when the transcript has only
 * grown. A final record without its newline yet is parsed into `tailSamples` for the
 * current snapshot but not committed, and is read again once it is complete.
 */
interface ClaudeTranscriptCacheEntry {
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
  readonly offset: number;
  readonly prefixDigest: string;
  readonly lineCount: number;
  readonly samples: ReadonlyArray<ClaudeUsageSample>;
  readonly tailSamples: ReadonlyArray<ClaudeUsageSample>;
  readonly seenKeys: ReadonlySet<string>;
}

const usageSnapshotCache = new Map<string, CachedUsageSnapshot>();
// Entries are replaced, never mutated, so overlapping refreshes cannot corrupt them.
const claudeTranscriptCache = new Map<string, ClaudeTranscriptCacheEntry>();
const EMPTY_KEYS: ReadonlySet<string> = new Set();
// Archive reads are plain promises that outlive the request that started them. A first
// snapshot on a heavy user's machine reads for several seconds, and those reads kept a
// backend that was asked to quit alive until they finished.
let usageScanController = new AbortController();

/**
 * Server shutdown: abandons in-flight usage archive reads and refuses new ones. Their
 * partial results are neither cached nor returned. The controller stays aborted on
 * purpose: a usage request that reaches the server while it is shutting down would
 * otherwise start a fresh multi-second read that holds the process open, which is what
 * the cancellation exists to prevent.
 */
export function stopProviderUsageScans(): void {
  usageScanController.abort();
}

/** Server start: allows reads again in a process where an earlier server stopped them. */
export function resumeProviderUsageScans(): void {
  if (usageScanController.signal.aborted) {
    usageScanController = new AbortController();
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asNonNegativeNumber(value: unknown): number | undefined {
  const parsed = asFiniteNumber(value);
  return parsed !== undefined && parsed >= 0 ? parsed : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function parseTimestampMs(value: unknown): number | null {
  if (typeof value !== "string" || value.trim().length === 0) {
    return null;
  }
  const timestampMs = Date.parse(value);
  return Number.isFinite(timestampMs) ? timestampMs : null;
}

function toIsoString(timestampMs: number): string {
  return new Date(timestampMs).toISOString();
}

function formatCompactNumber(value: number): string {
  const absoluteValue = Math.abs(value);
  if (absoluteValue < 1_000) {
    return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(value);
  }
  return new Intl.NumberFormat(undefined, {
    notation: "compact",
    maximumFractionDigits: absoluteValue < 1_000_000 ? 1 : 0,
  }).format(value);
}

function formatTokenValue(tokens: number): string {
  return `${formatCompactNumber(tokens)} tokens`;
}

function formatRecentSessionsSubtitle(sessionCount: number): string | undefined {
  if (sessionCount <= 0) {
    return undefined;
  }
  return `${new Intl.NumberFormat(undefined).format(sessionCount)} recent ${sessionCount === 1 ? "session" : "sessions"}`;
}

async function safeReadDir(path: string): Promise<ReadonlyArray<Dirent>> {
  try {
    return await fs.readdir(path, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function safeStat(path: string): Promise<Stats | null> {
  try {
    return await fs.stat(path);
  } catch {
    return null;
  }
}

// Bounds archive reads so a cold stats load does useful parallel work without
// flooding the filesystem with thousands of simultaneous readFile calls.
export async function mapWithConcurrency<T, R>(
  items: ReadonlyArray<T>,
  concurrency: number,
  mapper: (item: T) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const results: Array<{ index: number; value: R }> = [];
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        signal?.throwIfAborted();
        const index = nextIndex;
        nextIndex += 1;
        if (index >= items.length) {
          return;
        }
        const item = items[index];
        if (item === undefined) {
          continue;
        }
        results.push({ index, value: await mapper(item) });
      }
    }),
  );

  return results.toSorted((left, right) => left.index - right.index).map((entry) => entry.value);
}

async function listRecentFiles(
  paths: ReadonlyArray<string>,
  signal?: AbortSignal,
): Promise<ReadonlyArray<string>> {
  const filesWithStats = await mapWithConcurrency(
    paths,
    PROVIDER_USAGE_FILE_READ_CONCURRENCY,
    async (path) => ({
      path,
      mtimeMs: (await safeStat(path))?.mtimeMs ?? 0,
    }),
    signal,
  );

  return filesWithStats
    .toSorted((left, right) => right.mtimeMs - left.mtimeMs)
    .slice(0, MAX_RECENT_USAGE_FILES)
    .map((entry) => entry.path);
}

function buildUsageLines(input: {
  tokens24h: number;
  tokens7d: number;
  tokens30d: number;
  sessions24h: number;
  sessions7d: number;
  sessions30d: number;
}): ReadonlyArray<ServerProviderUsageLine> {
  return [
    {
      label: "24h",
      value: formatTokenValue(input.tokens24h),
      ...(formatRecentSessionsSubtitle(input.sessions24h)
        ? { subtitle: formatRecentSessionsSubtitle(input.sessions24h) }
        : {}),
    },
    {
      label: "7d",
      value: formatTokenValue(input.tokens7d),
      ...(formatRecentSessionsSubtitle(input.sessions7d)
        ? { subtitle: formatRecentSessionsSubtitle(input.sessions7d) }
        : {}),
    },
    {
      label: "30d",
      value: formatTokenValue(input.tokens30d),
      ...(formatRecentSessionsSubtitle(input.sessions30d)
        ? { subtitle: formatRecentSessionsSubtitle(input.sessions30d) }
        : {}),
    },
  ];
}

function normalizeCodexUsageLimits(value: unknown): ReadonlyArray<ServerProviderUsageLimit> {
  const rateLimits = asRecord(value);
  if (!rateLimits) {
    return [];
  }

  const parseLimit = (
    label: string,
    source: Record<string, unknown> | null,
  ): ServerProviderUsageLimit | null => {
    if (!source) {
      return null;
    }

    const usedPercent = asNonNegativeNumber(source.used_percent ?? source.usedPercent);
    const windowDurationMins = asNonNegativeNumber(source.window_minutes ?? source.windowMinutes);
    const resetsAt =
      asString(source.resets_at ?? source.resetsAt) ??
      asString(source.next_reset_at ?? source.nextResetAt);
    if (usedPercent === undefined && windowDurationMins === undefined && !resetsAt) {
      return null;
    }

    return {
      window: label,
      ...(usedPercent !== undefined ? { usedPercent } : {}),
      ...(windowDurationMins !== undefined ? { windowDurationMins } : {}),
      ...(resetsAt ? { resetsAt } : {}),
    };
  };

  const primary = parseLimit("5h", asRecord(rateLimits.primary));
  const secondary = parseLimit("Weekly", asRecord(rateLimits.secondary));

  return [primary, secondary].filter((limit): limit is ServerProviderUsageLimit => limit !== null);
}

async function listRecentCodexSessionFiles(
  sessionsRoot: string,
  nowMs: number,
  signal?: AbortSignal,
): Promise<ReadonlyArray<string>> {
  const now = new Date(nowMs);
  const candidates: string[] = [];

  for (let offset = 0; offset <= LOOKBACK_DAYS; offset += 1) {
    signal?.throwIfAborted();
    const current = new Date(now);
    current.setDate(now.getDate() - offset);
    const dayDir = nodePath.join(
      sessionsRoot,
      `${current.getFullYear()}`,
      `${String(current.getMonth() + 1).padStart(2, "0")}`,
      `${String(current.getDate()).padStart(2, "0")}`,
    );
    const entries = await safeReadDir(dayDir);
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        candidates.push(nodePath.join(dayDir, entry.name));
      }
    }
  }

  return listRecentFiles(candidates, signal);
}

async function readFileRange(
  handle: Awaited<ReturnType<typeof fs.open>>,
  position: number,
  length: number,
): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length);
  let bytesRead = 0;
  while (bytesRead < length) {
    const result = await handle.read(buffer, bytesRead, length - bytesRead, position + bytesRead);
    if (result.bytesRead === 0) {
      break;
    }
    bytesRead += result.bytesRead;
  }
  return buffer.subarray(0, bytesRead);
}

function parseCodexTokenCount(line: Buffer): CodexTokenCount | null {
  if (!line.includes(CODEX_TOKEN_COUNT_BYTES)) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(line.toString("utf8"));
  } catch {
    return null;
  }

  const record = asRecord(parsed);
  if (!record || record.type !== "event_msg") {
    return null;
  }

  const payload = asRecord(record.payload);
  if (!payload || payload.type !== "token_count") {
    return null;
  }

  const timestampMs = parseTimestampMs(record.timestamp ?? payload.timestamp);
  if (timestampMs === null) {
    return null;
  }

  return {
    timestampMs,
    totalTokens: readCodexCumulativeTokens(payload),
    limits: normalizeCodexUsageLimits(payload.rate_limits ?? payload.rateLimits),
  };
}

/** Visits token counts newest first. Returns true only when the start of the file was read. */
async function scanCodexTokenCounts(
  path: string,
  visit: (entry: CodexTokenCount) => boolean,
  {
    maxBytes = Infinity,
    budget,
    signal,
  }: { maxBytes?: number; budget?: { remainingBytes: number }; signal?: AbortSignal } = {},
): Promise<boolean> {
  signal?.throwIfAborted();
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try {
    handle = await fs.open(path, "r");
  } catch {
    return false;
  }

  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - maxBytes);
    let position = size;
    let partialLine = Buffer.alloc(0);
    let skippingOversizedLine = false;

    while (position > start) {
      signal?.throwIfAborted();
      const length = Math.min(
        CODEX_SESSION_READ_CHUNK_BYTES,
        position - start,
        budget?.remainingBytes ?? Infinity,
      );
      if (length === 0) return false;
      // Reserve the read before yielding so the concurrent scans share one cap.
      if (budget) budget.remainingBytes -= length;
      position -= length;
      const bytes = await readFileRange(handle, position, length);
      signal?.throwIfAborted();
      let lineEnd = bytes.length;

      for (let index = bytes.length - 1; index >= 0; index -= 1) {
        if (bytes[index] !== 0x0a) {
          continue;
        }

        const linePrefix = bytes.subarray(index + 1, lineEnd);
        if (skippingOversizedLine) {
          skippingOversizedLine = false;
        } else {
          const lineLength = linePrefix.length + partialLine.length;
          if (lineLength <= MAX_CODEX_SESSION_LINE_BYTES) {
            const entry = parseCodexTokenCount(
              partialLine.length === 0
                ? linePrefix
                : Buffer.concat([linePrefix, partialLine], lineLength),
            );
            if (entry && visit(entry)) {
              return false;
            }
          }
        }

        partialLine = Buffer.alloc(0);
        lineEnd = index;
      }

      if (skippingOversizedLine) {
        continue;
      }

      const linePrefix = bytes.subarray(0, lineEnd);
      const lineLength = linePrefix.length + partialLine.length;
      if (lineLength > MAX_CODEX_SESSION_LINE_BYTES) {
        partialLine = Buffer.alloc(0);
        skippingOversizedLine = true;
        continue;
      }
      partialLine = Buffer.concat([linePrefix, partialLine], lineLength);
    }

    if (start > 0) return false;
    if (!skippingOversizedLine) {
      const entry = parseCodexTokenCount(partialLine);
      if (entry) visit(entry);
    }
    return true;
  } catch {
    signal?.throwIfAborted();
    return false;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export async function readCodexSessionSummary(path: string): Promise<CodexSessionSummary | null> {
  let summary: CodexSessionSummary | null = null;
  await scanCodexTokenCounts(path, (entry) => {
    summary = { ...entry, totalTokens: entry.totalTokens ?? 0 };
    return true;
  });
  return summary;
}

function readClaudeTotalTokens(value: unknown): number {
  const usage = asRecord(value);
  if (!usage) {
    return 0;
  }

  const inputTokens =
    (asNonNegativeNumber(usage.input_tokens) ?? 0) +
    (asNonNegativeNumber(usage.cache_creation_input_tokens) ?? 0) +
    (asNonNegativeNumber(usage.cache_read_input_tokens) ?? 0);
  const outputTokens = asNonNegativeNumber(usage.output_tokens) ?? 0;
  return asNonNegativeNumber(usage.total_tokens) ?? inputTokens + outputTokens;
}

function readClaudeAssistantSample(input: {
  record: Record<string, unknown>;
  fallbackKey: string;
}): { dedupeKey: string; sample: ClaudeUsageSample } | null {
  if (input.record.type !== "assistant") {
    return null;
  }

  const message = asRecord(input.record.message);
  const usage = asRecord(message?.usage);
  const totalTokens = readClaudeTotalTokens(usage);
  const timestampMs = parseTimestampMs(input.record.timestamp);
  if (!usage || totalTokens <= 0 || timestampMs === null) {
    return null;
  }

  const sessionId = asString(input.record.sessionId) ?? input.fallbackKey;
  const model = asString(message?.model) ?? null;
  const dedupeKey =
    `${sessionId}:assistant:` +
    (asString(input.record.requestId) ??
      asString(message?.id) ??
      asString(input.record.uuid) ??
      input.fallbackKey);

  return {
    dedupeKey,
    sample: {
      sessionId,
      timestampMs,
      totalTokens,
      model,
    },
  };
}

function readClaudeToolResultSample(input: {
  record: Record<string, unknown>;
  fallbackKey: string;
}): { dedupeKey: string; sample: ClaudeUsageSample } | null {
  const toolUseResult = asRecord(input.record.toolUseResult);
  const usage = asRecord(toolUseResult?.usage);
  const totalTokens = readClaudeTotalTokens(usage);
  const timestampMs = parseTimestampMs(input.record.timestamp);
  if (!toolUseResult || !usage || totalTokens <= 0 || timestampMs === null) {
    return null;
  }

  const sessionId = asString(input.record.sessionId) ?? input.fallbackKey;
  const dedupeKey =
    `${sessionId}:tool-result:` +
    (asString(input.record.uuid) ??
      asString(toolUseResult.agentId) ??
      asString(input.record.requestId) ??
      input.fallbackKey);

  return {
    dedupeKey,
    sample: {
      sessionId,
      timestampMs,
      totalTokens,
      model: null,
    },
  };
}

// Claude Code stores transcripts under `<CLAUDE_CONFIG_DIR>/projects`, defaulting to
// `~/.claude/projects`. Honor the override so the Profile reads the SAME transcripts
// the active Claude provider does (the adapter inherits `process.env`).
export function resolveClaudeProjectsRoot(homeDir: string, env = process.env): string {
  const configDir = env.CLAUDE_CONFIG_DIR?.trim();
  return nodePath.join(configDir || nodePath.join(homeDir, ".claude"), "projects");
}

async function listRecentClaudeTranscriptFiles(
  projectsRoot: string,
  nowMs: number,
  signal?: AbortSignal,
  maxFiles: number = MAX_RECENT_USAGE_FILES,
): Promise<ReadonlyArray<ClaudeTranscriptFile>> {
  const candidates: string[] = [];
  const projectEntries = await safeReadDir(projectsRoot);

  for (const projectEntry of projectEntries) {
    signal?.throwIfAborted();
    if (!projectEntry.isDirectory()) {
      continue;
    }

    const projectDir = nodePath.join(projectsRoot, projectEntry.name);
    const transcriptEntries = await safeReadDir(projectDir);
    for (const transcriptEntry of transcriptEntries) {
      if (transcriptEntry.isFile() && transcriptEntry.name.endsWith(".jsonl")) {
        candidates.push(nodePath.join(projectDir, transcriptEntry.name));
      }
    }
  }

  // A transcript last written before the 30d window holds no sample inside it, so it
  // is not opened at all.
  const cutoffMs = nowMs - LOOKBACK_30D_MS;
  const files = await mapWithConcurrency(
    candidates,
    PROVIDER_USAGE_FILE_READ_CONCURRENCY,
    async (path): Promise<ClaudeTranscriptFile | null> => {
      const stats = await safeStat(path);
      return stats && stats.isFile() && stats.mtimeMs >= cutoffMs
        ? { path, ino: stats.ino, size: stats.size, mtimeMs: stats.mtimeMs }
        : null;
    },
    signal,
  );

  return files
    .filter((file): file is ClaudeTranscriptFile => file !== null)
    .toSorted((left, right) => right.mtimeMs - left.mtimeMs)
    .slice(0, maxFiles);
}

type FileHandle = Awaited<ReturnType<typeof fs.open>>;

interface ClaudeTranscriptScan {
  // Samples from newline-terminated records, with the dedupe keys they claimed.
  readonly samples: ClaudeUsageSample[];
  readonly dedupeKeys: ReadonlyArray<string>;
  // Samples from a final record that has no newline yet.
  readonly tailSamples: ClaudeUsageSample[];
  readonly nextOffset: number;
  readonly prefixDigest: string;
  readonly nextLineIndex: number;
  readonly complete: boolean;
}

/**
 * Claude transcripts are unbounded: a long-running session writes hundreds of megabytes
 * into one file, and a snapshot reads PROVIDER_USAGE_FILE_READ_CONCURRENCY of them at
 * once. Reading one into a string costs its full size in the heap plus a second copy for
 * the line split, so a few large transcripts are enough to exhaust old space and abort the
 * backend. Read fixed-size chunks into one reused buffer and cap individual records so
 * malformed or tool-heavy lines cannot recreate the same problem inside a line reader.
 *
 * Scans bytes [start, end) and reports the offset just past the last newline, the same
 * append-tail contract as `readAppendedLines` in claudeWorkflowRuntime.ts. That helper
 * reads the whole appended range into one string and skips files over 5 MB, so it cannot
 * serve unbounded transcripts; this reads in chunks instead.
 */
async function scanClaudeTranscript(input: {
  readonly handle: FileHandle;
  readonly path: string;
  readonly start: number;
  readonly end: number;
  readonly lineIndex: number;
  readonly seenKeys: ReadonlySet<string>;
  readonly prefixHash?: Hash;
  readonly signal?: AbortSignal | undefined;
}): Promise<ClaudeTranscriptScan> {
  const samples: ClaudeUsageSample[] = [];
  const tailSamples: ClaudeUsageSample[] = [];
  const newKeys = new Set<string>();
  // JSON.parse allocates a fresh copy of every session id and model name; share one.
  const strings = new Map<string, string>();
  const intern = (value: string): string => {
    const existing = strings.get(value);
    if (existing !== undefined) {
      return existing;
    }
    strings.set(value, value);
    return value;
  };
  let lineChunks: Buffer[] = [];
  let lineBytes = 0;
  let lineIndex = input.lineIndex;
  let nextOffset = input.start;
  let skippingOversizedLine = false;
  let complete = true;
  const hash = input.prefixHash ?? createHash("sha256");
  let completePrefixHash = hash.copy();

  const collectLine = (line: Buffer, index: number, terminated: boolean): void => {
    if (line.length === 0 || line.indexOf(CLAUDE_USAGE_KEY_BYTES) === -1) {
      return;
    }
    const contents = line.toString("utf8");
    if (!contents.trim()) {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(contents);
    } catch {
      return;
    }

    const record = asRecord(parsed);
    if (!record) {
      return;
    }

    const fallbackKey = `${input.path}:${index}`;
    for (const candidate of [
      readClaudeAssistantSample({ record, fallbackKey }),
      readClaudeToolResultSample({ record, fallbackKey }),
    ]) {
      if (
        !candidate ||
        input.seenKeys.has(candidate.dedupeKey) ||
        newKeys.has(candidate.dedupeKey)
      ) {
        continue;
      }
      const sample: ClaudeUsageSample = {
        sessionId: intern(candidate.sample.sessionId),
        timestampMs: candidate.sample.timestampMs,
        totalTokens: candidate.sample.totalTokens,
        model: candidate.sample.model === null ? null : intern(candidate.sample.model),
      };
      if (terminated) {
        newKeys.add(candidate.dedupeKey);
        samples.push(sample);
      } else {
        tailSamples.push(sample);
      }
    }
  };

  // `retain` copies a piece that must outlive the read buffer: the unfinished record at
  // the end of a read, which the next read overwrites.
  const appendLineChunk = (chunk: Buffer, retain = false): void => {
    if (skippingOversizedLine || chunk.length === 0) {
      return;
    }
    if (lineBytes + chunk.length > MAX_CLAUDE_TRANSCRIPT_LINE_BYTES) {
      lineChunks = [];
      lineBytes = 0;
      skippingOversizedLine = true;
      return;
    }
    lineChunks.push(retain ? Buffer.from(chunk) : chunk);
    lineBytes += chunk.length;
  };

  const finishLine = (): void => {
    if (!skippingOversizedLine) {
      // collectLine reads the bytes synchronously, so a line inside one read chunk
      // can be a view of that chunk instead of a copy.
      collectLine(
        lineChunks.length === 1 ? lineChunks[0]! : Buffer.concat(lineChunks, lineBytes),
        lineIndex,
        true,
      );
    }
    lineChunks = [];
    lineBytes = 0;
    lineIndex += 1;
    skippingOversizedLine = false;
  };

  if (input.end > input.start) {
    const buffer = Buffer.allocUnsafe(
      Math.min(CLAUDE_TRANSCRIPT_READ_CHUNK_BYTES, input.end - input.start),
    );
    let position = input.start;
    try {
      while (position < input.end) {
        if (input.signal?.aborted) {
          complete = false;
          break;
        }
        const { bytesRead } = await input.handle.read(
          buffer,
          0,
          Math.min(buffer.length, input.end - position),
          position,
        );
        if (bytesRead === 0) {
          break;
        }
        const chunk = buffer.subarray(0, bytesRead);
        // Commit a digest only through the last complete record. A partial tail
        // is parsed again later and must not become part of the cached prefix.
        const lastNewline = chunk.lastIndexOf(0x0a);
        if (lastNewline >= 0) {
          hash.update(chunk.subarray(0, lastNewline + 1));
          completePrefixHash = hash.copy();
          hash.update(chunk.subarray(lastNewline + 1));
        } else {
          hash.update(chunk);
        }
        let lineStart = 0;
        for (
          let index = chunk.indexOf(0x0a);
          index !== -1;
          index = chunk.indexOf(0x0a, lineStart)
        ) {
          appendLineChunk(chunk.subarray(lineStart, index));
          finishLine();
          lineStart = index + 1;
          nextOffset = position + lineStart;
        }
        appendLineChunk(chunk.subarray(lineStart), true);
        position += bytesRead;
      }

      // Match readFile/split behavior for a final record that has not been newline-terminated.
      if (complete && lineBytes > 0 && !skippingOversizedLine) {
        collectLine(Buffer.concat(lineChunks, lineBytes), lineIndex, false);
      }
    } catch {
      // A transcript that vanishes or fails partway through yields what was read by then,
      // which is the same outcome as a truncated archive. It is not cached.
      complete = false;
    }
  }

  return {
    samples,
    dedupeKeys: [...newKeys],
    tailSamples,
    nextOffset,
    prefixDigest: completePrefixHash.digest("hex"),
    nextLineIndex: lineIndex,
    complete,
  };
}

function cachedClaudeSamples(entry: ClaudeTranscriptCacheEntry): ReadonlyArray<ClaudeUsageSample> {
  return entry.tailSamples.length === 0 ? entry.samples : entry.samples.concat(entry.tailSamples);
}

// Growth and inode identity cannot distinguish append from an in-place rewrite.
// Verify the committed prefix in bounded chunks before reusing parsed samples;
// unchanged transcripts still take the metadata-only cache path below.
async function hashClaudeTranscriptPrefix(
  handle: FileHandle,
  offset: number,
  signal?: AbortSignal,
): Promise<Hash | null> {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(Math.min(CLAUDE_TRANSCRIPT_READ_CHUNK_BYTES, offset));
  let position = 0;
  while (position < offset) {
    if (signal?.aborted) return null;
    const { bytesRead } = await handle.read(
      buffer,
      0,
      Math.min(buffer.length, offset - position),
      position,
    );
    if (bytesRead === 0) return null;
    hash.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
  }
  return hash;
}

export async function readClaudeUsageSamples(
  path: string,
): Promise<ReadonlyArray<ClaudeUsageSample>> {
  let handle: FileHandle;
  try {
    handle = await fs.open(path, "r");
  } catch {
    return [];
  }
  try {
    const { size } = await handle.stat();
    const scan = await scanClaudeTranscript({
      handle,
      path,
      start: 0,
      end: size,
      lineIndex: 0,
      seenKeys: EMPTY_KEYS,
    });
    return scan.tailSamples.length === 0 ? scan.samples : scan.samples.concat(scan.tailSamples);
  } catch {
    return [];
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * Reads a transcript through the per-file cache: unchanged files are not opened, grown
 * files are parsed from the stored offset only, and shrunk, replaced, or rewritten
 * files are parsed from the start.
 */
async function readCachedClaudeUsageSamples(
  file: ClaudeTranscriptFile,
  signal?: AbortSignal,
): Promise<ReadonlyArray<ClaudeUsageSample>> {
  const cached = claudeTranscriptCache.get(file.path);
  if (
    cached &&
    cached.ino === file.ino &&
    cached.size === file.size &&
    cached.mtimeMs === file.mtimeMs
  ) {
    return cachedClaudeSamples(cached);
  }

  let handle: FileHandle;
  try {
    handle = await fs.open(file.path, "r");
  } catch {
    claudeTranscriptCache.delete(file.path);
    return [];
  }

  try {
    const stats = await handle.stat();
    let base: ClaudeTranscriptCacheEntry | null = null;
    let prefixHash: Hash | undefined;
    if (cached && cached.ino === stats.ino && stats.size > cached.size) {
      const candidateHash = await hashClaudeTranscriptPrefix(handle, cached.offset, signal);
      if (candidateHash?.copy().digest("hex") === cached.prefixDigest) {
        base = cached;
        prefixHash = candidateHash;
      }
    }
    const scan = await scanClaudeTranscript({
      handle,
      path: file.path,
      start: base?.offset ?? 0,
      end: stats.size,
      lineIndex: base?.lineCount ?? 0,
      seenKeys: base?.seenKeys ?? EMPTY_KEYS,
      ...(prefixHash ? { prefixHash } : {}),
      signal,
    });

    let seenKeys: ReadonlySet<string> = new Set(scan.dedupeKeys);
    if (base) {
      const merged = new Set(base.seenKeys);
      for (const key of scan.dedupeKeys) {
        merged.add(key);
      }
      seenKeys = merged;
    }
    const entry: ClaudeTranscriptCacheEntry = {
      ino: stats.ino,
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      offset: scan.nextOffset,
      prefixDigest: scan.prefixDigest,
      lineCount: scan.nextLineIndex,
      samples: base ? base.samples.concat(scan.samples) : scan.samples,
      tailSamples: scan.tailSamples,
      seenKeys,
    };
    if (scan.complete) {
      claudeTranscriptCache.set(file.path, entry);
    } else {
      claudeTranscriptCache.delete(file.path);
    }
    return cachedClaudeSamples(entry);
  } catch {
    claudeTranscriptCache.delete(file.path);
    return [];
  } finally {
    await handle.close().catch(() => undefined);
  }
}

// Drops transcripts that fell out of the listing, then keeps the newest transcripts
// until MAX_CACHED_CLAUDE_USAGE_SAMPLES is reached.
function pruneClaudeTranscriptCache(files: ReadonlyArray<ClaudeTranscriptFile>): void {
  const retainedPaths = new Set<string>();
  let retainedSamples = 0;
  for (const file of files) {
    const entry = claudeTranscriptCache.get(file.path);
    if (!entry) {
      continue;
    }
    const sampleCount = entry.samples.length + entry.tailSamples.length;
    if (retainedSamples + sampleCount > MAX_CACHED_CLAUDE_USAGE_SAMPLES) {
      continue;
    }
    retainedSamples += sampleCount;
    retainedPaths.add(file.path);
  }
  for (const path of claudeTranscriptCache.keys()) {
    if (!retainedPaths.has(path)) {
      claudeTranscriptCache.delete(path);
    }
  }
}

/** Usage samples from every Claude transcript written in the last 30 days. */
export async function readRecentClaudeUsageSamples(
  projectsRoot: string,
  nowMs: number = Date.now(),
  signal?: AbortSignal,
): Promise<ReadonlyArray<ClaudeUsageSample>> {
  const transcriptFiles = await listRecentClaudeTranscriptFiles(projectsRoot, nowMs, signal);
  const samplesByFile = await mapWithConcurrency(
    transcriptFiles,
    PROVIDER_USAGE_FILE_READ_CONCURRENCY,
    (file) => readCachedClaudeUsageSamples(file, signal),
    signal,
  );
  // A cancelled read is partial: report nothing rather than undercount.
  signal?.throwIfAborted();
  pruneClaudeTranscriptCache(transcriptFiles);
  return samplesByFile.flat();
}

async function loadCodexUsageSnapshot(
  sessionsRoot: string,
  signal: AbortSignal,
): Promise<UsageSnapshot | null> {
  const nowMs = Date.now();
  const sessionFiles = await listRecentCodexSessionFiles(sessionsRoot, nowMs, signal);
  if (sessionFiles.length === 0) {
    return null;
  }

  const cutoff24h = nowMs - ONE_DAY_MS;
  const cutoff7d = nowMs - LOOKBACK_7D_MS;
  const cutoff30d = nowMs - LOOKBACK_30D_MS;
  const budget = { remainingBytes: MAX_CODEX_SNAPSHOT_SCAN_BYTES };
  const sessionSummaries = (
    await mapWithConcurrency(
      sessionFiles,
      PROVIDER_USAGE_FILE_READ_CONCURRENCY,
      async (path) => {
        let latest: CodexTokenCount | undefined;
        let newer: { timestampMs: number; totalTokens: number } | undefined;
        let tokens24h = 0;
        let tokens7d = 0;
        let tokens30d = 0;
        const addDelta = (timestampMs: number, tokens: number) => {
          if (tokens <= 0) return;
          if (timestampMs >= cutoff24h) tokens24h += tokens;
          if (timestampMs >= cutoff7d) tokens7d += tokens;
          tokens30d += tokens;
        };
        const readAll = await scanCodexTokenCounts(
          path,
          (entry) => {
            if (entry.timestampMs > nowMs) return false;
            latest ??= entry;
            // A quota-only update supplies no baseline for the running total.
            if (entry.totalTokens === undefined) return false;
            if (newer) {
              addDelta(newer.timestampMs, newer.totalTokens - entry.totalTokens);
            }
            if (entry.timestampMs < cutoff30d) {
              // This total gives the most recent baseline before every window.
              newer = undefined;
              return true;
            }
            newer = { timestampMs: entry.timestampMs, totalTokens: entry.totalTokens };
            return false;
          },
          { maxBytes: MAX_CODEX_SESSION_SCAN_BYTES, budget, signal },
        );
        // Count the initial total only when no earlier event could have been
        // skipped by the scan budget. A bounded suffix contains deltas only.
        if (readAll && newer) addDelta(newer.timestampMs, newer.totalTokens);
        return latest ? { latest, tokens24h, tokens7d, tokens30d } : null;
      },
      signal,
    )
  ).filter((summary) => summary !== null);
  signal.throwIfAborted();

  if (sessionSummaries.length === 0) {
    return null;
  }

  const latestSummary = sessionSummaries.reduce((latest, current) =>
    current.latest.timestampMs > latest.latest.timestampMs ? current : latest,
  ).latest;

  return {
    provider: "codex",
    updatedAt: toIsoString(latestSummary.timestampMs),
    limits: latestSummary.limits,
    usageLines: buildUsageLines({
      tokens24h: sessionSummaries.reduce((total, summary) => total + summary.tokens24h, 0),
      tokens7d: sessionSummaries.reduce((total, summary) => total + summary.tokens7d, 0),
      tokens30d: sessionSummaries.reduce((total, summary) => total + summary.tokens30d, 0),
      sessions24h: sessionSummaries.filter((summary) => summary.tokens24h > 0).length,
      sessions7d: sessionSummaries.filter((summary) => summary.tokens7d > 0).length,
      sessions30d: sessionSummaries.filter((summary) => summary.tokens30d > 0).length,
    }),
    source: "codex-session-archive",
  };
}

async function loadClaudeUsageSnapshot(
  projectsRoot: string,
  signal: AbortSignal,
): Promise<UsageSnapshot | null> {
  const nowMs = Date.now();
  const usageSamples = await readRecentClaudeUsageSamples(projectsRoot, nowMs, signal);
  if (usageSamples.length === 0) {
    return null;
  }

  const cutoff24h = nowMs - ONE_DAY_MS;
  const cutoff7d = nowMs - LOOKBACK_7D_MS;
  const cutoff30d = nowMs - LOOKBACK_30D_MS;
  const recent24h = usageSamples.filter((sample) => sample.timestampMs >= cutoff24h);
  const recent7d = usageSamples.filter((sample) => sample.timestampMs >= cutoff7d);
  const recent30d = usageSamples.filter((sample) => sample.timestampMs >= cutoff30d);
  const latestSample = usageSamples.reduce((latest, current) =>
    current.timestampMs > latest.timestampMs ? current : latest,
  );

  return {
    provider: "claudeAgent",
    updatedAt: toIsoString(latestSample.timestampMs),
    limits: [],
    usageLines: buildUsageLines({
      tokens24h: recent24h.reduce((total, sample) => total + sample.totalTokens, 0),
      tokens7d: recent7d.reduce((total, sample) => total + sample.totalTokens, 0),
      tokens30d: recent30d.reduce((total, sample) => total + sample.totalTokens, 0),
      sessions24h: new Set(recent24h.map((sample) => sample.sessionId)).size,
      sessions7d: new Set(recent7d.map((sample) => sample.sessionId)).size,
      sessions30d: new Set(recent30d.map((sample) => sample.sessionId)).size,
    }),
    source: "claude-project-transcripts",
  };
}

interface LocalUsageSource {
  provider: ProviderKind;
  homeDir: string;
  homePath?: string;
  env?: NodeJS.ProcessEnv;
}

async function getCachedProviderUsageSnapshot(
  input: LocalUsageSource,
): Promise<ServerGetProviderUsageSnapshotResult> {
  if (input.provider !== "codex" && input.provider !== "claudeAgent") return null;
  const env = input.env ?? process.env;
  const archiveRoot =
    input.provider === "codex"
      ? nodePath.join(
          input.homePath?.trim() ||
            env.CODEX_HOME?.trim() ||
            nodePath.join(input.homeDir, ".codex"),
          "sessions",
        )
      : resolveClaudeProjectsRoot(input.homeDir, env);
  // Resolve once so the cache lookup and filesystem read use the same account root.
  const cacheKey = JSON.stringify([input.provider, archiveRoot]);
  const nowMs = Date.now();
  const existing = usageSnapshotCache.get(cacheKey);

  if (existing && existing.expiresAtMs > nowMs) {
    return existing.value;
  }
  if (existing?.pending) {
    return existing.pending;
  }

  const { signal } = usageScanController;
  if (signal.aborted) {
    // The server is shutting down: answer from what is cached and start nothing.
    return existing?.value ?? null;
  }
  const load = input.provider === "codex" ? loadCodexUsageSnapshot : loadClaudeUsageSnapshot;
  const pending: Promise<ServerGetProviderUsageSnapshotResult> = load(archiveRoot, signal)
    .catch(() => null)
    .then((value) => {
      if (signal.aborted) {
        // Keep what was cached before this read instead of a partial result.
        if (usageSnapshotCache.get(cacheKey)?.pending === pending) {
          usageSnapshotCache.set(cacheKey, {
            expiresAtMs: existing?.expiresAtMs ?? 0,
            value: existing?.value ?? null,
            pending: null,
          });
        }
        return existing?.value ?? null;
      }
      usageSnapshotCache.set(cacheKey, {
        expiresAtMs: Date.now() + USAGE_CACHE_TTL_MS,
        value,
        pending: null,
      });
      return value;
    });

  usageSnapshotCache.set(cacheKey, {
    expiresAtMs: existing?.expiresAtMs ?? 0,
    value: existing?.value ?? null,
    pending,
  });

  return pending;
}

export const getProviderUsageSnapshot = Effect.fn(function* (
  input: ServerGetProviderUsageSnapshotInput,
) {
  const serverConfig = yield* ServerConfig;
  return yield* Effect.tryPromise({
    try: () =>
      getCachedProviderUsageSnapshot({
        provider: input.provider,
        homeDir: serverConfig.homeDir,
        ...(input.homePath ? { homePath: input.homePath } : {}),
      }),
    catch: () => null,
  });
});

// Reused by the live-usage batch (providerUsage/index.ts) to enrich live snapshots with the
// locally-derived 24h/7d/30d token-total lines for providers that keep on-disk archives.
export async function loadLocalProviderUsageLines(
  input: LocalUsageSource,
): Promise<ReadonlyArray<ServerProviderUsageLine>> {
  try {
    const snapshot = await getCachedProviderUsageSnapshot(input);
    return snapshot?.usageLines ?? [];
  } catch {
    return [];
  }
}
