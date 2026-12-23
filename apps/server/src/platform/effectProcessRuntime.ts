import {
  lowerProcessPriority,
  prepareProcess,
  type ProcessLaunchInput,
} from "@synara/shared/platformProcess";
import { Effect, PlatformError } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";
import { providerProcessPriorityEnabled } from "../providerProcessPriority";

export function spawnProviderProcess(
  spawner: Pick<ChildProcessSpawner.ChildProcessSpawner["Service"], "spawn">,
  command: string,
  args: ReadonlyArray<string>,
  options: EffectProcessRuntimeOptions = {},
): ReturnType<ChildProcessSpawner.ChildProcessSpawner["Service"]["spawn"]> {
  return Effect.gen(function* () {
    const enabled = yield* providerProcessPriorityEnabled;
    const prepared = yield* Effect.try({
      try: () =>
        prepareEffectProcessCommand(command, args, {
          ...options,
          lowerPriority: enabled,
        }),
      catch: (cause) =>
        PlatformError.badArgument({
          module: "ChildProcess",
          method: "spawn",
          description: cause instanceof Error ? cause.message : "Invalid process launch arguments.",
          cause,
        }),
    });
    const child = yield* spawner.spawn(prepared.command);
    if (
      enabled &&
      ((options.platform ?? process.platform) === "win32" || !prepared.priorityBeforeExec)
    ) {
      lowerProcessPriority(child.pid, options);
    }
    return child;
  });
}

type ProcessPlanningOptions = Pick<ProcessLaunchInput, "platform" | "lowerPriority">;

// The pinned Effect revision predates these Node-only Windows options; the platform-node-shared patch reads them from the command.
type EffectWindowsCommandOptions = ChildProcess.CommandOptions & {
  readonly windowsHide?: boolean;
  readonly windowsVerbatimArguments?: boolean;
};

export type EffectProcessRuntimeOptions = Omit<
  ChildProcess.CommandOptions,
  "shell" | "windowsVerbatimArguments"
> &
  ProcessPlanningOptions;

/** No requireExecutable (the spawner is injectable); unresolved POSIX executables bypass the priority launcher so ENOENT/EACCES surface. */
export function makeEffectProcessCommand(
  command: string,
  args: ReadonlyArray<string>,
  options: EffectProcessRuntimeOptions = {},
): ReturnType<typeof ChildProcess.make> {
  return prepareEffectProcessCommand(command, args, options).command;
}

function prepareEffectProcessCommand(
  command: string,
  args: ReadonlyArray<string>,
  options: EffectProcessRuntimeOptions,
): { command: ReturnType<typeof ChildProcess.make>; priorityBeforeExec: boolean } {
  const { platform, lowerPriority, ...commandOptions } = options;
  const effectivePlatform = platform ?? process.platform;

  // Priority-enabled POSIX agents must adjust scheduling before exec: Linux nice is per-thread, so post-spawn adjustment misses threads.
  if (effectivePlatform !== "win32" && !lowerPriority) {
    return {
      command: ChildProcess.make(command, [...args], { ...commandOptions, shell: false }),
      priorityBeforeExec: false,
    };
  }

  const cwd = typeof commandOptions.cwd === "string" ? commandOptions.cwd : undefined;
  const env = commandOptions.env as NodeJS.ProcessEnv | undefined;
  const plan = prepareProcess(command, args, {
    platform: effectivePlatform,
    ...(lowerPriority ? { lowerPriority: true } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(env !== undefined ? { env } : {}),
  });

  const effectOptions: EffectWindowsCommandOptions = {
    ...commandOptions,
    shell: false,
    ...(plan.windowsHide ? { windowsHide: true } : {}),
    ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  };

  return {
    command: ChildProcess.make(plan.command, plan.args, effectOptions),
    priorityBeforeExec: plan.priorityBeforeExec === true,
  };
}
