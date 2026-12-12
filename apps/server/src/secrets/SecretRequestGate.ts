// Owns the lifetime of a private answer and hands it directly to the approved host operation.

import { randomUUID } from "node:crypto";

import type { SecretRequestAnswerInput, SecretRequestStatus } from "@synara/contracts";

export const SECRET_REQUEST_THREAD_LIMIT = 4;

interface GitHubIssueSummary {
  readonly number: number;
  readonly title: string;
  readonly state: "open" | "closed";
  readonly url: string;
}

type UseSecret = (secret: string, signal: AbortSignal) => Promise<GitHubIssueSummary>;

type SecretRequestOutcome =
  | { readonly status: "saved"; readonly issue: GitHubIssueSummary }
  | { readonly status: Exclude<SecretRequestStatus, "saved"> };

interface PendingSecretRequest {
  readonly threadId: string;
  readonly useSecret: UseSecret;
  readonly signal: AbortSignal;
  readonly settle: (outcome: SecretRequestOutcome) => boolean;
  inUse: boolean;
}

export class SecretRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretRequestError";
  }
}

export class SecretRequestGate {
  private readonly pending = new Map<string, PendingSecretRequest>();

  /**
   * Publishes a card and waits for the user's answer, the timeout, or the
   * caller's signal (Stop, turn end, server shutdown). `onSettled` runs once
   * with the final status so the card can close.
   */
  async request(input: {
    readonly threadId: string;
    readonly useSecret: UseSecret;
    readonly timeoutMs: number;
    readonly onApprovalWait?: ((decision: Promise<unknown>) => void) | undefined;
    readonly signal: AbortSignal;
    readonly publish: (requestId: string) => Promise<void>;
    readonly onSettled: (requestId: string, status: SecretRequestStatus) => Promise<void>;
  }): Promise<SecretRequestOutcome> {
    input.signal.throwIfAborted();
    let threadPending = 0;
    for (const pending of this.pending.values()) {
      if (pending.threadId === input.threadId) threadPending += 1;
    }
    if (threadPending >= SECRET_REQUEST_THREAD_LIMIT) {
      throw new SecretRequestError(
        "Too many secret requests are waiting in this chat; wait for one to be answered.",
      );
    }
    const requestId = `secret:${randomUUID()}`;
    let resolveAnswer!: (outcome: SecretRequestOutcome) => void;
    const answered = new Promise<SecretRequestOutcome>((resolve) => {
      resolveAnswer = resolve;
    });
    let settled = false;
    const settle = (next: SecretRequestOutcome): boolean => {
      if (settled) return false;
      settled = true;
      resolveAnswer(next);
      return true;
    };
    const operation = new AbortController();
    this.pending.set(requestId, {
      threadId: input.threadId,
      useSecret: input.useSecret,
      signal: operation.signal,
      settle,
      inUse: false,
    });
    const close = (status: "cancelled" | "timed_out") => {
      if (settle({ status })) operation.abort();
    };
    const cancel = () => close("cancelled");
    input.signal.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(() => close("timed_out"), input.timeoutMs);
    timeout.unref?.();
    let outcome: SecretRequestOutcome = { status: "cancelled" };
    try {
      await input.publish(requestId);
      input.onApprovalWait?.(answered);
      outcome = await answered;
      return outcome;
    } finally {
      clearTimeout(timeout);
      input.signal.removeEventListener("abort", cancel);
      close("cancelled");
      this.pending.delete(requestId);
      await input.onSettled(requestId, outcome.status).catch(() => undefined);
    }
  }

  async answer(input: SecretRequestAnswerInput, answeringSignal?: AbortSignal): Promise<void> {
    const pending = this.pending.get(input.requestId);
    if (!pending || pending.threadId !== input.threadId || pending.signal.aborted) {
      throw new SecretRequestError("This secret request is no longer waiting.");
    }
    if (pending.inUse) {
      throw new SecretRequestError("This secret request is already being answered.");
    }
    if (input.answer.type === "decline") {
      this.pending.delete(input.requestId);
      pending.settle({ status: "declined" });
      return;
    }
    const signal = answeringSignal
      ? AbortSignal.any([pending.signal, answeringSignal])
      : pending.signal;
    pending.inUse = true;
    try {
      signal.throwIfAborted();
      const issue = await pending.useSecret(input.answer.secret, signal);
      signal.throwIfAborted();
      if (!pending.settle({ status: "saved", issue })) {
        throw new SecretRequestError("This secret request is no longer waiting.");
      }
      this.pending.delete(input.requestId);
    } catch {
      if (pending.signal.aborted) {
        throw new SecretRequestError("This secret request is no longer waiting.");
      }
      throw new SecretRequestError("GitHub could not read this issue with the supplied token.");
    } finally {
      pending.inUse = false;
    }
  }
}

export const secretRequestGate = new SecretRequestGate();
