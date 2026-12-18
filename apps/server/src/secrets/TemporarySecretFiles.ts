import { randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import { SECRET_VALUE_MAX_LENGTH } from "@synara/contracts";

import {
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_FILE_MODE,
  sameFileIdentity,
  supportsPosixPermissions,
} from "../privatePathPermissions.ts";

export const SECRET_REQUESTS_DIRECTORY = "secret-requests";
export const SECRET_FILE_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_SECRET_FILES = 128;
const MAX_FILE_BYTES = SECRET_VALUE_MAX_LENGTH * 3;
const RETRY_MS = 5000;
const CREATE_FLAGS =
  constants.O_WRONLY |
  constants.O_CREAT |
  constants.O_EXCL |
  (supportsPosixPermissions() ? constants.O_NOFOLLOW : 0);
const READ_FLAGS =
  constants.O_RDONLY |
  (supportsPosixPermissions() ? constants.O_NOFOLLOW | constants.O_NONBLOCK : 0);
const SECRET_NAME = /^secret-(\d{13})-[a-f0-9]{32}\.tmp$/;
const LEGACY_NAME = /^secret-[a-f0-9]{32}\.tmp$/;

interface SecretFile {
  readonly identity: Stats;
  expiresAt: number;
  timer?: NodeJS.Timeout;
  removal?: Promise<void>;
}

function ignoreMissing(error: unknown) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

function sameEntry(left: Stats, right: Stats) {
  if (supportsPosixPermissions()) return sameFileIdentity(left, right);
  return left.dev === right.dev && left.ino === right.ino && left.birthtimeMs === right.birthtimeMs;
}

function isPrivate(stat: Stats) {
  return (
    !supportsPosixPermissions() || ((stat.mode & 0o077) === 0 && stat.uid === process.getuid?.())
  );
}

function isPrivateFile(stat: Stats) {
  return (
    stat.isFile() &&
    stat.nlink === 1 &&
    isPrivate(stat) &&
    stat.size > 0 &&
    stat.size <= MAX_FILE_BYTES
  );
}

export type TemporarySecretFiles = Awaited<ReturnType<typeof createTemporarySecretFiles>>;

export async function createTemporarySecretFiles(
  stateDir: string,
  onRestore?: (value: string, remainingMs: number) => void | Promise<void>,
) {
  const directory = path.resolve(stateDir, SECRET_REQUESTS_DIRECTORY);
  const files = new Map<string, SecretFile>();
  const writes = new Set<Promise<string>>();
  const shutdown = new AbortController();
  let directoryIdentity: Stats | undefined;

  async function checkDirectories(create = false) {
    const unsafe = new Error("Unsafe temporary secret directory.");
    const parent = await fs.lstat(stateDir);
    if (!parent.isDirectory() || !isPrivate(parent)) throw unsafe;
    if (create) await fs.mkdir(directory, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
    const stat = await fs.lstat(directory);
    if (
      !stat.isDirectory() ||
      !isPrivate(stat) ||
      (directoryIdentity && !sameEntry(directoryIdentity, stat))
    ) {
      throw unsafe;
    }
    directoryIdentity = stat;
  }

  async function unlinkOwned(filePath: string, identity: Stats) {
    await checkDirectories();
    const current = await fs.lstat(filePath);
    if (current.isFile() && sameEntry(identity, current)) await fs.unlink(filePath);
  }

  async function cleanup(filePath: string, file: SecretFile) {
    clearTimeout(file.timer);
    file.expiresAt = 0;
    try {
      await unlinkOwned(filePath, file.identity).catch(ignoreMissing);
      files.delete(filePath);
    } catch {
      if (!shutdown.signal.aborted) file.timer = setTimeout(expire, RETRY_MS, filePath).unref();
      delete file.removal;
      throw new Error("Could not remove the temporary secret file.");
    }
  }

  async function remove(filePath: string) {
    const file = files.get(filePath);
    if (!file) return;
    file.removal ??= cleanup(filePath, file);
    await file.removal;
  }

  function expire(filePath: string) {
    void remove(filePath).catch(() => undefined);
  }

  async function discard(filePath: string, identity: Stats) {
    files.set(filePath, { identity, expiresAt: 0 });
    await remove(filePath).catch(() => undefined);
  }

  function retain(filePath: string, identity: Stats, expiresAt: number) {
    const timer = setTimeout(expire, expiresAt - Date.now(), filePath).unref();
    files.set(filePath, { identity, expiresAt, timer });
  }

  async function restore(filePath: string, identity: Stats, expiresAt: number) {
    if (!onRestore) return true;
    const handle = await fs.open(filePath, READ_FLAGS);
    try {
      const opened = await handle.stat();
      if (!isPrivateFile(opened) || !sameEntry(identity, opened)) return false;
      const bytes = Buffer.alloc(opened.size + 1);
      try {
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
        await checkDirectories();
        const current = await fs.lstat(filePath);
        if (
          bytesRead !== opened.size ||
          current.size !== bytesRead ||
          !isPrivateFile(current) ||
          !sameEntry(opened, current)
        ) {
          return false;
        }
        const value = bytes.toString("utf8", 0, bytesRead);
        const remainingMs = expiresAt - Date.now();
        if (value.length > SECRET_VALUE_MAX_LENGTH || remainingMs <= 0) return false;
        await onRestore(value, remainingMs);
        return true;
      } finally {
        bytes.fill(0);
      }
    } finally {
      await handle.close();
    }
  }

  async function sweep() {
    await checkDirectories();
    const entries = await fs.opendir(directory);
    for await (const entry of entries) {
      if (!entry.isFile()) continue;
      const match = SECRET_NAME.exec(entry.name);
      if (!match && !LEGACY_NAME.test(entry.name)) continue;
      await checkDirectories();
      const filePath = path.join(directory, entry.name);
      const identity = await fs.lstat(filePath).catch(ignoreMissing);
      if (!identity?.isFile()) continue;
      const expiresAt = Number(match?.[1] ?? 0);
      const remainingMs = expiresAt - Date.now();
      if (
        remainingMs > 0 &&
        remainingMs <= SECRET_FILE_TTL_MS &&
        files.size < MAX_SECRET_FILES &&
        isPrivateFile(identity) &&
        (await restore(filePath, identity, expiresAt).catch(() => false))
      ) {
        retain(filePath, identity, expiresAt);
      } else {
        await discard(filePath, identity);
      }
    }
  }

  try {
    await sweep().catch(ignoreMissing);
  } catch {
    for (const file of files.values()) clearTimeout(file.timer);
    throw new Error("Could not prepare temporary secret storage.");
  }

  async function writePrivate(value: string, signal: AbortSignal) {
    const failure = new Error("Could not write the temporary secret file.");
    const expiresAt = Date.now() + SECRET_FILE_TTL_MS;
    const nonce = randomBytes(16).toString("hex");
    // An interrupted write must still be recognizable as disposable on the next boot.
    const staging = path.join(directory, `secret-${nonce}.tmp`);
    const filePath = path.join(directory, `secret-${expiresAt}-${nonce}.tmp`);
    let identity: Stats | undefined;
    let linked = false;
    try {
      await checkDirectories(true);
      const handle = await fs.open(staging, CREATE_FLAGS, PRIVATE_FILE_MODE);
      try {
        identity = await handle.stat();
        if (!identity.isFile() || identity.nlink !== 1) throw failure;
        await checkDirectories();
        signal.throwIfAborted();
        if (supportsPosixPermissions()) await handle.chmod(PRIVATE_FILE_MODE);
        const bytes = Buffer.from(value, "utf8");
        try {
          await handle.writeFile(bytes, { signal });
        } finally {
          bytes.fill(0);
        }
      } finally {
        await handle.close();
      }
      await checkDirectories();
      signal.throwIfAborted();
      const staged = await fs.lstat(staging);
      if (!isPrivateFile(staged) || !sameEntry(identity, staged)) throw failure;
      await fs.link(staging, filePath);
      linked = true;
      await unlinkOwned(staging, identity);
      await checkDirectories();
      const current = await fs.lstat(filePath);
      if (!isPrivateFile(current) || !sameEntry(identity, current) || Date.now() >= expiresAt) {
        throw failure;
      }
      signal.throwIfAborted();
      retain(filePath, identity, expiresAt);
      return filePath;
    } catch {
      if (identity) {
        await discard(staging, identity);
        if (linked) await discard(filePath, identity);
      }
      throw failure;
    }
  }

  async function write({ value, signal }: { value: string; signal: AbortSignal }): Promise<string> {
    if (
      shutdown.signal.aborted ||
      signal.aborted ||
      !value ||
      value.length > SECRET_VALUE_MAX_LENGTH ||
      files.size + writes.size >= MAX_SECRET_FILES
    ) {
      throw new Error("Could not write the temporary secret file.");
    }
    const writing = writePrivate(value, AbortSignal.any([signal, shutdown.signal]));
    writes.add(writing);
    try {
      return await writing;
    } finally {
      writes.delete(writing);
    }
  }

  async function close() {
    shutdown.abort();
    await Promise.allSettled(writes);
    const removals = [];
    for (const [filePath, file] of files) {
      clearTimeout(file.timer);
      if (file.expiresAt <= Date.now()) removals.push(remove(filePath));
    }
    const results = await Promise.allSettled(removals);
    if (results.some((result) => result.status === "rejected")) {
      throw new Error("Could not remove temporary secret files.");
    }
  }

  return { write, remove, close };
}
