import type { OrchestrationMessage, ProviderApprovalDecision } from "@synara/contracts";
import { Effect } from "effect";

import type { ComputerApprovalGate } from "../computer/ComputerApprovalGate.ts";
import {
  COMPUTER_FOREGROUND_NOT_AUTHORIZED,
  computerForegroundScopeChangedSince,
  computerForegroundAuthorizationForMessages,
  type ComputerForegroundAuthorization,
} from "../computer/computerVisibleUse.ts";
import type {
  AgentGatewayComputerToolsOptions,
  ForegroundConsentOutcome,
} from "./computerTools.ts";
import type { ToolContext } from "./toolRuntime.ts";

/** Include agent-origin rows so an existing row cannot look like new steering. */
function lastUserRowId(messages: readonly OrchestrationMessage[]): string | undefined {
  return messages.findLast((message) => message.role === "user")?.id;
}

export interface ComputerForegroundConsentOptions {
  readonly gate: Pick<ComputerApprovalGate, "hasForegroundGrant" | "requestForegroundTask">;
  /** The caller thread's messages, or undefined when the thread is gone. */
  readonly loadMessages: (threadId: string) => Promise<readonly OrchestrationMessage[] | undefined>;
  readonly knownAppNames: () => readonly string[];
  /** Publishes the approval card for one prompt and later its resolution. */
  readonly publish: (
    name: string,
    args: Record<string, unknown>,
    context: ToolContext,
  ) => (requestId: string, decision?: ProviderApprovalDecision) => Promise<void>;
}

/**
 * Whether a computer task may bring windows in front of the user. Native apps
 * and browsers share it, and full-access mode alone never answers yes.
 *
 * Two sources count: the user's own words in this task, or their click on the
 * visible-use approval card this turn. The card is asked only when the words
 * did not already answer, and its answer (either way) holds for the turn, so
 * the model can neither word its way past it nor make the user repeat it.
 */
export function makeComputerForegroundConsent(options: ComputerForegroundConsentOptions): {
  readonly resolveForegroundAuthorization: NonNullable<
    AgentGatewayComputerToolsOptions["resolveForegroundAuthorization"]
  >;
  readonly requestForegroundConsent: NonNullable<
    AgentGatewayComputerToolsOptions["requestForegroundConsent"]
  >;
} {
  const cardGrantFrontiers = new Map<
    string,
    { turnId: string; lastMessageId: string | undefined }
  >();
  const resolveForegroundAuthorization = async (
    context: ToolContext,
  ): Promise<ComputerForegroundAuthorization> => {
    const messages = await options.loadMessages(context.callerThreadId);
    if (messages === undefined) return COMPUTER_FOREGROUND_NOT_AUTHORIZED;
    const fromMessages = computerForegroundAuthorizationForMessages(messages, {
      knownAppNames: options.knownAppNames(),
    });
    if (fromMessages.userRequestedVisibleUse) return fromMessages;
    const frontier = cardGrantFrontiers.get(context.callerThreadId);
    return context.callerTurnId !== null &&
      frontier?.turnId === context.callerTurnId &&
      options.gate.hasForegroundGrant(context.callerThreadId, context.callerTurnId) &&
      !computerForegroundScopeChangedSince(messages, frontier.lastMessageId)
      ? { userRequestedVisibleUse: true }
      : COMPUTER_FOREGROUND_NOT_AUTHORIZED;
  };

  const requestForegroundConsent = async (
    name: string,
    args: Record<string, unknown>,
    context: ToolContext,
    signal: AbortSignal,
  ): Promise<ForegroundConsentOutcome> => {
    // No live turn means no card surface: the ask itself is impossible, so
    // report it as cancelled rather than pretending the user declined.
    if (context.callerTurnId === null) return "cancelled";
    await Effect.runPromise(context.assertCallerTurnActive(), { signal });
    if (options.gate.hasForegroundGrant(context.callerThreadId, context.callerTurnId)) {
      return (await resolveForegroundAuthorization(context)).userRequestedVisibleUse
        ? "authorized"
        : "declined";
    }
    const before = await options.loadMessages(context.callerThreadId);
    if (before === undefined) return "cancelled";
    const beforeMessageId = lastUserRowId(before);
    const decision = options.gate.requestForegroundTask({
      threadId: context.callerThreadId,
      turnId: context.callerTurnId,
      signal,
      publish: options.publish(name, args, context),
    });
    context.onApprovalWait?.(decision);
    const outcome = await decision;
    if (outcome !== "accept") return outcome === "decline" ? "declined" : "cancelled";
    const messages = await options.loadMessages(context.callerThreadId);
    if (messages === undefined || computerForegroundScopeChangedSince(messages, beforeMessageId))
      return "declined";
    cardGrantFrontiers.set(context.callerThreadId, {
      turnId: context.callerTurnId,
      lastMessageId: lastUserRowId(messages),
    });
    return "authorized";
  };

  return { resolveForegroundAuthorization, requestForegroundConsent };
}
