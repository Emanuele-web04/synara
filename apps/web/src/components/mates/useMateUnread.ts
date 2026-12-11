// FILE: useMateUnread.ts
// Purpose: A mate's unread state for its sidebar row and tile, and the read marks its open chat
//          sends: opening the chat marks it read (clearing "Mark as unread"), and so does a reply
//          that arrives while the chat is open in a focused window (or once the window comes
//          back). Only on a host that keeps read marks.
// Layer: SynMate UI hooks
// Exports: useMateUnread, useMarkMateReadWhileOpen

import type { Mate } from "@synara/contracts";
import { useEffect, useEffectEvent } from "react";

import { useStore } from "~/store";
import { hasMateReplySince, isMateUnread, latestMateReplyAt } from "~/mates/mateUnread.logic";
import { markMateReadSoon } from "~/mates/matesActions";
import { useMatesStore } from "~/mates/matesStore";

/** Whether `mate` shows as unread. */
export function useMateUnread(mate: Mate): boolean {
  const messageState = useMatesStore((store) => store.data.messageState);
  const lastReplyAt = useStore((state) => latestMateReplyAt(state, mate.threadId));
  return messageState && isMateUnread(mate, lastReplyAt);
}

/** The user can see the window: it is shown and has focus. */
function windowAttended(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

/** Keeps `mate`'s read mark current while its chat is open (the caller is keyed by mate). */
export function useMarkMateReadWhileOpen(mate: Mate): void {
  const messageState = useMatesStore((store) => store.data.messageState);
  const lastReplyAt = useStore((state) => latestMateReplyAt(state, mate.threadId));

  // A mate never read here gets its first mark too, so later replies can count as unread.
  const check = useEffectEvent((opening: boolean) => {
    if (!messageState) return;
    const due = opening
      ? mate.readAt === undefined || isMateUnread(mate, lastReplyAt)
      : windowAttended() &&
        (mate.readAt === undefined || hasMateReplySince(mate.readAt, lastReplyAt));
    if (due) markMateReadSoon(mate.id);
  });

  // Opening the chat (and the host's snapshot arriving after it opened).
  useEffect(() => {
    check(true);
  }, [mate.id, messageState]);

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
