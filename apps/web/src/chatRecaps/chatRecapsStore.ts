// FILE: chatRecapsStore.ts
// Purpose: The Inbox chat-recap store (Beta label): this computer's recaps, kept current by the
//          `inbox.recaps.event` stream (its first event is a snapshot), plus marking read and
//          loading older pages. Not persisted: the server is the source of truth and resends a
//          snapshot on every (re)connect.
// Layer: UI state store
// Exports: useChatRecapsStore, ChatRecapsStatus, startChatRecapsLiveSync, useChatRecapsLiveSync,
//          inboxChatOpens, markChatRecapsRead, markAllChatRecapsRead, loadOlderChatRecaps,
//          replyToChat

import type { ChatRecapStreamEvent, ThreadId } from "@synara/contracts";
import { useEffect } from "react";
import { create } from "zustand";

import { startAltoLiveSync } from "../lib/altoLiveSync";
import { CHAT_RECAPS_ON } from "../betaFeatures";
import { useSynaraPlan } from "../components/settings/BillingSettingsPanel";
import { newCommandId, newMessageId } from "../lib/utils";
import { readNativeApi } from "../nativeApi";
import { useStore } from "../store";
import { altoGrantRetry } from "../mates/matesState.logic";
import { errorCodeOf, messageOf } from "../mates/matesStore";
import {
  EMPTY_CHAT_RECAPS,
  applyChatRecapEvent,
  mergeChatRecapsPage,
  threadHasUnreadRecap,
  type ChatRecapsData,
} from "./chatRecaps.logic";

/**
 * `unavailable`: the connected host has no chat recaps (built before them).
 * `subscription_required`: a Stable host that requires Synara Alto, as Mates do.
 */
export type ChatRecapsStatus =
  | "idle"
  | "loading"
  | "ready"
  | "unavailable"
  | "sign_in_required"
  | "subscription_required"
  | "error";

interface ChatRecapsStoreState {
  readonly status: ChatRecapsStatus;
  readonly data: ChatRecapsData;
  readonly error: string | null;
  readonly loadingOlder: boolean;
  readonly applyEvent: (event: ChatRecapStreamEvent) => void;
}

export const useChatRecapsStore = create<ChatRecapsStoreState>()((set) => ({
  status: "idle",
  data: EMPTY_CHAT_RECAPS,
  error: null,
  loadingOlder: false,
  applyEvent: (event) =>
    set((state) => ({
      data: applyChatRecapEvent(state.data, event),
      status: "ready",
      error: null,
    })),
}));

function statusOfError(error: unknown): ChatRecapsStatus {
  const code = errorCodeOf(error);
  if (code === "BILLING_PENDING") return "loading";
  if (code === "SIGN_IN_REQUIRED") return "sign_in_required";
  if (code === "SUBSCRIPTION_REQUIRED") return "subscription_required";
  return code === "FEATURE_UNAVAILABLE" ? "unavailable" : "error";
}

function failWith(error: unknown): void {
  useChatRecapsStore.setState({
    status: statusOfError(error),
    error: messageOf(error),
  });
}

let stopLiveSync: (() => void) | null = null;

/**
 * Listens to the recap stream for the lifetime of the window and loads a first page. Safe to call
 * more than once; returns a stop function for tests.
 */
export function startChatRecapsLiveSync(): () => void {
  if (!CHAT_RECAPS_ON) return () => undefined;
  if (stopLiveSync) return stopLiveSync;
  const api = readNativeApi();
  if (!api) return () => undefined;
  if (useChatRecapsStore.getState().status === "idle") {
    useChatRecapsStore.setState({ status: "loading" });
  }
  const stop = startAltoLiveSync({
    subscribe: api.inboxRecaps.onEvent,
    list: () => api.inboxRecaps.list(),
    applyEvent: (event) => useChatRecapsStore.getState().applyEvent(event),
    applySnapshot: (page) =>
      useChatRecapsStore.setState((state) => ({
        data: mergeChatRecapsPage(state.data, page),
        status: "ready",
        error: null,
      })),
    fail: failWith,
  });
  stopLiveSync = () => {
    stop();
    stopLiveSync = null;
  };
  return stopLiveSync;
}

/** Whether the Inbox opens on its chat: recaps are on and the host has not asked for Alto. */
export function inboxChatOpens(): boolean {
  const { status } = useChatRecapsStore.getState();
  return CHAT_RECAPS_ON && status !== "subscription_required" && status !== "sign_in_required";
}

let retriedForGrant = false;

/**
 * Starts the live sync when the component mounts; recaps are followed across the app. When the
 * account's plan shows Alto while the host still asks for it, re-opens the sync once, as the
 * Mates page does.
 */
export function useChatRecapsLiveSync(): void {
  const plan = useSynaraPlan();
  const status = useChatRecapsStore((store) => store.status);
  useEffect(() => {
    startChatRecapsLiveSync();
  }, []);
  useEffect(() => {
    const next = altoGrantRetry({
      granted: plan?.granted === true,
      subscriptionRequired: status === "subscription_required" || status === "sign_in_required",
      retried: retriedForGrant,
    });
    retriedForGrant = next.retried;
    if (!next.retry) return;
    stopLiveSync?.();
    useChatRecapsStore.setState({ status: "idle", error: null });
    startChatRecapsLiveSync();
  }, [plan?.granted, status]);
}

/** Marks every recap of these chats read on this computer; only chats with unread ones are sent. */
export async function markChatRecapsRead(threadIds: readonly ThreadId[]): Promise<void> {
  const api = readNativeApi();
  if (!api || !CHAT_RECAPS_ON) return;
  const { data } = useChatRecapsStore.getState();
  const unread = threadIds.filter((threadId) => threadHasUnreadRecap(data, threadId));
  if (unread.length === 0) return;
  const result = await api.inboxRecaps.markRead({ threadIds: unread });
  useChatRecapsStore.getState().applyEvent({ type: "recaps-read", ...result });
}

export async function markAllChatRecapsRead(): Promise<void> {
  const api = readNativeApi();
  if (!api || !CHAT_RECAPS_ON) return;
  if (useChatRecapsStore.getState().data.unreadCount === 0) return;
  const result = await api.inboxRecaps.markAllRead();
  useChatRecapsStore.getState().applyEvent({ type: "recaps-read", ...result });
}

/**
 * Sends `text` into a chat on this computer as the user's next message, in the chat's own
 * access and mode, as its composer would. A chat still working queues it after its turn.
 */
export async function replyToChat(threadId: ThreadId, text: string): Promise<void> {
  const api = readNativeApi();
  if (!api) throw new Error("Synara is not connected.");
  const shell = useStore.getState().threadShellById?.[threadId];
  await api.orchestration.dispatchCommand({
    type: "thread.turn.start",
    commandId: newCommandId(),
    threadId,
    message: { messageId: newMessageId(), role: "user", text, attachments: [] },
    runtimeMode: shell?.runtimeMode ?? "approval-required",
    interactionMode: shell?.interactionMode ?? "default",
    createdAt: new Date().toISOString(),
  });
}

/** Loads the next older page, if there is one and none is loading. */
export async function loadOlderChatRecaps(): Promise<void> {
  const api = readNativeApi();
  const { data, loadingOlder } = useChatRecapsStore.getState();
  if (!api || !CHAT_RECAPS_ON || loadingOlder || data.nextCursor === null) return;
  const sync = stopLiveSync;
  useChatRecapsStore.setState({ loadingOlder: true });
  try {
    const page = await api.inboxRecaps.list({ before: data.nextCursor });
    if (sync !== stopLiveSync || useChatRecapsStore.getState().status !== "ready") return;
    useChatRecapsStore.setState((state) => ({ data: mergeChatRecapsPage(state.data, page) }));
  } catch (error) {
    // A newer snapshot or a new connection supersedes the older page's refusal.
    if (
      sync === stopLiveSync &&
      useChatRecapsStore.getState().data === data &&
      useChatRecapsStore.getState().status === "ready"
    )
      failWith(error);
  } finally {
    useChatRecapsStore.setState({ loadingOlder: false });
  }
}
