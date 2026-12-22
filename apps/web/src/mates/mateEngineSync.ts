import type { ModelSelection, ThreadId } from "@synara/contracts";

import { createThreadModelSelectionSync } from "~/components/chat/threadModelSelectionSync";
import { toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import { t } from "~/i18n";
import { hasActiveComposerSend, subscribeComposerSends } from "~/lib/composerSendOwnership";
import { readNativeApi } from "~/nativeApi";

import { messageOf, useMatesStore } from "./matesStore";

const saving = new Map<ThreadId, Promise<void>>();

async function saveMateEngine(threadId: ThreadId, modelSelection: ModelSelection): Promise<void> {
  const api = readNativeApi();
  const mate = useMatesStore.getState().data.mates.find((entry) => entry.threadId === threadId);
  if (!api || !mate) return;
  const next = await api.mates.update({ id: mate.id, modelSelection });
  useMatesStore.getState().applyEvent({ type: "mate-upserted", mate: next });
}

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

export const mateEngineSync = createThreadModelSelectionSync({
  acrossProviders: true,
  persist: saveMateEngineNow,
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
