import { randomUUID } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Effect } from "effect";

import { makeKeyedLock } from "./keyedLock.ts";

export interface CodexImportSource {
  readonly home: string;
  readonly rolloutPath: string;
}

export interface CodexImportRollout {
  readonly threadId: string;
  readonly snapshotPath: string;
}

export interface CodexImportSnapshot {
  readonly home: string;
  readonly snapshotPath: string;
  /** A paginated conversation reads its own rollout and every rollout it was forked from: oldest first, the selected one last. Empty for a legacy rollout, which a fork copies in full. */
  readonly lineage: ReadonlyArray<CodexImportRollout>;
}

const ROLLOUT_NAME = /^rollout-(\d{4})-(\d{2})-(\d{2})T.*-([0-9a-f-]{36})\.jsonl$/i;
const SESSION_META_LIMIT_BYTES = 16 * 1024 * 1024;
const LINEAGE_LIMIT = 64;
const COMPARE_CHUNK_BYTES = 1024 * 1024;

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

async function historyRoots(home: string): Promise<ReadonlyArray<string>> {
  const roots = await Promise.all(
    ["sessions", "archived_sessions"].map((directory) =>
      fs.realpath(path.join(home, directory)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      }),
    ),
  );
  return roots.filter((root) => root !== undefined);
}

async function copyRollout(
  rolloutPath: string,
  roots: ReadonlyArray<string>,
  stageHome: string,
  signal: AbortSignal | undefined,
): Promise<string> {
  const name = path.basename(rolloutPath);
  const match = ROLLOUT_NAME.exec(name)!;
  const sourcePath = await fs.realpath(rolloutPath);
  if (!roots.some((root) => isInside(root, sourcePath))) {
    throw new Error("The selected Codex rollout is outside the account's history directories.");
  }
  const directory = path.join(stageHome, "sessions", match[1]!, match[2]!, match[3]!);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const snapshotPath = path.join(directory, name);
  if (!(await fs.lstat(sourcePath)).isFile()) {
    throw new Error("The selected Codex rollout must be a regular file.");
  }
  const rollout = await fs.open(
    sourcePath,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const before = await rollout.stat();
    if (!before.isFile()) throw new Error("The selected Codex rollout must be a regular file.");
    await pipeline(
      rollout.createReadStream({ autoClose: false }),
      createWriteStream(snapshotPath, { flags: "wx", mode: 0o600 }),
      signal ? { signal } : {},
    );
    const after = await rollout.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
      throw new Error(
        "The Codex conversation changed during import. Wait for it to settle and retry.",
      );
    }
  } finally {
    await rollout.close();
  }
  return snapshotPath;
}

async function readSessionMeta(
  snapshotPath: string,
): Promise<{ readonly paginated: boolean; readonly forkedFromId: string | undefined }> {
  const file = await fs.open(snapshotPath, "r");
  try {
    const chunks: Buffer[] = [];
    let length = 0;
    for (;;) {
      const chunk = Buffer.alloc(64 * 1024);
      const { bytesRead } = await file.read(chunk, 0, chunk.length, length);
      if (bytesRead === 0) break;
      const end = chunk.subarray(0, bytesRead).indexOf(0x0a);
      chunks.push(chunk.subarray(0, end === -1 ? bytesRead : end));
      length += bytesRead;
      if (end !== -1) break;
      if (length > SESSION_META_LIMIT_BYTES) return { paginated: false, forkedFromId: undefined };
    }
    let meta: unknown;
    try {
      meta = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return { paginated: false, forkedFromId: undefined };
    }
    const record = meta as { type?: unknown; payload?: Record<string, unknown> } | null;
    const payload = record?.type === "session_meta" ? record.payload : undefined;
    const forkedFromId = payload?.forked_from_id;
    return {
      paginated: payload?.history_mode === "paginated",
      forkedFromId:
        typeof forkedFromId === "string" && forkedFromId.length > 0 ? forkedFromId : undefined,
    };
  } finally {
    await file.close();
  }
}

async function findRollout(
  roots: ReadonlyArray<string>,
  threadId: string,
): Promise<string | undefined> {
  const normalizedThreadId = threadId.toLowerCase();
  const suffix = `-${normalizedThreadId}.jsonl`;
  for (const root of roots) {
    for (const entry of await fs.readdir(root, { recursive: true })) {
      const name = path.basename(entry);
      if (
        name.toLowerCase().endsWith(suffix) &&
        ROLLOUT_NAME.exec(name)?.[4]?.toLowerCase() === normalizedThreadId
      ) {
        return path.join(root, entry);
      }
    }
  }
  return undefined;
}

export async function stageCodexImportRollout(
  source: CodexImportSource,
  threadId: string,
  signal?: AbortSignal,
): Promise<CodexImportSnapshot> {
  const match = ROLLOUT_NAME.exec(path.basename(source.rolloutPath));
  if (
    !path.isAbsolute(source.rolloutPath) ||
    match?.[4]?.toLowerCase() !== threadId.toLowerCase()
  ) {
    throw new Error("The selected Codex conversation has an invalid rollout path.");
  }
  const roots = await historyRoots(source.home);
  const home = await fs.mkdtemp(path.join(tmpdir(), "synara-codex-import-"));
  try {
    const snapshotPath = await copyRollout(source.rolloutPath, roots, home, signal);
    const lineage: CodexImportRollout[] = [];
    let meta = await readSessionMeta(snapshotPath);
    if (meta.paginated) {
      lineage.push({ threadId, snapshotPath });
      const seen = new Set([threadId.toLowerCase()]);
      while (meta.paginated && meta.forkedFromId) {
        const ancestorId = meta.forkedFromId;
        if (seen.has(ancestorId.toLowerCase()) || seen.size >= LINEAGE_LIMIT) {
          throw new Error("The Codex conversation has an invalid fork history.");
        }
        seen.add(ancestorId.toLowerCase());
        const ancestorPath = await findRollout(roots, ancestorId);
        if (!ancestorPath) {
          throw new Error(
            "The Codex conversation this one was forked from is no longer in the account's history.",
          );
        }
        const ancestorSnapshot = await copyRollout(ancestorPath, roots, home, signal);
        lineage.unshift({ threadId: ancestorId, snapshotPath: ancestorSnapshot });
        meta = await readSessionMeta(ancestorSnapshot);
      }
    }
    return { home, snapshotPath, lineage };
  } catch (error) {
    await fs.rm(home, { recursive: true, force: true });
    throw error;
  }
}

async function startsWith(longer: string, shorter: string, length: number): Promise<boolean> {
  const [left, right] = await Promise.all([fs.open(longer, "r"), fs.open(shorter, "r")]);
  try {
    const leftChunk = Buffer.alloc(COMPARE_CHUNK_BYTES);
    const rightChunk = Buffer.alloc(COMPARE_CHUNK_BYTES);
    for (let offset = 0; offset < length; ) {
      const size = Math.min(COMPARE_CHUNK_BYTES, length - offset);
      const [leftRead, rightRead] = await Promise.all([
        left.read(leftChunk, 0, size, offset),
        right.read(rightChunk, 0, size, offset),
      ]);
      if (
        leftRead.bytesRead !== size ||
        rightRead.bytesRead !== size ||
        !leftChunk.subarray(0, size).equals(rightChunk.subarray(0, size))
      ) {
        return false;
      }
      offset += size;
    }
    return true;
  } finally {
    await Promise.all([left.close(), right.close()]);
  }
}

// Imports of different conversations can share an ancestor rollout.
const publicationLocks = makeKeyedLock<string>();

async function publishRollout(snapshotPath: string, target: string): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const existing = await fs.lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (existing) {
    const next = await fs.stat(snapshotPath);
    // Copies forked earlier read this file by position, so it may only grow.
    if (
      !existing.isFile() ||
      existing.size > next.size ||
      !(await startsWith(snapshotPath, target, existing.size))
    ) {
      throw new Error(
        "Codex rewrote this conversation's history after an earlier import, so it cannot be imported again.",
      );
    }
    if (existing.size === next.size) return;
  }
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.copyFile(snapshotPath, temporary, constants.COPYFILE_EXCL);
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

/** A paginated fork keeps reading the rollouts it was forked from, so the private store holds its own snapshot of each. */
export async function publishCodexImportLineage(
  snapshot: CodexImportSnapshot,
  importHome: string,
): Promise<void> {
  for (const rollout of snapshot.lineage) {
    const target = path.resolve(importHome, path.relative(snapshot.home, rollout.snapshotPath));
    await Effect.runPromise(
      publicationLocks.withLock(
        target,
        Effect.promise(() => publishRollout(rollout.snapshotPath, target)),
      ),
    );
  }
}
