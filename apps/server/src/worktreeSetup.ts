import * as fs from "node:fs/promises";
import * as path from "node:path";

import type { GitRunWorktreeSetupResult, ProjectScript } from "@synara/contracts";
import { projectScriptRuntimeEnv } from "@synara/shared/projectScripts";

import { runProcess } from "./processRunner.ts";
import { withoutHostEnvironment } from "./terminal/hostEnvironment.ts";

const WORKTREE_SETUP_TIMEOUT_MS = 10 * 60_000;
const WORKTREE_SETUP_REJOIN_MS = 15 * 60_000;
const WORKTREE_SETUP_OUTPUT_MAX_CHARS = 600;

export interface WorktreeSetupInput {
  readonly scripts: ReadonlyArray<ProjectScript>;
  readonly projectRoot: string;
  readonly worktreePath: string;
}

export function findWorktreeSetupScript(
  scripts: ReadonlyArray<ProjectScript>,
): ProjectScript | null {
  return scripts.find((script) => script.runOnWorktreeCreate) ?? null;
}

export async function runWorktreeSetupScript(
  input: WorktreeSetupInput,
  signal?: AbortSignal,
): Promise<void> {
  const script = findWorktreeSetupScript(input.scripts);
  if (!script) return;

  const shell =
    process.platform === "win32"
      ? (process.env.ComSpec ?? "cmd.exe")
      : (process.env.SHELL ?? "/bin/sh");
  const args =
    process.platform === "win32" ? ["/d", "/s", "/c", script.command] : ["-lc", script.command];
  const result = await runProcess(shell, args, {
    cwd: input.worktreePath,
    env: {
      ...withoutHostEnvironment(process.env),
      ...projectScriptRuntimeEnv({
        project: { cwd: input.projectRoot },
        worktreePath: input.worktreePath,
      }),
    },
    timeoutMs: WORKTREE_SETUP_TIMEOUT_MS,
    maxBufferBytes: 8 * 1024 * 1024,
    ownsProcessTree: true,
    allowNonZeroExit: true,
    ...(signal ? { signal } : {}),
  });
  if (result.timedOut) {
    throw new Error(`Timed out after ${WORKTREE_SETUP_TIMEOUT_MS / 60_000} minutes.`);
  }
  if (result.code !== 0) {
    const reason =
      result.code === null ? `Stopped by ${result.signal}.` : `Exited with code ${result.code}.`;
    throw new Error(`${reason} ${endOf(result.stderr.trim() || result.stdout.trim())}`.trim());
  }
}

function endOf(output: string): string {
  return output.length > WORKTREE_SETUP_OUTPUT_MAX_CHARS
    ? `…${output.slice(-WORKTREE_SETUP_OUTPUT_MAX_CHARS)}`
    : output;
}

async function canonicalPath(worktreePath: string): Promise<string> {
  return fs.realpath(worktreePath).catch(() => path.resolve(worktreePath));
}

export interface WorktreeSetupRuns {
  readonly run: (input: WorktreeSetupInput) => Promise<GitRunWorktreeSetupResult>;
  readonly stop: (worktreePath: string) => Promise<void>;
  readonly stopAll: () => Promise<void>;
}

/**
 * Setup runs owned by the server, one per worktree. A phone that goes to the background drops its
 * socket, so a caller that asks again joins the run it lost, or gets the result it missed.
 */
export function makeWorktreeSetupRuns(
  options: { readonly rejoinMs?: number } = {},
): WorktreeSetupRuns {
  const runs = new Map<
    string,
    { readonly controller: AbortController; readonly result: Promise<GitRunWorktreeSetupResult> }
  >();

  const stopRun = async (key: string) => {
    const run = runs.get(key);
    if (!run) return;
    run.controller.abort();
    await run.result;
    if (runs.get(key) === run) runs.delete(key);
  };

  return {
    run: async (input) => {
      const script = findWorktreeSetupScript(input.scripts);
      if (!script) return { scriptName: null, error: null };
      const key = await canonicalPath(input.worktreePath);
      const current = runs.get(key);
      if (current) return current.result;

      const controller = new AbortController();
      const result = runWorktreeSetupScript(input, controller.signal).then(
        () => ({ scriptName: script.name, error: null }),
        (cause: unknown) => ({
          scriptName: script.name,
          error: cause instanceof Error ? cause.message : String(cause),
        }),
      );
      const run = { controller, result };
      runs.set(key, run);
      void result.then(() => {
        setTimeout(() => {
          if (runs.get(key) === run) runs.delete(key);
        }, options.rejoinMs ?? WORKTREE_SETUP_REJOIN_MS).unref();
      });
      return result;
    },
    stop: async (worktreePath) => stopRun(await canonicalPath(worktreePath)),
    stopAll: async () => {
      await Promise.all([...runs.keys()].map(stopRun));
    },
  };
}
