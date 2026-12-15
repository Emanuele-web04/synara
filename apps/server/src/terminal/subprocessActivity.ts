import fs from "node:fs/promises";
import path from "node:path";

import {
  deriveTerminalProcessIdentity,
  type TerminalCliKind,
} from "@synara/shared/terminalThreads";

import { runProcess } from "../processRunner";
import { mapWithConcurrency } from "../providerUsageSnapshot";
import { parseProcessChildrenMap, type ProcessChildrenMap } from "./processTreeKiller";
import { captureWindowsProcessChildrenMap } from "./windowsProcessSnapshot";

const POSIX_SUBPROCESS_TREE_WALK_MAX_VISITED = 256;
const DEFAULT_LINUX_PROC_ROOT = "/proc";
const LINUX_PROC_CAPTURE_TIMEOUT_MS = 1_000;
const LINUX_PROC_READ_CONCURRENCY = 32;

export interface TerminalSubprocessActivity {
  cliKind: TerminalCliKind | null;
  hasRunningSubprocess: boolean;
  hasProviderDescendant: boolean;
  hasNonProviderSubprocess: boolean;
}

const SHELL_LIKE_PROCESS_NAMES = new Set([
  "bash",
  "cmd",
  "dash",
  "fish",
  "ksh",
  "login",
  "nu",
  "powershell",
  "pwsh",
  "screen",
  "sh",
  "tcsh",
  "tmux",
  "zellij",
  "zsh",
]);

function emptySubprocessActivity(): TerminalSubprocessActivity {
  return {
    cliKind: null,
    hasNonProviderSubprocess: false,
    hasProviderDescendant: false,
    hasRunningSubprocess: false,
  };
}

function processExecutableName(command: string): string {
  const firstToken = /^\s*"([^"]+)"/.exec(command)?.[1] ?? command.trim().split(/\s+/g)[0] ?? "";
  const normalizedPath = firstToken.replaceAll("\\", "/");
  return path
    .basename(normalizedPath)
    .replace(/\.(?:cmd|com|exe)$/i, "")
    .toLowerCase();
}

function isShellLikeProcessName(command: string): boolean {
  return SHELL_LIKE_PROCESS_NAMES.has(processExecutableName(command));
}

function deriveProcessCliKind(command: string): TerminalCliKind | null {
  return (
    deriveTerminalProcessIdentity(command)?.cliKind ??
    deriveTerminalProcessIdentity(processExecutableName(command))?.cliKind ??
    null
  );
}

function includeChildActivity(
  activity: TerminalSubprocessActivity,
  command: string,
  nestedActivity: TerminalSubprocessActivity,
): TerminalSubprocessActivity {
  const childCliKind = deriveProcessCliKind(command);
  const isShellLike = isShellLikeProcessName(command);
  return {
    cliKind: activity.cliKind ?? childCliKind ?? nestedActivity.cliKind,
    hasProviderDescendant:
      activity.hasProviderDescendant ||
      childCliKind !== null ||
      nestedActivity.hasProviderDescendant,
    hasNonProviderSubprocess:
      activity.hasNonProviderSubprocess ||
      (!childCliKind && !isShellLike) ||
      nestedActivity.hasNonProviderSubprocess,
    hasRunningSubprocess:
      activity.hasRunningSubprocess || !isShellLike || nestedActivity.hasRunningSubprocess,
  };
}

export function inspectSubprocessActivity(
  parentPid: number,
  childrenByParentPid: ProcessChildrenMap,
): TerminalSubprocessActivity {
  const children = childrenByParentPid.get(parentPid) ?? [];
  let activity = emptySubprocessActivity();
  for (const child of children) {
    const nestedActivity = inspectSubprocessActivity(child.pid, childrenByParentPid);
    activity = includeChildActivity(activity, child.command, nestedActivity);
  }
  return activity;
}

export async function captureProcessChildrenMap(): Promise<ProcessChildrenMap | null> {
  try {
    // Use the runner's bounded 8 MiB budget: process tables with long command lines exceed 256 KiB; incomplete snapshots fail closed.
    const psResult = await runProcess("ps", ["-eo", "pid=,ppid=,command="], {
      timeoutMs: 1_000,
      allowNonZeroExit: true,
      outputMode: "truncate",
    });
    if (psResult.code !== 0) return null;
    if (psResult.stdoutTruncated) return null;

    return parseProcessChildrenMap(psResult.stdout);
  } catch {
    return null;
  }
}

async function readPosixChildPids(parentPid: number): Promise<number[]> {
  try {
    const pgrepResult = await runProcess("pgrep", ["-P", String(parentPid)], {
      timeoutMs: 1_000,
      allowNonZeroExit: true,
      maxBufferBytes: 32_768,
      outputMode: "truncate",
    });
    if (pgrepResult.code === 1) return [];
    if (pgrepResult.code !== 0) return [];
    return pgrepResult.stdout
      .split(/\s+/g)
      .map((value) => Number(value))
      .filter((pid) => Number.isInteger(pid) && pid > 0);
  } catch {
    return [];
  }
}

async function readPosixCommand(pid: number): Promise<string> {
  try {
    const psResult = await runProcess("ps", ["-p", String(pid), "-o", "command="], {
      timeoutMs: 1_000,
      allowNonZeroExit: true,
      maxBufferBytes: 32_768,
      outputMode: "truncate",
    });
    return psResult.code === 0 ? psResult.stdout.trim() : "";
  } catch {
    return "";
  }
}

async function checkPosixSubprocessActivityByTreeWalk(
  terminalPid: number,
): Promise<TerminalSubprocessActivity> {
  let visited = 0;

  const inspectPid = async (parentPid: number): Promise<TerminalSubprocessActivity> => {
    if (visited >= POSIX_SUBPROCESS_TREE_WALK_MAX_VISITED) {
      return {
        cliKind: null,
        hasNonProviderSubprocess: true,
        hasProviderDescendant: false,
        hasRunningSubprocess: true,
      };
    }

    const childPids = await readPosixChildPids(parentPid);
    let activity = emptySubprocessActivity();
    for (const childPid of childPids) {
      visited += 1;
      const command = await readPosixCommand(childPid);
      if (!command) continue;
      const nestedActivity = await inspectPid(childPid);
      activity = includeChildActivity(activity, command, nestedActivity);
    }

    return activity;
  };

  return inspectPid(terminalPid);
}

async function checkPosixSubprocessActivity(
  terminalPid: number,
): Promise<TerminalSubprocessActivity> {
  try {
    const pgrepResult = await runProcess("pgrep", ["-P", String(terminalPid)], {
      timeoutMs: 1_000,
      allowNonZeroExit: true,
      maxBufferBytes: 32_768,
      outputMode: "truncate",
    });
    if (pgrepResult.code === 1) return emptySubprocessActivity();
    if (pgrepResult.code === 0 && pgrepResult.stdout.trim().length === 0) {
      return emptySubprocessActivity();
    }
  } catch {}

  const childrenByParentPid = await captureProcessChildrenMap();
  if (childrenByParentPid === null) return checkPosixSubprocessActivityByTreeWalk(terminalPid);
  return inspectSubprocessActivity(terminalPid, childrenByParentPid);
}

interface LinuxProcStat {
  readonly pid: number;
  readonly ppid: number;
  readonly comm: string;
}

export interface LinuxProcFileSystem {
  readonly readdir: (dirPath: string) => Promise<ReadonlyArray<string>>;
  readonly readFile: (filePath: string, signal: AbortSignal) => Promise<string>;
}

export interface LinuxProcCaptureOptions {
  readonly procRoot?: string;
  readonly timeoutMs?: number;
  readonly concurrency?: number;
  readonly fileSystem?: LinuxProcFileSystem;
}

const defaultLinuxProcFileSystem: LinuxProcFileSystem = {
  readdir: (dirPath) => fs.readdir(dirPath),
  readFile: (filePath, signal) => fs.readFile(filePath, { encoding: "utf8", signal }),
};

function isVanishedProcessError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return error.code === "ENOENT" || error.code === "ESRCH";
}

function parseLinuxProcStat(pid: number, raw: string): LinuxProcStat | null {
  // `comm` sits in parentheses and may contain spaces or parentheses, so split at the last ')'; the state and parent pid follow.
  const commStart = raw.indexOf("(");
  const commEnd = raw.lastIndexOf(")");
  if (commStart === -1 || commEnd < commStart) return null;
  const fields = raw
    .slice(commEnd + 1)
    .trim()
    .split(/\s+/g);
  const ppid = Number(fields[1]);
  if (!Number.isInteger(ppid) || ppid < 0) return null;
  return { pid, ppid, comm: raw.slice(commStart + 1, commEnd) };
}

async function readLinuxProcTree(
  rootPids: ReadonlyArray<number>,
  procRoot: string,
  concurrency: number,
  fileSystem: LinuxProcFileSystem,
  signal: AbortSignal,
): Promise<ProcessChildrenMap | null> {
  const readProcFile = async (pid: number, file: "cmdline" | "stat"): Promise<string | null> => {
    try {
      return await fileSystem.readFile(path.join(procRoot, String(pid), file), signal);
    } catch (error) {
      if (isVanishedProcessError(error)) return null;
      throw error;
    }
  };

  const entries = await fileSystem.readdir(procRoot);
  signal.throwIfAborted();
  const pids = entries.filter((name) => /^\d+$/.test(name)).map(Number);
  if (pids.length === 0) return null;

  const stats = await mapWithConcurrency(
    pids,
    concurrency,
    async (pid) => {
      const raw = await readProcFile(pid, "stat");
      if (raw === null) return null;
      const parsed = parseLinuxProcStat(pid, raw);
      if (parsed === null) throw new Error(`Unrecognized /proc/${pid}/stat`);
      return parsed;
    },
    signal,
  );
  const childPidsByParent = new Map<number, number[]>();
  const statByPid = new Map<number, LinuxProcStat>();
  for (const stat of stats) {
    if (stat === null) continue;
    statByPid.set(stat.pid, stat);
    const siblings = childPidsByParent.get(stat.ppid);
    if (siblings) siblings.push(stat.pid);
    else childPidsByParent.set(stat.ppid, [stat.pid]);
  }

  const descendantPids: number[] = [];
  const seen = new Set<number>(rootPids);
  const queue = [...rootPids];
  for (let pid = queue.shift(); pid !== undefined; pid = queue.shift()) {
    for (const childPid of childPidsByParent.get(pid) ?? []) {
      if (seen.has(childPid)) continue;
      seen.add(childPid);
      descendantPids.push(childPid);
      queue.push(childPid);
    }
  }
  const commands = await mapWithConcurrency(
    descendantPids,
    concurrency,
    async (pid) => {
      const raw = await readProcFile(pid, "cmdline");
      if (raw === null) return null;
      // Zombies and kernel threads have an empty cmdline; use `comm` instead.
      const command = raw.replaceAll("\u0000", " ").trim() || statByPid.get(pid)?.comm || "";
      return { pid, command };
    },
    signal,
  );

  const childrenByParentPid: ProcessChildrenMap = new Map();
  for (const entry of commands) {
    if (entry === null || entry.command.length === 0) continue;
    const ppid = statByPid.get(entry.pid)?.ppid;
    if (ppid === undefined) continue;
    const siblings = childrenByParentPid.get(ppid);
    if (siblings) siblings.push(entry);
    else childrenByParentPid.set(ppid, [entry]);
  }
  return childrenByParentPid;
}

export async function captureLinuxProcChildrenMap(
  rootPids: ReadonlyArray<number>,
  options: LinuxProcCaptureOptions = {},
): Promise<ProcessChildrenMap | null> {
  const controller = new AbortController();
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    deadlineTimer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, options.timeoutMs ?? LINUX_PROC_CAPTURE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      readLinuxProcTree(
        rootPids,
        options.procRoot ?? DEFAULT_LINUX_PROC_ROOT,
        options.concurrency ?? LINUX_PROC_READ_CONCURRENCY,
        options.fileSystem ?? defaultLinuxProcFileSystem,
        controller.signal,
      ),
      deadline,
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(deadlineTimer);
    controller.abort();
  }
}

export async function defaultSubprocessChecker(
  terminalPid: number,
): Promise<TerminalSubprocessActivity> {
  if (!Number.isInteger(terminalPid) || terminalPid <= 0) {
    return emptySubprocessActivity();
  }
  if (process.platform === "win32") {
    const childrenByParentPid = await captureWindowsProcessChildrenMap();
    return childrenByParentPid === null
      ? emptySubprocessActivity()
      : inspectSubprocessActivity(terminalPid, childrenByParentPid);
  }
  return checkPosixSubprocessActivity(terminalPid);
}
