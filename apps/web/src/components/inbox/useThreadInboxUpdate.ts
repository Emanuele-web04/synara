// FILE: useThreadInboxUpdate.ts
// Purpose: A thread's current Inbox update, its detail kept streaming while a card asks for it
//          (`threadId` null asks for nothing), so a new update replaces the card live.
// Layer: Inbox hooks
// Exports: useThreadInboxUpdate

import type { ThreadId } from "@synara/contracts";
import { useEffect, useMemo } from "react";

import { useStore } from "~/store";
import { createThreadSelector } from "~/storeSelectors";
import { retainThreadDetailSubscription } from "~/threadDetailSubscriptionRetention";
import { latestInboxUpdate, type InboxUpdateEntry } from "./inboxUpdate.logic";

export function useThreadInboxUpdate(
  threadId: ThreadId | null,
  latestUserMessageAt: string | null | undefined,
): InboxUpdateEntry | null {
  useEffect(() => (threadId ? retainThreadDetailSubscription(threadId) : undefined), [threadId]);
  const thread = useStore(useMemo(() => createThreadSelector(threadId), [threadId]));
  const activities = thread?.activities;
  return useMemo(
    () => (activities ? latestInboxUpdate(activities, latestUserMessageAt) : null),
    [activities, latestUserMessageAt],
  );
}
