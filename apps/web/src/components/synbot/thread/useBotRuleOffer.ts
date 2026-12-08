// FILE: useBotRuleOffer.ts
// Purpose: Whether a pending approval offers "Always allow for <bot>": the thread is a bot's chat
//          or one of its task threads, the approval is a command approval, and the thread's
//          provider hands over the exact command. Shared by SynBot's approval card and Synara's
//          own approval panel (a task thread opens in the chat view). The server decides again.
// Layer: SynBot hooks
// Exports: useBotRuleAction

import type { ApprovalRequestId, Bot, ProviderApprovalDecision, ThreadId } from "@synara/contracts";

import { SYNBOT_ON } from "~/betaFeatures";
import { useTranslation } from "~/i18n";
import type { PendingApproval } from "~/session-logic";
import { useStore } from "~/store";
import { addBotRule } from "~/synbot/synbotActions";
import { offersBotRule, ruleBotForThread } from "~/synbot/synbotState.logic";
import { useSynbotStore } from "~/synbot/synbotStore";

/** The bot whose rule this approval may become, or null when it offers none. */
function useBotRuleOffer(
  threadId: ThreadId | null | undefined,
  approval: PendingApproval | null | undefined,
): Bot | null {
  const provider = useStore((state) =>
    threadId ? (state.threadSessionById?.[threadId]?.provider ?? null) : null,
  );
  const bot = useSynbotStore((store) =>
    SYNBOT_ON ? ruleBotForThread(store.data, threadId) : null,
  );
  if (!bot || !approval) return null;
  return offersBotRule(approval, provider) ? bot : null;
}

/**
 * The "Always allow for <bot>" answer for `approval` (Synara's approval panel and SynBot's
 * approval card), or null: keeps the command as the bot's rule, then approves the request once
 * through `onRespond`. Rejects when the rule was refused (reported in a toast), so the card can
 * be answered again.
 */
export function useBotRuleAction(
  threadId: ThreadId | null | undefined,
  approval: PendingApproval | null | undefined,
  onRespond: (
    requestId: ApprovalRequestId,
    decision: ProviderApprovalDecision,
    lifecycleGeneration?: string,
    requestKind?: PendingApproval["requestKind"],
  ) => Promise<void>,
): {
  label: string;
  description: string;
  /** The bot the rule would be for (SynBot's card says "For <bot>" under "Always allow"). */
  botName: string;
  onSelect: () => Promise<void>;
} | null {
  const { t } = useTranslation();
  const bot = useBotRuleOffer(threadId, approval);
  if (!bot || !approval || !threadId) return null;
  return {
    label: t("synbot:ruleAllowAlways", { name: bot.name }),
    botName: bot.name,
    description: t("synbot:ruleAllowAlwaysDesc", { name: bot.name }),
    onSelect: async () => {
      if (!(await addBotRule({ threadId, requestId: approval.requestId }))) {
        throw new Error("The rule was not kept.");
      }
      await onRespond(
        approval.requestId,
        "accept",
        approval.lifecycleGeneration,
        approval.requestKind,
      );
    },
  };
}
