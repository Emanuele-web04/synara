// FILE: claudeImportedCopyRelocation.ts
// Purpose: Moves a Claude import copy from the store it was forked in to the store of
//          the account it continues with, under the same project folder name.
// Layer: Provider runtime utility
// Exports: relocateClaudeImportedCopy

import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  open,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import path from "node:path";

import { findClaudeSessionTranscriptPath } from "./claudeProjectImport.ts";

const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The physical path, resolving the longest existing prefix (a new store may not exist yet). */
async function physicalPath(value: string): Promise<string> {
  const absolute = path.resolve(value);
  try {
    return await realpath(absolute);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const parent = path.dirname(absolute);
    return parent === absolute
      ? absolute
      : path.join(await physicalPath(parent), path.basename(absolute));
  }
}

async function sameFile(left: string, right: string): Promise<boolean> {
  const [a, b] = await Promise.all([stat(left), stat(right)]);
  return a.dev === b.dev && a.ino === b.ino;
}

async function entryKind(target: string): Promise<"file" | "directory" | "other" | null> {
  try {
    const info = await lstat(target);
    return info.isFile() ? "file" : info.isDirectory() ? "directory" : "other";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function fileDigest(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** A comparable fingerprint of a file or a directory tree (paths, link targets, contents). */
async function entryDigest(target: string): Promise<string> {
  const info = await lstat(target);
  if (info.isSymbolicLink()) return `link:${await readlink(target)}`;
  if (info.isFile()) return `file:${await fileDigest(target)}`;
  if (!info.isDirectory()) throw new Error(`Unsupported entry in the Claude copy: ${target}`);
  const names = (await readdir(target)).toSorted();
  const children = await Promise.all(
    names.map(async (name) => `${name}=${await entryDigest(path.join(target, name))}`),
  );
  return `dir:${children.join("\n")}`;
}

/**
 * Whether everything at `from` is also at `to`, unchanged. `to` may hold more: a
 * removal that stopped partway leaves only part of a directory at its origin.
 */
async function entryContainedIn(from: string, to: string): Promise<boolean> {
  const kind = await entryKind(from);
  if (kind !== "directory") {
    if ((await entryKind(to)) === null) return false;
    return (await entryDigest(from)) === (await entryDigest(to));
  }
  if ((await entryKind(to)) !== "directory") return false;
  for (const name of await readdir(from)) {
    if (!(await entryContainedIn(path.join(from, name), path.join(to, name)))) return false;
  }
  return true;
}

async function flush(target: string): Promise<void> {
  const info = await lstat(target);
  if (info.isFile()) {
    const handle = await open(target, "r+");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    return;
  }
  if (info.isDirectory()) {
    for (const name of await readdir(target)) await flush(path.join(target, name));
  }
}

async function flushDirectory(directory: string): Promise<void> {
  // Persists the rename itself. Where a directory cannot be opened (Windows), only
  // the file data was flushed.
  const handle = await open(directory, "r").catch(() => null);
  if (!handle) return;
  try {
    await handle.sync();
  } catch {
    // Some file systems reject fsync on directories; the data itself is flushed.
  } finally {
    await handle.close();
  }
}

/**
 * Moves one entry. A rename on the same file system is atomic. Across file
 * systems the entry is copied beside its destination, flushed, verified, renamed
 * into place, and only then removed from its origin. An entry already at the
 * destination got there by that verified rename (an earlier attempt stopped
 * before or while removing the origin), so whatever is left at the origin must
 * match it; otherwise nothing is removed.
 */
async function moveEntry(from: string, to: string): Promise<void> {
  if ((await entryKind(to)) !== null) {
    if (await sameFile(from, to)) return;
    if (!(await entryContainedIn(from, to))) {
      throw new Error(
        "Both Claude accounts hold a different version of the imported copy; nothing was removed.",
      );
    }
    await rm(from, { recursive: true });
    return;
  }
  try {
    await rename(from, to);
    await flushDirectory(path.dirname(to));
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
  }
  const temporary = path.join(path.dirname(to), `.${path.basename(to)}.${randomUUID()}.tmp`);
  try {
    if ((await entryKind(from)) === "directory") {
      await cp(from, temporary, {
        recursive: true,
        errorOnExist: true,
        force: false,
        preserveTimestamps: true,
        verbatimSymlinks: true,
      });
    } else {
      await copyFile(from, temporary, constants.COPYFILE_EXCL);
    }
    await flush(temporary);
    if ((await entryDigest(from)) !== (await entryDigest(temporary))) {
      throw new Error("The imported Claude copy changed while it was being moved.");
    }
    await rename(temporary, to);
    await flushDirectory(path.dirname(to));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  await rm(from, { recursive: true });
}

/**
 * Moves an import copy, never an original, from the store it was forked in to
 * the store of the account it continues with. It keeps its session ID and its
 * project folder name, so `--resume <id>` finds it from the same working
 * directory. A sidecar directory named after the copy moves first; the
 * transcript moves last, so its presence in the destination marks a finished
 * move. Idempotent: a retry completes an interrupted move and never leaves a
 * second copy behind.
 */
export async function relocateClaudeImportedCopy(input: {
  readonly sessionId: string;
  readonly fromConfigDir: string;
  readonly toConfigDir: string;
}): Promise<{ readonly moved: boolean }> {
  // The ID names files and a folder; never let it address anything else.
  if (!SESSION_ID.test(input.sessionId)) {
    throw new Error("The imported Claude copy has an invalid session ID.");
  }
  const [fromConfigDir, toConfigDir] = await Promise.all([
    physicalPath(input.fromConfigDir),
    physicalPath(input.toConfigDir),
  ]);
  if (fromConfigDir === toConfigDir) return { moved: false };
  const [source, existing] = await Promise.all([
    findClaudeSessionTranscriptPath({ sessionId: input.sessionId, configDir: fromConfigDir }),
    findClaudeSessionTranscriptPath({ sessionId: input.sessionId, configDir: toConfigDir }),
  ]);
  if (!source) {
    if (existing) return { moved: false };
    throw new Error("The imported Claude copy could not be found in either account's history.");
  }
  // Two store paths can still reach one folder (a linked projects directory).
  if (existing && (await sameFile(source, existing))) return { moved: false };
  const sourceDirectory = path.dirname(source);
  const targetDirectory = existing
    ? path.dirname(existing)
    : path.join(toConfigDir, "projects", path.basename(sourceDirectory));
  await mkdir(targetDirectory, { recursive: true, mode: 0o700 });
  const sidecar = path.join(sourceDirectory, input.sessionId);
  if ((await entryKind(sidecar)) === "directory") {
    await moveEntry(sidecar, path.join(targetDirectory, input.sessionId));
  }
  await moveEntry(source, existing ?? path.join(targetDirectory, path.basename(source)));
  return { moved: true };
}
