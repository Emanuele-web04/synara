import type { ProjectId, ThreadId } from "@synara/contracts";
import { threadDriveBlock } from "@synara/shared/runtimeMode";

import { toastManager } from "~/components/ui/toast";
import { t } from "~/i18n";
import { appendThreadMentionToComposer } from "~/lib/composerThreadMention";
import { isMateProject } from "~/mates/mateHubs";
import { useStore } from "~/store";

type ConnectedThread = Parameters<typeof threadDriveBlock>[0] & { readonly projectId: ProjectId };

/** A mate may have full control over other threads, which only the server can tell. */
function cannotMessage(
  from: ConnectedThread | undefined,
  to: ConnectedThread | undefined,
): boolean {
  if (!from || !to || isMateProject(from.projectId)) return false;
  return threadDriveBlock(from, to) !== null;
}

/** Drafts, in the thread's composer, a message asking its agent to work with the other thread's. */
export function draftThreadConnection(threadId: ThreadId, otherThreadId: ThreadId): boolean {
  const shells = useStore.getState().threadShellById;
  const from = shells?.[threadId];
  const to = shells?.[otherThreadId];
  if (cannotMessage(from, to)) {
    toastManager.add({
      type: "error",
      title: t("workspace:infinityConnectRefused"),
      description: t("workspace:infinityConnectRefusedDescription"),
    });
    return false;
  }
  const oneWay = cannotMessage(to, from);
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
