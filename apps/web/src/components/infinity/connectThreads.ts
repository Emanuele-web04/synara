import type { ThreadId } from "@synara/contracts";
import { threadDriveBlock } from "@synara/shared/runtimeMode";

import { toastManager } from "~/components/ui/toast";
import { t } from "~/i18n";
import { appendThreadMentionToComposer } from "~/lib/composerThreadMention";
import { useStore } from "~/store";

/** Drafts, in the thread's composer, a message asking its agent to work with the other thread's. */
export function draftThreadConnection(threadId: ThreadId, otherThreadId: ThreadId): boolean {
  const shells = useStore.getState().threadShellById;
  const from = shells?.[threadId];
  const to = shells?.[otherThreadId];
  if (from && to && threadDriveBlock(from, to)) {
    toastManager.add({
      type: "error",
      title: t("workspace:infinityConnectRefused"),
      description: t("workspace:infinityConnectRefusedDescription"),
    });
    return false;
  }
  const oneWay = Boolean(from && to && threadDriveBlock(to, from));
  const drafted = appendThreadMentionToComposer(threadId, otherThreadId, (chat) =>
    t(oneWay ? "workspace:infinityConnectPromptOneWay" : "workspace:infinityConnectPrompt", {
      chat,
    }),
  );
  if (!drafted) {
    toastManager.add({
      type: "error",
      title: t("chat:couldNotReferenceThisChat"),
      description: t("chat:thisChatIsUnavailableOrCannotBeMentionedHere"),
    });
  }
  return drafted;
}
