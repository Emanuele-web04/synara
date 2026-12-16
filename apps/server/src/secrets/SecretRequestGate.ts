import { randomUUID } from "node:crypto";

import {
  SECRET_REQUESTED_ACTIVITY_KIND,
  SECRET_RESOLVED_ACTIVITY_KIND,
  type ClientOrchestrationCommand,
  type OrchestrationEvent,
  type SecretRequestAnswerInput,
  type SecretRequestStatus,
} from "@synara/contracts";
import { settleTurnStateFromSession } from "../orchestration/turnLifecycle.ts";
import type { TemporarySecretFiles } from "./TemporarySecretFiles.ts";

export const SECRET_REQUEST_THREAD_LIMIT = 4;

// Clients must not be able to relabel a pending request or forge its resolution.
export function isReservedSecretCommand(command: ClientOrchestrationCommand): boolean {
  return (
    command.commandId.startsWith("secret:") ||
    (command.type === "thread.activity.append" &&
      (command.activity.id.startsWith("secret:") ||
        command.activity.kind === SECRET_REQUESTED_ACTIVITY_KIND ||
        command.activity.kind === SECRET_RESOLVED_ACTIVITY_KIND))
  );
}

interface GitHubIssueSummary {
  readonly number: number;
  readonly title: string;
  readonly state: "open" | "closed";
  readonly url: string;
}

interface RequestOptions {
  readonly threadId: string;
  readonly turnId: string;
  readonly assertActive: () => Promise<void>;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  readonly publish: (requestId: string) => Promise<void>;
  readonly onSettled: (requestId: string, status: SecretRequestStatus) => Promise<void>;
}

type Outcome<T> =
  | ({ readonly status: "saved" } & T)
  | { readonly status: Exclude<SecretRequestStatus, "saved"> };

interface PendingSecretRequest {
  readonly threadId: string;
  readonly turnId: string;
  readonly action: "save" | "share24h" | "authorize";
  readonly respond: (value: string, signal?: AbortSignal) => Promise<void>;
  readonly close: (status: "cancelled" | "declined") => void;
  inUse: boolean;
}

export class SecretRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretRequestError";
  }
}

const closed = () => new SecretRequestError("This secret request is no longer waiting.");

export class SecretRequestGate {
  private readonly pending = new Map<string, PendingSecretRequest>();

  constructor(
    private readonly files?: Pick<TemporarySecretFiles, "write" | "remove">,
    private readonly register?: (value: string) => void,
  ) {}

  request(
    input: RequestOptions & {
      readonly useSecret: (secret: string, signal: AbortSignal) => Promise<GitHubIssueSummary>;
    },
  ) {
    return this.wait(input, "save", async (value, signal) => ({
      issue: await input.useSecret(value, signal),
    }));
  }

  async requestFile(input: RequestOptions) {
    const files = this.files;
    if (!files) throw new SecretRequestError("Temporary secrets are unavailable.");
    return this.wait(input, "share24h", async (value, signal) => {
      const path = await files.write({ value, signal });
      this.register?.(value);
      return { path };
    });
  }

  requestReference(
    input: RequestOptions & {
      readonly authorize: (value: string) => string;
      readonly discard: (id: string) => void;
    },
  ) {
    return this.wait(
      input,
      "authorize",
      async (value) => ({
        secretRef: input.authorize(value),
      }),
      input.discard,
    );
  }

  cancelTurn(threadId: string, matches: (turnId: string) => boolean) {
    for (const request of this.pending.values()) {
      if (request.threadId === threadId && matches(request.turnId)) {
        request.close("cancelled");
      }
    }
  }

  private async wait<
    T extends { issue: GitHubIssueSummary } | { path: string } | { secretRef: string },
  >(
    input: RequestOptions,
    action: PendingSecretRequest["action"],
    useSecret: (value: string, signal: AbortSignal) => Promise<T>,
    discard?: (id: string) => void,
  ): Promise<Outcome<T>> {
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
    const operation = new AbortController();
    const { promise, resolve } = Promise.withResolvers<Outcome<T>>();
    const close = (status: "cancelled" | "declined" | "timed_out") => {
      if (!this.pending.delete(requestId)) return;
      operation.abort();
      resolve({ status });
    };
    // An activity can reach the renderer before its dispatch acknowledges persistence.
    const published = Promise.resolve().then(() => input.publish(requestId));
    this.pending.set(requestId, {
      threadId: input.threadId,
      turnId: input.turnId,
      action,
      close,
      inUse: false,
      respond: async (value, answeringSignal) => {
        const signal = answeringSignal
          ? AbortSignal.any([operation.signal, answeringSignal])
          : operation.signal;
        try {
          await published;
          signal.throwIfAborted();
          await input.assertActive().catch(() => {
            throw closed();
          });
          signal.throwIfAborted();
          const result = await useSecret(value, signal);
          if (signal.aborted || !this.pending.delete(requestId)) {
            if ("path" in result) await this.files?.remove(result.path);
            if ("secretRef" in result) discard?.(result.secretRef);
            throw closed();
          }
          resolve({ status: "saved", ...result });
        } catch (cause) {
          if (signal.aborted || cause instanceof SecretRequestError) {
            close("cancelled");
            throw closed();
          }
          throw new SecretRequestError(
            action === "save"
              ? "GitHub could not read this issue with the supplied token."
              : action === "authorize"
                ? "Could not authorize this API check."
                : "Could not create the temporary secret file.",
          );
        }
      },
    });
    const cancel = () => close("cancelled");
    input.signal.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(() => close("timed_out"), input.timeoutMs);
    timeout.unref?.();
    let outcome: Outcome<T> = { status: "cancelled" };
    try {
      await published;
      outcome = await promise;
      return outcome;
    } finally {
      clearTimeout(timeout);
      input.signal.removeEventListener("abort", cancel);
      cancel();
      await input.onSettled(requestId, outcome.status).catch(() => undefined);
    }
  }

  async answer(input: SecretRequestAnswerInput, answeringSignal?: AbortSignal): Promise<void> {
    const pending = this.pending.get(input.requestId);
    if (!pending || pending.threadId !== input.threadId) throw closed();
    if (pending.inUse) {
      throw new SecretRequestError("This secret request is already being answered.");
    }
    if (input.answer.type === "decline") {
      pending.close("declined");
      return;
    }
    // Reject stale clients and approvals for a different operation or file lifetime.
    if (input.answer.type !== pending.action) {
      throw new SecretRequestError("Secret request mismatch.");
    }
    pending.inUse = true;
    try {
      await pending.respond(input.answer.secret, answeringSignal);
    } finally {
      pending.inUse = false;
    }
  }
}

export function settleSecretRequests(
  event: OrchestrationEvent,
  gate: SecretRequestGate,
  checks?: { cancel: SecretRequestGate["cancelTurn"] },
) {
  function cancel(threadId: string, matches: (turnId: string) => boolean) {
    gate.cancelTurn(threadId, matches);
    checks?.cancel(threadId, matches);
  }

  switch (event.type) {
    case "thread.session-set": {
      const { threadId, session } = event.payload;
      if (settleTurnStateFromSession(session, "running") === null) {
        if (!session.activeTurnId) return;
        return cancel(threadId, (id) => id !== session.activeTurnId);
      }
      return cancel(threadId, () => true);
    }
    case "thread.turn-interrupt-requested":
    case "thread.session-stop-requested":
    case "thread.archived":
    case "thread.deleted": {
      const { threadId } = event.payload;
      const turnId = "turnId" in event.payload ? event.payload.turnId : undefined;
      return cancel(threadId, (id) => !turnId || id === turnId);
    }
  }
}
