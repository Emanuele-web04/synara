import type { ServerProviderStatus, ThreadId, Todo, TodoUpdateInput } from "@synara/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { useTranslation } from "~/i18n";

import {
  getProviderStartOptions,
  getProviderInstanceOptions,
  resolveAssistantDeliveryMode,
  useAppSettings,
} from "~/appSettings";
import { toastManager } from "~/components/ui/toast";
import { useRefreshProviderStatusesNow } from "~/hooks/useProviderStatusRefresh";
import { useNewChatDefault } from "~/hooks/useNewChatDefault";
import type { ScratchModelDraft } from "~/hooks/useScratchComposerDraft";
import type { ScratchModelCatalog } from "~/hooks/useScratchModelCatalog";
import { ensureHomeChatProject } from "~/lib/chatProjects";
import { createAndDispatchDraftThread } from "~/lib/draftThreadCreate";
import {
  dispatchDraftThread,
  resolveDraftThreadDispatchTarget,
  type DraftThreadDispatchResult,
} from "~/lib/draftThreadDispatch";
import { resolveProviderSendAvailabilityWithRefresh } from "~/lib/providerAvailability";
import { isRequestOutcomeUnknown } from "~/lib/requestOutcome";
import {
  composerDraftHasUnsentContent,
  composerDraftsMatchForCleanup,
  type ComposerThreadDraftState,
} from "../../composerDraftDomain";
import { providerInstanceModelSelectionKey, useComposerDraftStore } from "../../composerDraftStore";
import { ensureNativeApi } from "../../nativeApi";
import { buildModelSelection } from "../../providerModelOptions";
import { DEFAULT_INTERACTION_MODE, type SidebarThreadSummary } from "../../types";
import { useWorkspacePathsStore } from "../../workspacePathsStore";
import { beginTaskDelegation, finishTaskDelegation } from "./taskDelegationState";
import type { DelegateTarget } from "./useTaskDelegateTarget";
import { settleAfter } from "~/lib/settle";

export function useTaskDelegation(options: {
  readonly todo: Todo;
  readonly onLinkChat: (input: TodoUpdateInput) => Promise<unknown>;
  readonly onDelegated: (() => void) | undefined;
  readonly readPrompt: () => string;
  readonly draft: ScratchModelDraft;
  readonly catalog: ScratchModelCatalog;
  readonly providerStatuses: readonly ServerProviderStatus[];
  readonly target: DelegateTarget | null;
  readonly existingChat: SidebarThreadSummary | null;
}) {
  const { t } = useTranslation();
  const {
    todo,
    onLinkChat,
    onDelegated,
    readPrompt,
    draft,
    catalog,
    providerStatuses,
    target,
    existingChat,
  } = options;
  const {
    scratchThreadId,
    selectedProvider,
    selectedProviderInstanceId,
    selectedModel,
    selectedModelSupportsAutoMode,
  } = draft;
  const { modelOptionsByProvider, runtimeMode, runtimeModelForCapabilities } = catalog;
  const navigate = useNavigate();
  const { settings } = useAppSettings();
  const newChatDefault = useNewChatDefault(settings);
  const refreshProviderStatuses = useRefreshProviderStatusesNow();
  const [isStarting, setIsStarting] = useState(false);
  // Synchronous re-entry guard: a repeated ⌘↵ can land before React flushes isStarting.
  const isStartingRef = useRef(false);
  const uncertainThreadRef = useRef<ThreadId | null>(null);

  const reportResult = (
    result: DraftThreadDispatchResult,
    threadId: ThreadId,
    agentLabel: string,
  ): boolean => {
    if (result.kind === "error" && result.outcomeUnknown) {
      uncertainThreadRef.current = threadId;
      toastManager.add({
        type: "warning",
        title: t("common:task_startUnconfirmed"),
        description: t("common:task_connectionDropped"),
      });
      return true;
    }
    if (result.kind === "dispatched" && result.deferred) {
      toastManager.add({
        type: "info",
        title: t("common:task_sendInProgress"),
        description: t("common:task_waitForSend"),
      });
      return false;
    }
    if (result.kind === "dispatched") {
      toastManager.add({
        type: "success",
        title: t("common:task_delegatedTo", { agent: agentLabel }),
        description: todo.title,
      });
      return true;
    }
    if (result.kind === "open-thread") {
      toastManager.add({
        type: "info",
        title: t("common:task_finishInChat"),
        description:
          result.reason === "worktree-pending"
            ? t("common:task_worktreeSetupInChat")
            : t("common:task_nothingToSend"),
      });
      void navigate({ to: "/$threadId", params: { threadId } });
      return true;
    }
    toastManager.add({
      type: "error",
      title: t("common:task_couldNotStart"),
      description: result.kind === "error" ? result.message : t("common:task_serverUnreachable"),
    });
    return false;
  };

  // The link is written before sending, so a failed send must undo it; re-read the to-do since a lost reply may still have stored it.
  const linkChat = (
    input: TodoUpdateInput,
    { requireClaimReply = false }: { requireClaimReply?: boolean } = {},
  ) =>
    onLinkChat(input).then(
      () => true,
      async (error: unknown) => {
        if (!isRequestOutcomeUnknown(error) || input.threadId === undefined) return false;
        if (requireClaimReply) {
          // Another window can claim the same chat; a matching read cannot identify the winner, so do not dispatch twice.
          toastManager.add({
            type: "warning",
            title: t("common:task_linkUnconfirmed"),
            description: t("common:task_checkOtherWindow"),
          });
          return false;
        }
        try {
          const { todos } = await ensureNativeApi().todo.list();
          const linked =
            todos.find((stored) => stored.id === input.id)?.threadId === input.threadId;
          if (!linked) {
            toastManager.add({
              type: "warning",
              title:
                input.threadId === null
                  ? t("common:task_couldNotUnlink")
                  : t("common:task_linkChanged"),
              description:
                input.threadId === null
                  ? t("common:task_stillLinked")
                  : t("common:task_delegationNotStarted"),
            });
          }
          return linked;
        } catch {
          uncertainThreadRef.current = input.threadId ?? input.expectedThreadId ?? null;
          throw error;
        }
      },
    );
  const unlinkChat = async (linkedChatId: ThreadId, clearProject: boolean) => {
    return linkChat({
      id: todo.id,
      threadId: null,
      // Only undo our own link, never one another window made meanwhile.
      expectedThreadId: linkedChatId,
      ...(clearProject ? { projectId: null } : {}),
    });
  };

  const startInExistingChat = async (thread: SidebarThreadSummary, prompt: string) => {
    const chatId = thread.id;
    const composerStore = useComposerDraftStore.getState();
    const canUseComposer = () => {
      const chatDraft = useComposerDraftStore.getState().draftsByThreadId[chatId];
      if (!chatDraft || !composerDraftHasUnsentContent(chatDraft)) return true;
      toastManager.add({
        type: "error",
        title: t("common:task_unsentMessage"),
        description: t("common:task_clearUnsentMessage"),
      });
      return false;
    };
    if (!canUseComposer()) return false;
    // expectedThreadId makes the link a claim that fails if another window delegated first.
    const linked = await linkChat(
      {
        id: todo.id,
        threadId: chatId,
        delegationBaseTurnId: thread.latestTurn?.turnId ?? null,
        expectedThreadId: todo.threadId,
      },
      { requireClaimReply: true },
    );
    if (!linked) return false;
    if (!canUseComposer()) {
      await unlinkChat(chatId, false);
      return false;
    }
    const providerInstances = getProviderInstanceOptions(settings);
    const dispatchTarget = resolveDraftThreadDispatchTarget({
      threadId: chatId,
      projectId: thread.projectId,
      thread,
      newChatDefault,
      providerInstances,
    });
    composerStore.setPrompt(chatId, prompt);
    const result = await dispatchDraftThread({
      threadId: chatId,
      projectId: thread.projectId,
      thread,
      newChatDefault,
      assistantDeliveryMode: resolveAssistantDeliveryMode(settings),
      providerOptions: getProviderStartOptions(settings, dispatchTarget.instanceId),
      providerInstances,
    });
    const started = reportResult(result, chatId, thread.title);
    if (!started) {
      // Remove only our prompt; the user may have typed a new message while sending.
      const currentStore = useComposerDraftStore.getState();
      if (currentStore.draftsByThreadId[chatId]?.prompt === prompt) {
        currentStore.setPrompt(chatId, "");
      }
      await unlinkChat(chatId, false);
    }
    return started;
  };

  const startInNewChat = async (prompt: string) => {
    if (!target || selectedModel === null) return false;
    const availability = await resolveProviderSendAvailabilityWithRefresh({
      provider: selectedProvider,
      instanceId: selectedProviderInstanceId,
      statuses: providerStatuses,
      refreshStatuses: () => refreshProviderStatuses({ silent: true }),
    });
    if (!availability.usable) {
      toastManager.add({ type: "error", title: availability.unavailableReason });
      return false;
    }
    const workspacePaths = useWorkspacePathsStore.getState();
    const projectId =
      target.kind === "project"
        ? target.projectId
        : await ensureHomeChatProject({
            homeDir: workspacePaths.homeDir,
            chatWorkspaceRoot: workspacePaths.chatWorkspaceRoot,
          });
    if (!projectId) {
      toastManager.add({ type: "error", title: "Couldn't prepare a chat for that folder" });
      return false;
    }
    const scratch = useComposerDraftStore.getState().draftsByThreadId[scratchThreadId];
    const storedSelection =
      scratch?.modelSelectionByProvider[
        providerInstanceModelSelectionKey(selectedProvider, selectedProviderInstanceId)
      ];
    const modelSelection = buildModelSelection(
      selectedProvider,
      selectedModel,
      storedSelection?.options,
      selectedProvider === "claudeAgent"
        ? (runtimeModelForCapabilities?.supportsAutoMode ?? selectedModelSupportsAutoMode)
        : undefined,
      { instanceId: selectedProviderInstanceId },
    );
    const adoptsProject = todo.projectId === null && target.kind === "project";
    let linked = true;
    let createdComposerState: ComposerThreadDraftState | undefined;
    let created: Awaited<ReturnType<typeof createAndDispatchDraftThread>>;
    useComposerDraftStore.getState().setPrompt(scratchThreadId, prompt);
    try {
      created = await createAndDispatchDraftThread({
        projectId,
        prompt,
        sourceComposerThreadId: scratchThreadId,
        modelSelection,
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        envMode: "local",
        workingDirectory: target.kind === "folder" ? target.path : null,
        newChatDefault,
        assistantDeliveryMode: resolveAssistantDeliveryMode(settings),
        providerOptions: getProviderStartOptions(settings, selectedProviderInstanceId),
        providerInstances: getProviderInstanceOptions(settings),
        beforeDispatch: async (newThreadId) => {
          createdComposerState = useComposerDraftStore.getState().draftsByThreadId[newThreadId];
          linked = await linkChat({
            id: todo.id,
            threadId: newThreadId,
            expectedThreadId: todo.threadId,
            ...(adoptsProject ? { projectId } : {}),
          });
          if (!linked) throw new Error(t("common:task_couldNotLink"));
        },
      });
    } catch (error) {
      if (!linked) return false;
      throw error;
    }
    const { threadId, result } = created;
    const agentLabel =
      modelOptionsByProvider[selectedProvider].find((option) => option.slug === selectedModel)
        ?.name ?? selectedModel;
    const started = reportResult(result, threadId, agentLabel);
    if (!started) {
      const unlinked = await unlinkChat(threadId, adoptsProject);
      const currentStore = useComposerDraftStore.getState();
      if (
        unlinked &&
        composerDraftsMatchForCleanup(currentStore.draftsByThreadId[threadId], createdComposerState)
      ) {
        currentStore.clearDraftThread(threadId);
      }
    }
    return started;
  };

  const canStart =
    !isStarting && (existingChat !== null || (target !== null && selectedModel !== null));

  const handleStart = async () => {
    if (!canStart || isStartingRef.current) return;
    const prompt = readPrompt();
    if (prompt.trim().length === 0 || !beginTaskDelegation(todo.id)) return;
    uncertainThreadRef.current = null;
    isStartingRef.current = true;
    setIsStarting(true);
    await settleAfter(
      async () => {
        try {
          const started = existingChat
            ? await startInExistingChat(existingChat, prompt)
            : await startInNewChat(prompt);
          if (started) onDelegated?.();
        } catch (error) {
          if (uncertainThreadRef.current !== null && isRequestOutcomeUnknown(error)) {
            toastManager.add({
              type: "warning",
              title: t("common:task_linkUnconfirmed"),
              description: t("common:task_checkChatBeforeRetry"),
            });
            return;
          }
          toastManager.add({
            type: "error",
            title: t("common:task_couldNotDelegate"),
            description: error instanceof Error ? error.message : t("common:task_unexpectedError"),
          });
        }
      },
      () => {
        finishTaskDelegation(todo.id, uncertainThreadRef.current);
        isStartingRef.current = false;
        setIsStarting(false);
      },
    );
  };

  return { isStarting, canStart, handleStart };
}
