// FILE: matesActions.ts
// Purpose: SynMate's one-shot actions, shared by the sidebar (its foot and a mate's menu), the mate
//          sheet, the mate chat and the desktop app menu: pin a mate, stop one mate or all of them,
//          remove a mate, mark a mate read or unread, react to a message, make a command approval a
//          mate's rule or remove one.
//          Each applies the server's answer to the store and reports failures in a toast (a stop's
//          result in the open mate chat's top-right corner). Stop
//          all and Remove ask first, always in SynMate's own confirmation (MatesConfirmDialog
//          renders the question kept here), whichever surface asked.
// Layer: SynMate client actions (I/O through the native API)
// Exports: setMatePinned, stopMates, removeMate, setMateUnread, markMateReadSoon, reactToMessage,
//          addMateRule, removeMateRule,
//          useMatesConfirm, MatesConfirmRequest, askToStopAllMates, askToRemoveMate,
//          cancelMatesConfirm, confirmMatesAction

import type { ApprovalRequestId, Mate, ProjectId, ThreadId } from "@synara/contracts";
import { create } from "zustand";

import { anchoredToastManager, toastManager } from "~/components/ui/toast";
import { t } from "~/i18n";
import type { WorkspaceMateNotice } from "~/lib/hosts/workspaceFrame";
import { readNativeApi } from "~/nativeApi";

import { reactionKey } from "./matesState.logic";
import { messageOf, useMatesStore } from "./matesStore";

/** What a mate action reports to the user: a toast here, or carried back to the window that
 * asked (a connected computer runs its mates' actions for the controlling window's sidebar). */
export type MatesNotice = WorkspaceMateNotice;
export type MatesNotify = (notice: MatesNotice) => void;

const toastNotice: MatesNotify = (notice) => {
  toastManager.add(notice);
};

/** The open mate chat's top strip (ThreadPane marks it): a stop's result shows at its top-right
 * corner, clear of the transcript. */
const CORNER_ANCHOR = "[data-mates-toast-anchor]";

/** A stop's result in the open mate chat's top-right corner; the app's toast when no mate chat is
 * open, and for a failure. */
const cornerNotice: MatesNotify = (notice) => {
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

export async function setMatePinned(
  mate: Mate,
  pinned: boolean,
  notify: MatesNotify = toastNotice,
): Promise<void> {
  const api = readNativeApi();
  if (!api) return;
  try {
    const next = await api.mates.update({ id: mate.id, expectedRevision: mate.revision, pinned });
    useMatesStore.getState().applyEvent({ type: "mate-upserted", mate: next });
  } catch (error) {
    notify({
      type: "error",
      title: t("mates:pinFailed"),
      description: messageOf(error),
    });
  }
}

/** Stops `mate` (its turn, its tasks and the work handed to it), or every mate without one. */
export async function stopMates(
  mate?: Pick<Mate, "id" | "name">,
  notify: MatesNotify = cornerNotice,
): Promise<void> {
  const api = readNativeApi();
  if (!api) return;
  try {
    const result = await api.mates.stopAll(mate ? { mateId: mate.id } : {});
    const count =
      result.interruptedThreadIds.length +
      result.cancelledTaskIds.length +
      result.cancelledDelegationIds.length;
    notify({
      type: "success",
      title: mate
        ? t("mates:stopMateDone", { name: mate.name })
        : count === 0
          ? t("mates:stopAllNothing")
          : t("mates:stopAllDone", { count }),
    });
  } catch (error) {
    notify({
      type: "error",
      title: mate ? t("mates:stopFailed") : t("mates:stopAllFailed"),
      description: messageOf(error),
    });
  }
}

/** Removes `mate` on the server and from the store; throws what the server answered. */
export async function removeMate(mate: Pick<Mate, "id">): Promise<void> {
  const api = readNativeApi();
  if (!api) return;
  await api.mates.remove({ id: mate.id });
  useMatesStore.getState().applyEvent({ type: "mate-removed", mateId: mate.id });
}

/** A quiet mark-read waits this long, so a burst of replies or reopenings sends one request. */
const MARK_READ_DELAY_MS = 600;
const pendingMarkReads = new Map<ProjectId, ReturnType<typeof setTimeout>>();

function cancelMarkMateRead(mateId: ProjectId): void {
  const pending = pendingMarkReads.get(mateId);
  if (pending === undefined) return;
  clearTimeout(pending);
  pendingMarkReads.delete(mateId);
}

/** Marks `mate` read (or unread) from its menu; a failure is reported in a toast. */
export async function setMateUnread(
  mate: Pick<Mate, "id">,
  unread: boolean,
  notify: MatesNotify = toastNotice,
): Promise<void> {
  const api = readNativeApi();
  if (!api || !useMatesStore.getState().data.messageState) return;
  // A quiet mark-read still waiting would undo "Mark as unread".
  cancelMarkMateRead(mate.id);
  try {
    const next = await api.mates.markRead({ mateId: mate.id, unread });
    useMatesStore.getState().applyEvent({ type: "mate-upserted", mate: next });
  } catch (error) {
    notify({
      type: "error",
      title: t("mates:markReadFailed"),
      description: messageOf(error),
    });
  }
}

/**
 * Marks a mate's chat read shortly, as the user opens it or reads a reply in it. Calls within
 * the delay become one request; a host that refuses it only leaves the mate unread.
 */
export function markMateReadSoon(mateId: ProjectId): void {
  if (!useMatesStore.getState().data.messageState) return;
  cancelMarkMateRead(mateId);
  pendingMarkReads.set(
    mateId,
    setTimeout(() => {
      pendingMarkReads.delete(mateId);
      const api = readNativeApi();
      if (!api) return;
      void api.mates
        .markRead({ mateId, unread: false })
        .then((mate) => useMatesStore.getState().applyEvent({ type: "mate-upserted", mate }))
        .catch(() => undefined);
    }, MARK_READ_DELAY_MS),
  );
}

/**
 * Adds (`on`) or takes back the user's `emoji` on a message of a mate chat. It shows at once and
 * comes back off when the host refuses it (reported in a toast).
 */
export async function reactToMessage(input: {
  readonly threadId: ThreadId;
  readonly messageId: string;
  readonly emoji: string;
  readonly on: boolean;
}): Promise<void> {
  const api = readNativeApi();
  if (!api || !useMatesStore.getState().data.messageState) return;
  const key = reactionKey(input.threadId, input.messageId);
  const before = useMatesStore.getState().data.reactions[key] ?? [];
  const apply = (emoji: readonly string[]) =>
    useMatesStore.getState().applyEvent({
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
    apply((await api.mates.react(input)).emoji);
  } catch (error) {
    apply(before);
    toastManager.add({
      type: "error",
      title: t("mates:reactionFailed"),
      description: messageOf(error),
    });
  }
}

/**
 * "Always allow for <mate>" on a pending command approval: the server keeps the request's exact
 * command as the mate's rule. Resolves true once it is kept (the caller then approves the request
 * as usual); a refusal is reported in a toast and resolves false.
 */
export async function addMateRule(input: {
  readonly threadId: ThreadId;
  readonly requestId: ApprovalRequestId;
}): Promise<boolean> {
  const api = readNativeApi();
  if (!api) return false;
  try {
    const mate = await api.mates.addRule(input);
    useMatesStore.getState().applyEvent({ type: "mate-upserted", mate });
    return true;
  } catch (error) {
    toastManager.add({
      type: "error",
      title: t("mates:ruleAddFailed"),
      description: messageOf(error),
    });
    return false;
  }
}

/** Removes `mate`'s rule for `command` (it asks again); a failure is reported in a toast. */
export async function removeMateRule(mate: Pick<Mate, "id">, command: string): Promise<void> {
  const api = readNativeApi();
  if (!api) return;
  try {
    const next = await api.mates.removeRule({ mateId: mate.id, command });
    useMatesStore.getState().applyEvent({ type: "mate-upserted", mate: next });
  } catch (error) {
    toastManager.add({
      type: "error",
      title: t("mates:ruleRemoveFailed"),
      description: messageOf(error),
    });
  }
}

/** What the confirmation asks about: stopping every mate, or removing one. */
export type MatesConfirmRequest =
  | { readonly kind: "stop-all" }
  | { readonly kind: "remove"; readonly mate: Pick<Mate, "id" | "name"> };

interface MatesConfirmState {
  /** The open question, or null. */
  readonly request: MatesConfirmRequest | null;
  /** The answer is being carried out: the question stays open and cannot be dismissed. */
  readonly busy: boolean;
}

export const useMatesConfirm = create<MatesConfirmState>()(() => ({
  request: null,
  busy: false,
}));

function ask(request: MatesConfirmRequest): void {
  if (useMatesConfirm.getState().busy) return;
  useMatesConfirm.setState({ request });
}

/** Asks before stopping every mate (the sidebar's Stop all, the app menu's Stop All Mates…). */
export function askToStopAllMates(): void {
  ask({ kind: "stop-all" });
}

/** Asks before removing `mate` (a mate's menu, its sheet). */
export function askToRemoveMate(mate: Pick<Mate, "id" | "name">): void {
  ask({ kind: "remove", mate: { id: mate.id, name: mate.name } });
}

/** Cancel: closes the question unless its answer is already running. */
export function cancelMatesConfirm(): void {
  if (useMatesConfirm.getState().busy) return;
  useMatesConfirm.setState({ request: null });
}

/**
 * Carries out the open question, then closes it (a failure is reported in a toast). Resolves
 * with the id of the mate it removed, or null.
 */
export async function confirmMatesAction(): Promise<string | null> {
  const { request, busy } = useMatesConfirm.getState();
  if (!request || busy) return null;
  useMatesConfirm.setState({ busy: true });
  try {
    if (request.kind === "stop-all") {
      await stopMates();
      return null;
    }
    try {
      await removeMate(request.mate);
      return request.mate.id;
    } catch (error) {
      toastManager.add({
        type: "error",
        title: t("mates:removeFailed", { name: request.mate.name }),
        description: messageOf(error),
      });
      return null;
    }
  } finally {
    useMatesConfirm.setState({ request: null, busy: false });
  }
}
