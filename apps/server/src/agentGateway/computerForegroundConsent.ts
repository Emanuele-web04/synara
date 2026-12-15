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

function lastUserRowId(messages: readonly OrchestrationMessage[]): string | undefined {
  return messages.findLast((message) => message.role === "user")?.id;
}

export interface ComputerForegroundConsentOptions {
  readonly gate: Pick<ComputerApprovalGate, "hasForegroundGrant" | "requestForegroundTask">;
  readonly loadMessages: (threadId: string) => Promise<readonly OrchestrationMessage[] | undefined>;
  readonly knownAppNames: () => readonly string[];
  readonly publish: (
    name: string,
    args: Record<string, unknown>,
    context: ToolContext,
  ) => (requestId: string, decision?: ProviderApprovalDecision) => Promise<void>;
}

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
    const outcome = await options.gate.requestForegroundTask({
      threadId: context.callerThreadId,
      turnId: context.callerTurnId,
      signal,
      publish: options.publish(name, args, context),
    });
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
