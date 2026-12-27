import type { Mate } from "@synara/contracts";
import { useEffect, useEffectEvent } from "react";

import { useStore } from "~/store";
import { hasMateReplySince, isMateUnread, latestMateReplyAt } from "~/mates/mateUnread.logic";
import { markMateReadSoon } from "~/mates/matesActions";
import { useMatesStore } from "~/mates/matesStore";

export function useMateUnread(mate: Mate): boolean {
  const messageState = useMatesStore((store) => store.data.messageState);
  const lastReplyAt = useStore((state) => latestMateReplyAt(state, mate));
  return messageState && isMateUnread(mate, lastReplyAt);
}

function windowAttended(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

export function useMarkMateReadWhileOpen(mate: Mate, repliesShown: boolean): void {
  const messageState = useMatesStore((store) => store.data.messageState);
  const lastReplyAt = useStore((state) => latestMateReplyAt(state, mate));

  const check = useEffectEvent((opening: boolean) => {
    if (!messageState || !repliesShown) return;
    const due = opening
      ? mate.readAt === undefined || isMateUnread(mate, lastReplyAt)
      : windowAttended() &&
        (mate.readAt === undefined || hasMateReplySince(mate.readAt, lastReplyAt));
    if (due) markMateReadSoon(mate.id);
  });

  useEffect(() => {
    check(true);
  }, [mate.id, messageState, repliesShown]);

  useEffect(() => {
    check(false);
  }, [lastReplyAt]);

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
