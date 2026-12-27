import type { ExecFileException } from "node:child_process";
import { resolveWindowsTaskkillExecutable } from "@synara/shared/platformEnvironment";
import {
  execProcessFile,
  signalOwnedChildProcess,
  spawnProcessSync,
  type RuntimeExecFileOptions,
  type TerminalKillSignal,
} from "@synara/shared/processRuntime";

import { captureWindowsProcessChildrenMap } from "./windowsProcessSnapshot.ts";

const PROCESS_TREE_SCAN_TIMEOUT_MS = 1_000;
const PROCESS_TREE_CAPTURE_ATTEMPTS = 2;
// A failed capture quarantines the thread, so the async scan gets a longer timeout and retries, inside the 10 s provider stop deadline.
const ASYNC_PROCESS_TREE_SCAN_TIMEOUT_MS = 2_000;
const ASYNC_PROCESS_TREE_CAPTURE_BUDGET_MS = 4_000;
const ASYNC_PROCESS_TREE_CAPTURE_RETRY_DELAYS_MS = [100, 250] as const;
const ASYNC_PROCESS_TREE_MIN_SCAN_MS = 250;
const PROCESS_TREE_SCAN_MAX_BUFFER_BYTES = 8_388_608;

export type ProcessChildrenMap = Map<number, Array<CapturedProcess>>;
export type ProcessIdentityMap = Map<number, CapturedProcess>;

export interface CapturedProcess {
  readonly pid: number;
  readonly command: string;
  readonly startedAt?: string;
}

export interface CapturedProcessTree {
  readonly descendants: CapturedProcess[];
  readonly captureComplete?: boolean;
  readonly captureError?: string;
}

export interface CapturedProcessTreeInspection {
  readonly verified: boolean;
  readonly survivors: CapturedProcess[];
}

export type { TerminalKillSignal };

export { signalOwnedChildProcess };

export interface ProcessTreeKiller {
  capture(rootPid: number): CapturedProcessTree;
  inspect?(tree: CapturedProcessTree): CapturedProcessTreeInspection;
  signal(input: {
    readonly rootPid: number;
    readonly signal: TerminalKillSignal;
    readonly tree: CapturedProcessTree;
    /** True only when descendants were identity-verified just before the signal, so Windows can use CIM without falling back to POSIX ps. */
    readonly verifiedDescendants?: boolean | undefined;
    readonly includeRootTree?: boolean | undefined;
    readonly onError: (
      error: Error,
      context: { readonly pid: number; readonly source: "root-tree" | "captured" },
    ) => void;
  }): void;
}

export interface ProcessTreeKillerDependencies {
  readonly platform: NodeJS.Platform;
  readonly captureChildrenMap: () => ProcessChildrenMap | null;
  readonly readCurrentProcesses: (pids: readonly number[]) => ProcessIdentityMap | null;
  readonly signalPid: (pid: number, signal: TerminalKillSignal) => Error | null;
  readonly signalTree: (
    rootPid: number,
    signal: TerminalKillSignal,
    callback: (error?: Error | null) => void,
  ) => void;
}

export interface PlatformProcessTreeOptions {
  readonly platform?: NodeJS.Platform;
  readonly processTreeKiller?: ProcessTreeKiller;
  readonly captureWindowsChildren?: () => Promise<ProcessChildrenMap | null>;
  readonly posixInspectionTimeoutMs?: number;
}

function isSignalablePid(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 1 && pid <= 0x7fffffff;
}

export function parseProcessChildrenMap(
  psOutput: string,
  includeStartTime = false,
): ProcessChildrenMap {
  const childrenByParentPid: ProcessChildrenMap = new Map();
  for (const line of psOutput.split(/\r?\n/g)) {
    const [pidRaw, ppidRaw, ...commandParts] = line.trim().split(/\s+/g);
    const pid = Number(pidRaw);
    const ppid = Number(ppidRaw);
    const startedAt = includeStartTime ? commandParts.splice(0, 5).join(" ") : undefined;
    const command = commandParts.join(" ").trim();
    if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue;
    if (command.length === 0) continue;
    const siblings = childrenByParentPid.get(ppid) ?? [];
    siblings.push({ pid, command, ...(startedAt ? { startedAt } : {}) });
    childrenByParentPid.set(ppid, siblings);
  }
  return childrenByParentPid;
}

const windowsUtcTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/u;

export function collectDescendantProcesses(
  parentPid: number,
  childrenByParentPid: ProcessChildrenMap,
  windowsIdentities?: ProcessIdentityMap,
): CapturedProcess[] {
  const descendants: CapturedProcess[] = [];
  const stack: CapturedProcess[] = [];
  const pushChildren = (pid: number) => {
    const children = childrenByParentPid.get(pid);
    if (!children) return;
    const parentStart = windowsIdentities?.get(pid)?.startedAt;
    for (let index = children.length - 1; index >= 0; index--) {
      const child = children[index]!;
      // Windows retains the original parent PID after exit. Compare only the
      // worker's fixed-width UTC timestamps, keeping unknown or tied identities.
      if (
        parentStart &&
        child.startedAt &&
        child.startedAt < parentStart &&
        windowsUtcTimestamp.test(parentStart) &&
        windowsUtcTimestamp.test(child.startedAt)
      )
        continue;
      stack.push(child);
    }
  };
  pushChildren(parentPid);
  const visited = new Set<number>([parentPid]);

  while (stack.length > 0) {
    const child = stack.pop();
    if (!child || visited.has(child.pid)) continue;
    visited.add(child.pid);
    descendants.push(child);

    pushChildren(child.pid);
  }

  return descendants;
}

const PROCESS_IDENTITY_FIELDS = "pid=,ppid=,lstart=,command=";
const PROCESS_TABLE_SCAN_ARGS = ["-eo", PROCESS_IDENTITY_FIELDS] as const;

function processTableScanOptions(timeoutMs: number) {
  return {
    env: { ...process.env, LC_ALL: "C" },
    encoding: "utf8" as const,
    maxBuffer: PROCESS_TREE_SCAN_MAX_BUFFER_BYTES,
    timeout: timeoutMs,
  };
}

function captureProcessChildrenMapSync(): ProcessChildrenMap | null {
  try {
    const result = spawnProcessSync(
      "ps",
      PROCESS_TABLE_SCAN_ARGS,
      processTableScanOptions(PROCESS_TREE_SCAN_TIMEOUT_MS),
    );
    if (result.error || result.status !== 0) return null;
    return parseProcessChildrenMap(result.stdout, true);
  } catch {
    return null;
  }
}

function observePosixProcesses(args: readonly string[], options: RuntimeExecFileOptions) {
  return new Promise<{
    error: ExecFileException | null;
    stdout: string;
    stderr: string;
  }>((resolve) => {
    execProcessFile("ps", args, options, (error, stdout, stderr) => {
      resolve({ error, stdout, stderr });
    });
  });
}

async function captureProcessChildrenMap(timeoutMs: number): Promise<ProcessChildrenMap | string> {
  try {
    const { error, stdout } = await observePosixProcesses(
      PROCESS_TABLE_SCAN_ARGS,
      processTableScanOptions(timeoutMs),
    );
    if (!error) return parseProcessChildrenMap(stdout, true);
    const reason = error.code ?? error.signal;
    // The runtime error can include process-table stderr. Keep only the OS reason.
    return reason == null ? "ps scan failed" : `ps scan failed (${reason})`;
  } catch {
    return "ps scan could not start";
  }
}

async function captureProcessChildrenMapWithRetries(): Promise<ProcessChildrenMap | string> {
  const deadline = performance.now() + ASYNC_PROCESS_TREE_CAPTURE_BUDGET_MS;
  let snapshot = await captureProcessChildrenMap(ASYNC_PROCESS_TREE_SCAN_TIMEOUT_MS);
  for (const delayMs of ASYNC_PROCESS_TREE_CAPTURE_RETRY_DELAYS_MS) {
    if (typeof snapshot !== "string") break;
    if (deadline - performance.now() < delayMs + ASYNC_PROCESS_TREE_MIN_SCAN_MS) break;
    await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    const scanBudgetMs = Math.floor(deadline - performance.now());
    if (scanBudgetMs < ASYNC_PROCESS_TREE_MIN_SCAN_MS) break;
    snapshot = await captureProcessChildrenMap(
      Math.min(ASYNC_PROCESS_TREE_SCAN_TIMEOUT_MS, scanBudgetMs),
    );
  }
  return snapshot;
}

let queuedPosixCapture: Promise<ProcessChildrenMap | string> | undefined;

function captureFreshPosixProcessTable(): Promise<ProcessChildrenMap | string> {
  queuedPosixCapture ??= Promise.resolve().then(() => {
    queuedPosixCapture = undefined;
    return captureProcessChildrenMapWithRetries();
  });
  return queuedPosixCapture;
}

function capturedTreeFromChildrenMap(
  rootPid: number,
  childrenByParentPid: ProcessChildrenMap | null,
): CapturedProcessTree {
  if (!childrenByParentPid) return { descendants: [], captureComplete: false };
  return {
    descendants: collectDescendantProcesses(rootPid, childrenByParentPid),
    captureComplete: true,
  };
}

function readCurrentProcesses(pids: readonly number[]): ProcessIdentityMap | null {
  const uniquePids = [...new Set(pids.filter(isSignalablePid))];
  if (uniquePids.length === 0) return new Map();
  try {
    const result = spawnProcessSync(
      "ps",
      ["-p", uniquePids.join(","), "-o", PROCESS_IDENTITY_FIELDS],
      processTableScanOptions(PROCESS_TREE_SCAN_TIMEOUT_MS),
    );
    if (result.error) return null;
    // ps exits 1 when none of the requested PIDs exist; other errors are unknown.
    if (result.status !== 0 && (result.status !== 1 || result.stderr.trim().length > 0))
      return null;
    return processesByPid(parseProcessChildrenMap(result.stdout, true));
  } catch {
    return null;
  }
}

async function readCurrentProcessesAsync(
  pids: readonly number[],
  timeoutMs: number,
): Promise<ProcessIdentityMap | null> {
  const uniquePids = [...new Set(pids.filter(isSignalablePid))];
  if (uniquePids.length === 0) return new Map();
  try {
    const { error, stdout, stderr } = await observePosixProcesses(
      ["-p", uniquePids.join(","), "-o", PROCESS_IDENTITY_FIELDS],
      processTableScanOptions(timeoutMs),
    );
    // An empty selection exits 1 with no diagnostic. Probe failures prove nothing.
    if (error && (error.code !== 1 || error.signal || stderr.trim().length > 0)) return null;
    return processesByPid(parseProcessChildrenMap(stdout, true));
  } catch {
    return null;
  }
}

function signalPid(pid: number, signal: TerminalKillSignal): Error | null {
  if (!isSignalablePid(pid)) return null;
  try {
    globalThis.process.kill(pid, signal);
    return null;
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno?.code === "ESRCH") return null;
    return error instanceof Error ? error : new Error(String(error));
  }
}

/** taskkill /T /F is Windows' only tree-wide signal; run it via the process boundary since a shell wrapper flashes a visible cmd.exe. */
function signalWindowsProcessTree(
  rootPid: number,
  _signal: TerminalKillSignal,
  callback: (error?: Error | null) => void,
): void {
  try {
    execProcessFile(
      resolveWindowsTaskkillExecutable(),
      ["/pid", String(rootPid), "/T", "/F"],
      { encoding: "utf8" },
      (error) => callback(error),
    );
  } catch (error) {
    callback(error instanceof Error ? error : new Error(String(error)));
  }
}

function capturedProcessesForSignal(
  descendants: readonly CapturedProcess[],
  signal: TerminalKillSignal,
  readProcesses: (pids: readonly number[]) => ProcessIdentityMap | null,
  verifiedDescendants: boolean,
): CapturedProcess[] {
  const safeDescendants = descendants.filter((descendant) => isSignalablePid(descendant.pid));
  if (verifiedDescendants || signal !== "SIGKILL") return safeDescendants;
  const currentProcesses = readProcesses(safeDescendants.map((descendant) => descendant.pid));
  return safeDescendants.filter((descendant) => {
    const current = currentProcesses?.get(descendant.pid);
    return current !== undefined && sameCapturedIdentity(descendant, current);
  });
}

/** Roots with pid <= 1, out of range or self fail closed: a fake pid 1 once walked launchd's tree and SIGTERM'd the user session. */
function isUnsafeProcessTreeRoot(rootPid: number): boolean {
  return !isSignalablePid(rootPid) || rootPid === globalThis.process.pid;
}

export function createProcessTreeKiller(
  dependencies: Partial<ProcessTreeKillerDependencies> = {},
): ProcessTreeKiller {
  const deps: ProcessTreeKillerDependencies = {
    platform: globalThis.process.platform,
    captureChildrenMap: captureProcessChildrenMapSync,
    readCurrentProcesses,
    signalPid,
    signalTree: signalWindowsProcessTree,
    ...dependencies,
  };

  return {
    capture: (rootPid) => {
      if (isUnsafeProcessTreeRoot(rootPid)) {
        return { descendants: [], captureComplete: false };
      }
      if (deps.platform === "win32") {
        // The sync API cannot query CIM safely; Windows teardown owners must use captureProcessTree.
        return { descendants: [], captureComplete: false };
      }
      let childrenByParentPid: ProcessChildrenMap | null = null;
      for (
        let attempt = 0;
        attempt < PROCESS_TREE_CAPTURE_ATTEMPTS && !childrenByParentPid;
        attempt += 1
      ) {
        childrenByParentPid = deps.captureChildrenMap();
      }
      return capturedTreeFromChildrenMap(rootPid, childrenByParentPid);
    },
    inspect: (tree) => {
      if (tree.captureComplete === false) {
        return { verified: false, survivors: [...tree.descendants] };
      }
      if (tree.descendants.length === 0) {
        return { verified: true, survivors: [] };
      }
      return inspectCapturedProcesses(
        tree.descendants,
        deps.readCurrentProcesses(tree.descendants.map((descendant) => descendant.pid)),
      );
    },
    signal: ({
      rootPid,
      signal,
      tree,
      verifiedDescendants = false,
      includeRootTree = true,
      onError,
    }) => {
      // Refuse even with a caller-supplied tree: signalTree runs taskkill /T on the live tree, so an unsafe rootPid kills far more.
      if (isUnsafeProcessTreeRoot(rootPid)) return;
      const capturedProcesses = capturedProcessesForSignal(
        tree.descendants,
        signal,
        deps.readCurrentProcesses,
        verifiedDescendants,
      );
      for (const descendant of capturedProcesses.toReversed()) {
        const error = deps.signalPid(descendant.pid, signal);
        if (error) onError(error, { pid: descendant.pid, source: "captured" });
      }
      if (includeRootTree) {
        if (deps.platform === "win32") {
          deps.signalTree(rootPid, signal, (error) => {
            if (error) onError(error, { pid: rootPid, source: "root-tree" });
          });
        } else {
          // Signal the POSIX root directly: kill needs no process-table walk, so teardown cannot leak an error when PATH is sparse.
          const error = deps.signalPid(rootPid, signal);
          if (error) onError(error, { pid: rootPid, source: "root-tree" });
        }
      }
    },
  };
}

function processesByPid(childrenByParentPid: ProcessChildrenMap): Map<number, CapturedProcess> {
  const result = new Map<number, CapturedProcess>();
  for (const children of childrenByParentPid.values()) {
    for (const child of children) result.set(child.pid, child);
  }
  return result;
}

function sameCapturedIdentity(expected: CapturedProcess, current: CapturedProcess): boolean {
  // POSIX lstart has second resolution, so start time only adds to the command check and never authorizes alone.
  if (expected.command !== current.command) return false;
  return expected.startedAt === undefined || current.startedAt === expected.startedAt;
}

function inspectCapturedProcesses(
  descendants: readonly CapturedProcess[],
  currentProcesses: ProcessIdentityMap | null,
): CapturedProcessTreeInspection {
  if (!currentProcesses) return { verified: false, survivors: [...descendants] };
  return {
    verified: true,
    survivors: descendants.filter((expected) => {
      const current = currentProcesses.get(expected.pid);
      return current !== undefined && sameCapturedIdentity(expected, current);
    }),
  };
}

export async function captureProcessTree(
  rootPid: number,
  options: PlatformProcessTreeOptions = {},
): Promise<CapturedProcessTree> {
  if (isUnsafeProcessTreeRoot(rootPid)) {
    return { descendants: [], captureComplete: false };
  }
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") {
    if (options.processTreeKiller) return options.processTreeKiller.capture(rootPid);
    const snapshot = await captureFreshPosixProcessTable();
    return typeof snapshot === "string"
      ? { descendants: [], captureComplete: false, captureError: snapshot }
      : capturedTreeFromChildrenMap(rootPid, snapshot);
  }

  const childrenByParentPid = await (
    options.captureWindowsChildren ?? captureWindowsProcessChildrenMap
  )();
  if (!childrenByParentPid) return { descendants: [], captureComplete: false };
  return {
    descendants: collectDescendantProcesses(
      rootPid,
      childrenByParentPid,
      processesByPid(childrenByParentPid),
    ),
    captureComplete: true,
  };
}

export async function isProcessRunning(
  rootPid: number,
  options: PlatformProcessTreeOptions = {},
): Promise<boolean> {
  if (!isSignalablePid(rootPid)) return false;
  try {
    if ((options.platform ?? process.platform) === "win32") {
      const snapshot = await (options.captureWindowsChildren ?? captureWindowsProcessChildrenMap)();
      if (snapshot === null) return false;
      return processesByPid(snapshot).has(rootPid);
    }
    const { error, stdout } = await observePosixProcesses(["-p", String(rootPid), "-o", "stat="], {
      encoding: "utf8",
      maxBuffer: 1024,
      timeout: PROCESS_TREE_SCAN_TIMEOUT_MS,
    });
    if (error) return false;
    // kill(pid, 0) also succeeds for zombies. Accept only live POSIX process states;
    // Z (zombie), X (dead), missing output, and unknown states cannot prove liveness.
    return /^[RSDITUWt]/.test(stdout.trim());
  } catch {
    return false;
  }
}

export async function inspectProcessTree(
  tree: CapturedProcessTree,
  options: PlatformProcessTreeOptions = {},
): Promise<CapturedProcessTreeInspection> {
  if (tree.captureComplete === false) {
    return { verified: false, survivors: [...tree.descendants] };
  }
  if (tree.descendants.length === 0) return { verified: true, survivors: [] };

  const platform = options.platform ?? process.platform;
  if (platform !== "win32") {
    if (options.processTreeKiller) {
      return (
        options.processTreeKiller.inspect?.(tree) ?? {
          verified: false,
          survivors: [...tree.descendants],
        }
      );
    }
    const timeoutMs = Math.min(
      PROCESS_TREE_SCAN_TIMEOUT_MS,
      options.posixInspectionTimeoutMs ?? PROCESS_TREE_SCAN_TIMEOUT_MS,
    );
    return inspectCapturedProcesses(
      tree.descendants,
      await readCurrentProcessesAsync(
        tree.descendants.map((descendant) => descendant.pid),
        timeoutMs,
      ),
    );
  }

  const childrenByParentPid = await (
    options.captureWindowsChildren ?? captureWindowsProcessChildrenMap
  )();
  return inspectCapturedProcesses(
    tree.descendants,
    childrenByParentPid ? processesByPid(childrenByParentPid) : null,
  );
}

export function signalProcessTree(input: {
  readonly rootPid: number;
  readonly signal: TerminalKillSignal;
  readonly tree?: CapturedProcessTree;
  readonly verifiedDescendants?: boolean;
  readonly includeRootTree?: boolean;
  readonly onError?: (
    error: Error,
    context: { readonly pid: number; readonly source: "root-tree" | "captured" },
  ) => void;
  readonly processTreeKiller?: ProcessTreeKiller;
}): void {
  if (!isSignalablePid(input.rootPid)) return;
  (input.processTreeKiller ?? defaultProcessTreeKiller).signal({
    rootPid: input.rootPid,
    signal: input.signal,
    tree: input.tree ?? { descendants: [], captureComplete: false },
    verifiedDescendants: input.verifiedDescendants,
    includeRootTree: input.includeRootTree,
    onError: input.onError ?? (() => undefined),
  });
}

export const defaultProcessTreeKiller: ProcessTreeKiller = createProcessTreeKiller();
