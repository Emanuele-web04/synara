// FILE: matePreview.logic.ts
// Purpose: What a mate's sidebar row says under its name (HoloBot's mateRow): the last word of its
//          thread when the thread is loaded (no automation prompt, SILENT reply, even one still
//          streaming in, or report wake-up; a
//          hand-off it received reads as its brief, never the internal prompt) as plain text,
//          and when it was said; the time the row shows beside its name.
// Layer: Web domain logic (pure)
// Exports: MatePreview, latestMatePreview, latestMateActivityAt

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

/**
 * The newest message worth showing in `threadId`, or null when none is loaded. A hand-off's
 * brief comes from `briefOf` (the live delegation), else from inside its prompt.
 */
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
    // Plain words on one line (a reply's `code` and **bold** marks would show raw), capped.
    const text = summarizeAssistantText(words);
    if (!text) continue;
    return { text, at: message.createdAt };
  }
  return null;
}

/**
 * When the row's thread last moved: the preview's message when the thread is loaded (the line
 * the row shows), else when the mate last spoke (`latestMateReplyAt`); null when neither is known.
 */
export function latestMateActivityAt(
  state: AppState,
  mate: Pick<Mate, "threadId" | "lastSpokeAt">,
  briefOf?: (delegationId: string) => string | null,
): string | null {
  return latestMatePreview(state, mate.threadId, briefOf)?.at ?? latestMateReplyAt(state, mate);
}
