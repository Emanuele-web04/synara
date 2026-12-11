// FILE: useQuickChatSend.ts
// Purpose: Sends the quick chat prompt as the first message of a new chat, through the same
//          create-and-dispatch path the Tasks hand-off uses, then has the desktop open that
//          chat in the main window. Owns the busy state and the double-send guard.
// Layer: Quick chat UI hook
// Exports: useQuickChatSend

import type { ProjectId, ServerProviderStatus } from "@synara/contracts";
import { useRef, useState } from "react";

import {
  getProviderInstanceOptions,
  getProviderStartOptions,
  resolveAssistantDeliveryMode,
  useAppSettings,
} from "~/appSettings";
import { providerInstanceModelSelectionKey, useComposerDraftStore } from "~/composerDraftStore";
import { toastManager } from "~/components/ui/toast";
import { useNewChatDefault } from "~/hooks/useNewChatDefault";
import { useRefreshProviderStatusesNow } from "~/hooks/useProviderStatusRefresh";
import type { ScratchModelDraft } from "~/hooks/useScratchComposerDraft";
import type { ScratchModelCatalog } from "~/hooks/useScratchModelCatalog";
import { useTranslation } from "~/i18n";
import { ensureHomeChatProject } from "~/lib/chatProjects";
import { createAndDispatchDraftThread } from "~/lib/draftThreadCreate";
import { resolveProviderSendAvailabilityWithRefresh } from "~/lib/providerAvailability";
import { buildModelSelection } from "~/providerModelOptions";
import { DEFAULT_INTERACTION_MODE } from "~/types";
import { useWorkspacePathsStore } from "~/workspacePathsStore";
import { quickChatSendOutcome } from "./quickChat.logic";

export function useQuickChatSend(options: {
  readonly draft: ScratchModelDraft;
  readonly catalog: ScratchModelCatalog;
  readonly providerStatuses: readonly ServerProviderStatus[];
  /** The chosen project; null starts the chat in Chats. */
  readonly projectId: ProjectId | null;
  /** Runs once the chat exists, before the window hides. */
  readonly onSent: () => void;
}) {
  const { t } = useTranslation();
  const { draft, catalog, providerStatuses, projectId, onSent } = options;
  const { settings } = useAppSettings();
  const newChatDefault = useNewChatDefault(settings);
  const refreshProviderStatuses = useRefreshProviderStatusesNow();
  const [isSending, setIsSending] = useState(false);
  // Synchronous re-entry guard: a repeated Enter can land before React flushes isSending.
  const isSendingRef = useRef(false);

  const prompt = draft.prompt.trim();
  const canSend = !isSending && prompt.length > 0 && draft.selectedModel !== null;

  const sendNow = async (): Promise<void> => {
    const { selectedProvider, selectedProviderInstanceId, selectedModel, scratchThreadId } = draft;
    if (selectedModel === null) return;
    const availability = await resolveProviderSendAvailabilityWithRefresh({
      provider: selectedProvider,
      instanceId: selectedProviderInstanceId,
      statuses: providerStatuses,
      refreshStatuses: () => refreshProviderStatuses({ silent: true }),
    });
    if (!availability.usable) {
      toastManager.add({ type: "error", title: availability.unavailableReason });
      return;
    }
    const targetProjectId =
      projectId ?? (await ensureHomeChatProject(useWorkspacePathsStore.getState()));
    if (!targetProjectId) {
      toastManager.add({ type: "error", title: t("common:quickChat_noProject") });
      return;
    }
    const storedSelection =
      useComposerDraftStore.getState().draftsByThreadId[scratchThreadId]?.modelSelectionByProvider[
        providerInstanceModelSelectionKey(selectedProvider, selectedProviderInstanceId)
      ];
    const modelSelection = buildModelSelection(
      selectedProvider,
      selectedModel,
      storedSelection?.options,
      selectedProvider === "claudeAgent"
        ? (catalog.runtimeModelForCapabilities?.supportsAutoMode ??
            draft.selectedModelSupportsAutoMode)
        : undefined,
      { instanceId: selectedProviderInstanceId },
    );
    const { threadId, result } = await createAndDispatchDraftThread({
      projectId: targetProjectId,
      prompt: draft.prompt,
      // The new chat copies the scratch draft, effort and all.
      sourceComposerThreadId: scratchThreadId,
      modelSelection,
      runtimeMode: catalog.runtimeMode,
      interactionMode: DEFAULT_INTERACTION_MODE,
      envMode: "local",
      newChatDefault,
      assistantDeliveryMode: resolveAssistantDeliveryMode(settings),
      providerOptions: getProviderStartOptions(settings, selectedProviderInstanceId),
      providerInstances: getProviderInstanceOptions(settings),
    });
    const outcome = quickChatSendOutcome(result);
    if (outcome.kind === "keep") {
      // Nothing started: drop the new chat's copy and keep the typed prompt for a retry.
      useComposerDraftStore.getState().clearDraftThread(threadId);
      if (outcome.message) {
        toastManager.add({
          type: "error",
          title: t("common:quickChat_couldNotStart"),
          description: outcome.message,
        });
      }
      return;
    }
    onSent();
    await window.desktopBridge?.quickChat?.openThread(threadId);
  };

  const send = async (): Promise<void> => {
    if (!canSend || isSendingRef.current) return;
    isSendingRef.current = true;
    setIsSending(true);
    // `.finally` instead of try/finally: React Compiler skips hooks that use it.
    await sendNow()
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: t("common:quickChat_couldNotStart"),
          description: error instanceof Error ? error.message : t("chat:tryAgain"),
        });
      })
      .finally(() => {
        isSendingRef.current = false;
        setIsSending(false);
      });
  };

  return { isSending, canSend, send };
}
