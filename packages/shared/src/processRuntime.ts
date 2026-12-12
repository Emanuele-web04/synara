// FILE: processRuntime.ts
// Purpose: Spawns Node child processes from platform-neutral launch requests.
// Layer: Shared platform runtime

import {
  execSync as nodeExecSync,
  execFile as nodeExecFile,
  spawn as nodeSpawn,
  spawnSync as nodeSpawnSync,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
  type ExecFileException,
  type ExecFileOptionsWithStringEncoding,
  type ExecSyncOptionsWithStringEncoding,
  type SpawnOptions,
  type SpawnSyncOptionsWithBufferEncoding,
  type SpawnSyncOptionsWithStringEncoding,
  type SpawnSyncReturns,
} from "node:child_process";

import {
  lowerProcessPriority,
  prepareProcess,
  type ProcessLaunchInput,
  type ProcessLaunchPlan,
} from "./platformProcess.ts";
import { resolveWindowsComSpec, resolveWindowsTaskkillExecutable } from "./platformEnvironment.ts";

import { trackProcessSpawn } from "./processSpawnOutcome.ts";
export { didProcessFailToSpawn } from "./processSpawnOutcome.ts";

type ProcessPlanningOptions = Pick<ProcessLaunchInput, "platform" | "requireExecutable">;

type ProcessGroupOptions = {
  /** Own a POSIX process group while keeping Windows launches attached for tree control. */
  readonly ownProcessGroup?: boolean;
  /** Opt-in for agent processes; internal request-path helpers keep their priority. */
  readonly lowerPriority?: boolean;
};

export type RuntimeSpawnOptions = Omit<
  SpawnOptions,
  "shell" | "windowsHide" | "windowsVerbatimArguments"
> &
  ProcessPlanningOptions &
  ProcessGroupOptions;

export type RuntimeSpawnSyncStringOptions = Omit<
  SpawnSyncOptionsWithStringEncoding,
  "shell" | "windowsHide" | "windowsVerbatimArguments"
> &
  ProcessPlanningOptions;

export type RuntimeSpawnSyncBufferOptions = Omit<
  SpawnSyncOptionsWithBufferEncoding,
  "shell" | "windowsHide" | "windowsVerbatimArguments"
> &
  ProcessPlanningOptions;

export type RuntimeExecFileOptions = Omit<
  ExecFileOptionsWithStringEncoding,
  "shell" | "windowsHide" | "windowsVerbatimArguments"
> &
  ProcessPlanningOptions;

export type RuntimeExecShellSyncOptions = Omit<
  ExecSyncOptionsWithStringEncoding,
  "shell" | "windowsHide"
> &
  Pick<ProcessLaunchInput, "platform">;

type PipeStdio = "pipe" | readonly ["pipe", "pipe", "pipe"];
type PlanningOptions =
  | RuntimeSpawnOptions
  | RuntimeSpawnSyncStringOptions
  | RuntimeSpawnSyncBufferOptions
  | RuntimeExecFileOptions;

function planFromOptions(
  command: string,
  args: ReadonlyArray<string>,
  options: PlanningOptions,
): ProcessLaunchPlan {
  return prepareProcess(command, args, {
    ...("lowerPriority" in options && options.lowerPriority ? { lowerPriority: true } : {}),
    ...(options.platform !== undefined ? { platform: options.platform } : {}),
    ...(typeof options.cwd === "string" ? { cwd: options.cwd } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.requireExecutable !== undefined
      ? { requireExecutable: options.requireExecutable }
      : {}),
  });
}

function runtimeOptions<T extends ProcessPlanningOptions & ProcessGroupOptions>(
  options: T,
): Omit<T, "platform" | "requireExecutable" | "ownProcessGroup" | "lowerPriority"> {
  const {
    platform: _platform,
    requireExecutable: _requireExecutable,
    ownProcessGroup: _ownProcessGroup,
    lowerPriority: _lowerPriority,
    ...nodeOptions
  } = options;
  return nodeOptions;
}

/** Spawn a process without exposing platform-specific Node flags to callers. */
export function spawnProcess(
  command: string,
  args: ReadonlyArray<string>,
  options?: RuntimeSpawnOptions & { readonly stdio?: PipeStdio },
): ChildProcessWithoutNullStreams;
export function spawnProcess(
  command: string,
  args: ReadonlyArray<string>,
  options: RuntimeSpawnOptions,
): ChildProcess;
export function spawnProcess(
  command: string,
  args: ReadonlyArray<string>,
  options: RuntimeSpawnOptions = {},
): ChildProcess {
  const plan = planFromOptions(command, args, options);
  return spawnPlannedProcess(plan, options);
}

/** Spawn an already planned command. Used by infrastructure that logs the plan first. */
export function spawnPlannedProcess(
  plan: ProcessLaunchPlan,
  options?: RuntimeSpawnOptions & { readonly stdio?: PipeStdio },
): ChildProcessWithoutNullStreams;
export function spawnPlannedProcess(
  plan: ProcessLaunchPlan,
  options: RuntimeSpawnOptions,
): ChildProcess;
export function spawnPlannedProcess(
  plan: ProcessLaunchPlan,
  options: RuntimeSpawnOptions = {},
): ChildProcess {
  const child = nodeSpawn(plan.command, plan.args, {
    ...runtimeOptions(options),
    ...(options.ownProcessGroup
      ? {
          detached:
            plan.executionBackend === "native" &&
            (options.platform ?? process.platform) !== "win32",
        }
      : {}),
    shell: false,
    windowsHide: plan.windowsHide,
    windowsVerbatimArguments: plan.windowsVerbatimArguments,
  });
  if (
    options.lowerPriority &&
    ((options.platform ?? process.platform) === "win32" || !plan.priorityBeforeExec)
  ) {
    lowerProcessPriority(child.pid, options);
  }
  return trackProcessSpawn(child);
}

/** Synchronous counterpart used by bounded discovery and compatibility probes. */
export function spawnProcessSync(
  command: string,
  args: ReadonlyArray<string>,
  options: RuntimeSpawnSyncStringOptions,
): SpawnSyncReturns<string>;
export function spawnProcessSync(
  command: string,
  args: ReadonlyArray<string>,
  options?: RuntimeSpawnSyncBufferOptions,
): SpawnSyncReturns<Buffer>;
export function spawnProcessSync(
  command: string,
  args: ReadonlyArray<string>,
  options: RuntimeSpawnSyncStringOptions | RuntimeSpawnSyncBufferOptions = {},
): SpawnSyncReturns<string> | SpawnSyncReturns<Buffer> {
  const plan = planFromOptions(command, args, options);
  return nodeSpawnSync(plan.command, plan.args, {
    ...runtimeOptions(options),
    shell: false,
    windowsHide: plan.windowsHide,
    windowsVerbatimArguments: plan.windowsVerbatimArguments,
  }) as SpawnSyncReturns<string> | SpawnSyncReturns<Buffer>;
}

/**
 * Runs an explicitly configured shell snippet while keeping host shell and
 * window policy inside the shared process boundary.
 */
export function execShellCommandSync(
  command: string,
  options: RuntimeExecShellSyncOptions,
): string {
  const { platform = process.platform, ...nodeOptions } = options;
  const env = nodeOptions.env ?? process.env;
  return nodeExecSync(command, {
    ...nodeOptions,
    shell: platform === "win32" ? resolveWindowsComSpec(env) : "/bin/sh",
    windowsHide: platform === "win32",
  });
}

export type TerminalKillSignal = "SIGTERM" | "SIGKILL";

/**
 * Roots a teardown must never signal: pid <= 1 (launchd/init), out-of-range
 * values, and this process itself.
 */
function isSignalableOwnedPid(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 1 && pid <= 0x7fffffff && pid !== process.pid;
}

/**
 * Signals an owned Windows process tree with `taskkill /T /F`, the only
 * tree-wide signal Windows provides. It runs through this boundary rather than
 * a shell `exec`, because a shell-wrapped `taskkill` flashes a console window
 * under a GUI parent.
 */
function signalWindowsProcessTree(rootPid: number): void {
  try {
    execProcessFile(
      resolveWindowsTaskkillExecutable(),
      ["/pid", String(rootPid), "/T", "/F"],
      { encoding: "utf8" },
      () => undefined,
    );
  } catch {
    // A tree that is already gone needs no second signal.
  }
}

/**
 * Signal one owned child the way the host platform can honor it. POSIX callers
 * keep Node's direct `child.kill`; Windows routes through the tree boundary
 * because an npm-installed CLI is a `.cmd` shim whose real process runs under
 * cmd.exe, so signalling the wrapper leaves the command itself running.
 */
export function signalOwnedChildProcess(
  child: { readonly pid?: number | undefined; kill(signal?: NodeJS.Signals): unknown },
  signal: TerminalKillSignal,
  platform: NodeJS.Platform = process.platform,
): void {
  if (child.pid === undefined || !isSignalableOwnedPid(child.pid)) return;
  if (platform === "win32") {
    signalWindowsProcessTree(child.pid);
    return;
  }
  child.kill(signal);
}

/** Callback-compatible execFile for SDK hooks that require that interface. */
export function execProcessFile(
  command: string,
  args: ReadonlyArray<string>,
  options: RuntimeExecFileOptions,
  callback: (error: ExecFileException | null, stdout: string, stderr: string) => void,
): ChildProcess {
  const plan = planFromOptions(command, args, options);
  return trackProcessSpawn(
    nodeExecFile(
      plan.command,
      plan.args,
      {
        ...runtimeOptions(options),
        shell: false,
        windowsHide: plan.windowsHide,
        windowsVerbatimArguments: plan.windowsVerbatimArguments,
      },
      callback,
    ),
  );
}
