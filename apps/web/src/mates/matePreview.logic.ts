import {
  MATE_DELEGATION_MESSAGE_PREFIX,
  MATE_REPORT_MESSAGE_PREFIX,
  type Mate,
  type ThreadId,
} from "@synara/contracts";
import { isAutomationDispatchedUserMessage } from "@synara/shared/coordinatorCheckin";

import { summarizeAssistantText } from "../notifications/taskCompletion.logic";
import type { AppState } from "../storeState";
import { delegationBriefFromPrompt, isQuietReply } from "./mateThread.logic";
import { latestMateReplyAt } from "./mateUnread.logic";

export interface MatePreview {
  readonly text: string;
  readonly at: string;
}

export function latestMatePreview(
  state: AppState,
  threadId: ThreadId,
  briefOf?: (delegationId: string) => string | null,
): MatePreview | null {
  const ids = state.messageIdsByThreadId?.[threadId];
  const byId = state.messageByThreadId?.[threadId];
  if (!ids || !byId) return null;
  for (let index = ids.length - 1; index >= 0; index -= 1) {
    const message = byId[ids[index]!];
    if (!message || message.role === "system") continue;
    if (message.id.startsWith(MATE_REPORT_MESSAGE_PREFIX)) continue;
    if (isAutomationDispatchedUserMessage(message)) continue;
    if (message.role === "assistant" && isQuietReply(message)) continue;
    const words = message.id.startsWith(MATE_DELEGATION_MESSAGE_PREFIX)
      ? (briefOf?.(message.id.slice(MATE_DELEGATION_MESSAGE_PREFIX.length)) ??
        delegationBriefFromPrompt(message.text))
      : message.text;
    if (!words) continue;
    const text = summarizeAssistantText(words);
    if (!text) continue;
    return { text, at: message.createdAt };
  }
  return null;
}

export function latestMateActivityAt(
  state: AppState,
  mate: Pick<Mate, "threadId" | "lastSpokeAt">,
  briefOf?: (delegationId: string) => string | null,
): string | null {
  return latestMatePreview(state, mate.threadId, briefOf)?.at ?? latestMateReplyAt(state, mate);
}
