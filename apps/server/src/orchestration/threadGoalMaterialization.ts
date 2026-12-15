// A long goal would bloat every provider turn, so materialize it to a per-thread file and store a short reference.

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { THREAD_GOAL_INLINE_MAX_CHARS } from "@synara/contracts";

import { ensurePrivateDirectorySync, repairPrivateFile } from "../privatePathPermissions";

export function isOversizedThreadGoal(goal: string | undefined): goal is string {
  return typeof goal === "string" && goal.length > THREAD_GOAL_INLINE_MAX_CHARS;
}

// IDs are case-sensitive but Windows and macOS fold filename case; hash every ID so encoded and literal IDs cannot alias.
const safePathSegment = (value: string): string => createHash("sha256").update(value).digest("hex");

/** One file per candidate: a shared goal.md could be overwritten by a rejected update that a live reference still points at. */
export function threadGoalFileName(commandId: string): string {
  return `goal-${safePathSegment(commandId)}.md`;
}

function threadGoalFilePath(stateDir: string, threadId: string, commandId: string): string {
  return path.join(threadGoalDirPath(stateDir, threadId), threadGoalFileName(commandId));
}

function threadGoalDirPath(stateDir: string, threadId: string): string {
  return path.join(stateDir, "thread-goals", safePathSegment(threadId));
}

const THREAD_GOAL_FILE_REF_PREFIX = "Read this file: ";

export function threadGoalFileReference(filePath: string): string {
  return `${THREAD_GOAL_FILE_REF_PREFIX}${filePath}`;
}

export async function materializeThreadGoalFile(input: {
  readonly stateDir: string;
  readonly threadId: string;
  readonly commandId: string;
  readonly goal: string;
}): Promise<string> {
  const filePath = threadGoalFilePath(input.stateDir, input.threadId, input.commandId);
  ensurePrivateDirectorySync(path.dirname(filePath));
  await fs.writeFile(filePath, input.goal, "utf8");
  await repairPrivateFile(filePath);
  return filePath;
}

/** Best-effort cleanup after commit: drop the directory when the goal is inline again, else keep one file and remove superseded ones. */
export async function pruneThreadGoalFiles(input: {
  readonly stateDir: string;
  readonly threadId: string;
  readonly keepFileName?: string | undefined;
}): Promise<void> {
  const dirPath = threadGoalDirPath(input.stateDir, input.threadId);
  if (input.keepFileName === undefined) {
    await fs.rm(dirPath, { recursive: true, force: true });
    return;
  }
  const entries = await fs.readdir(dirPath).catch(() => [] as string[]);
  await Promise.all(
    entries
      .filter((entry) => entry !== input.keepFileName)
      .map((entry) => fs.rm(path.join(dirPath, entry), { recursive: true, force: true })),
  );
}

/** A thread.meta.update writes its candidate before invariants run, so every rejected or failed command must delete it. */
export async function discardMaterializedThreadGoalFile(filePath: string): Promise<void> {
  await fs.rm(filePath, { force: true }).catch(() => undefined);
}

/** The path must resolve inside this thread's goal directory; anything else is an ordinary goal that merely starts with the prefix. */
export function threadGoalFileNameFromReference(input: {
  readonly stateDir: string;
  readonly threadId: string;
  readonly goal: string;
}): string | null {
  if (!input.goal.startsWith(THREAD_GOAL_FILE_REF_PREFIX)) {
    return null;
  }
  const refPath = input.goal.slice(THREAD_GOAL_FILE_REF_PREFIX.length).trim();
  const goalDir = threadGoalDirPath(input.stateDir, input.threadId);
  const resolved = path.resolve(refPath);
  const name = path.basename(resolved);
  return path.dirname(resolved) === path.resolve(goalDir) && /^goal-[a-zA-Z0-9_-]+\.md$/.test(name)
    ? name
    : null;
}

export async function readMaterializedThreadGoalText(input: {
  readonly stateDir: string;
  readonly threadId: string;
  readonly goal: string;
}): Promise<string | null> {
  const name = threadGoalFileNameFromReference(input);
  return name === null
    ? null
    : fs
        .readFile(path.join(threadGoalDirPath(input.stateDir, input.threadId), name), "utf8")
        .catch(() => null);
}
