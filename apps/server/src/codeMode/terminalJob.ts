import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import {
  DURABLE_SHELL_CANCEL_FILE,
  DURABLE_SHELL_EXIT_FILE,
  DURABLE_SHELL_OWNER_FILE,
  isDurableShellSupervisorAlive,
  startDurableShellProcess,
} from "@synara/shared/durableShellProcess";
import { Effect } from "effect";

import { createFileStringExclusively } from "../atomicWrite.ts";

export const CODE_MODE_TERMINAL_MAX_OUTPUT_BYTES = 256 * 1024;
export const CODE_MODE_TERMINAL_DEFAULT_TIMEOUT_MS = 120_000;
export const CODE_MODE_TERMINAL_MAX_TIMEOUT_MS = 15 * 60_000;
const JOB_POLL_MS = 50;
const JOB_OWNER_GRACE_MS = 5_000;

export interface CodeModeTerminalJobSpec {
  readonly jobId: string;
  readonly cwd: string;
  readonly command: string;
  readonly timeoutMs: number;
}

export interface CodeModeTerminalJobResult {
  readonly jobId: string;
  readonly status: "running" | "exited" | "timed-out" | "interrupted" | "spawn-failed";
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut?: boolean;
  readonly error?: string;
}

interface JobReservation {
  readonly fingerprint: string;
  readonly reservedAt: number;
  readonly deadlineAt: number;
}

type ExitRecord = Pick<CodeModeTerminalJobResult, "status" | "exitCode" | "error">;

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export const codeModeTerminalJobId = (runId: string, callKey: string) =>
  digest(JSON.stringify([runId, callKey]));

/** Variables a command may inherit: shell behaviour and locale, nothing secret. */
const TERMINAL_ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LANGUAGE",
  "TERM",
  "TZ",
  "TMPDIR",
  "PWD",
  "SystemRoot",
  "ComSpec",
  "PATHEXT",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
  "TEMP",
  "TMP",
  "windir",
] as const;

function terminalEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of TERMINAL_ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && (key.startsWith("LC_") || key.startsWith("XDG_"))) env[key] = value;
  }
  return env;
}

async function readRecord<T>(filePath: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8")) as T;
  } catch (cause) {
    // Older Windows jobs wrote a bare exit code, sometimes followed by text
    // from the shell. Only well-formed records establish completion.
    if (cause instanceof SyntaxError || (cause as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw cause;
  }
}

async function readExit(directory: string): Promise<ExitRecord | null> {
  const record = await readRecord<ExitRecord | number>(
    path.join(directory, DURABLE_SHELL_EXIT_FILE),
  );
  if (typeof record === "number" && Number.isSafeInteger(record)) {
    return { status: "exited", exitCode: record };
  }
  if (!record || typeof record !== "object") return null;
  if (record.status === "exited" && Number.isSafeInteger(record.exitCode)) return record;
  if (
    record.exitCode === null &&
    (record.status === "interrupted" ||
      record.status === "timed-out" ||
      record.status === "spawn-failed")
  ) {
    return record;
  }
  return null;
}

async function readLog(directory: string, fileName: string): Promise<string> {
  try {
    const handle = await fs.open(path.join(directory, fileName), "r");
    try {
      const stat = await handle.stat();
      const length = Math.min(stat.size, CODE_MODE_TERMINAL_MAX_OUTPUT_BYTES);
      const buffer = new Uint8Array(length);
      const { bytesRead } = await handle.read(buffer, 0, length, Math.max(0, stat.size - length));
      const text = new TextDecoder().decode(buffer.subarray(0, bytesRead));
      return stat.size > length ? "…[truncated]\n" + text : text;
    } finally {
      await handle.close();
    }
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw cause;
  }
}

/**
 * A terminal job is reserved once on disk. Its detached process supervisor
 * owns the command, deadline, cancellation, and durable result across a
 * restart of the server or the program waiting on it.
 */
export class CodeModeTerminalJobs {
  private readonly root: string;
  private readonly pendingStarts = new Set<Promise<{ jobId: string }>>();

  constructor(stateDir: string) {
    this.root = path.join(stateDir, "code-mode", "jobs");
  }

  private directory(jobId: string): string {
    return path.join(this.root, ".by-id", digest(jobId));
  }

  private legacyDirectory(jobId: string): string {
    return /^[A-Za-z0-9_-]{1,255}$/.test(jobId)
      ? path.join(this.root, jobId)
      : this.directory(jobId);
  }

  async start(spec: CodeModeTerminalJobSpec, signal?: AbortSignal): Promise<{ jobId: string }> {
    const starting = this.startOnce(spec, signal);
    this.pendingStarts.add(starting);
    try {
      return await starting;
    } finally {
      this.pendingStarts.delete(starting);
    }
  }

  /** Let a durable call obtain its job id before its interpreter is parked. */
  async drainStarts(): Promise<void> {
    if (this.pendingStarts.size === 0) return;
    await Promise.allSettled(this.pendingStarts);
    // The interpreter consumes the start result on the next event-loop turn.
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  private async startOnce(
    spec: CodeModeTerminalJobSpec,
    signal?: AbortSignal,
  ): Promise<{ jobId: string }> {
    signal?.throwIfAborted();
    const directory = this.directory(spec.jobId);
    const filePath = path.join(directory, "job.json");
    const reservedAt = Date.now();
    const reservation: JobReservation = {
      fingerprint: digest(JSON.stringify([spec.cwd, spec.command, spec.timeoutMs])),
      reservedAt,
      deadlineAt: reservedAt + spec.timeoutMs,
    };
    const created = await Effect.runPromise(
      createFileStringExclusively({ filePath, contents: JSON.stringify(reservation) }),
    );
    if (!created) {
      const existing = await readRecord<JobReservation>(filePath);
      if (existing?.fingerprint !== reservation.fingerprint) {
        throw new Error("The terminal job id belongs to a different command.");
      }
      return { jobId: spec.jobId };
    }
    try {
      if (signal?.aborted) await this.cancel(spec.jobId);
      await startDurableShellProcess({
        directory,
        cwd: spec.cwd,
        command: spec.command,
        env: terminalEnvironment(),
        deadlineAt: reservation.deadlineAt,
      });
    } catch (cause) {
      await Effect.runPromise(
        createFileStringExclusively({
          filePath: path.join(directory, DURABLE_SHELL_EXIT_FILE),
          contents: JSON.stringify({
            status: "spawn-failed",
            exitCode: null,
            error: cause instanceof Error ? cause.message : String(cause),
          }),
        }),
      );
    }
    if (signal?.aborted) await this.cancel(spec.jobId);
    return { jobId: spec.jobId };
  }

  private async inspect(jobId: string) {
    let directory = this.directory(jobId);
    const reservation = await readRecord<JobReservation>(path.join(directory, "job.json"));
    if (!reservation) directory = this.legacyDirectory(jobId);
    const exit = await readExit(directory);
    let result = exit;
    if (!result) {
      const owner = reservation
        ? await readRecord<{ pid: number }>(path.join(directory, DURABLE_SHELL_OWNER_FILE))
        : await readRecord<{ pid: number }>(path.join(directory, "job.json"));
      const now = Date.now();
      if (
        reservation
          ? now < reservation.deadlineAt + JOB_OWNER_GRACE_MS &&
            (owner
              ? isDurableShellSupervisorAlive(owner.pid)
              : now < reservation.reservedAt + JOB_OWNER_GRACE_MS)
          : owner && isDurableShellSupervisorAlive(owner.pid)
      ) {
        result = { status: "running", exitCode: null };
      } else {
        // Retry the result after checking the owner: it may have published its
        // outcome and exited between the two observations.
        result = await readExit(directory);
      }
    }
    return { directory, result };
  }

  /** Status polling must not repeatedly load stdout and stderr. */
  async status(jobId: string) {
    const { directory, result } = await this.inspect(jobId);
    if (!result || (result.status === "interrupted" && result.error)) return "unconfirmed";
    if (result.status !== "running") return "stopped";
    try {
      await fs.access(path.join(directory, DURABLE_SHELL_CANCEL_FILE));
      return "cancelling";
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
      return "running";
    }
  }

  async read(jobId: string): Promise<CodeModeTerminalJobResult> {
    const { directory, result: observed } = await this.inspect(jobId);
    const result: ExitRecord = observed ?? { status: "interrupted", exitCode: null };
    const [stdout, stderr] = await Promise.all([
      readLog(directory, "stdout.log"),
      readLog(directory, "stderr.log"),
    ]);
    return {
      jobId,
      ...result,
      stdout,
      stderr,
      ...(result.status === "timed-out" ? { timedOut: true } : {}),
    };
  }

  async wait(jobId: string, signal: AbortSignal): Promise<CodeModeTerminalJobResult> {
    for (;;) {
      signal.throwIfAborted();
      const result = await this.read(jobId);
      if (result.status !== "running") return result;
      await new Promise((resolve) => setTimeout(resolve, JOB_POLL_MS));
    }
  }

  async cancel(jobId: string): Promise<void> {
    const directory = this.directory(jobId);
    if (await readExit(directory)) return;
    // An approved call may still be reserving the job. Its supervisor checks
    // the marker before starting the command.
    await Effect.runPromise(
      createFileStringExclusively({
        filePath: path.join(directory, DURABLE_SHELL_CANCEL_FILE),
        contents: "",
      }),
    );
  }
}
