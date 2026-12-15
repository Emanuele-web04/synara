import { useTranslation } from "~/i18n";

import type { ProjectId } from "@synara/contracts";

import { startContainerChat, type StartContainerChatResult } from "../lib/startContainerChat";
import { useComposerDraftStore } from "../composerDraftStore";
import { useHandleNewThread } from "./useHandleNewThread";

export function useHandleNewGroupChat() {
  const { t } = useTranslation();

  const { handleNewThread } = useHandleNewThread();

  const handleNewGroupChat = async (
    groupProjectId: ProjectId,
    options?: { fresh?: boolean },
  ): Promise<StartContainerChatResult> =>
    startContainerChat({
      ensureProjectId: () => Promise.resolve(groupProjectId),
      handleNewThread: (projectId, threadOptions) => {
        const storedDraft = useComposerDraftStore
          .getState()
          .getDraftThreadByProjectId(projectId, "chat");
        return handleNewThread(projectId, {
          ...threadOptions,
          workingDirectory:
            threadOptions?.fresh === true
              ? null
              : (storedDraft?.workingDirectory ?? storedDraft?.worktreePath ?? null),
        });
      },
      fresh: options?.fresh,
      forceLocalWorkspace: true,
      errorLabel: t("chat:unableToPrepareANewHubChat"),
    });

  return { handleNewGroupChat };
}
