// FILE: transcriptUsage.ts
// Purpose: Reads the usage and turns Claude Code, Codex and Antigravity keep in their own
// session files (~/.claude/projects, ~/.codex/sessions, agy's conversation databases) for
// Usage → Analytics' "This Mac" scope, with a per-file cache: unchanged files are not
// opened again and grown session files are read from where the last read stopped.
// Layer: server usage reading (node:fs). Parsing lives in transcriptUsageParsers.ts and
// antigravityConversationUsage.ts.

import type { Dirent, Stats } from "node:fs";
import fs from "node:fs/promises";
import nodePath from "node:path";

import {
  antigravityConversationsDirectory,
  readAntigravityConversation,
} from "./antigravityConversationUsage";
import { mapWithConcurrency, resolveClaudeProjectsRoot } from "./providerUsageSnapshot";
import {
  claudeLineMightMatter,
  codexLineMightMatter,
  type CodexTranscriptState,
  initialCodexTranscriptState,
  parseClaudeTranscriptLine,
  parseCodexTranscriptLine,
  type TranscriptProvider,
  type TranscriptRecord,
} from "./transcriptUsageParsers";

const FILE_READ_CONCURRENCY = 8;
const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;
// A longer line is skipped. Usage and prompt lines are small; giant lines are
// tool output.
const MAX_LINE_BYTES = 16 * 1024 * 1024;
// Bytes before the resume point that must still match for a grown file to be
// read from there; a rotated or rewritten file changes them.
const GUARD_BYTES = 64;
// Records kept across reads. Past this, older files are read again on the next
// request, which costs time, never correctness.
const MAX_CACHED_RECORDS = 400_000;

export interface TranscriptRoot {
  readonly provider: TranscriptProvider;
  readonly path: string;
  /** Managed account homes inside this flavor’s state directory. */
  readonly accountHomes?: boolean;
}

/**
 * Claude Code's projects folder, Codex's session folders and agy's conversations under
 * this home, including the Claude and agy homes Synara keeps for other accounts.
 */
export function defaultTranscriptRoots(
  homeDir: string,
  stateDir?: string,
): ReadonlyArray<TranscriptRoot> {
  const codexHome = process.env.CODEX_HOME?.trim() || nodePath.join(homeDir, ".codex");
  return [
    { provider: "claudeAgent", path: resolveClaudeProjectsRoot(homeDir) },
    { provider: "codex", path: nodePath.join(codexHome, "sessions") },
    { provider: "codex", path: nodePath.join(codexHome, "archived_sessions") },
    { provider: "antigravity", path: antigravityConversationsDirectory(homeDir) },
    ...(stateDir
      ? [
          {
            provider: "claudeAgent" as const,
            path: nodePath.join(stateDir, "provider-homes", "claude"),
            accountHomes: true,
          },
          {
            provider: "antigravity" as const,
            path: nodePath.join(stateDir, "provider-homes", "gemini"),
            accountHomes: true,
          },
        ]
      : []),
  ];
}

interface TranscriptFile {
  readonly provider: TranscriptProvider;
  readonly path: string;
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
  /** Antigravity: the database and its write-ahead log, which holds the newest rows. */
  readonly fingerprint: string;
}

interface CachedTranscript {
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
  /** Just past the last newline read; a grown file resumes here. */
  readonly offset: number;
  readonly guardHash: number;
  readonly guardLength: number;
  readonly codexState: CodexTranscriptState | null;
  readonly records: ReadonlyArray<TranscriptRecord>;
  /** Records from a last line without its newline yet; read again next time. */
  readonly tailRecords: ReadonlyArray<TranscriptRecord>;
}

export interface TranscriptScan {
  /** Records per file, in path order, not yet de-duplicated across files. */
  readonly files: ReadonlyArray<ReadonlyArray<TranscriptRecord>>;
  /** Per file, the agy conversation ID; null for other providers' files. */
  readonly sessionIds?: ReadonlyArray<string | null>;
}

export interface TranscriptUsageReader {
  /** Records from every session file written at or after `sinceMs`. */
  readonly scan: (sinceMs: number) => Promise<TranscriptScan>;
  /** Records of the agy conversations with these IDs that exist on this machine. */
  readonly readAntigravityConversations?: (
    conversationIds: ReadonlySet<string>,
  ) => Promise<ReadonlyMap<string, ReadonlyArray<TranscriptRecord>>>;
}

function fnv1a(bytes: Buffer): number {
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

async function readDirectory(path: string): Promise<ReadonlyArray<Dirent> | null> {
  try {
    return await fs.readdir(path, { withFileTypes: true });
  } catch {
    return null;
  }
}

/** Every `.jsonl` under `root`, subagent folders included. Null when `root` is missing. */
async function listJsonlFiles(root: string): Promise<ReadonlyArray<string> | null> {
  const top = await readDirectory(root);
  if (top === null) return null;
  const found: string[] = [];
  const walk = async (directory: string, entries: ReadonlyArray<Dirent>) => {
    for (const entry of entries) {
      const child = nodePath.join(directory, entry.name);
      // Symlinks are not followed, so a link cannot loop the walk.
      if (entry.isDirectory()) {
        const nested = await readDirectory(child);
        if (nested) await walk(child, nested);
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        found.push(child);
      }
    }
  };
  await walk(root, top);
  return found;
}

/** Every agy conversation database under one root. */
async function listConversationFiles(root: TranscriptRoot): Promise<ReadonlyArray<string>> {
  const directories: string[] = [];
  if (root.accountHomes) {
    for (const entry of (await readDirectory(root.path)) ?? []) {
      if (entry.isDirectory()) {
        directories.push(antigravityConversationsDirectory(nodePath.join(root.path, entry.name)));
      }
    }
  } else {
    directories.push(root.path);
  }
  const found: string[] = [];
  for (const directory of directories) {
    for (const entry of (await readDirectory(directory)) ?? []) {
      if (entry.isFile() && entry.name.endsWith(".db")) {
        found.push(nodePath.join(directory, entry.name));
      }
    }
  }
  return found;
}

function intern(pool: Map<string, string>, value: string): string {
  const existing = pool.get(value);
  if (existing !== undefined) return existing;
  pool.set(value, value);
  return value;
}

/**
 * Reads one session file from where the cached read stopped (or from the start),
 * streaming so a multi-hundred-megabyte session never sits in memory whole.
 * Returns null when the file cannot be read, which is not cached.
 */
async function readTranscript(
  file: TranscriptFile,
  base: CachedTranscript | null,
  strings: Map<string, string>,
): Promise<CachedTranscript | null> {
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try {
    handle = await fs.open(file.path, "r");
  } catch {
    return null;
  }
  try {
    const stats = await handle.stat();
    let resumeFrom: CachedTranscript | null = null;
    if (base && base.ino === stats.ino && stats.size >= base.offset && base.guardLength > 0) {
      const guard = Buffer.alloc(base.guardLength);
      const { bytesRead } = await handle.read(
        guard,
        0,
        base.guardLength,
        base.offset - base.guardLength,
      );
      if (bytesRead === base.guardLength && fnv1a(guard) === base.guardHash) resumeFrom = base;
    }

    const codexState: CodexTranscriptState | null =
      file.provider === "codex"
        ? resumeFrom?.codexState
          ? { ...resumeFrom.codexState }
          : initialCodexTranscriptState()
        : null;
    const start = resumeFrom?.offset ?? 0;
    const records: TranscriptRecord[] = [];
    const tailRecords: TranscriptRecord[] = [];

    const parse = (line: Buffer, state: CodexTranscriptState | null) => {
      const content =
        line.length > 0 && line[line.length - 1] === CARRIAGE_RETURN ? line.subarray(0, -1) : line;
      if (state === null) {
        return claudeLineMightMatter(content)
          ? parseClaudeTranscriptLine(content.toString("utf8"))
          : null;
      }
      return codexLineMightMatter(content)
        ? parseCodexTranscriptLine(content.toString("utf8"), state)
        : null;
    };
    const keep = (parsed: TranscriptRecord | null, into: TranscriptRecord[]) => {
      if (parsed === null) return;
      into.push({
        ...parsed,
        model: intern(strings, parsed.model),
        cwd: intern(strings, parsed.cwd),
      });
    };

    let chunks: Buffer[] = [];
    let pendingBytes = 0;
    let skippingLongLine = false;
    let offset = start;
    let position = start;
    const append = (segment: Buffer) => {
      if (skippingLongLine || segment.length === 0) return;
      if (pendingBytes + segment.length > MAX_LINE_BYTES) {
        chunks = [];
        pendingBytes = 0;
        skippingLongLine = true;
        return;
      }
      chunks.push(segment);
      pendingBytes += segment.length;
    };
    const takePending = (): Buffer | null => {
      const line =
        skippingLongLine || pendingBytes === 0
          ? null
          : chunks.length === 1
            ? chunks[0]!
            : Buffer.concat(chunks, pendingBytes);
      chunks = [];
      pendingBytes = 0;
      skippingLongLine = false;
      return line;
    };

    if (stats.size > start) {
      // Keep the stream and resume guard on the same file, even after rotation.
      const stream = handle.createReadStream({
        start,
        end: stats.size - 1,
        autoClose: false,
        highWaterMark: 256 * 1024,
      });
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        let lineStart = 0;
        for (
          let newline = chunk.indexOf(NEWLINE);
          newline !== -1;
          newline = chunk.indexOf(NEWLINE, lineStart)
        ) {
          if (pendingBytes === 0 && !skippingLongLine) {
            keep(parse(chunk.subarray(lineStart, newline), codexState), records);
          } else {
            append(chunk.subarray(lineStart, newline));
            const line = takePending();
            if (line) keep(parse(line, codexState), records);
          }
          lineStart = newline + 1;
          offset = position + lineStart;
        }
        append(chunk.subarray(lineStart));
        position += chunk.length;
      }
      // A last line without its newline counts now but is read again later,
      // with a copy of the state so the committed state stays at `offset`.
      const tail = takePending();
      if (tail) keep(parse(tail, codexState ? { ...codexState } : null), tailRecords);
    }

    const guardLength = Math.min(GUARD_BYTES, offset);
    let guardHash = 0;
    if (guardLength > 0) {
      const guard = Buffer.alloc(guardLength);
      await handle.read(guard, 0, guardLength, offset - guardLength);
      guardHash = fnv1a(guard);
    }
    return {
      ino: stats.ino,
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      offset,
      guardHash,
      guardLength,
      codexState,
      records: resumeFrom ? resumeFrom.records.concat(records) : records,
      tailRecords,
    };
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function recordsOf(entry: CachedTranscript): ReadonlyArray<TranscriptRecord> {
  return entry.tailRecords.length === 0 ? entry.records : entry.records.concat(entry.tailRecords);
}

interface CachedConversation {
  readonly fingerprint: string;
  readonly records: ReadonlyArray<TranscriptRecord>;
}

const statsFingerprint = (stats: Stats) =>
  `${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`;

async function fileStats(path: string) {
  try {
    return await fs.stat(path);
  } catch {
    return null;
  }
}

export function makeTranscriptUsageReader(
  roots: ReadonlyArray<TranscriptRoot>,
): TranscriptUsageReader {
  const cache = new Map<string, CachedTranscript>();
  const conversations = new Map<string, CachedConversation>();
  const strings = new Map<string, string>();

  const listFiles = async (providers?: ReadonlySet<TranscriptProvider>) => {
    const paths: Array<{ provider: TranscriptProvider; path: string }> = [];
    for (const root of roots) {
      if (providers && !providers.has(root.provider)) continue;
      if (root.provider === "antigravity") {
        for (const path of await listConversationFiles(root))
          paths.push({ provider: root.provider, path });
        continue;
      }
      const directories = root.accountHomes
        ? ((await readDirectory(root.path)) ?? [])
            .filter((entry) => entry.isDirectory())
            .map((entry) => nodePath.join(root.path, entry.name, ".claude", "projects"))
        : [root.path];
      for (const directory of directories) {
        for (const path of (await listJsonlFiles(directory)) ?? [])
          paths.push({ provider: root.provider, path });
      }
    }
    const files = await mapWithConcurrency(paths, 32, async (entry) => {
      const stats = await fileStats(entry.path);
      if (!stats) return null;
      if (entry.provider !== "antigravity") {
        const fingerprint = `${stats.ino}:${stats.size}:${stats.mtimeMs}`;
        return { ...entry, ino: stats.ino, size: stats.size, mtimeMs: stats.mtimeMs, fingerprint };
      }
      // New rows sit in the write-ahead log until agy checkpoints it; ctime catches a
      // database put back with its old mtime.
      const wal = await fileStats(`${entry.path}-wal`);
      return {
        ...entry,
        ino: stats.ino,
        size: stats.size,
        mtimeMs: Math.max(stats.mtimeMs, wal?.mtimeMs ?? 0),
        fingerprint: `${statsFingerprint(stats)}/${wal ? statsFingerprint(wal) : "-"}`,
      };
    });
    return files
      .filter((file): file is TranscriptFile => file !== null)
      .toSorted((left, right) => left.path.localeCompare(right.path));
  };

  /** Null when the database cannot be read right now. */
  const readConversation = async (file: TranscriptFile) => {
    const cached = conversations.get(file.path);
    if (cached?.fingerprint === file.fingerprint) return cached.records;
    const records = await readAntigravityConversation({
      path: file.path,
      fallbackTimestampMs: file.mtimeMs,
    });
    if (records === null) {
      conversations.delete(file.path);
      return null;
    }
    // A conversation's records already share its few model and folder strings.
    conversations.set(file.path, { fingerprint: file.fingerprint, records });
    return records;
  };

  const readCached = async (file: TranscriptFile) => {
    if (file.provider === "antigravity") return (await readConversation(file)) ?? [];
    const cached = cache.get(file.path) ?? null;
    if (
      cached &&
      cached.ino === file.ino &&
      cached.size === file.size &&
      cached.mtimeMs === file.mtimeMs
    ) {
      return recordsOf(cached);
    }
    const entry = await readTranscript(file, cached, strings);
    if (entry === null) {
      cache.delete(file.path);
      return [];
    }
    cache.set(file.path, entry);
    return recordsOf(entry);
  };

  /** Drops deleted files, then keeps the newest files up to the record cap. */
  const prune = (files: ReadonlyArray<TranscriptFile>, scope: "all" | "agy" = "all") => {
    const kept = new Set<string>();
    let total = 0;
    if (scope === "agy") {
      for (const entry of cache.values()) total += entry.records.length + entry.tailRecords.length;
    }
    for (const file of files.toSorted((left, right) => right.mtimeMs - left.mtimeMs)) {
      const entry = cache.get(file.path);
      const conversation = conversations.get(file.path);
      const size = entry
        ? entry.records.length + entry.tailRecords.length
        : (conversation?.records.length ?? -1);
      if (size < 0 || total + size > MAX_CACHED_RECORDS) continue;
      total += size;
      kept.add(file.path);
    }
    if (scope === "all") {
      for (const path of cache.keys()) if (!kept.has(path)) cache.delete(path);
    }
    for (const path of conversations.keys()) if (!kept.has(path)) conversations.delete(path);
    if (cache.size === 0 && conversations.size === 0) strings.clear();
  };

  // One read at a time, so overlapping requests share the cache instead of
  // reading the same files twice.
  let pending: Promise<unknown> = Promise.resolve();
  const queue = <A>(work: () => Promise<A>): Promise<A> => {
    const run = pending.then(work);
    pending = run.catch(() => undefined);
    return run;
  };

  const scan = (sinceMs: number): Promise<TranscriptScan> =>
    queue(async () => {
      const files = await listFiles();
      const inWindow = files.filter((file) => file.mtimeMs >= sinceMs);
      const perFile = await mapWithConcurrency(inWindow, FILE_READ_CONCURRENCY, readCached);
      prune(files);
      return {
        files: perFile,
        sessionIds: inWindow.map((file) =>
          file.provider === "antigravity" ? nodePath.basename(file.path, ".db") : null,
        ),
      };
    });

  const readAntigravityConversations = (conversationIds: ReadonlySet<string>) =>
    queue(async () => {
      const found = new Map<string, ReadonlyArray<TranscriptRecord>>();
      if (conversationIds.size === 0) return found;
      const files = await listFiles(new Set(["antigravity"]));
      // A conversation copied into another account's home is still one conversation. One
      // without usage (unreadable, or in a format this reader does not know) is left out,
      // so Synara's own figures still count it.
      for (const file of files) {
        const id = nodePath.basename(file.path, ".db");
        if (!conversationIds.has(id) || found.has(id)) continue;
        const records = await readConversation(file);
        if (records?.some((record) => record.kind === "usage")) found.set(id, records);
      }
      prune(files, "agy");
      return found;
    });

  return { scan, readAntigravityConversations };
}
