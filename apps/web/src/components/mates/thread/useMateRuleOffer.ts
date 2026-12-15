// FILE: useMateRuleOffer.ts
// Purpose: Whether a pending approval offers "Always allow for <mate>": the thread is a mate's chat
//          or one of its task threads, the approval is a command approval, and the thread's
//          provider hands over the exact command. Shared by SynMate's approval card and Synara's
//          own approval panel (a task thread opens in the chat view). The server decides again.
// Layer: SynMate hooks
// Exports: useMateRuleAction

import type {
  ApprovalRequestId,
  Mate,
  ProviderApprovalDecision,
  ThreadId,
} from "@synara/contracts";

import { MATES_ON } from "~/betaFeatures";
import { useTranslation } from "~/i18n";
import type { PendingApproval } from "~/session-logic";
import { useStore } from "~/store";
import { addMateRule } from "~/mates/matesActions";
import { offersMateRule, ruleMateForThread } from "~/mates/matesState.logic";
import { useMatesStore } from "~/mates/matesStore";

/** The mate whose rule this approval may become, or null when it offers none. */
function useMateRuleOffer(
  threadId: ThreadId | null | undefined,
  approval: PendingApproval | null | undefined,
): Mate | null {
  const provider = useStore((state) =>
    threadId ? (state.threadSessionById?.[threadId]?.provider ?? null) : null,
  );
  const mate = useMatesStore((store) =>
    MATES_ON ? ruleMateForThread(store.data, threadId) : null,
  );
  if (!mate || !approval) return null;
  return offersMateRule(approval, provider) ? mate : null;
}

/**
 * The "Always allow for <mate>" answer for `approval` (Synara's approval panel and SynMate's
 * approval card), or null: keeps the command as the mate's rule, then approves the request once
 * through `onRespond`. Rejects when the rule was refused (reported in a toast), so the card can
 * be answered again.
 */
export function useMateRuleAction(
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
  /** The mate the rule would be for (SynMate's card says "For <mate>" under "Always allow"). */
  mateName: string;
  onSelect: () => Promise<void>;
} | null {
  const { t } = useTranslation();
  const mate = useMateRuleOffer(threadId, approval);
  if (!mate || !approval || !threadId) return null;
  return {
    label: t("mates:ruleAllowAlways", { name: mate.name }),
    mateName: mate.name,
    description: t("mates:ruleAllowAlwaysDesc", { name: mate.name }),
    onSelect: async () => {
      if (!(await addMateRule({ threadId, requestId: approval.requestId }))) {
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
