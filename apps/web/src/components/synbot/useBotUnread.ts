// FILE: useBotUnread.ts
// Purpose: A bot's unread state for its sidebar row and tile, and the read marks its open chat
//          sends: opening the chat marks it read (clearing "Mark as unread"), and so does a reply
//          that arrives while the chat is open in a focused window (or once the window comes
//          back). Only on a host that keeps read marks.
// Layer: SynBot UI hooks
// Exports: useBotUnread, useMarkBotReadWhileOpen

import type { Bot } from "@synara/contracts";
import { useEffect, useEffectEvent } from "react";

import { useStore } from "~/store";
import { hasBotReplySince, isBotUnread, latestBotReplyAt } from "~/synbot/botUnread.logic";
import { markBotReadSoon } from "~/synbot/synbotActions";
import { useSynbotStore } from "~/synbot/synbotStore";

/** Whether `bot` shows as unread. */
export function useBotUnread(bot: Bot): boolean {
  const messageState = useSynbotStore((store) => store.data.messageState);
  const lastReplyAt = useStore((state) => latestBotReplyAt(state, bot.threadId));
  return messageState && isBotUnread(bot, lastReplyAt);
}

/** The user can see the window: it is shown and has focus. */
function windowAttended(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

/** Keeps `bot`'s read mark current while its chat is open (the caller is keyed by bot). */
export function useMarkBotReadWhileOpen(bot: Bot): void {
  const messageState = useSynbotStore((store) => store.data.messageState);
  const lastReplyAt = useStore((state) => latestBotReplyAt(state, bot.threadId));

  // A bot never read here gets its first mark too, so later replies can count as unread.
  const check = useEffectEvent((opening: boolean) => {
    if (!messageState) return;
    const due = opening
      ? bot.readAt === undefined || isBotUnread(bot, lastReplyAt)
      : windowAttended() && (bot.readAt === undefined || hasBotReplySince(bot.readAt, lastReplyAt));
    if (due) markBotReadSoon(bot.id);
  });

  // Opening the chat (and the host's snapshot arriving after it opened).
  useEffect(() => {
    check(true);
  }, [bot.id, messageState]);

  // A new reply while the chat is open. "Mark as unread" alone does not trigger this, so the
  // mark holds until the chat is opened again.
  useEffect(() => {
    check(false);
  }, [lastReplyAt]);

  // The window comes back with a reply the user has not seen.
  useEffect(() => {
    const onAttention = () => check(false);
    window.addEventListener("focus", onAttention);
    document.addEventListener("visibilitychange", onAttention);
    return () => {
      window.removeEventListener("focus", onAttention);
      document.removeEventListener("visibilitychange", onAttention);
    };
  }, []);
}
