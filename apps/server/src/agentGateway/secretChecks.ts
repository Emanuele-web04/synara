import { randomUUID } from "node:crypto";

import { SECRET_CHECK_TARGETS, SecretCheckTarget } from "@synara/contracts";
import { outboundHttp } from "@synara/shared/outboundHttp";
import { Effect, Schema } from "effect";

import { mcpToolResultJson } from "./protocol.ts";
import { ToolInputError } from "./toolInput.ts";
import type { ToolContext } from "./toolRuntime.ts";

export const secretDeliveryProperties = {
  delivery: { type: "string", enum: ["secretRef", "file"] },
  target: {
    type: "string",
    enum: Object.keys(SECRET_CHECK_TARGETS),
    description: "Check access to this API once. Only the HTTP status is returned.",
  },
  secretRef: { type: "string", description: "Use a one-time reference. Pass no other arguments." },
};

export const secretDeliveryGuidance =
  "For a supported API access check, include target with label and reason. Call this tool again with only the returned secretRef within ten minutes in this turn. " +
  'For commands, use delivery "file" with label and reason. Only request this if the command needs the value. The path is readable for 24 hours. ' +
  "Have the program read it directly. Never ask for secrets in chat, display them or put them in tool arguments, commands or logs. Respect a decline.";

export function readCheckTarget(args: Record<string, unknown>) {
  if (Object.hasOwn(args, "target") || args.delivery === "secretRef") {
    if (args.delivery !== undefined && args.delivery !== "secretRef") {
      throw new ToolInputError("A check cannot share a file.");
    }
    if (!Schema.is(SecretCheckTarget)(args.target)) {
      throw new ToolInputError("Choose a supported API for this check.");
    }
    return args.target;
  }
  if (Object.hasOwn(args, "delivery") && args.delivery !== "file") {
    throw new ToolInputError("Unknown secret delivery.");
  }
  return undefined;
}

const LIFETIME_MS = 10 * 60_000;
interface Authorization {
  readonly threadId: string;
  readonly turnId: string;
  readonly session: string;
  readonly target: SecretCheckTarget;
  readonly value: string;
  readonly expiresAt: number;
  readonly timer: NodeJS.Timeout;
}

// A reference can only run the operation shown on the card. There is no
// read-value operation, URL override or conversion to a shell-readable file.
export class SecretChecks {
  readonly #pending = new Map<string, Authorization>();

  authorize(context: ToolContext, target: SecretCheckTarget, value: string) {
    if (!context.callerTurnId || this.#pending.size >= 64 || !/^[!-~]+$/.test(value)) {
      throw new ToolInputError("Unable to authorize this API check.");
    }
    const id = "secret-ref:" + randomUUID();
    this.#pending.set(id, {
      threadId: context.callerThreadId,
      turnId: context.callerTurnId,
      session: context.callerSessionKey,
      target,
      value,
      expiresAt: Date.now() + LIFETIME_MS,
      timer: setTimeout(() => this.discard(id), LIFETIME_MS).unref(),
    });
    return id;
  }

  discard(id: string) {
    const entry = this.#pending.get(id);
    if (entry) {
      clearTimeout(entry.timer);
      this.#pending.delete(id);
    }
  }

  cancel(threadId?: string, matches?: (turnId: string) => boolean) {
    for (const [id, entry] of this.#pending) {
      if (
        (threadId === undefined || entry.threadId === threadId) &&
        (!matches || matches(entry.turnId))
      ) {
        this.discard(id);
      }
    }
  }

  run(args: Record<string, unknown>, context: ToolContext) {
    const pending = this.#pending;
    const discard = (id: string) => this.discard(id);
    return Effect.gen(function* () {
      const id = args.secretRef;
      if (typeof id !== "string" || Object.keys(args).length !== 1) {
        return yield* Effect.fail(new ToolInputError("Provide only secretRef."));
      }
      yield* context.assertCallerTurnActive();
      const entry = pending.get(id);
      if (
        !entry ||
        entry.threadId !== context.callerThreadId ||
        entry.turnId !== context.callerTurnId ||
        entry.session !== context.callerSessionKey ||
        entry.expiresAt <= Date.now()
      ) {
        return yield* Effect.fail(new ToolInputError("This reference is unavailable."));
      }
      // Consume before network I/O, even if the check fails or is interrupted.
      discard(id);
      const { target, value } = entry;
      const { url } = SECRET_CHECK_TARGETS[target];
      const httpStatus = yield* Effect.tryPromise({
        try: async (signal) => {
          const result = await outboundHttp.request({
            policy: {
              service: "secret-access-check",
              allowedOrigins: [new URL(url).origin],
              requirePublicAddress: true,
              timeoutMs: 10_000,
              maxRequestBytes: 16 * 1024,
              maxResponseBytes: 512 * 1024,
              maxRedirects: 0,
              maxConcurrent: 2,
              maxQueued: 4,
            },
            url,
            method: "GET",
            headers: {
              "User-Agent": "Synara",
              ...(target === "anthropic"
                ? { "x-api-key": value, "anthropic-version": "2023-06-01" }
                : { Authorization: "Bearer " + value }),
            },
            signal,
          });
          return result.status;
        },
        catch: () => new ToolInputError("API check failed. The reference was consumed."),
      });
      return mcpToolResultJson({ target, httpStatus });
    });
  }
}
