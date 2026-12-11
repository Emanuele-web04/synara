// FILE: mateEngineSync.ts
// Purpose: A mate chat's composer model picker is the mate's engine (HoloBot's engine menu: the
//          choice belongs to the bot, not to one message). The provider, model, effort or speed
//          the user picks there is saved on the mate with `mates.update`: the server moves the
//          mate's chat onto it at its next turn and runs its check-ins and its next sessions on
//          it. An engine saved elsewhere (the mate's sheet, another window) shows in the
//          composer. Same pause, send ordering and rollback as a chat's own model sync; saves of
//          one mate run one after another, so a later pick never races an earlier one.
// Layer: SynMate client sync (I/O through the native API)
// Exports: mateEngineSync, saveMateEngineNow

import type { ModelSelection, ThreadId } from "@synara/contracts";

import { createThreadModelSelectionSync } from "~/components/chat/threadModelSelectionSync";
import { toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import { t } from "~/i18n";
import { hasActiveComposerSend, subscribeComposerSends } from "~/lib/composerSendOwnership";
import { readNativeApi } from "~/nativeApi";

import { messageOf, useMatesStore } from "./matesStore";

/** The last save queued for each mate chat; the next one starts once it settles. */
const saving = new Map<ThreadId, Promise<void>>();

async function saveMateEngine(threadId: ThreadId, modelSelection: ModelSelection): Promise<void> {
  const api = readNativeApi();
  const mate = useMatesStore.getState().data.mates.find((entry) => entry.threadId === threadId);
  if (!api || !mate) return;
  const next = await api.mates.update({ id: mate.id, modelSelection });
  useMatesStore.getState().applyEvent({ type: "mate-upserted", mate: next });
}

/**
 * Saves `modelSelection` as the engine of the mate whose chat is `threadId`, after any save
 * already under way for it. Rejects when the server refuses it (a send rolls back on that).
 */
export function saveMateEngineNow(
  threadId: ThreadId,
  modelSelection: ModelSelection,
): Promise<void> {
  const previous = saving.get(threadId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => saveMateEngine(threadId, modelSelection));
  saving.set(threadId, next);
  const forget = () => {
    if (saving.get(threadId) === next) saving.delete(threadId);
  };
  next.then(forget, forget);
  return next;
}

// One sync for every pane, so two panes on one mate share a single pending write.
export const mateEngineSync = createThreadModelSelectionSync({
  acrossProviders: true,
  persist: saveMateEngineNow,
  // The composer shows the mate's engine, whichever provider it is on.
  showSelection: (threadId, modelSelection) =>
    useComposerDraftStore.getState().setModelSelection(threadId, modelSelection),
  reportFailure: (error) =>
    toastManager.add({
      type: "error",
      title: t("mates:engineSaveFailed"),
      description: messageOf(error),
    }),
  isSending: hasActiveComposerSend,
  subscribeSends: subscribeComposerSends,
});
