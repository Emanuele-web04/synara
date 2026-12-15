import type { ApprovalRequestId, Mate, ProjectId, ThreadId } from "@synara/contracts";
import { create } from "zustand";

import { anchoredToastManager, toastManager } from "~/components/ui/toast";
import { t } from "~/i18n";
import type { WorkspaceMateNotice } from "~/lib/hosts/workspaceFrame";
import { readNativeApi } from "~/nativeApi";

import { reactionKey } from "./matesState.logic";
import { messageOf, useMatesStore } from "./matesStore";

export type MatesNotice = WorkspaceMateNotice;
export type MatesNotify = (notice: MatesNotice) => void;

const toastNotice: MatesNotify = (notice) => {
  toastManager.add(notice);
};

const CORNER_ANCHOR = "[data-mates-toast-anchor]";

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

export async function removeMate(mate: Pick<Mate, "id">): Promise<void> {
  const api = readNativeApi();
  if (!api) return;
  await api.mates.remove({ id: mate.id });
  useMatesStore.getState().applyEvent({ type: "mate-removed", mateId: mate.id });
}

const MARK_READ_DELAY_MS = 600;
const pendingMarkReads = new Map<ProjectId, ReturnType<typeof setTimeout>>();

function cancelMarkMateRead(mateId: ProjectId): void {
  const pending = pendingMarkReads.get(mateId);
  if (pending === undefined) return;
  clearTimeout(pending);
  pendingMarkReads.delete(mateId);
}

export async function setMateUnread(
  mate: Pick<Mate, "id">,
  unread: boolean,
  notify: MatesNotify = toastNotice,
): Promise<void> {
  const api = readNativeApi();
  if (!api || !useMatesStore.getState().data.messageState) return;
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

export type MatesConfirmRequest =
  | { readonly kind: "stop-all" }
  | { readonly kind: "remove"; readonly mate: Pick<Mate, "id" | "name"> };

interface MatesConfirmState {
  readonly request: MatesConfirmRequest | null;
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

export function askToStopAllMates(): void {
  ask({ kind: "stop-all" });
}

export function askToRemoveMate(mate: Pick<Mate, "id" | "name">): void {
  ask({ kind: "remove", mate: { id: mate.id, name: mate.name } });
}

export function cancelMatesConfirm(): void {
  if (useMatesConfirm.getState().busy) return;
  useMatesConfirm.setState({ request: null });
}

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
