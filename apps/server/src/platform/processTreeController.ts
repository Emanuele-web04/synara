// FILE: processTreeController.ts
// Purpose: Captures, inspects, and signals owned process trees across platforms.
// Layer: Server platform runtime

import { resolveWindowsTaskkillExecutable } from "@synara/shared/platformEnvironment";
import { execProcessFile, spawnProcessSync } from "@synara/shared/processRuntime";

import { captureWindowsProcessChildrenMap } from "./windowsProcessSnapshot.ts";

const PROCESS_TREE_SCAN_TIMEOUT_MS = 1_000;
const PROCESS_TREE_CAPTURE_ATTEMPTS = 2;
// The async scan runs off the event loop, so it can afford more time than the
// synchronous one. A failed capture makes teardown unprovable and quarantines
// the thread, so one slow `ps` on a loaded machine (or a transient fork failure)
// gets a longer timeout and spaced retries. The whole budget stays well inside
// the 10 s provider stop deadline that wraps teardown.
const ASYNC_PROCESS_TREE_SCAN_TIMEOUT_MS = 2_000;
const ASYNC_PROCESS_TREE_CAPTURE_BUDGET_MS = 4_000;
const ASYNC_PROCESS_TREE_CAPTURE_RETRY_DELAYS_MS = [100, 250] as const;
const ASYNC_PROCESS_TREE_MIN_SCAN_MS = 250;
const PROCESS_TREE_SCAN_MAX_BUFFER_BYTES = 8_388_608;
const PROCESS_COMMAND_SCAN_MAX_BUFFER_BYTES = 8_388_608;

export type ProcessChildrenMap = Map<number, Array<CapturedProcess>>;
export type ProcessIdentityMap = Map<number, CapturedProcess>;

export interface CapturedProcess {
  readonly pid: number;
  readonly command: string;
  /** POSIX lstart or Windows CIM CreationDate; rejects observed PID reuse. */
  readonly startedAt?: string;
}

export interface CapturedProcessTree {
  readonly descendants: CapturedProcess[];
  /** False when the platform process snapshot failed and descendant absence is unproven. */
  readonly captureComplete?: boolean;
  readonly captureError?: string;
}

export interface CapturedProcessTreeInspection {
  /** False when the process table could not be read, so exit cannot be proven. */
  readonly verified: boolean;
  readonly survivors: CapturedProcess[];
}

export type TerminalKillSignal = "SIGTERM" | "SIGKILL";

export interface ProcessTreeKiller {
  capture(rootPid: number): CapturedProcessTree;
  inspect?(tree: CapturedProcessTree): CapturedProcessTreeInspection;
  signal(input: {
    readonly rootPid: number;
    readonly signal: TerminalKillSignal;
    readonly tree: CapturedProcessTree;
    /**
     * True only when `tree.descendants` were identity-verified immediately
     * before this signal. This lets Windows use CIM CreationDate verification
     * without falling back to POSIX `ps` before forced descendant cleanup.
     */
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

export function collectDescendantProcesses(
  parentPid: number,
  childrenByParentPid: ProcessChildrenMap,
): CapturedProcess[] {
  const descendants: CapturedProcess[] = [];
  const stack = [...(childrenByParentPid.get(parentPid) ?? [])].reverse();
  const visited = new Set<number>([parentPid]);

  while (stack.length > 0) {
    const child = stack.pop();
    if (!child || visited.has(child.pid)) continue;
    visited.add(child.pid);
    descendants.push(child);

    const nestedChildren = childrenByParentPid.get(child.pid) ?? [];
    for (const nestedChild of [...nestedChildren].reverse()) {
      stack.push(nestedChild);
    }
  }

  return descendants;
}

const PROCESS_TABLE_SCAN_ARGS = ["-eo", "pid=,ppid=,lstart=,command="] as const;

function processTableScanOptions(timeoutMs: number) {
  return {
    // lstart uses locale-dependent %c; the parser expects the C locale's five tokens.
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

// The same full process-table scan without blocking the event loop. Reading
// every process takes tens of milliseconds on a busy machine, and teardown runs
// for each provider probe, so a synchronous scan stalls unrelated RPCs.
function captureProcessChildrenMap(timeoutMs: number): Promise<ProcessChildrenMap | string> {
  return new Promise((resolve) => {
    try {
      execProcessFile(
        "ps",
        PROCESS_TABLE_SCAN_ARGS,
        processTableScanOptions(timeoutMs),
        (error, stdout) => {
          if (!error) return resolve(parseProcessChildrenMap(stdout, true));
          const reason = error.code ?? error.signal;
          // The runtime error can include process-table stderr. Keep only the OS reason.
          resolve(reason == null ? "ps scan failed" : `ps scan failed (${reason})`);
        },
      );
    } catch {
      resolve("ps scan could not start");
    }
  });
}

async function captureProcessChildrenMapWithRetries(): Promise<ProcessChildrenMap | string> {
  const deadline = performance.now() + ASYNC_PROCESS_TREE_CAPTURE_BUDGET_MS;
  let snapshot = await captureProcessChildrenMap(ASYNC_PROCESS_TREE_SCAN_TIMEOUT_MS);
  for (const delayMs of ASYNC_PROCESS_TREE_CAPTURE_RETRY_DELAYS_MS) {
    if (typeof snapshot !== "string") break;
    if (deadline - performance.now() < delayMs + ASYNC_PROCESS_TREE_MIN_SCAN_MS) break;
    await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    // Backoff can wake late if the event loop is busy. Charge the real elapsed time.
    const scanBudgetMs = Math.floor(deadline - performance.now());
    if (scanBudgetMs < ASYNC_PROCESS_TREE_MIN_SCAN_MS) break;
    snapshot = await captureProcessChildrenMap(
      Math.min(ASYNC_PROCESS_TREE_SCAN_TIMEOUT_MS, scanBudgetMs),
    );
  }
  return snapshot;
}

function capturedTreeFromChildrenMap(
  rootPid: number,
  childrenByParentPid: ProcessChildrenMap | null,
): CapturedProcessTree {
  if (!childrenByParentPid) return { descendants: [], captureComplete: false };
  // A root absent from the snapshot — neither a child of another process
  // nor a parent key — is provably not running, and refusing to collect
  // also closes the stale-pid kill path. Sparse maps may legitimately list
  // a live root only as a parent key, so parentage alone counts as presence.
  if (!childrenByParentPid.has(rootPid) && !processesByPid(childrenByParentPid).has(rootPid)) {
    return { descendants: [], captureComplete: true };
  }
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
      ["-p", uniquePids.join(","), "-o", "pid=,ppid=,lstart=,command="],
      {
        env: { ...process.env, LC_ALL: "C" },
        encoding: "utf8",
        maxBuffer: PROCESS_COMMAND_SCAN_MAX_BUFFER_BYTES,
        timeout: PROCESS_TREE_SCAN_TIMEOUT_MS,
      },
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

/**
 * Signals an owned Windows process tree with `taskkill /T /F`, which is the
 * only tree-wide signal Windows provides, so `signal` is intentionally unused.
 *
 * This runs through the shared process boundary instead of a shell `exec`:
 * a shell-wrapped `taskkill` launches a visible `cmd.exe` under a GUI parent,
 * which flashes a console window on every teardown.
 */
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

/**
 * Roots a teardown must never collect or signal: pid <= 1 (launchd/init),
 * out-of-range values, and this process itself. A fake or stale pid reaching
 * teardown (a test handle claiming pid 1 walked launchd's whole descendant
 * tree and SIGTERM'd the user session) must fail closed, not kill.
 */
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
        // The synchronous terminal compatibility API cannot query CIM safely.
        // Windows teardown owners must use captureProcessTree below.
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
      const currentProcesses = deps.readCurrentProcesses(
        tree.descendants.map((descendant) => descendant.pid),
      );
      if (currentProcesses === null) {
        return { verified: false, survivors: [...tree.descendants] };
      }
      return {
        verified: true,
        survivors: tree.descendants.filter((descendant) => {
          const current = currentProcesses.get(descendant.pid);
          return current !== undefined && sameCapturedIdentity(descendant, current);
        }),
      };
    },
    signal: ({
      rootPid,
      signal,
      tree,
      verifiedDescendants = false,
      includeRootTree = true,
      onError,
    }) => {
      // Refuse even when a caller supplies its own tree: signalTree runs
      // `taskkill /T` across the live process tree itself, so an unsafe rootPid
      // would kill far more than `tree.descendants`.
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
          // The captured descendants were already signalled above. Signal the
          // POSIX root directly: `kill` needs no process-table walk, so teardown
          // cannot leak an unhandled error when PATH is sparse.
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
  // Start time adds evidence to the existing command check. POSIX lstart has
  // second resolution: it must not authorize a different command on its own.
  if (expected.command !== current.command) return false;
  return expected.startedAt === undefined || current.startedAt === expected.startedAt;
}

/** Capture descendants using the native platform observer. */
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
    const snapshot = await captureProcessChildrenMapWithRetries();
    return typeof snapshot === "string"
      ? { descendants: [], captureComplete: false, captureError: snapshot }
      : capturedTreeFromChildrenMap(rootPid, snapshot);
  }

  const childrenByParentPid = await (
    options.captureWindowsChildren ?? captureWindowsProcessChildrenMap
  )();
  if (!childrenByParentPid) return { descendants: [], captureComplete: false };
  return {
    descendants: collectDescendantProcesses(rootPid, childrenByParentPid),
    captureComplete: true,
  };
}

/** A fresh OS observation, independent of Node's potentially delayed exit notification. */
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
    const result = spawnProcessSync("ps", ["-p", String(rootPid), "-o", "stat="], {
      encoding: "utf8",
      maxBuffer: 1024,
      timeout: PROCESS_TREE_SCAN_TIMEOUT_MS,
    });
    if (result.error || result.status !== 0) return false;
    // kill(pid, 0) also succeeds for zombies. Accept only live POSIX process states;
    // Z (zombie), X (dead), missing output, and unknown states cannot prove liveness.
    return /^[RSDITUWt]/.test(result.stdout.trim());
  } catch {
    return false;
  }
}

/** Inspect the exact captured identities; snapshot failure is never interpreted as exit. */
export async function inspectProcessTree(
  tree: CapturedProcessTree,
  options: PlatformProcessTreeOptions = {},
): Promise<CapturedProcessTreeInspection> {
  if (tree.captureComplete === false) {
    return { verified: false, survivors: [...tree.descendants] };
  }
  if (tree.descendants.length === 0) return { verified: true, survivors: [] };

  const platform = options.platform ?? process.platform;
  const killer = options.processTreeKiller ?? defaultProcessTreeKiller;
  if (platform !== "win32") {
    return killer.inspect?.(tree) ?? { verified: false, survivors: [...tree.descendants] };
  }

  const childrenByParentPid = await (
    options.captureWindowsChildren ?? captureWindowsProcessChildrenMap
  )();
  if (!childrenByParentPid) {
    return { verified: false, survivors: [...tree.descendants] };
  }
  const currentByPid = processesByPid(childrenByParentPid);
  return {
    verified: true,
    survivors: tree.descendants.filter((expected) => {
      const current = currentByPid.get(expected.pid);
      return current !== undefined && sameCapturedIdentity(expected, current);
    }),
  };
}

/** Signal an owned tree through one platform boundary (`taskkill /T` on Windows). */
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

/**
 * Signal one owned child the way the host platform can honor it. POSIX callers
 * keep Node's direct, synchronous `child.kill` (a stopped git or CLI must not
 * depend on `ps`/`pgrep` being installed); Windows routes through the tree
 * boundary because a `.cmd` shim runs under cmd.exe and only `taskkill /T`
 * reaches the real command behind it.
 */
export function signalOwnedChildProcess(
  child: { readonly pid?: number | undefined; kill(signal?: NodeJS.Signals): unknown },
  signal: TerminalKillSignal,
  platform: NodeJS.Platform = process.platform,
): void {
  if (child.pid === undefined || !isSignalablePid(child.pid)) return;
  if (platform === "win32") {
    signalProcessTree({ rootPid: child.pid, signal });
    return;
  }
  child.kill(signal);
}

export const defaultProcessTreeKiller: ProcessTreeKiller = createProcessTreeKiller();
