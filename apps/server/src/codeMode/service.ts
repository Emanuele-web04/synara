import { randomUUID } from "node:crypto";

import {
  CODEMODE_LOG_MAX_ENTRIES,
  CODEMODE_LOG_TEXT_MAX_LENGTH,
  CODEMODE_PROGRAM_MAX_BYTES,
  CODEMODE_RESUME_MAX_BYTES,
  type CodeModeApprovalDecision,
  type CodeModeApprovalRequest,
  type CodeModeLogEntry,
  type CodeModeLogLevel,
  type CodeModeRun,
  type CodeModeStreamEvent,
  type CodeModeSubscribeInput,
  type CodeModeValue,
} from "@synara/contracts";
import type { Diagnostic, Json, Runtime, toBytes } from "psychoscript";

import { CodeModeApprovals } from "./approvals.ts";
import { CODE_MODE_HOST_FUNCTIONS } from "./catalog.ts";
import {
  CodeModeHostCallError,
  CodeModeRunCancelledError,
  CodeModeRunNotFoundError,
  CodeModeRunStateError,
} from "./errors.ts";
import type {
  CodeModeHostCallEvent,
  CodeModeHostDeps,
  CodeModeHostRuntime,
} from "./hostFunctions.ts";
import { CodeModeRunStore, type PersistedCodeModeRun } from "./runStore.ts";
import { codeModeTerminalJobId, CodeModeTerminalJobs } from "./terminalJob.ts";

export interface CodeModeServiceOptions {
  readonly stateDir: string;
  readonly hostDeps?: Omit<CodeModeHostDeps, "terminal">;
  readonly resolveWorkspaceRoot: (workingDirectory: string | null) => Promise<string>;
  readonly now?: () => Date;
  readonly suspendMaxBytes?: number;
}

type Outcome = Runtime.Outcome;
type Program = ReturnType<ReturnType<typeof Runtime.make>["program"]>;
type SnapshotState = Parameters<typeof toBytes>[0];
/** What `Runtime.resume` accepts: a suspended run's state, or its bytes. */
type SuspendedState = Parameters<ReturnType<typeof Runtime.make>["resume"]>[0];

interface ActiveRun {
  readonly id: string;
  readonly program: Program;
  readonly controller: AbortController;
  /** Set once the run has been suspended to disk: its state file is authoritative. */
  parked: boolean;
  cancelRequested: boolean;
}

interface RunState {
  view: PersistedCodeModeRun;
  logs: Array<CodeModeLogEntry>;
  approvals: Array<CodeModeApprovalRequest>;
  nextLogSeq: number;
  readonly fileWrites: Map<
    string,
    Promise<NonNullable<PersistedCodeModeRun["fileWrites"]>[number]>
  >;
}

type CodeModeSubscriptionThread = CodeModeRun["threadId"];

interface CodeModeListener {
  readonly callback: (event: CodeModeStreamEvent) => void;
  readonly threadId: CodeModeSubscriptionThread;
}

function subscriptionThreadId(input?: CodeModeSubscribeInput): CodeModeSubscriptionThread {
  return input?.threadId ?? null;
}

const DEFAULT_LOG_LIMIT = CODEMODE_LOG_MAX_ENTRIES;

const levelForConsole = (level: CodeModeLogLevel): CodeModeLogLevel => level;

const previewOf = (json: Json, kind: CodeModeValue["kind"]): string => {
  if (kind === "string") return json as string;
  if (kind === "null") return "null";
  if (kind === "array") return `Array(${(json as ReadonlyArray<Json>).length})`;
  if (kind === "object") return `{${Object.keys(json as Record<string, Json>).length} keys}`;
  return String(json);
};

export function codeModeValue(json: Json | undefined): CodeModeValue | null {
  if (json === undefined) return null;
  const kind: CodeModeValue["kind"] =
    json === null
      ? "null"
      : Array.isArray(json)
        ? "array"
        : typeof json === "string"
          ? "string"
          : typeof json === "number"
            ? "number"
            : typeof json === "boolean"
              ? "boolean"
              : "object";
  return { kind, json, preview: previewOf(json, kind) };
}

function runError(error: Diagnostic): CodeModeRun["error"] {
  const location = error.location;
  return {
    kind: error.kind,
    message: error.message,
    ...(location ? { line: location.line, column: location.column } : {}),
    ...(error.suggestions && error.suggestions.length > 0
      ? { suggestions: [...error.suggestions] }
      : {}),
  };
}

/**
 * The code-mode runtime: it owns the confined interpreters, the run records they
 * persist, and the stream the REPL renders.
 *
 * A run is *suspended* at every point the server stops holding it — a shutdown,
 * or a client that leaves while the server is going away — and what it wrote to
 * disk is a complete resume point: `resume` re-enters the exact host call the
 * program was waiting on (the interpreter re-runs an idempotent call, and a
 * terminal job is read back from its files) and continues to the same result.
 */
export class CodeModeService {
  private readonly store: CodeModeRunStore;
  private readonly terminal: CodeModeTerminalJobs;
  private readonly options: CodeModeServiceOptions;
  private readonly approvals = new CodeModeApprovals();
  private readonly active = new Map<string, ActiveRun>();
  private readonly states = new Map<string, RunState>();
  private readonly listeners = new Set<CodeModeListener>();
  private readonly hostDeps: CodeModeHostDeps;
  private readonly runMutations = new Map<string, Promise<unknown>>();
  private shutdownTask: Promise<void> | null = null;
  /**
   * The RPC clients currently watching code-mode events, keyed by the thread
   * scopes their stream admitted. A decision is only taken from a client whose
   * stream includes the run's thread: receiving the card is the authority to
   * answer it, exactly as a Computer approval belongs to its conversation.
   */
  private readonly approvalSubscriptions = new Map<
    number,
    Map<CodeModeSubscriptionThread, number>
  >();
  /**
   * Background record writes. Host-call progress is written without blocking the
   * run, and a graceful stop waits for these so a shrunken shutdown never races
   * the directory a caller is about to remove (tests do exactly that).
   */
  private readonly pendingWrites = new Set<Promise<unknown>>();

  constructor(options: CodeModeServiceOptions) {
    this.options = options;
    this.store = new CodeModeRunStore(options.stateDir);
    this.terminal = new CodeModeTerminalJobs(options.stateDir);
    this.hostDeps = { ...(options.hostDeps ?? missingHostDeps()), terminal: this.terminal };
  }

  // Records without a local owner survived a restart. Reconcile on access,
  // including older records outside the first page of history.
  private recovered(run: PersistedCodeModeRun): PersistedCodeModeRun {
    const local = this.states.get(run.id);
    if (local) return local.view;
    if (run.status !== "running" && run.status !== "waiting") return run;
    return { ...run, status: "interrupted", approvals: this.expirePending(run) };
  }

  private expirePending(run: PersistedCodeModeRun): CodeModeApprovalRequest[] {
    return run.approvals.map((request) =>
      request.status === "pending"
        ? { ...request, status: "expired", resolvedAt: this.timestamp() }
        : request,
    );
  }

  catalog() {
    return {
      hostFunctions: CODE_MODE_HOST_FUNCTIONS,
      programMaxBytes: CODEMODE_PROGRAM_MAX_BYTES,
      logMaxEntries: DEFAULT_LOG_LIMIT,
    };
  }

  async list(limit: number): Promise<ReadonlyArray<CodeModeRun>> {
    const runs = await this.store.listRuns(limit);
    return Promise.all(runs.map((run) => this.viewOf(run)));
  }

  async get(runId: string): Promise<CodeModeRun> {
    // The live view wins: host-call progress is written to disk in the
    // background, and a REPL that reconnected a moment after a call started
    // must not be told the run is still idle.
    const live = this.states.get(runId)?.view;
    const run = live ?? (await this.store.readRun(runId));
    if (!run) throw new CodeModeRunNotFoundError(runId);
    return this.viewOf(run);
  }

  subscribe(
    callback: (event: CodeModeStreamEvent) => void,
    input?: CodeModeSubscribeInput,
  ): () => void {
    const listener: CodeModeListener = {
      callback,
      threadId: subscriptionThreadId(input),
    };
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async mutateRun<A>(runId: string, operation: () => Promise<A>): Promise<A> {
    const previous = this.runMutations.get(runId);
    const current = (previous ?? Promise.resolve()).catch(() => undefined).then(operation);
    this.runMutations.set(runId, current);
    try {
      return await current;
    } finally {
      if (this.runMutations.get(runId) === current) this.runMutations.delete(runId);
    }
  }

  async start(input: {
    readonly code: string;
    readonly title?: string | null | undefined;
    readonly clientRunId?: string | undefined;
    readonly workingDirectory?: string | null | undefined;
    readonly threadId?: string | null | undefined;
  }): Promise<CodeModeRun> {
    if (this.shutdownTask) throw new CodeModeRunStateError("Code mode is stopping.");
    const code = input.code.trim();
    if (code.length === 0) throw new CodeModeRunStateError("The program is empty.");
    const id = input.clientRunId ?? `run_${randomUUID()}`;
    return this.mutateRun(id, async () => {
      const workspaceRoot = await this.options.resolveWorkspaceRoot(input.workingDirectory ?? null);
      const sameStart = (existing: PersistedCodeModeRun) => {
        if (
          existing.code !== code ||
          existing.title !== (input.title ?? null) ||
          existing.workingDirectory !== workspaceRoot ||
          existing.threadId !== (input.threadId ?? null)
        ) {
          throw new CodeModeRunStateError("This run id belongs to a different request.");
        }
        return this.viewOf(existing);
      };
      const existing = this.states.get(id)?.view ?? (await this.store.readRun(id));
      if (existing) return sameStart(existing);
      if (Buffer.byteLength(input.code, "utf8") > CODEMODE_PROGRAM_MAX_BYTES) {
        throw new CodeModeRunStateError(`The program exceeds ${CODEMODE_PROGRAM_MAX_BYTES} bytes.`);
      }
      const controller = new AbortController();
      const runtime = await this.makeRuntime(id, workspaceRoot, controller.signal);
      const createdAt = this.timestamp();
      const record: PersistedCodeModeRun = {
        id,
        threadId: input.threadId ?? null,
        title: input.title ?? null,
        code,
        status: "running",
        createdAt,
        updatedAt: createdAt,
        finishedAt: null,
        workingDirectory: workspaceRoot,
        value: null,
        error: null,
        logs: [],
        approvals: [],
        pendingHostCall: null,
        interruptedHostCall: null,
      };
      if (!(await this.store.createRun(record))) {
        const winner = await this.store.readRun(id);
        if (winner) return sameStart(winner);
        throw new CodeModeRunStateError("The run could not be created.");
      }
      this.stateFor(record);
      this.emit({ type: "run-changed", run: this.toView(record) });

      const compiled = runtime.compile(code);
      if (!compiled.ok) {
        const failed: PersistedCodeModeRun = {
          ...record,
          status: "failed",
          finishedAt: this.timestamp(),
          error: runError(compiled.error),
        };
        await this.finish(id, failed);
        return this.viewOf(failed);
      }
      const program = runtime.program(compiled.value, { runId: id });
      this.launch(id, program, controller);
      return this.toView(this.states.get(id)!.view);
    });
  }

  /** Continues an interrupted run from its snapshot. */
  async resume(runId: string): Promise<CodeModeRun> {
    if (this.shutdownTask) throw new CodeModeRunStateError("Code mode is stopping.");
    return this.mutateRun(runId, async () => {
      if (this.active.has(runId)) {
        throw new CodeModeRunStateError(`Run ${runId} is already running.`);
      }
      const saved = await this.store.readRun(runId);
      if (!saved) throw new CodeModeRunNotFoundError(runId);
      const record = this.recovered(saved);
      if (record.status !== "interrupted" && record.status !== "waiting") {
        throw new CodeModeRunStateError("This run is not resumable.");
      }
      const bytes: Uint8Array<ArrayBuffer> | null = await this.store.readSnapshot(runId);
      if (!bytes) {
        throw new CodeModeRunStateError(
          "This run has no saved state, so it cannot be resumed. Start it again.",
        );
      }
      if (!record.workingDirectory)
        throw new CodeModeRunStateError("The saved workspace is unknown. Start a new run.");
      const workspaceRoot = await this.options.resolveWorkspaceRoot(record.workingDirectory);
      if (workspaceRoot !== record.workingDirectory)
        throw new CodeModeRunStateError("The saved workspace changed. Start a new run.");
      const resumed: PersistedCodeModeRun = {
        ...record,
        status: "running",
        updatedAt: this.timestamp(),
        interruptedHostCall: null,
      };
      const controller = new AbortController();
      const runtime = await this.makeRuntime(runId, workspaceRoot, controller.signal);
      const { fromBytes } = await import("psychoscript");
      let program: Program;
      try {
        program = runtime.resume(fromBytes(bytes) as SuspendedState);
      } catch (cause) {
        const failed: PersistedCodeModeRun = {
          ...resumed,
          status: "failed",
          finishedAt: this.timestamp(),
          error: {
            kind: "SnapshotError",
            message: `The saved state could not be restored: ${String(cause)}`,
          },
        };
        await this.finish(runId, failed);
        return this.viewOf(failed);
      }
      // A saved continuation can be consumed once. A crash after the program
      // re-enters the host must not replay an earlier approval or file write.
      if (!(await this.store.consumeSnapshot(runId))) {
        throw new CodeModeRunStateError("This continuation was already consumed.");
      }
      try {
        await this.store.writeRun(resumed);
      } catch (cause) {
        await this.store.writeSnapshot(runId, bytes);
        throw cause;
      }
      this.stateFor(resumed).view = resumed;
      this.emit({ type: "run-changed", run: this.toView(resumed) });
      this.launch(runId, program, controller);
      return this.toView(resumed);
    });
  }

  async cancel(runId: string): Promise<CodeModeRun> {
    if (this.shutdownTask) throw new CodeModeRunStateError("Code mode is stopping.");
    return this.mutateRun(runId, async () => {
      const active = this.active.get(runId);
      const state = active ? this.states.get(runId) : undefined;
      const record = state?.view ?? (await this.store.readRun(runId));
      if (!record) throw new CodeModeRunNotFoundError(runId);
      if (
        record.status === "cancelled" ||
        (!active && (record.status === "completed" || record.status === "failed"))
      ) {
        // finish keeps the active entry until the cancelled record is durable.
        if (active) await this.finish(runId, record);
        return this.viewOf(record);
      }

      // Aborting the interpreter can finish the run. Preserve its ownership
      // until the terminal supervisor has a durable cancellation request.
      await Promise.all(this.terminalJobIds(record).map((id) => this.terminal.cancel(id)));
      this.approvals.cancelRun(runId);
      if (active) {
        active.cancelRequested = true;
        active.controller.abort(new CodeModeRunCancelledError());
      }
      const cancelled: PersistedCodeModeRun = {
        ...(state?.view ?? record),
        status: "cancelled",
        finishedAt: this.timestamp(),
        pendingHostCall: null,
        updatedAt: this.timestamp(),
      };
      await this.store.deleteSnapshot(runId);
      await this.finish(runId, cancelled);
      return this.viewOf(cancelled);
    });
  }

  private terminalJobIds(record: PersistedCodeModeRun): string[] {
    const keys = new Set(
      record.approvals
        .filter((request) => request.name === "terminal.run" && request.status === "accepted")
        .map((request) => request.key),
    );
    const pending = record.pendingHostCall;
    // Older records may have a job key but no approval history. A pending
    // or expired prompt alone never started a shell.
    if (
      pending?.name === "terminal.run" &&
      !record.approvals.some((request) => request.key === pending.key)
    ) {
      keys.add(pending.key);
    }
    return [...keys].map((key) => codeModeTerminalJobId(record.id, key));
  }

  /** Registers one event subscription's thread scopes and returns its cleanup. */
  beginWatching(clientId: number, threadId?: CodeModeSubscriptionThread): () => void {
    const scope = threadId ?? null;
    const subscriptions =
      this.approvalSubscriptions.get(clientId) ?? new Map<CodeModeSubscriptionThread, number>();
    subscriptions.set(scope, (subscriptions.get(scope) ?? 0) + 1);
    this.approvalSubscriptions.set(clientId, subscriptions);
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      const count = subscriptions.get(scope) ?? 0;
      if (count <= 1) subscriptions.delete(scope);
      else subscriptions.set(scope, count - 1);
      if (subscriptions.size === 0) this.approvalSubscriptions.delete(clientId);
    };
  }

  private isWatching(clientId: number, threadId: CodeModeSubscriptionThread): boolean {
    return this.approvalSubscriptions.get(clientId)?.has(threadId) === true;
  }

  /**
   * Applies one decision. `caller` is the authority the decision arrives with:
   * the thread the client is acting in, and the client itself when it is an
   * event-stream subscriber. A run raised in a thread accepts only a decision
   * naming that thread, and a decision from a client must come from one that is
   * watching code-mode events — the same requirement as a Computer approval
   * belonging to the conversation that showed it.
   */
  async approve(
    runId: string,
    requestId: string,
    decision: CodeModeApprovalDecision,
    caller?: { readonly threadId?: string | null; readonly clientId?: number },
  ): Promise<CodeModeRun> {
    if (this.shutdownTask) throw new CodeModeRunStateError("Code mode is stopping.");
    return this.mutateRun(runId, async () => {
      const state = this.states.get(runId);
      if (!state) throw new CodeModeRunStateError("That approval is no longer waiting.");
      const existing = state.approvals.find((entry) => entry.requestId === requestId);
      if (!existing) throw new CodeModeRunStateError("That approval is no longer waiting.");
      if ((caller?.threadId ?? null) !== state.view.threadId) {
        throw new CodeModeRunStateError(
          "That run was started in another conversation; only that conversation can answer it.",
        );
      }
      if (
        caller?.clientId !== undefined &&
        !this.isWatching(caller.clientId, state.view.threadId as CodeModeSubscriptionThread)
      ) {
        throw new CodeModeRunStateError(
          "This client is not watching code-mode events for this run, so it cannot answer the prompt.",
        );
      }
      const resolved: CodeModeApprovalRequest = {
        ...existing,
        status: decision === "accept" ? "accepted" : "declined",
        resolvedAt: this.timestamp(),
      };
      const active = this.active.get(runId);
      if (
        !active ||
        active.parked ||
        active.cancelRequested ||
        existing.status !== "pending" ||
        this.approvals.pendingRunId(requestId) !== runId
      ) {
        throw new CodeModeRunStateError("That approval is no longer waiting.");
      }
      state.approvals = state.approvals.map((entry) =>
        entry.requestId === requestId ? resolved : entry,
      );
      state.view = { ...state.view, approvals: state.approvals, updatedAt: this.timestamp() };
      try {
        await this.store.writeRun(state.view);
      } catch (cause) {
        // A failed durable write must leave the unanswered card retryable.
        state.approvals = state.approvals.map((entry) => (entry === resolved ? existing : entry));
        state.view = { ...state.view, approvals: state.approvals };
        throw cause;
      }
      this.emit({ type: "approval", runId, request: resolved });
      this.emit({ type: "run-changed", run: this.toView(state.view) });
      this.approvals.decide(requestId, decision);
      return this.toView(state.view);
    });
  }

  /**
   * Applies a decision that arrived on the app's shared approval channel (the
   * one provider and Computer approvals use) rather than the REPL's own RPC.
   * False when no run is waiting on that request.
   */
  async decideByRequestId(
    requestId: string,
    decision: CodeModeApprovalDecision,
    threadId: string | null = null,
  ): Promise<boolean> {
    const runId = this.approvals.pendingRunId(requestId);
    if (!runId) return false;
    await this.approve(runId, requestId, decision, { threadId });
    return true;
  }

  /**
   * Suspends every live run and persists its state, newest state last. Called by
   * the server's shutdown path; a run whose in-flight call cannot be suspended
   * (a non-idempotent host call) is left `interrupted` without a snapshot, and
   * says so, rather than being silently reported as resumable.
   */
  shutdown(): Promise<void> {
    this.shutdownTask ??= this.shutdownRuns();
    return this.shutdownTask;
  }

  private async shutdownRuns(): Promise<void> {
    await Promise.allSettled(this.runMutations.values());
    await this.terminal.drainStarts();
    const runs = [...this.active.values()];
    await Promise.all(
      runs.map(async (entry) => {
        try {
          entry.parked = true;
          const outcome = await entry.program.suspend({ maxBytes: this.suspendMaxBytes() });
          if (outcome.ok === "suspended") {
            await this.persistSuspension(entry.id, outcome.state, "interrupted");
          } else {
            await this.persistFinishedOutcome(entry, outcome);
          }
        } catch {
          // The in-flight host call cannot be suspended (a non-idempotent
          // call). Say so: the run is interrupted and has no snapshot, so the
          // REPL offers no resume rather than a resume that would fail.
          const state = this.states.get(entry.id);
          if (state) {
            const interrupted: PersistedCodeModeRun = {
              ...state.view,
              logs: [...state.logs],
              status: "interrupted",
              approvals: this.expirePending(state.view),
              updatedAt: this.timestamp(),
              // A detached job can outlive an interpreter with no saved
              // snapshot. Its call key is needed to cancel it after restart.
              pendingHostCall:
                state.view.pendingHostCall?.name === "terminal.run"
                  ? state.view.pendingHostCall
                  : null,
            };
            state.view = interrupted;
            await this.store.writeRun(interrupted);
            this.emit({ type: "run-changed", run: await this.viewOf(interrupted) });
          }
        } finally {
          this.approvals.cancelRun(entry.id);
        }
      }),
    );
    this.active.clear();
    await Promise.allSettled(this.pendingWrites);
  }

  private suspendMaxBytes(): number {
    return this.options.suspendMaxBytes ?? CODEMODE_RESUME_MAX_BYTES;
  }

  private async makeRuntime(
    runId: string,
    workspaceRoot: string,
    signal: AbortSignal,
  ): Promise<Runtime> {
    const [{ Runtime }, { buildCodeModeGlobals }] = await Promise.all([
      import("psychoscript"),
      import("./hostFunctions.ts"),
    ]);
    return Runtime.make({
      limits: { timeoutMs: 60_000, maxOutputBytes: 256 * 1024 },
      translate: { functions: "drop", promises: "await" },
      globals: () => {
        const runtime: CodeModeHostRuntime = {
          runId,
          workspaceRoot,
          deps: this.hostDeps,
          writeFileOnce: async (key, input) => {
            const state = this.states.get(runId);
            if (!state || this.active.get(runId)?.parked !== false)
              throw new CodeModeRunCancelledError();
            const existing = state.fileWrites.get(key);
            if (existing) {
              const receipt = await existing;
              if (!receipt.result) {
                throw new CodeModeHostCallError(
                  "InterruptedWrite",
                  "A previous file write could not be confirmed. Check the file before retrying.",
                );
              }
              return receipt.result;
            }
            const write = this.hostDeps.files.write(input);
            state.fileWrites.set(
              key,
              write.then(
                (result) => ({ key, result }),
                () => ({ key, result: null }),
              ),
            );
            return write;
          },
          approvals: this.approvals,
          signal,
          log: (level, text) => this.appendLog(runId, levelForConsole(level), text),
          emit: (event: CodeModeHostCallEvent) => this.noteHostCall(runId, event),
          recordApproval: (request) => this.recordApproval(runId, request),
          decisionFor: (key) => this.decisionFor(runId, key),
        };
        return buildCodeModeGlobals(runtime);
      },
    });
  }

  private launch(runId: string, program: Program, controller: AbortController): void {
    const entry: ActiveRun = {
      id: runId,
      program,
      controller,
      parked: false,
      cancelRequested: false,
    };
    this.active.set(runId, entry);
    queueMicrotask(() => {
      void this.runToOutcome(entry);
    });
  }

  private async runToOutcome(entry: ActiveRun): Promise<void> {
    let outcome: Outcome;
    try {
      outcome = await entry.program.run({ signal: entry.controller.signal });
    } catch (cause) {
      await this.mutateRun(entry.id, async () => {
        if (entry.parked || this.active.get(entry.id) !== entry) return;
        const state = this.states.get(entry.id);
        if (!state) return;
        const cancelled = entry.cancelRequested || (cause as Error)?.name === "AbortError";
        const next: PersistedCodeModeRun = {
          ...state.view,
          status: cancelled ? "cancelled" : "failed",
          finishedAt: this.timestamp(),
          pendingHostCall: null,
          error: cancelled
            ? null
            : {
                kind: "HostFailure",
                message: String((cause as Error)?.message ?? cause),
              },
        };
        await this.store.deleteSnapshot(entry.id);
        await this.finish(entry.id, next);
      });
      return;
    }
    await this.mutateRun(entry.id, async () => {
      if (entry.parked || this.active.get(entry.id) !== entry) return;
      if (outcome.ok === "suspended") {
        await this.persistSuspension(entry.id, outcome.state);
        return;
      }
      await this.persistFinishedOutcome(entry, outcome);
    });
  }

  private async persistFinishedOutcome(
    entry: ActiveRun,
    outcome: Exclude<Outcome, { readonly ok: "suspended" }>,
  ): Promise<void> {
    const state = this.states.get(entry.id);
    if (!state) return;
    const next: PersistedCodeModeRun = outcome.ok
      ? {
          ...state.view,
          status: "completed",
          finishedAt: this.timestamp(),
          value: codeModeValue(outcome.value),
          error: null,
          pendingHostCall: null,
        }
      : {
          ...state.view,
          status: entry.cancelRequested ? "cancelled" : "failed",
          finishedAt: this.timestamp(),
          error: entry.cancelRequested ? null : runError(outcome.error),
          pendingHostCall: null,
        };
    await this.store.deleteSnapshot(entry.id);
    await this.finish(entry.id, next);
  }

  private async persistSuspension(
    runId: string,
    snapshot: SnapshotState,
    /** `interrupted` when the server is going away: nothing is live to resume it here. */
    status: "waiting" | "interrupted" = "waiting",
  ): Promise<void> {
    const state = this.states.get(runId);
    if (!state) return;
    const { toBytes } = await import("psychoscript");
    const bytes = toBytes(snapshot);
    // Suspension detaches an in-flight host call. Its write may already be
    // visible, so commit the outcome before making the snapshot resumable.
    const fileWrites = await Promise.all(state.fileWrites.values());
    const waiting: PersistedCodeModeRun = {
      ...state.view,
      fileWrites,
      logs: [...state.logs],
      status,
      approvals: this.expirePending(state.view),
      updatedAt: this.timestamp(),
      pendingHostCall: state.view.pendingHostCall ?? this.pendingFromState(state.approvals),
    };
    state.view = waiting;
    state.approvals = [...waiting.approvals];
    this.approvals.cancelRun(runId);
    await this.store.writeRun(waiting);
    await this.store.writeSnapshot(runId, bytes);
    const active = this.active.get(runId);
    if (active) {
      active.parked = true;
      this.active.delete(runId);
    }
    this.emit({ type: "run-changed", run: await this.viewOf(waiting) });
  }

  private pendingFromState(approvals: ReadonlyArray<CodeModeApprovalRequest>) {
    const pending = approvals.find((entry) => entry.status === "pending");
    if (!pending) return null;
    return {
      key: pending.key,
      name: pending.name,
      args: pending.args,
      startedAt: pending.requestedAt,
    };
  }

  private async finish(runId: string, next: PersistedCodeModeRun): Promise<void> {
    const state = this.stateFor(next);
    this.approvals.cancelRun(runId);
    const withLogs: PersistedCodeModeRun = {
      ...next,
      updatedAt: next.finishedAt ?? next.updatedAt,
      logs: [...state.logs],
      approvals: this.expirePending(next),
    };
    state.view = withLogs;
    state.approvals = [...withLogs.approvals];
    await this.store.writeRun(withLogs);
    this.active.delete(runId);
    this.emit({ type: "run-changed", run: await this.viewOf(withLogs) });
  }

  private stateFor(view: PersistedCodeModeRun): RunState {
    const existing = this.states.get(view.id);
    if (existing) return existing;
    const created: RunState = {
      view,
      logs: [...view.logs],
      approvals: [...view.approvals],
      nextLogSeq: (view.logs.at(-1)?.seq ?? -1) + 1,
      fileWrites: new Map(
        view.fileWrites?.map((receipt) => [receipt.key, Promise.resolve(receipt)] as const),
      ),
    };
    this.states.set(view.id, created);
    return created;
  }

  private appendLog(runId: string, level: CodeModeLogLevel, text: string): void {
    const state = this.states.get(runId);
    if (!state) return;
    const entry: CodeModeLogEntry = {
      seq: state.nextLogSeq++,
      level,
      text:
        text.length > CODEMODE_LOG_TEXT_MAX_LENGTH
          ? text.slice(0, CODEMODE_LOG_TEXT_MAX_LENGTH)
          : text,
      at: this.timestamp(),
    };
    state.logs.push(entry);
    if (state.logs.length > DEFAULT_LOG_LIMIT)
      state.logs.splice(0, state.logs.length - DEFAULT_LOG_LIMIT);
    this.emit({ type: "log", runId, entry });
  }

  private noteHostCall(runId: string, event: CodeModeHostCallEvent): void {
    const state = this.states.get(runId);
    if (!state) return;
    // A call that settles after its run was parked, cancelled or finished must
    // not resurrect it: the run's status is decided by the suspension, and the
    // event is only history by then.
    const live = this.active.get(runId)?.parked === false;
    if (!live || (state.view.status !== "running" && state.view.status !== "waiting")) return;
    this.emit({
      type: "host-call",
      runId,
      call: {
        key: event.key,
        name: event.name,
        status: event.status,
        args: event.args as Json,
        at: event.at,
      },
    });
    const pending =
      event.status === "running"
        ? { key: event.key, name: event.name, args: event.args as Json, startedAt: event.at }
        : null;
    state.view = {
      ...state.view,
      pendingHostCall: pending,
      status: pending ? "waiting" : "running",
      updatedAt: this.timestamp(),
    };
    this.track(this.store.writeRun(state.view));
  }

  private async recordApproval(runId: string, request: CodeModeApprovalRequest): Promise<void> {
    const state = this.states.get(runId);
    if (!state || this.active.get(runId)?.parked !== false) throw new CodeModeRunCancelledError();
    const index = state.approvals.findIndex((entry) => entry.key === request.key);
    state.approvals =
      index === -1
        ? [...state.approvals, request]
        : state.approvals.map((entry, i) => (i === index ? request : entry));
    state.view = { ...state.view, approvals: state.approvals, updatedAt: this.timestamp() };
    await this.store.writeRun(state.view);
    if (this.approvals.pendingRunId(request.requestId) !== runId) return;
    this.emit({ type: "approval", runId, request });
    this.emit({ type: "run-changed", run: this.toView(state.view) });
  }

  private decisionFor(runId: string, key: string): CodeModeApprovalDecision | null {
    const state = this.states.get(runId);
    if (!state) return null;
    return CodeModeApprovals.decisionFor(state.approvals, key);
  }

  private toView(run: PersistedCodeModeRun, resumable = false): CodeModeRun {
    return {
      id: run.id,
      threadId: run.threadId as CodeModeRun["threadId"],
      title: run.title,
      code: run.code,
      status: run.status,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      finishedAt: run.finishedAt,
      value: run.value,
      error: run.error,
      logs: [...(this.states.get(run.id)?.logs ?? run.logs)],
      pendingHostCall: run.pendingHostCall,
      approvals: [...run.approvals],
      resumable: resumable && !this.active.has(run.id),
      interruptedHostCall: run.interruptedHostCall,
    };
  }

  private async viewOf(saved: PersistedCodeModeRun): Promise<CodeModeRun> {
    const run = this.recovered(saved);
    const resumable =
      !this.active.has(run.id) &&
      (run.status === "interrupted" || run.status === "waiting") &&
      (await this.store.hasSnapshot(run.id));
    const view = this.toView(run, resumable);
    if (run.status !== "interrupted" && run.status !== "cancelled") return view;
    const jobs = this.terminalJobIds(run);
    if (!jobs.length) return view;
    const statuses = await Promise.all(
      jobs.map((id) => this.terminal.status(id).catch(() => "unconfirmed" as const)),
    );
    const terminalStatus =
      (["running", "cancelling", "unconfirmed", "stopped"] as const).find((status) =>
        statuses.includes(status),
      ) ?? "unconfirmed";
    return { ...view, terminalStatus };
  }

  private eventThreadId(event: CodeModeStreamEvent): CodeModeSubscriptionThread | undefined {
    if (event.type === "run-changed") return event.run.threadId;
    return this.states.get(event.runId)?.view.threadId as CodeModeSubscriptionThread | undefined;
  }

  private emit(event: CodeModeStreamEvent): void {
    const threadId = this.eventThreadId(event);
    // A run whose owner is unknown is never broadcast: approval cards must not
    // cross into the unthreaded REPL or another conversation by accident.
    if (threadId === undefined) return;
    for (const listener of this.listeners) {
      if (listener.threadId !== threadId) continue;
      try {
        listener.callback(event);
      } catch {
        // A broken client socket must not stop the run.
      }
    }
  }

  private track(promise: Promise<unknown>): void {
    const settled = promise
      .catch(() => undefined)
      .finally(() => this.pendingWrites.delete(settled));
    this.pendingWrites.add(settled);
  }

  private timestamp(): string {
    return (this.options.now?.() ?? new Date()).toISOString();
  }
}

const unsupportedHostDeps = () =>
  Promise.reject(new Error("Code-mode host functions are not wired."));

function missingHostDeps(): Omit<CodeModeHostDeps, "terminal"> {
  const unsupported = unsupportedHostDeps;
  return {
    files: { read: unsupported, write: unsupported, list: unsupported },
    git: { run: unsupported },
    threads: { list: unsupported, get: unsupported, create: unsupported },
  };
}
