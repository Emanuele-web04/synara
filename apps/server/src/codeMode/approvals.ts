import { randomUUID } from "node:crypto";

import type { CodeModeApprovalDecision, CodeModeApprovalRequest } from "@synara/contracts";

import type { CodeModeHostFunctionName } from "@synara/contracts";

/** Thrown to the program when the user declined the call. */
export class CodeModeApprovalDeclinedError extends Error {
  readonly code = "approval_declined";
  constructor(name: string) {
    super(`The user declined ${name}.`);
    this.name = "CodeModeApprovalDeclinedError";
  }
}

/**
 * Thrown to the program when the server stopped waiting on the prompt (a
 * cancelled run, or a shutdown that could not park the run). An unanswered
 * card is not a decision and must not be reported to the program as a refusal.
 */
export class CodeModeApprovalCancelledError extends Error {
  readonly code = "approval_cancelled";
  constructor() {
    super("The approval was cancelled without an answer.");
    this.name = "CodeModeApprovalCancelledError";
  }
}

interface PendingPrompt {
  readonly runId: string;
  readonly settle: (decision: CodeModeApprovalDecision | "cancelled") => void;
}

/**
 * Consent for one code-mode run's mutating host calls.
 *
 * The semantics are the ones the Computer tools already use for a turn
 * (`ComputerApprovalGate.requestTask`): a prompt is published as a thread
 * approval, a decision is remembered for what it authorized, and a decline
 * sticks instead of re-asking. Code mode differs in scope only — the grant is
 * the *call* (the interpreter's stable call key, so a resumed run re-enters the
 * same authorization rather than asking again), and the record is durable
 * because the run that awaits it may resume in a later process.
 */
export class CodeModeApprovals {
  private readonly pending = new Map<string, PendingPrompt>();

  /** The stored decision for this call, if the user already answered. */
  static decisionFor(
    approvals: ReadonlyArray<CodeModeApprovalRequest>,
    key: string,
  ): CodeModeApprovalDecision | null {
    const record = approvals.find((entry) => entry.key === key);
    if (record?.status === "accepted") return "accept";
    if (record?.status === "declined") return "decline";
    return null;
  }

  /**
   * Awaits the user's answer for one call. Publishes the card through `publish`
   * (thread activity, same shape as a Computer approval) and resolves with the
   * decision; a `cancelled` outcome throws so the run is not told it was refused.
   */
  async request(input: {
    readonly runId: string;
    readonly key: string;
    readonly name: CodeModeHostFunctionName;
    readonly summary: string;
    readonly args: unknown;
    readonly signal: AbortSignal;
    readonly publish: (request: CodeModeApprovalRequest) => Promise<void>;
  }): Promise<CodeModeApprovalRequest> {
    if (input.signal.aborted) throw new CodeModeApprovalCancelledError();
    // The call key survives a restart. A card authorizes only this live prompt.
    const requestId = `codemode:${newApprovalRequestId()}`;
    const request: CodeModeApprovalRequest = {
      requestId,
      runId: input.runId,
      key: input.key,
      name: input.name,
      args: input.args as CodeModeApprovalRequest["args"],
      summary: input.summary,
      status: "pending",
      requestedAt: new Date().toISOString(),
    };
    const outcome = new Promise<CodeModeApprovalDecision | "cancelled">((resolve) => {
      this.pending.set(requestId, { runId: input.runId, settle: resolve });
    });
    const onAbort = () => this.cancel(requestId);
    input.signal.addEventListener("abort", onAbort, { once: true });
    try {
      await input.publish(request);
      const decision = await outcome;
      if (decision === "cancelled" || input.signal.aborted)
        throw new CodeModeApprovalCancelledError();
      return {
        ...request,
        status: decision === "accept" ? "accepted" : "declined",
        resolvedAt: new Date().toISOString(),
      };
    } finally {
      input.signal.removeEventListener("abort", onAbort);
      this.pending.delete(requestId);
    }
  }

  pendingRunId(requestId: string): string | undefined {
    return this.pending.get(requestId)?.runId;
  }

  /** Applies a user decision. False when the prompt is no longer waiting. */
  decide(requestId: string, decision: CodeModeApprovalDecision): boolean {
    const entry = this.pending.get(requestId);
    if (!entry) return false;
    this.pending.delete(requestId);
    entry.settle(decision);
    return true;
  }

  cancel(requestId: string): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    this.pending.delete(requestId);
    entry.settle("cancelled");
  }

  cancelRun(runId: string): void {
    // Deleting the current entry during Map iteration is well defined.
    for (const [requestId, prompt] of this.pending) {
      if (prompt.runId === runId) this.cancel(requestId);
    }
  }

  get size(): number {
    return this.pending.size;
  }
}

export function newApprovalRequestId(): string {
  return randomUUID();
}
