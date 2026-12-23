import type {
  SpawnOptions as ClaudeSpawnOptions,
  SpawnedProcess as ClaudeSpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk";
import { spawnProcess } from "@synara/shared/processRuntime";

import type { ProcessExitHandle } from "../platform/supervisedProcessTeardown.ts";

export type ClaudeOwnedProcess = ClaudeSpawnedProcess & ProcessExitHandle;

export function spawnOwnedClaudeCodeProcess(
  options: ClaudeSpawnOptions,
  behavior: { readonly lowerPriority?: boolean; readonly stderr?: "inherit" | "ignore" } = {},
): ClaudeOwnedProcess {
  return spawnProcess(options.command, options.args, {
    lowerPriority: behavior.lowerPriority ?? false,
    requireExecutable: true,
    ...(options.cwd ? { cwd: options.cwd } : {}),
    env: options.env,
    signal: options.signal,
    stdio: ["pipe", "pipe", behavior.stderr ?? "inherit"],
  }) as unknown as ClaudeOwnedProcess;
}
