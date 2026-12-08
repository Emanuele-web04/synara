import { Host } from "psychoscript";

import { type CodeModeHostFunctionInfo, type CodeModeHostFunctionName } from "@synara/contracts";

import { CodeModeApprovalDeclinedError, type CodeModeApprovals } from "./approvals.ts";
import { CodeModeHostCallError } from "./errors.ts";
import type { CodeModeTerminalJobs } from "./terminalJob.ts";
import {
  codeModeTerminalJobId,
  CODE_MODE_TERMINAL_DEFAULT_TIMEOUT_MS,
  CODE_MODE_TERMINAL_MAX_TIMEOUT_MS,
} from "./terminalJob.ts";

/**
 * What a code-mode program can reach. These are adapters over the services the
 * rest of the server already uses — the workspace file system (path-confined
 * reads and writes), GitCore (the same `git` invocation the Git panel uses),
 * the thread projection, and a durable terminal job runner. Nothing here opens
 * a second route into the machine: a mutating call asks for consent through
 * `CodeModeApprovals`, which publishes the same thread approval the Computer
 * tools publish and obeys the same decision.
 */
export interface CodeModeHostDeps {
  readonly files: {
    read(input: { readonly cwd: string; readonly relativePath: string }): Promise<{
      readonly contents: string;
      readonly bytes: number;
      readonly truncated: boolean;
      /** Opaque content identity; `write({ expectedVersion })` refuses a changed file. */
      readonly version: string | null;
    }>;
    write(input: {
      readonly cwd: string;
      readonly relativePath: string;
      readonly contents: string;
      /** Optimistic concurrency: refuse when the file no longer has this version. */
      readonly expectedVersion?: string;
    }): Promise<{ readonly relativePath: string; readonly bytes: number }>;
    list(input: { readonly cwd: string; readonly relativePath: string }): Promise<
      ReadonlyArray<{
        readonly name: string;
        readonly kind: "file" | "directory";
        readonly bytes: number | null;
      }>
    >;
  };
  readonly git: {
    run(input: {
      readonly cwd: string;
      readonly args: ReadonlyArray<string>;
    }): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }>;
  };
  readonly threads: {
    list(): Promise<
      ReadonlyArray<{
        readonly id: string;
        readonly title: string;
        readonly status: string;
        readonly updatedAt: string;
      }>
    >;
    get(threadId: string): Promise<{
      readonly id: string;
      readonly title: string;
      readonly status: string;
      readonly updatedAt: string;
      readonly messageCount: number;
    } | null>;
    create(input: {
      readonly title: string;
    }): Promise<{ readonly id: string; readonly title: string }>;
  };
  readonly terminal: CodeModeTerminalJobs;
}

export interface CodeModeHostCallEvent {
  readonly key: string;
  readonly name: CodeModeHostFunctionName;
  readonly status: "pending" | "running" | "finished" | "failed";
  readonly args: unknown;
  readonly at: string;
}

/** Per-run wiring the host functions need; rebuilt for every run and every resume. */
export interface CodeModeHostRuntime {
  readonly runId: string;
  readonly workspaceRoot: string;
  readonly deps: CodeModeHostDeps;
  readonly approvals: CodeModeApprovals;
  readonly signal: AbortSignal;
  readonly log: (level: "debug" | "log" | "info" | "warn" | "error", text: string) => void;
  readonly emit: (event: CodeModeHostCallEvent) => void;
  /** A decision already recorded for this call key, so a resume never re-asks it. */
  readonly decisionFor: (key: string) => "accept" | "decline" | null;
  /** Persists a pending (or resolved) approval on the run so a resume sees it. */
  readonly recordApproval: (
    request: import("@synara/contracts").CodeModeApprovalRequest,
  ) => Promise<void>;
}

export const CODE_MODE_HOST_FUNCTIONS: ReadonlyArray<CodeModeHostFunctionInfo> = [
  {
    name: "files.read",
    policy: "read-only",
    signature:
      "await files.read(path: string): Promise<{ path, contents, bytes, truncated, version }>",
    description:
      "Read a UTF-8 text file. Paths are relative to the run's workspace and cannot leave it. `version` identifies this exact content for a guarded write.",
  },
  {
    name: "files.write",
    policy: "mutating",
    signature:
      "await files.write(path: string, contents: string, { expectedVersion? } = {}): Promise<{ path, bytes }>",
    description:
      "Write a UTF-8 text file, creating parent folders. Pass the `version` a read returned as `expectedVersion` to refuse the write if the file changed meanwhile (kind `Conflict`). Asks for approval once per call.",
  },
  {
    name: "files.list",
    policy: "read-only",
    signature:
      "await files.list(path = '.'): Promise<Array<{ name, kind: 'file' | 'directory', bytes }>>",
    description: "List one folder inside the workspace. Not recursive.",
  },
  {
    name: "git.status",
    policy: "read-only",
    signature: "await git.status(): Promise<{ branch, porcelain, clean }>",
    description: "The workspace's branch and porcelain status (the same view the Git panel shows).",
  },
  {
    name: "git.diff",
    policy: "read-only",
    signature: "await git.diff(options = {}): Promise<{ diff, stat? }>",
    description:
      "The working-tree diff, or its stat summary with { stat: true }; { staged: true } diffs the index.",
  },
  {
    name: "terminal.run",
    policy: "mutating",
    signature:
      "await terminal.run(command: string, options = {}): Promise<{ command, exitCode, stdout, stderr, timedOut }>",
    description:
      "Run a command with a full shell as the server user. Not sandboxed: the workspace is only the default directory, so the command can read anything that user can. The approval card is the boundary. The command is a durable job: it keeps running (and its output is kept) across a server restart.",
  },
  {
    name: "threads.list",
    policy: "read-only",
    signature: "await threads.list(): Promise<Array<{ id, title, status, updatedAt }>>",
    description: "Recent threads in this workspace, newest first.",
  },
  {
    name: "threads.get",
    policy: "read-only",
    signature:
      "await threads.get(threadId: string): Promise<{ id, title, status, messageCount } | null>",
    description: "One thread's shell and message count.",
  },
  {
    name: "threads.create",
    policy: "mutating",
    signature: "await threads.create(title: string): Promise<{ id, title }>",
    description: "Create an empty thread. Asks for approval once per call.",
  },
];

const byName = new Map(CODE_MODE_HOST_FUNCTIONS.map((entry) => [entry.name, entry]));

export function codeModeHostFunctionInfo(name: CodeModeHostFunctionName): CodeModeHostFunctionInfo {
  const entry = byName.get(name);
  if (!entry) throw new Error(`Unknown code-mode host function ${name}`);
  return entry;
}

const MAX_PATH_LENGTH = 4_096;
const MAX_WRITE_BYTES = 1_000_000;

function stringArg(args: ReadonlyArray<unknown>, index: number, name: string): string {
  const value = args[index];
  if (typeof value !== "string") {
    throw new CodeModeHostCallError("BadArguments", `${name} must be a string.`);
  }
  if (value.length > MAX_PATH_LENGTH && name === "path") {
    throw new CodeModeHostCallError("BadArguments", `${name} is too long.`);
  }
  return value;
}

function optionalRecord(args: ReadonlyArray<unknown>, index: number): Record<string, unknown> {
  const value = args[index];
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new CodeModeHostCallError("BadArguments", "options must be an object.");
  }
  return value as Record<string, unknown>;
}

function optionalString(options: Record<string, unknown>, key: string): string | undefined {
  const value = options[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new CodeModeHostCallError("BadArguments", `options.${key} must be a string.`);
  }
  return value;
}

function booleanOption(options: Record<string, unknown>, key: string): boolean {
  const value = options[key];
  if (value === undefined) return false;
  if (typeof value !== "boolean") {
    throw new CodeModeHostCallError("BadArguments", `options.${key} must be a boolean.`);
  }
  return value;
}

const APPROVAL_COMMAND_MAX_CHARS = 4_000;

/** An approval must show the exact command before anything is launched. */
export function fullCommandForApproval(command: string): string {
  if (command.length > APPROVAL_COMMAND_MAX_CHARS) {
    throw Host.fail(
      "BadArguments",
      "Terminal commands must fit in the 4,000-character approval.",
      [],
    );
  }
  return command;
}

const DECLINED_MESSAGE =
  "The user declined this call. Do not retry it; adjust the program or ask what to do instead.";

/**
 * Asks for consent for one call, reusing a remembered decision so a resumed run
 * never re-asks. The write to the run record happens before the prompt is shown,
 * so a restart mid-prompt leaves a `pending` record the client can answer.
 */
async function requireApproval(
  runtime: CodeModeHostRuntime,
  name: CodeModeHostFunctionName,
  key: string,
  summary: string,
  args: unknown,
  signal: AbortSignal,
): Promise<void> {
  if (codeModeHostFunctionInfo(name).policy === "read-only") return;
  const prior = runtime.decisionFor(key);
  if (prior === "accept") return;
  if (prior === "decline") {
    throw new CodeModeHostCallError("Declined", DECLINED_MESSAGE);
  }
  const signal2 = combineSignals(signal, runtime.signal);
  try {
    const resolved = await runtime.approvals.request({
      runId: runtime.runId,
      key,
      name,
      summary,
      args,
      signal: signal2,
      publish: (request) => runtime.recordApproval(request),
    });
    await runtime.recordApproval(resolved);
    if (resolved.status === "declined") {
      throw new CodeModeHostCallError("Declined", DECLINED_MESSAGE);
    }
  } catch (cause) {
    if (cause instanceof CodeModeApprovalDeclinedError) {
      throw new CodeModeHostCallError("Declined", DECLINED_MESSAGE);
    }
    throw cause;
  }
}

function combineSignals(a: AbortSignal, b: AbortSignal): AbortSignal {
  if (a === b) return a;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (a.aborted || b.aborted) controller.abort();
  a.addEventListener("abort", abort, { once: true });
  b.addEventListener("abort", abort, { once: true });
  return controller.signal;
}

function relativePathBadge(relativePath: string): string {
  return relativePath.length > 160 ? `${relativePath.slice(0, 157)}…` : relativePath;
}

/**
 * Builds the program's globals for one run. Every function is a `Host.fn` with
 * `idempotent: true` (a suspend re-enters it; reads and same-content writes are
 * safe to repeat) except `terminal.run`, which is a durable job.
 */
export function buildCodeModeGlobals(runtime: CodeModeHostRuntime): Record<string, unknown> {
  const { deps, workspaceRoot } = runtime;

  const tracked = (
    name: CodeModeHostFunctionName,
    fn: (
      args: ReadonlyArray<unknown>,
      call: { readonly key: string; readonly signal: AbortSignal },
    ) => Promise<unknown>,
  ) =>
    Host.fn(
      async (args: ReadonlyArray<unknown>, call) => {
        runtime.emit({
          key: call.key,
          name,
          status: "running",
          args: describeArgs(args),
          at: new Date().toISOString(),
        });
        try {
          const value = await fn(args, call);
          runtime.emit({
            key: call.key,
            name,
            status: "finished",
            args: describeArgs(args),
            at: new Date().toISOString(),
          });
          return value;
        } catch (cause) {
          runtime.emit({
            key: call.key,
            name,
            status: "failed",
            args: describeArgs(args),
            at: new Date().toISOString(),
          });
          throw asHostFailure(cause);
        }
      },
      { type: "async", idempotent: true },
    );

  const readFile = tracked("files.read", async (args, call) => {
    const relativePath = stringArg(args, 0, "path");
    await requireApproval(
      runtime,
      "files.read",
      call.key,
      `Read ${relativePathBadge(relativePath)}`,
      { path: relativePath },
      call.signal,
    );
    const result = await deps.files.read({ cwd: workspaceRoot, relativePath });
    return {
      path: relativePath,
      contents: result.contents,
      bytes: result.bytes,
      truncated: result.truncated,
      version: result.version,
    };
  });

  const writeFile = tracked("files.write", async (args, call) => {
    const relativePath = stringArg(args, 0, "path");
    const contents = stringArg(args, 1, "contents");
    const options = optionalRecord(args, 2);
    const expectedVersion = optionalString(options, "expectedVersion");
    const bytes = new TextEncoder().encode(contents).byteLength;
    if (bytes > MAX_WRITE_BYTES) {
      throw new CodeModeHostCallError(
        "TooLarge",
        `files.write is limited to ${MAX_WRITE_BYTES} bytes per call.`,
      );
    }
    await requireApproval(
      runtime,
      "files.write",
      call.key,
      `Write ${relativePathBadge(relativePath)} (${bytes} bytes)` +
        (expectedVersion ? " if unchanged since the last read" : ""),
      { path: relativePath, bytes },
      call.signal,
    );
    const result = await deps.files.write({
      cwd: workspaceRoot,
      relativePath,
      contents,
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    });
    return { path: result.relativePath, bytes: result.bytes };
  });

  const listFiles = tracked("files.list", async (args) => {
    const relativePath = args[0] === undefined ? "." : stringArg(args, 0, "path");
    return deps.files.list({ cwd: workspaceRoot, relativePath });
  });

  const gitStatus = tracked("git.status", async () => {
    const branch = await deps.git.run({
      cwd: workspaceRoot,
      args: ["rev-parse", "--abbrev-ref", "HEAD"],
    });
    const porcelain = await deps.git.run({ cwd: workspaceRoot, args: ["status", "--porcelain"] });
    if (porcelain.code !== 0) {
      throw new CodeModeHostCallError(
        "NotARepository",
        porcelain.stderr.trim() || "The workspace is not a git repository.",
      );
    }
    return {
      branch: branch.code === 0 ? branch.stdout.trim() : null,
      porcelain: porcelain.stdout,
      clean: porcelain.stdout.trim().length === 0,
    };
  });

  const gitDiff = tracked("git.diff", async (args) => {
    const options = optionalRecord(args, 0);
    const staged = booleanOption(options, "staged");
    const stat = booleanOption(options, "stat");
    const diffArgs = [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      ...(staged ? ["--cached"] : []),
      ...(stat ? ["--stat"] : []),
    ];
    const result = await deps.git.run({ cwd: workspaceRoot, args: diffArgs });
    if (result.code !== 0) {
      throw new CodeModeHostCallError("GitFailed", result.stderr.trim() || "git diff failed.");
    }
    return stat ? { diff: result.stdout, stat: true } : { diff: result.stdout };
  });

  const threadsList = tracked("threads.list", async () => deps.threads.list());

  const threadsGet = tracked("threads.get", async (args) => {
    const threadId = stringArg(args, 0, "threadId");
    return deps.threads.get(threadId);
  });

  const threadsCreate = tracked("threads.create", async (args, call) => {
    const title = stringArg(args, 0, "title");
    await requireApproval(
      runtime,
      "threads.create",
      call.key,
      `Create thread “${title}”`,
      { title },
      call.signal,
    );
    return deps.threads.create({ title });
  });

  /**
   * `terminal.run` is a durable job: `start` launches the command attached to
   * the run's snapshot (as a job id), `wait` reads its result — again after a
   * resume, from the files on disk — and `cancel` kills it.
   */
  const terminalRun = Host.durableFn<{ jobId: string; command: string }>({
    start: async (args, call) => {
      const command = stringArg(args, 0, "command");
      const options = optionalRecord(args, 1);
      const timeoutRaw = options.timeoutMs;
      const timeoutMs =
        typeof timeoutRaw === "number" && Number.isFinite(timeoutRaw)
          ? Math.min(Math.max(timeoutRaw, 1_000), CODE_MODE_TERMINAL_MAX_TIMEOUT_MS)
          : CODE_MODE_TERMINAL_DEFAULT_TIMEOUT_MS;
      // Validate the reviewable length before publishing approval.
      await requireApproval(
        runtime,
        "terminal.run",
        call.key,
        `Run this shell command as ${process.env.USER ?? "the server user"}:\n${fullCommandForApproval(command)}`,
        { command },
        call.signal,
      );
      const jobId = codeModeTerminalJobId(runtime.runId, call.key);
      await deps.terminal.start({ jobId, cwd: workspaceRoot, command, timeoutMs }, runtime.signal);
      runtime.emit({
        key: call.key,
        name: "terminal.run",
        status: "running",
        args: { command },
        at: new Date().toISOString(),
      });
      return { jobId, command };
    },
    wait: async (data, call) => {
      const result = await deps.terminal.wait(data.jobId, call.signal);
      runtime.emit({
        key: call.key,
        name: "terminal.run",
        status: result.status === "exited" && result.exitCode === 0 ? "finished" : "failed",
        args: { command: data.command },
        at: new Date().toISOString(),
      });
      if (result.status === "interrupted" || result.status === "spawn-failed") {
        throw new CodeModeHostCallError(
          result.status === "spawn-failed" ? "SpawnFailed" : "JobInterrupted",
          result.error ?? "The command ended without a recorded exit status.",
        );
      }
      return {
        command: data.command,
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        timedOut: result.timedOut === true,
      };
    },
    cancel: (data) => deps.terminal.cancel(data.jobId),
  });

  const consoleNamespace = {
    log: Host.fn((args) => emitConsole(runtime, "log", args)),
    info: Host.fn((args) => emitConsole(runtime, "info", args)),
    warn: Host.fn((args) => emitConsole(runtime, "warn", args)),
    error: Host.fn((args) => emitConsole(runtime, "error", args)),
    debug: Host.fn((args) => emitConsole(runtime, "debug", args)),
  };

  return {
    files: { read: readFile, write: writeFile, list: listFiles },
    git: { status: gitStatus, diff: gitDiff },
    terminal: { run: terminalRun },
    threads: { list: threadsList, get: threadsGet, create: threadsCreate },
    console: consoleNamespace,
  };
}

function emitConsole(
  runtime: CodeModeHostRuntime,
  level: "log" | "info" | "warn" | "error" | "debug",
  args: ReadonlyArray<unknown>,
): null {
  const parts = args.map((value) => (typeof value === "string" ? value : safeStringify(value)));
  runtime.log(level, parts.join(" "));
  return null;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Arguments as the REPL shows them: bounded, and never a program function. */
function describeValue(value: unknown, depth: number): unknown {
  if (depth > 4) return "…";
  if (typeof value === "string") return value.length > 400 ? `${value.slice(0, 397)}…` : value;
  if (typeof value === "function") return "[function]";
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => describeValue(item, depth + 1));
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).slice(0, 20);
    return Object.fromEntries(entries.map(([k, v]) => [k, describeValue(v, depth + 1)]));
  }
  return value ?? null;
}

function describeArgs(args: ReadonlyArray<unknown>): unknown {
  return describeValue(args, 0);
}

function asHostFailure(cause: unknown): unknown {
  if (cause instanceof CodeModeHostCallError) {
    return Host.fail(cause.kind, cause.message, [...cause.suggestions]);
  }
  return cause;
}
