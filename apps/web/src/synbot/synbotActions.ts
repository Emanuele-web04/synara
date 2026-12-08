// FILE: synbotActions.ts
// Purpose: SynBot's one-shot actions, shared by the sidebar (its foot and a bot's menu), the bot
//          sheet, the bot chat and the desktop app menu: pin a bot, stop one bot or all of them,
//          remove a bot, mark a bot read or unread, react to a message, make a command approval a
//          bot's rule or remove one.
//          Each applies the server's answer to the store and reports failures in a toast (a stop's
//          result in the open bot chat's top-right corner). Stop
//          all and Remove ask first, always in SynBot's own confirmation (SynbotConfirmDialog
//          renders the question kept here), whichever surface asked.
// Layer: SynBot client actions (I/O through the native API)
// Exports: setBotPinned, stopBots, removeBot, setBotUnread, markBotReadSoon, reactToMessage,
//          addBotRule, removeBotRule,
//          useSynbotConfirm, SynbotConfirmRequest, askToStopAllBots, askToRemoveBot,
//          cancelSynbotConfirm, confirmSynbotAction

import type { ApprovalRequestId, Bot, ProjectId, ThreadId } from "@synara/contracts";
import { create } from "zustand";

import { anchoredToastManager, toastManager } from "~/components/ui/toast";
import { t } from "~/i18n";
import type { WorkspaceBotNotice } from "~/lib/hosts/workspaceFrame";
import { readNativeApi } from "~/nativeApi";

import { reactionKey } from "./synbotState.logic";
import { messageOf, useSynbotStore } from "./synbotStore";

/** What a bot action reports to the user: a toast here, or carried back to the window that
 * asked (a connected computer runs its bots' actions for the controlling window's sidebar). */
export type SynbotNotice = WorkspaceBotNotice;
export type SynbotNotify = (notice: SynbotNotice) => void;

const toastNotice: SynbotNotify = (notice) => {
  toastManager.add(notice);
};

/** The open bot chat's top strip (ThreadPane marks it): a stop's result shows at its top-right
 * corner, clear of the transcript. */
const CORNER_ANCHOR = "[data-synbot-toast-anchor]";

/** A stop's result in the open bot chat's top-right corner; the app's toast when no bot chat is
 * open, and for a failure. */
const cornerNotice: SynbotNotify = (notice) => {
  const anchor =
    notice.type === "success" && typeof document !== "undefined"
      ? document.querySelector<HTMLElement>(CORNER_ANCHOR)
      : null;
  if (!anchor) {
    toastNotice(notice);
    return;
  }
  anchoredToastManager.add({
    ...notice,
    positionerProps: { anchor, side: "bottom", align: "end", sideOffset: 8 },
  });
};

export async function setBotPinned(
  bot: Bot,
  pinned: boolean,
  notify: SynbotNotify = toastNotice,
): Promise<void> {
  const api = readNativeApi();
  if (!api) return;
  try {
    const next = await api.bots.update({ id: bot.id, expectedRevision: bot.revision, pinned });
    useSynbotStore.getState().applyEvent({ type: "bot-upserted", bot: next });
  } catch (error) {
    notify({
      type: "error",
      title: t("synbot:pinFailed"),
      description: messageOf(error),
    });
  }
}

/** Stops `bot` (its turn, its tasks and the work handed to it), or every bot without one. */
export async function stopBots(
  bot?: Pick<Bot, "id" | "name">,
  notify: SynbotNotify = cornerNotice,
): Promise<void> {
  const api = readNativeApi();
  if (!api) return;
  try {
    const result = await api.bots.stopAll(bot ? { botId: bot.id } : {});
    const count =
      result.interruptedThreadIds.length +
      result.cancelledTaskIds.length +
      result.cancelledDelegationIds.length;
    notify({
      type: "success",
      title: bot
        ? t("synbot:stopBotDone", { name: bot.name })
        : count === 0
          ? t("synbot:stopAllNothing")
          : t("synbot:stopAllDone", { count }),
    });
  } catch (error) {
    notify({
      type: "error",
      title: bot ? t("synbot:stopFailed") : t("synbot:stopAllFailed"),
      description: messageOf(error),
    });
  }
}

/** Removes `bot` on the server and from the store; throws what the server answered. */
export async function removeBot(bot: Pick<Bot, "id">): Promise<void> {
  const api = readNativeApi();
  if (!api) return;
  await api.bots.remove({ id: bot.id });
  useSynbotStore.getState().applyEvent({ type: "bot-removed", botId: bot.id });
}

/** A quiet mark-read waits this long, so a burst of replies or reopenings sends one request. */
const MARK_READ_DELAY_MS = 600;
const pendingMarkReads = new Map<ProjectId, ReturnType<typeof setTimeout>>();

function cancelMarkBotRead(botId: ProjectId): void {
  const pending = pendingMarkReads.get(botId);
  if (pending === undefined) return;
  clearTimeout(pending);
  pendingMarkReads.delete(botId);
}

/** Marks `bot` read (or unread) from its menu; a failure is reported in a toast. */
export async function setBotUnread(
  bot: Pick<Bot, "id">,
  unread: boolean,
  notify: SynbotNotify = toastNotice,
): Promise<void> {
  const api = readNativeApi();
  if (!api || !useSynbotStore.getState().data.messageState) return;
  // A quiet mark-read still waiting would undo "Mark as unread".
  cancelMarkBotRead(bot.id);
  try {
    const next = await api.bots.markRead({ botId: bot.id, unread });
    useSynbotStore.getState().applyEvent({ type: "bot-upserted", bot: next });
  } catch (error) {
    notify({
      type: "error",
      title: t("synbot:markReadFailed"),
      description: messageOf(error),
    });
  }
}

/**
 * Marks a bot's chat read shortly, as the user opens it or reads a reply in it. Calls within
 * the delay become one request; a host that refuses it only leaves the bot unread.
 */
export function markBotReadSoon(botId: ProjectId): void {
  if (!useSynbotStore.getState().data.messageState) return;
  cancelMarkBotRead(botId);
  pendingMarkReads.set(
    botId,
    setTimeout(() => {
      pendingMarkReads.delete(botId);
      const api = readNativeApi();
      if (!api) return;
      void api.bots
        .markRead({ botId, unread: false })
        .then((bot) => useSynbotStore.getState().applyEvent({ type: "bot-upserted", bot }))
        .catch(() => undefined);
    }, MARK_READ_DELAY_MS),
  );
}

/**
 * Adds (`on`) or takes back the user's `emoji` on a message of a bot chat. It shows at once and
 * comes back off when the host refuses it (reported in a toast).
 */
export async function reactToMessage(input: {
  readonly threadId: ThreadId;
  readonly messageId: string;
  readonly emoji: string;
  readonly on: boolean;
}): Promise<void> {
  const api = readNativeApi();
  if (!api || !useSynbotStore.getState().data.messageState) return;
  const key = reactionKey(input.threadId, input.messageId);
  const before = useSynbotStore.getState().data.reactions[key] ?? [];
  const apply = (emoji: readonly string[]) =>
    useSynbotStore.getState().applyEvent({
      type: "reactions-updated",
      reactions: { threadId: input.threadId, messageId: input.messageId, emoji },
    });
  apply(
    input.on
      ? before.includes(input.emoji)
        ? before
        : [...before, input.emoji]
      : before.filter((emoji) => emoji !== input.emoji),
  );
  try {
    apply((await api.bots.react(input)).emoji);
  } catch (error) {
    apply(before);
    toastManager.add({
      type: "error",
      title: t("synbot:reactionFailed"),
      description: messageOf(error),
    });
  }
}

/**
 * "Always allow for <bot>" on a pending command approval: the server keeps the request's exact
 * command as the bot's rule. Resolves true once it is kept (the caller then approves the request
 * as usual); a refusal is reported in a toast and resolves false.
 */
export async function addBotRule(input: {
  readonly threadId: ThreadId;
  readonly requestId: ApprovalRequestId;
}): Promise<boolean> {
  const api = readNativeApi();
  if (!api) return false;
  try {
    const bot = await api.bots.addRule(input);
    useSynbotStore.getState().applyEvent({ type: "bot-upserted", bot });
    return true;
  } catch (error) {
    toastManager.add({
      type: "error",
      title: t("synbot:ruleAddFailed"),
      description: messageOf(error),
    });
    return false;
  }
}

/** Removes `bot`'s rule for `command` (it asks again); a failure is reported in a toast. */
export async function removeBotRule(bot: Pick<Bot, "id">, command: string): Promise<void> {
  const api = readNativeApi();
  if (!api) return;
  try {
    const next = await api.bots.removeRule({ botId: bot.id, command });
    useSynbotStore.getState().applyEvent({ type: "bot-upserted", bot: next });
  } catch (error) {
    toastManager.add({
      type: "error",
      title: t("synbot:ruleRemoveFailed"),
      description: messageOf(error),
    });
  }
}

/** What the confirmation asks about: stopping every bot, or removing one. */
export type SynbotConfirmRequest =
  | { readonly kind: "stop-all" }
  | { readonly kind: "remove"; readonly bot: Pick<Bot, "id" | "name"> };

interface SynbotConfirmState {
  /** The open question, or null. */
  readonly request: SynbotConfirmRequest | null;
  /** The answer is being carried out: the question stays open and cannot be dismissed. */
  readonly busy: boolean;
}

export const useSynbotConfirm = create<SynbotConfirmState>()(() => ({
  request: null,
  busy: false,
}));

function ask(request: SynbotConfirmRequest): void {
  if (useSynbotConfirm.getState().busy) return;
  useSynbotConfirm.setState({ request });
}

/** Asks before stopping every bot (the sidebar's Stop all, the app menu's Stop All Bots…). */
export function askToStopAllBots(): void {
  ask({ kind: "stop-all" });
}

/** Asks before removing `bot` (a bot's menu, its sheet). */
export function askToRemoveBot(bot: Pick<Bot, "id" | "name">): void {
  ask({ kind: "remove", bot: { id: bot.id, name: bot.name } });
}

/** Cancel: closes the question unless its answer is already running. */
export function cancelSynbotConfirm(): void {
  if (useSynbotConfirm.getState().busy) return;
  useSynbotConfirm.setState({ request: null });
}

/**
 * Carries out the open question, then closes it (a failure is reported in a toast). Resolves
 * with the id of the bot it removed, or null.
 */
export async function confirmSynbotAction(): Promise<string | null> {
  const { request, busy } = useSynbotConfirm.getState();
  if (!request || busy) return null;
  useSynbotConfirm.setState({ busy: true });
  try {
    if (request.kind === "stop-all") {
      await stopBots();
      return null;
    }
    try {
      await removeBot(request.bot);
      return request.bot.id;
    } catch (error) {
      toastManager.add({
        type: "error",
        title: t("synbot:removeFailed", { name: request.bot.name }),
        description: messageOf(error),
      });
      return null;
    }
  } finally {
    useSynbotConfirm.setState({ request: null, busy: false });
  }
}
