// FILE: botPreview.logic.ts
// Purpose: What a bot's sidebar row says under its name (HoloBot's botRow): the last word of its
//          thread when the thread is loaded (no check-in, SILENT reply or report wake-up; a
//          hand-off it received reads as its brief, never the internal prompt) as plain text,
//          and when it was said; the time the row shows beside its name.
// Layer: Web domain logic (pure)
// Exports: BotPreview, latestBotPreview, latestBotActivityAt

import {
  BOT_DELEGATION_MESSAGE_PREFIX,
  BOT_REPORT_MESSAGE_PREFIX,
  type ThreadId,
} from "@synara/contracts";
import {
  isCoordinatorCheckinUserMessage,
  isSilentCoordinatorCheckinReply,
} from "@synara/shared/coordinatorCheckin";

import { summarizeAssistantText } from "../notifications/taskCompletion.logic";
import type { AppState } from "../storeState";
import { delegationBriefFromPrompt } from "./botThread.logic";
import { latestBotReplyAt } from "./botUnread.logic";

export interface BotPreview {
  readonly text: string;
  readonly at: string;
}

const PREVIEW_MAX = 140;

/**
 * The newest message worth showing in `threadId`, or null when none is loaded. A hand-off's
 * brief comes from `briefOf` (the live delegation), else from inside its prompt.
 */
export function latestBotPreview(
  state: AppState,
  threadId: ThreadId,
  briefOf?: (delegationId: string) => string | null,
): BotPreview | null {
  const ids = state.messageIdsByThreadId?.[threadId];
  const byId = state.messageByThreadId?.[threadId];
  if (!ids || !byId) return null;
  for (let index = ids.length - 1; index >= 0; index -= 1) {
    const message = byId[ids[index]!];
    if (!message || message.role === "system") continue;
    if (message.id.startsWith(BOT_REPORT_MESSAGE_PREFIX)) continue;
    if (isCoordinatorCheckinUserMessage(message)) continue;
    if (message.role === "assistant" && isSilentCoordinatorCheckinReply(message.text)) continue;
    const words = message.id.startsWith(BOT_DELEGATION_MESSAGE_PREFIX)
      ? (briefOf?.(message.id.slice(BOT_DELEGATION_MESSAGE_PREFIX.length)) ??
        delegationBriefFromPrompt(message.text))
      : message.text;
    if (!words) continue;
    // Plain words on one line: a reply's `code` and **bold** marks would show raw.
    const text = summarizeAssistantText(words);
    if (!text) continue;
    return { text: text.slice(0, PREVIEW_MAX), at: message.createdAt };
  }
  return null;
}

/**
 * When the row's thread last moved: the preview's message when the thread is loaded (the line
 * the row shows), else the bot's latest reply from its turn state or sidebar summary; null when
 * neither is known.
 */
export function latestBotActivityAt(
  state: AppState,
  threadId: ThreadId,
  briefOf?: (delegationId: string) => string | null,
): string | null {
  return latestBotPreview(state, threadId, briefOf)?.at ?? latestBotReplyAt(state, threadId);
}
