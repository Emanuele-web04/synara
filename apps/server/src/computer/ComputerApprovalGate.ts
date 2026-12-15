import { randomUUID } from "node:crypto";
import type { ProviderApprovalDecision } from "@synara/contracts";

interface PendingApproval {
  readonly threadId: string;
  readonly turnId?: string | undefined;
  readonly settle: (decision: ProviderApprovalDecision) => void;
}

interface TaskApprovalInput {
  readonly threadId: string;
  readonly turnId: string;
  readonly signal: AbortSignal;
  readonly publish: (requestId: string, decision?: ProviderApprovalDecision) => Promise<void>;
}

export type ComputerTaskApprovalOutcome = "accept" | "decline" | "cancel";

interface TaskApproval {
  readonly turnId: string;
  granted?: boolean;
  pending?: Promise<ComputerTaskApprovalOutcome> | undefined;
}

export const COMPUTER_APPROVAL_QUEUE_FULL_CODE = "approval_queue_full";
export const COMPUTER_APPROVAL_QUEUE_GLOBAL_LIMIT = 128;
export const COMPUTER_APPROVAL_QUEUE_THREAD_LIMIT = 8;

export class ComputerApprovalQueueFullError extends Error {
  readonly code = COMPUTER_APPROVAL_QUEUE_FULL_CODE;
  readonly retryable = true;
  constructor(scope: "thread" | "global") {
    super(
      scope === "thread"
        ? "Too many computer approvals are waiting for this chat; try again once an earlier prompt settles."
        : "Too many computer approvals are waiting.",
    );
    this.name = "ComputerApprovalQueueFullError";
  }
}

export class ComputerApprovalExpiredError extends Error {
  readonly code = "approval_expired";
  readonly effect = "not-dispatched";
  readonly retryable = true;
  constructor() {
    super(
      "The computer approval expired without an answer; no input was sent. " +
        "Request approval again only if the action is still needed.",
    );
    this.name = "ComputerApprovalExpiredError";
  }
}

export class ComputerApprovalGate {
  private readonly pending = new Map<string, PendingApproval>();
  private readonly tasks = new Map<string, TaskApproval>();
  private readonly foregroundTasks = new Map<string, TaskApproval>();

  cancelThread(threadId: string, turnId?: string): void {
    for (const tasks of [this.tasks, this.foregroundTasks]) {
      const task = tasks.get(threadId);
      if (turnId === undefined || task?.turnId === turnId) tasks.delete(threadId);
    }
    for (const [id, pending] of this.pending) {
      if (pending.threadId !== threadId || (turnId !== undefined && pending.turnId !== turnId))
        continue;
      this.pending.delete(id);
      pending.settle("cancel");
    }
  }

  revokeTaskGrants(): void {
    for (const task of [...this.tasks.values(), ...this.foregroundTasks.values()]) {
      if (task.granted === true) delete task.granted;
    }
  }

  async requestTask(input: TaskApprovalInput): Promise<boolean> {
    return (await this.requestTaskIn(this.tasks, input)) === "accept";
  }

  requestForegroundTask(input: TaskApprovalInput): Promise<ComputerTaskApprovalOutcome> {
    return this.requestTaskIn(this.foregroundTasks, input);
  }

  hasForegroundGrant(threadId: string, turnId: string): boolean {
    const task = this.foregroundTasks.get(threadId);
    return task?.turnId === turnId && task.granted === true;
  }

  private async requestTaskIn(
    tasks: Map<string, TaskApproval>,
    input: TaskApprovalInput,
  ): Promise<ComputerTaskApprovalOutcome> {
    input.signal.throwIfAborted();
    let task = tasks.get(input.threadId);
    if (task?.turnId !== input.turnId) {
      this.cancelStaleTurns(input.threadId, input.turnId);
      task = { turnId: input.turnId };
      tasks.set(input.threadId, task);
    }
    if (task.granted !== undefined) return task.granted ? "accept" : "decline";
    const current = task;
    current.pending ??= this.requestDecision(input)
      .then((decision) => {
        if (tasks.get(input.threadId) !== current || input.signal.aborted) return "cancel";
        current.granted = decision === "accept";
        return current.granted ? "accept" : "decline";
      })
      .finally(() => {
        current.pending = undefined;
      });
    let cancel: (() => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      cancel = () => reject(input.signal.reason);
      input.signal.addEventListener("abort", cancel, { once: true });
    });
    let outcome: ComputerTaskApprovalOutcome;
    try {
      input.signal.throwIfAborted();
      outcome = await Promise.race([current.pending, aborted]);
    } finally {
      if (cancel) input.signal.removeEventListener("abort", cancel);
    }
    input.signal.throwIfAborted();
    return tasks.get(input.threadId) === current ? outcome : "cancel";
  }

  private cancelStaleTurns(threadId: string, turnId: string): void {
    for (const tasks of [this.tasks, this.foregroundTasks]) {
      if (tasks.get(threadId)?.turnId !== turnId) tasks.delete(threadId);
    }
    for (const [id, pending] of this.pending) {
      if (pending.threadId !== threadId || pending.turnId === turnId) continue;
      this.pending.delete(id);
      pending.settle("cancel");
    }
  }

  respond(threadId: string, requestId: string, decision: ProviderApprovalDecision): boolean {
    const pending = this.pending.get(requestId);
    if (!pending || pending.threadId !== threadId) return false;
    this.pending.delete(requestId);
    const effective = decision === "acceptForSession" ? "decline" : decision;
    pending.settle(effective);
    return true;
  }

  async request(input: {
    threadId: string;
    turnId?: string | undefined;
    signal: AbortSignal;
    publish: (requestId: string, decision?: ProviderApprovalDecision) => Promise<void>;
  }): Promise<boolean> {
    return (await this.requestDecision(input)) === "accept";
  }

  private async requestDecision(input: {
    threadId: string;
    turnId?: string | undefined;
    signal: AbortSignal;
    publish: (requestId: string, decision?: ProviderApprovalDecision) => Promise<void>;
  }): Promise<ProviderApprovalDecision> {
    input.signal.throwIfAborted();
    let threadPending = 0;
    for (const pending of this.pending.values()) {
      if (pending.threadId === input.threadId) threadPending += 1;
    }
    if (threadPending >= COMPUTER_APPROVAL_QUEUE_THREAD_LIMIT) {
      throw new ComputerApprovalQueueFullError("thread");
    }
    if (this.pending.size >= COMPUTER_APPROVAL_QUEUE_GLOBAL_LIMIT) {
      throw new ComputerApprovalQueueFullError("global");
    }
    const requestId = `computer:${randomUUID()}`;
    let settle!: (decision: ProviderApprovalDecision | "expired") => void;
    const answer = new Promise<ProviderApprovalDecision | "expired">((resolve) => {
      settle = resolve;
    });
    this.pending.set(requestId, {
      threadId: input.threadId,
      turnId: input.turnId,
      settle,
    });
    const cancel = () => settle("cancel");
    input.signal.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(() => settle("expired"), 5 * 60_000);
    timeout.unref?.();
    let decision: ProviderApprovalDecision = "cancel";
    try {
      // Publish is not the decision path: an answer that settles first must release the slot instead of waiting on a wedged publish.
      const published = input.publish(requestId).then(() => "ok" as const);
      const outcome = await Promise.race([published, answer]);
      void published.catch(() => undefined);
      let answered: ProviderApprovalDecision | "expired";
      if (outcome === "ok") {
        if (input.signal.aborted) cancel();
        answered = await answer;
      } else {
        answered = outcome;
      }
      input.signal.throwIfAborted();
      if (answered === "expired") throw new ComputerApprovalExpiredError();
      decision = answered;
      return decision;
    } finally {
      clearTimeout(timeout);
      input.signal.removeEventListener("abort", cancel);
      this.pending.delete(requestId);
      // Best-effort dismissal: a hung or failed publish must not turn an accepted consent into a rejection or hold the caller.
      void input.publish(requestId, decision).catch(() => undefined);
    }
  }
}

export const computerApprovalGate = new ComputerApprovalGate();
