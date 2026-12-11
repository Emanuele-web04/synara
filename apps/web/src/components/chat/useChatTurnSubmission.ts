import { withQuote } from "~/lib/replyQuote";
import type { ThreadId } from "@synara/contracts";
import { flushWorkspaceEditors } from "~/lib/workspaceEditorSession";
import { resolveComputerInvocationMode } from "@synara/shared/computerInvocation";
import { resolveComputerControlDefault } from "~/computerControlMode";
import { projectFoldersSessionIssue } from "@synara/shared/projectFolders";
import {
  prepareComputerPermissionGuide,
  readLocalComputerPermissionBridge,
} from "~/lib/computerProvisioning";
import { useCallback, useLayoutEffect, useRef } from "react";
import { hasActiveComposerSend } from "~/lib/composerSendOwnership";
import { hasActiveDraftThreadDispatch } from "~/lib/draftThreadDispatch";
import { COMPOSER_TURN_UNCERTAIN, settlePendingComposerTurn } from "~/lib/composerTurnSettlement";
import {
  filterPromptProviderMentionReferences,
  filterPromptSkillReferences,
} from "~/lib/composerMentions";
import { resolveProviderSendAvailabilityWithRefresh } from "~/lib/providerAvailability";
import { newMessageId, randomUUID } from "~/lib/utils";
import { readNativeApi } from "~/nativeApi";
import { resolveFollowUpDispatchMode } from "../../appSettings";
import { cloneComposerImageAttachment } from "../../composerDraftDomain";
import {
  stageQueuedComposerImageBlobs,
  useComposerDraftStore,
  type QueuedComposerChatTurn,
} from "../../composerDraftStore";
import { appendAssistantSelectionsToPrompt } from "../../lib/assistantSelections";
import { appendBrowserAnnotationsToPrompt } from "../../lib/browserAnnotations";
import { appendPastedTextsToPrompt } from "../../lib/composerPastedText";
import {
  SAVED_COMPOSER_IMAGE_RESTORE_ERROR,
  findPendingBlobComposerAttachments,
  formatOutgoingComposerPrompt,
  hydratePendingBlobComposerAttachments,
  stageUploadComposerAttachments,
} from "../../lib/composerSend";
import { appendFileCommentsToPrompt } from "../../lib/fileComments";
import { appendPullRequestContextsToPrompt } from "../../lib/pullRequestContext";
import { prepareQueuedComposerResumeAfterSend } from "../../lib/queuedComposerDrain";
import {
  IMAGE_ONLY_BOOTSTRAP_PROMPT,
  appendTerminalContextsToPrompt,
} from "../../lib/terminalContext";
import { setPendingUserInputCustomAnswer } from "../../pendingUserInput";
import { resolvePlanFollowUpSubmission } from "../../proposedPlan";
import { buildSourceProposedPlanReference } from "../../session-logic";
import {
  buildBlockedComposerSendToastCopy,
  buildExpiredTerminalContextToastCopy,
  createWorktreeSetupResolution,
  deriveComposerSendState,
  queuedChatTurnDispatchFields,
  queuedPlanFollowUpDispatchFields,
  resolveBlockedComposerSendReason,
  resolveEnvironmentPanelPreferenceAfterFirstSend,
  resolveQueuedTurnDispatchSettings,
  turnNeedsProviderHandoff,
  type BlockedComposerSendReason,
} from "../ChatView.logic";
import { toastManager } from "../ui/toast";
import type { ChatTurnSubmissionInput } from "./chatSendTypes";
import { handleChatAutomationSend } from "./handleChatAutomationSend";
import { prepareChatSendWorkspace } from "./prepareChatSendWorkspace";
import {
  buildQueuedComposerPreviewText,
  composerPromptStillMatchesRestoredQueuedDraft,
} from "./queuedComposerPreview";
import { resolveChatPromptCaptures } from "./resolveChatPromptCaptures";
import { useChatTurnExecution } from "./useChatTurnExecution";
import { useStore } from "../../store";
import { getThreadFromState } from "../../threadDerivation";

const QUEUED_DRAFT_CONTENT_FIELDS = [
  "prompt",
  "promptHistorySavedDraft",
  "images",
  "files",
  "assistantSelections",
  "browserAnnotations",
  "fileComments",
  "terminalContexts",
  "pastedTexts",
  "pullRequestContexts",
  "skills",
  "mentions",
  "restoredSourceProposedPlan",
] as const;

// One toast per chat: pressing Send again refreshes it instead of stacking copies.
function notifyBlockedComposerSend(threadId: ThreadId, reason: BlockedComposerSendReason): void {
  const copy = buildBlockedComposerSendToastCopy(reason);
  toastManager.add({
    id: `composer-send-blocked:${threadId}`,
    type: copy.type,
    title: copy.title,
    description: copy.description,
  });
}

export function useChatTurnSubmission({
  threadId,
  hasLiveTurn,
  isAwaitingTurnStart,
  steerFollowUps: steerFollowUpsOption,
  canSendWithProviderHandoff,
  prepareProviderHandoffForSend,
  lateComposerSendHandlersRef,
  activeThread,
  isConnecting,
  sendPreflightInFlightRef,
  sendInFlightRef,
  composerReplyQuoteRef,
  showPlanFollowUpPrompt,
  activeProposedPlan,
  canQueueFollowUp,
  clearComposerInput,
  scheduleComposerFocus,
  activeProject,
  threadWorkspaceCwd,
  refreshProviderStatuses,
  isServerThread,
  hasNativeUserMessages,
  chatWorkspaceRoot,
  isHomeChatContainer,
  isGroupContainer,
  resolvedThreadWorktreePath,
  resolvedThreadWorkingDirectory,
  currentActiveGitBranch,
  isContainerLandingProject,
  syncServerShellSnapshot,
  gitBranchSourceCwd,
  setStoreThreadError,
  queryClient,
  isCenteredEmptyLanding,
  setEnvironmentPanelPreferenceOpen,
  environmentPanelPreferenceOpen,
  setTailAnchor,
  setThreadError,
  setComposerHighlightedItemId,
  setStoreThreadWorkspace,
  createWorktreeMutation,
  isLocalDraftThread,
  threadNotes,
  setSettledThreadBranchWarningDismissedThreadId,
  setQueuedSteerGate,
  planSidebarDismissedForTurnRef,
  setPlanSidebarOpen,
  settings,
  isSendBusy,
  worktreeSetupResolutionRef,
  setWorktreeSetupPendingAction,
  beginLocalDispatch,
  clearLocalDispatchWorktreeSetup,
  armLocalDispatchAckFallback,
  failLocalDispatchWorktreeSetup,
  scheduleFailedWorktreeSetupDispatchReset,
  resetLocalDispatch,
  isVoiceTranscribing,
  waitForPendingComposerImages,
  activePendingProgress,
  activePendingUserInputKey,
  pendingUserInputAnswersByRequestIdRef,
  setPendingUserInputAnswersByRequestId,
  composerEditorRef,
  promptRef,
  composerImages,
  composerFiles,
  composerAssistantSelections,
  composerBrowserAnnotations,
  composerFileComments,
  composerTerminalContexts,
  composerPastedTexts,
  composerPullRequestContexts,
  restoredQueuedSourceProposedPlanRef,
  enqueueQueuedComposerTurn,
  setComposerDraftPrompt,
  setComposerTrigger,
  clearProjectDraftThreadId,
  setDraftThreadContext,
  promptHistoryNavigationRef,
  applyingPromptHistoryNavigationRef,
  expectedPromptHistoryPromptRef,
  clearComposerDraftContent,
  setComposerDraftInteractionMode,
  setComposerCursor,
  setRestoredQueuedSourceProposedPlan,
  setPrompt,
  addComposerImagesToDraft,
  addComposerFilesToDraft,
  addComposerAssistantSelectionToDraft,
  addComposerDraftBrowserAnnotations,
  addComposerFileCommentToDraft,
  addComposerTerminalContextsToDraft,
  addComposerPastedTextsToDraft,
  addComposerPullRequestContextsToDraft,
  selectedComposerSkillsRef,
  selectedComposerMentionsRef,
  updateSelectedComposerSkills,
  updateSelectedComposerMentions,
  selectedProvider,
  selectedModel,
  selectedPromptEffort,
  turnDispatchSettings,
  computerControlChangeSequence,
  setComposerDraftComputerControlMode,
  pendingAutomationConversationRef,
  setPendingAutomationConversation,
  pendingAutomationConversation,
  activeThreadIdRef,
  hasLiveTurnRef,
  automationProjects,
  setAutomationDraftWarningContext,
  setAutomationDraftForm,
  setAutomationDraftWarnings,
  setAcknowledgedAutomationWarnings,
  setAutomationDraftOpen,
  armTranscriptAutoFollow,
  tailAnchorScrollInFlightRef,
  prepareAutomationFormForCreate,
  createAutomationFromForm,
  providerStatuses,
  rememberCustomBinaryPathForDispatch,
  setOptimisticUserMessages,
  runProjectScript,
  persistThreadSettingsForNextTurn,
}: ChatTurnSubmissionInput) {
  // Defaulted here, not in the parameter list: the React Compiler bails out on that pattern.
  const steerFollowUps = steerFollowUpsOption ?? false;
  const anchorSentMessagesToTopRef = useRef(settings.anchorSentMessagesToTop);
  useLayoutEffect(() => {
    anchorSentMessagesToTopRef.current = settings.anchorSentMessagesToTop;
  }, [settings.anchorSentMessagesToTop]);

  const executePreparedTurn = useChatTurnExecution({
    prepareProviderHandoffForSend,
    activeThreadIdRef,
    isServerThread,
    setStoreThreadWorkspace,
    clearLocalDispatchWorktreeSetup,
    createWorktreeMutation,
    beginLocalDispatch,
    isLocalDraftThread,
    threadNotes,
    runProjectScript,
    persistThreadSettingsForNextTurn,
    rememberCustomBinaryPathForDispatch,
    computerControlChangeSequence,
    setComposerDraftComputerControlMode,
    setSettledThreadBranchWarningDismissedThreadId,
    armLocalDispatchAckFallback,
    setQueuedSteerGate,
    threadId,
    planSidebarDismissedForTurnRef,
    setPlanSidebarOpen,
    setRestoredQueuedSourceProposedPlan,
    failLocalDispatchWorktreeSetup,
    setOptimisticUserMessages,
    promptRef,
    setPrompt,
    setComposerCursor,
    addComposerImagesToDraft,
    addComposerFilesToDraft,
    addComposerAssistantSelectionToDraft,
    addComposerDraftBrowserAnnotations,
    addComposerFileCommentToDraft,
    addComposerTerminalContextsToDraft,
    addComposerPastedTextsToDraft,
    addComposerPullRequestContextsToDraft,
    updateSelectedComposerSkills,
    updateSelectedComposerMentions,
    setComposerTrigger,
    setThreadError,
    sendInFlightRef,
    worktreeSetupResolutionRef,
    scheduleFailedWorktreeSetupDispatchReset,
    resetLocalDispatch,
  });

  const onSend = useCallback(
    async (
      e?: { preventDefault: () => void },
      requestedDispatchMode?: "queue" | "steer",
      queuedTurn?: QueuedComposerChatTurn,
    ): Promise<boolean> => {
      const dispatchMode =
        steerFollowUps && hasLiveTurn && !queuedTurn
          ? "steer"
          : (requestedDispatchMode ??
            resolveFollowUpDispatchMode({
              behavior: settings.followUpBehavior,
              hasLiveTurn,
              turnStarting: isAwaitingTurnStart,
            }));
      e?.preventDefault();
      const api = readNativeApi();
      const lateSendHandlers = lateComposerSendHandlersRef.current;
      if (
        !api ||
        !lateSendHandlers ||
        !activeThread ||
        activeThread.sidechatExpiredAt ||
        isVoiceTranscribing
      ) {
        return false;
      }
      const sendInFlight =
        hasActiveComposerSend(activeThread.id) ||
        hasActiveDraftThreadDispatch(activeThread.id) ||
        isSendBusy ||
        sendPreflightInFlightRef.current ||
        sendInFlightRef.current;
      if (sendInFlight || isConnecting) {
        const blockedReason = resolveBlockedComposerSendReason({
          sendInFlight,
          sessionStarting: isConnecting,
          hasComposerContent:
            (composerEditorRef.current?.readSnapshot().value ?? promptRef.current).trim().length >
              0 ||
            composerImages.length > 0 ||
            composerFiles.length > 0,
        });
        // Queue drains retry on their own; only a person pressing Send needs to hear why.
        if (blockedReason !== null && !queuedTurn) {
          notifyBlockedComposerSend(activeThread.id, blockedReason);
        }
        return false;
      }
      sendPreflightInFlightRef.current = true;
      const previous = await settlePendingComposerTurn(
        api,
        activeThread.id,
        queuedTurn?.id,
      ).finally(() => {
        sendPreflightInFlightRef.current = false;
      });
      if (previous.status === "unknown") {
        setThreadError(activeThread.id, COMPOSER_TURN_UNCERTAIN);
        return false;
      }
      if (previous.status === "accepted") {
        setThreadError(activeThread.id, null);
        return queuedTurn !== undefined && previous.queuedTurnId === queuedTurn.id;
      }
      const hasPendingCacheReview = () =>
        getThreadFromState(useStore.getState(), activeThread.id)?.claudeCacheReview != null;
      if (hasPendingCacheReview()) return false;
      const resumeQueueAfterSend =
        !queuedTurn || dispatchMode === "steer"
          ? prepareQueuedComposerResumeAfterSend(activeThread.id)
          : undefined;
      sendPreflightInFlightRef.current = true;
      const editorSaved = await flushWorkspaceEditors(
        queryClient,
        threadWorkspaceCwd ?? chatWorkspaceRoot,
      ).catch(() => false);
      sendPreflightInFlightRef.current = false;
      if (!editorSaved) {
        setThreadError(
          threadId,
          "Could not save editor changes. Resolve the save error before sending; your prompt and file draft are preserved.",
        );
        return false;
      }
      if (!queuedTurn) {
        sendPreflightInFlightRef.current = true;
        const imagesReady = await waitForPendingComposerImages();
        sendPreflightInFlightRef.current = false;
        if (!imagesReady) return false;
      }
      if (
        !activePendingProgress &&
        (!queuedTurn ||
          turnNeedsProviderHandoff({
            thread: activeThread,
            modelSelection: queuedTurn.modelSelection,
          })) &&
        canSendWithProviderHandoff?.(queuedTurn?.modelSelection) === false
      ) {
        return false;
      }
      if (hasPendingCacheReview()) return false;
      if (activePendingProgress) {
        const activeQuestion = activePendingProgress.activeQuestion;
        const liveComposerSnapshot = composerEditorRef.current?.readSnapshot() ?? null;
        const livePendingAnswerText = liveComposerSnapshot?.value ?? promptRef.current;
        const currentDraftAnswer =
          activePendingUserInputKey && activeQuestion
            ? pendingUserInputAnswersByRequestIdRef.current[activePendingUserInputKey]?.[
                activeQuestion.id
              ]
            : undefined;
        const answerOverrides =
          activeQuestion && livePendingAnswerText.trim().length > 0
            ? {
                [activeQuestion.id]: setPendingUserInputCustomAnswer(
                  currentDraftAnswer,
                  livePendingAnswerText,
                ),
              }
            : undefined;
        if (activePendingUserInputKey && answerOverrides) {
          const nextRequestAnswers = {
            ...pendingUserInputAnswersByRequestIdRef.current[activePendingUserInputKey],
            ...answerOverrides,
          };
          pendingUserInputAnswersByRequestIdRef.current = {
            ...pendingUserInputAnswersByRequestIdRef.current,
            [activePendingUserInputKey]: nextRequestAnswers,
          };
          setPendingUserInputAnswersByRequestId((existing) => ({
            ...existing,
            [activePendingUserInputKey]: nextRequestAnswers,
          }));
        }
        return lateSendHandlers.advanceActivePendingUserInput(answerOverrides);
      }
      const queuedChatTurn = queuedTurn ?? null;
      let dispatchSettings = resolveQueuedTurnDispatchSettings(
        turnDispatchSettings,
        queuedChatTurn,
      );
      const computerControlSequenceForSend = computerControlChangeSequence.current;
      const liveComposerSnapshot =
        queuedChatTurn === null ? (composerEditorRef.current?.readSnapshot() ?? null) : null;
      const liveDraftForSend = useComposerDraftStore.getState().draftsByThreadId[activeThread.id];
      let promptForSend =
        queuedChatTurn?.prompt ?? liveComposerSnapshot?.value ?? promptRef.current;
      // A reply quotes its message before the words (queued with them when a turn runs).
      const replyQuote = queuedChatTurn === null ? (composerReplyQuoteRef?.current ?? null) : null;
      if (replyQuote && promptForSend.trim()) promptForSend = withQuote(promptForSend, replyQuote);
      if (queuedChatTurn === null) {
        // Read the live editor snapshot, not an earlier React render. A queued
        // command already froze its mode and generation and must not be inferred again.
        const mode = resolveComputerInvocationMode({
          messageText: promptForSend,
          enableComputerControl: resolveComputerControlDefault(settings.computerControlEnabled),
        });
        dispatchSettings = {
          ...dispatchSettings,
          computerControlMode: mode,
          enableComputerControl: mode !== "off",
        };
      }
      let composerImagesForSend =
        queuedChatTurn?.images ?? liveDraftForSend?.images ?? composerImages;
      // An existing chat can send before its saved images have hydrated on reload.
      // Keep the entire draft if any of the intended attachments is still unavailable.
      if (queuedChatTurn === null) {
        const pendingBlobAttachments = findPendingBlobComposerAttachments({
          persistedAttachments: liveDraftForSend?.persistedAttachments ?? [],
          images: composerImagesForSend,
        });
        if (pendingBlobAttachments.length > 0) {
          const hydratedPendingImages =
            await hydratePendingBlobComposerAttachments(pendingBlobAttachments);
          if (hydratedPendingImages.length !== pendingBlobAttachments.length) {
            for (const image of hydratedPendingImages) URL.revokeObjectURL(image.previewUrl);
            setThreadError(activeThread.id, SAVED_COMPOSER_IMAGE_RESTORE_ERROR);
            return false;
          }
          composerImagesForSend = [...composerImagesForSend, ...hydratedPendingImages];
        }
      }
      const composerFilesForSend = queuedChatTurn?.files ?? composerFiles;
      if (hasPendingCacheReview()) return false;
      const composerAssistantSelectionsForSend =
        queuedChatTurn?.assistantSelections ?? composerAssistantSelections;
      const composerBrowserAnnotationsForSend =
        queuedChatTurn?.browserAnnotations ?? composerBrowserAnnotations;
      const composerFileCommentsForSend = queuedChatTurn?.fileComments ?? composerFileComments;
      const composerTerminalContextsForSend =
        queuedChatTurn?.terminalContexts ?? composerTerminalContexts;
      const composerPastedTextsForSend = queuedChatTurn?.pastedTexts ?? composerPastedTexts;
      const composerPullRequestContextsForSend =
        queuedChatTurn?.pullRequestContexts ?? composerPullRequestContexts;
      const selectedComposerSkillsForSend =
        queuedChatTurn?.skills ?? selectedComposerSkillsRef.current;
      const selectedComposerMentionsForSend =
        queuedChatTurn?.mentions ?? selectedComposerMentionsRef.current;
      const selectedProviderForSend = queuedChatTurn?.selectedProvider ?? selectedProvider;
      const selectedModelForSend = queuedChatTurn?.selectedModel ?? selectedModel;
      const selectedPromptEffortForSend =
        queuedChatTurn?.selectedPromptEffort ?? selectedPromptEffort;
      const selectedModelSelectionForSend = dispatchSettings.modelSelection;
      const providerOptionsForDispatchForSend = dispatchSettings.providerOptions;
      const runtimeModeForSend = dispatchSettings.runtimeMode;
      let interactionModeForSend = dispatchSettings.interactionMode;
      const envModeForSend = dispatchSettings.envMode;
      const {
        trimmedPrompt: trimmed,
        sendableTerminalContexts: sendableComposerTerminalContexts,
        expiredTerminalContextCount,
        sendablePastedTexts: sendableComposerPastedTexts,
        sendablePullRequestContexts: sendableComposerPullRequestContexts,
        hasSendableContent,
      } = deriveComposerSendState({
        prompt: promptForSend,
        imageCount: composerImagesForSend.length,
        fileCount: composerFilesForSend.length,
        assistantSelectionCount: composerAssistantSelectionsForSend.length,
        browserAnnotationCount: composerBrowserAnnotationsForSend.length,
        fileCommentCount: composerFileCommentsForSend.length,
        terminalContexts: composerTerminalContextsForSend,
        pastedTexts: composerPastedTextsForSend,
        pullRequestContexts: composerPullRequestContextsForSend,
      });
      let trimmedPromptForSend = trimmed;
      const restoredQueuedPlanDraftSource =
        queuedChatTurn === null &&
        restoredQueuedSourceProposedPlanRef.current?.threadId === activeThread.id &&
        composerPromptStillMatchesRestoredQueuedDraft(
          restoredQueuedSourceProposedPlanRef.current.restoredPrompt,
          promptForSend,
        )
          ? restoredQueuedSourceProposedPlanRef.current
          : null;
      const isLivePlanFollowUpSubmission =
        queuedChatTurn === null &&
        restoredQueuedPlanDraftSource === null &&
        showPlanFollowUpPrompt &&
        activeProposedPlan !== null;
      const hasStructuredPlanFollowUpContent =
        composerImagesForSend.length > 0 ||
        composerFilesForSend.length > 0 ||
        composerAssistantSelectionsForSend.length > 0 ||
        composerBrowserAnnotationsForSend.length > 0 ||
        composerFileCommentsForSend.length > 0 ||
        sendableComposerTerminalContexts.length > 0 ||
        sendableComposerPastedTexts.length > 0;
      // Queued chat turns already captured their intended mode. Live plan follow-ups
      // with attachments must use the normal send path so references are preserved.
      if (isLivePlanFollowUpSubmission) {
        const followUp = resolvePlanFollowUpSubmission({
          draftText: trimmed,
          planMarkdown: activeProposedPlan.planMarkdown,
        });
        if (hasStructuredPlanFollowUpContent) {
          promptForSend = followUp.text;
          interactionModeForSend = followUp.interactionMode;
          trimmedPromptForSend = followUp.text.trim();
        } else {
          if (canQueueFollowUp && dispatchMode === "queue") {
            clearComposerInput(activeThread.id);
            scheduleComposerFocus();
            enqueueQueuedComposerTurn(activeThread.id, {
              id: randomUUID(),
              kind: "plan-follow-up",
              createdAt: new Date().toISOString(),
              previewText: followUp.text.trim(),
              text: followUp.text,
              interactionMode: followUp.interactionMode,
              selectedProvider,
              selectedModel,
              selectedPromptEffort,
              ...queuedPlanFollowUpDispatchFields(turnDispatchSettings),
            });
            return true;
          }
          clearComposerInput(activeThread.id);
          scheduleComposerFocus();
          return lateSendHandlers.submitPlanFollowUp({
            text: followUp.text,
            interactionMode: followUp.interactionMode,
            dispatchMode,
            ...(resumeQueueAfterSend ? { resumeQueueAfterSend } : {}),
          });
        }
      }
      const hasNoStructuredComposerContext =
        composerImagesForSend.length === 0 &&
        composerFilesForSend.length === 0 &&
        composerAssistantSelectionsForSend.length === 0 &&
        composerBrowserAnnotationsForSend.length === 0 &&
        composerFileCommentsForSend.length === 0 &&
        sendableComposerTerminalContexts.length === 0 &&
        sendableComposerPastedTexts.length === 0 &&
        // Provider mentions are structured turn metadata, and automation definitions persist text only.
        selectedComposerMentionsForSend.length === 0;
      const hasPromptOnlySendableContent = hasNoStructuredComposerContext;
      const handledSlashCommand = await lateSendHandlers.handleStandaloneSlashCommand(
        trimmedPromptForSend,
        { promptOnly: hasPromptOnlySendableContent },
      );
      if (typeof handledSlashCommand === "object") {
        promptForSend = handledSlashCommand.prompt;
        trimmedPromptForSend = handledSlashCommand.prompt.trim();
      } else if (handledSlashCommand) {
        // A slash command (e.g. /clear) consumes the composer, so abandon any in-progress
        // automation setup rather than leaving a stale banner/request behind.
        pendingAutomationConversationRef.current = null;
        setPendingAutomationConversation(null);
        return true;
      }
      const sourceProposedPlanForSend =
        queuedChatTurn?.sourceProposedPlan ??
        restoredQueuedPlanDraftSource?.sourceProposedPlan ??
        (isLivePlanFollowUpSubmission && activeProposedPlan && interactionModeForSend === "default"
          ? buildSourceProposedPlanReference({
              threadId: activeThread.id,
              proposedPlan: activeProposedPlan,
            })
          : undefined);
      if (hasPendingCacheReview()) return false;
      if (!hasSendableContent) {
        if (expiredTerminalContextCount > 0) {
          const toastCopy = buildExpiredTerminalContextToastCopy(
            expiredTerminalContextCount,
            "empty",
          );
          toastManager.add({
            type: "warning",
            title: toastCopy.title,
            description: toastCopy.description,
          });
        }
        return false;
      }
      if (!activeProject) {
        if (queuedChatTurn === null) notifyBlockedComposerSend(activeThread.id, "no-project");
        return false;
      }
      if (queuedChatTurn === null && !isLivePlanFollowUpSubmission) {
        const handled = await handleChatAutomationSend({
          threadId,
          pendingAutomationConversation,
          trimmedPromptForSend,
          threadWorkspaceCwd,
          activeProject,
          api,
          activeThreadIdRef,
          pendingAutomationConversationRef,
          hasLiveTurn,
          hasLiveTurnRef,
          hasPromptOnlySendableContent,
          promptRef,
          setComposerDraftPrompt,
          activeThread,
          setComposerTrigger,
          armTranscriptAutoFollow,
          setPendingAutomationConversation,
          automationProjects,
          selectedModelSelectionForSend,
          setAutomationDraftWarningContext,
          setAutomationDraftForm,
          setAutomationDraftWarnings,
          setAcknowledgedAutomationWarnings,
          setAutomationDraftOpen,
          prepareAutomationFormForCreate,
          createAutomationFromForm,
          providerOptionsForDispatchForSend,
        });
        if (handled) return true;
      }
      if (hasPendingCacheReview()) return false;
      if (dispatchSettings.computerControlMode === "request") {
        const appSnap = readLocalComputerPermissionBridge();
        const activeThreadBeforeCheck = activeThreadIdRef.current;
        const draftBeforeCheck = promptRef.current;
        sendPreflightInFlightRef.current = true;
        const ready = await prepareComputerPermissionGuide({
          ...(appSnap
            ? {
                getPermissionState: appSnap.getState,
                startPermissionSetup: appSnap.startPermissionSetup,
              }
            : {}),
          isCurrent: () =>
            activeThreadIdRef.current === activeThreadBeforeCheck &&
            computerControlChangeSequence.current === computerControlSequenceForSend &&
            (queuedChatTurn !== null || promptRef.current === draftBeforeCheck),
        })
          .catch((error) => {
            toastManager.add({
              type: "error",
              title: "Computer permission setup could not start",
              description: String(error),
            });
            return false;
          })
          .finally(() => {
            sendPreflightInFlightRef.current = false;
          });
        if (!ready) return false;
      }
      sendPreflightInFlightRef.current = true;
      const sendProviderAvailability = await resolveProviderSendAvailabilityWithRefresh({
        provider: selectedModelSelectionForSend.provider,
        instanceId: selectedModelSelectionForSend.instanceId,
        statuses: providerStatuses,
        refreshStatuses: () => refreshProviderStatuses({ silent: true }),
      }).finally(() => {
        sendPreflightInFlightRef.current = false;
      });
      if (!sendProviderAvailability.usable) {
        toastManager.add({
          type: "error",
          title: sendProviderAvailability.unavailableReason,
        });
        return false;
      }
      // The server refuses these chats too; stopping here explains why and avoids
      // creating a worktree the turn would never use.
      const projectFolderIssue =
        (activeProject.additionalFolders?.length ?? 0) > 0
          ? projectFoldersSessionIssue({ provider: selectedModelSelectionForSend.provider })
          : null;
      if (projectFolderIssue !== null) {
        toastManager.add({ type: "error", title: projectFolderIssue });
        return false;
      }
      if (hasPendingCacheReview()) return false;

      const captures = await resolveChatPromptCaptures({
        api,
        activeThread,
        promptForSend,
        composerImagesForSend,
        composerFilesForSend,
        composerAssistantSelectionsForSend,
      });
      composerImagesForSend = captures.composerImagesForSend;
      if (hasPendingCacheReview()) return false;

      if (canQueueFollowUp && dispatchMode === "queue" && queuedChatTurn === null) {
        if (sendPreflightInFlightRef.current) return false;
        const queuedTurnId = randomUUID();
        sendPreflightInFlightRef.current = true;
        const queuedImagesForPersistence = await stageQueuedComposerImageBlobs({
          threadId: activeThread.id,
          queuedTurnId,
          images: composerImagesForSend,
        })
          .catch(() => {
            setThreadError(
              activeThread.id,
              "Could not save queued images. Your draft is still available.",
            );
            return null;
          })
          .finally(() => {
            sendPreflightInFlightRef.current = false;
          });
        if (queuedImagesForPersistence === null) return false;

        const currentDraft = useComposerDraftStore.getState().draftsByThreadId[activeThread.id];
        const draftIsUnchanged = QUEUED_DRAFT_CONTENT_FIELDS.every(
          (field) => liveDraftForSend?.[field] === currentDraft?.[field],
        );
        enqueueQueuedComposerTurn(activeThread.id, {
          id: queuedTurnId,
          kind: "chat",
          createdAt: new Date().toISOString(),
          previewText: buildQueuedComposerPreviewText({
            trimmedPrompt: trimmed,
            images: queuedImagesForPersistence,
            files: composerFilesForSend,
            assistantSelections: composerAssistantSelectionsForSend,
            browserAnnotations: composerBrowserAnnotationsForSend,
            terminalContexts: sendableComposerTerminalContexts,
            fileComments: composerFileCommentsForSend,
            pastedTexts: sendableComposerPastedTexts,
            pullRequestContexts: sendableComposerPullRequestContexts,
          }),
          prompt: promptForSend,
          images: queuedImagesForPersistence,
          files: composerFilesForSend,
          assistantSelections: composerAssistantSelectionsForSend,
          browserAnnotations: composerBrowserAnnotationsForSend,
          fileComments: composerFileCommentsForSend,
          terminalContexts: sendableComposerTerminalContexts,
          pastedTexts: sendableComposerPastedTexts,
          pullRequestContexts: sendableComposerPullRequestContexts,
          skills: selectedComposerSkillsForSend,
          mentions: selectedComposerMentionsForSend,
          selectedProvider: selectedProviderForSend,
          selectedModel: selectedModelForSend,
          selectedPromptEffort: selectedPromptEffortForSend,
          ...queuedChatTurnDispatchFields(dispatchSettings, sourceProposedPlanForSend),
          envMode: envModeForSend,
        });
        setThreadError(activeThread.id, null);
        // Keep edits made while IndexedDB was staging the original draft.
        if (draftIsUnchanged) {
          if (activeThreadIdRef.current === activeThread.id) {
            clearComposerInput(activeThread.id);
            scheduleComposerFocus();
          } else {
            clearComposerDraftContent(activeThread.id);
          }
        }
        return true;
      }
      // The branch read can still be pending before the worktree setup claims the send.
      sendPreflightInFlightRef.current = true;
      const workspace = await prepareChatSendWorkspace({
        activeThread,
        isServerThread,
        hasNativeUserMessages,
        composerImagesForSend,
        trimmedPromptForSend,
        composerFilesForSend,
        composerAssistantSelectionsForSend,
        composerBrowserAnnotationsForSend,
        sendableComposerTerminalContexts,
        composerFileCommentsForSend,
        sendableComposerPastedTexts,
        selectedModelSelectionForSend,
        selectedModelForSend,
        activeProject,
        chatWorkspaceRoot,
        isHomeChatContainer,
        isGroupContainer,
        resolvedThreadWorktreePath,
        runtimeModeForSend,
        envModeForSend,
        resolvedThreadWorkingDirectory,
        currentActiveGitBranch,
        isContainerLandingProject,
        api,
        syncServerShellSnapshot,
        clearProjectDraftThreadId,
        setDraftThreadContext,
        gitBranchSourceCwd,
        setStoreThreadError,
        queryClient,
      }).finally(() => {
        sendPreflightInFlightRef.current = false;
      });
      if (workspace === false) return false;
      if (sendInFlightRef.current || hasActiveComposerSend(activeThread.id)) return false;
      if (hasPendingCacheReview()) return false;
      const {
        threadIdForSend,
        title,
        targetProjectIdForSend,
        targetProjectKindForSend,
        targetProjectCwdForSend,
        targetProjectDefaultModelSelectionForSend,
        nextRuntimeModeForSend,
        nextThreadEnvMode,
        nextThreadBranch,
        nextThreadWorktreePath,
        nextThreadWorkingDirectory,
        nextAssociatedWorktreePath,
        nextAssociatedWorktreeBranch,
        nextAssociatedWorktreeRef,
        shouldResumeSettledLocalThread,
        currentActiveGitBranchForSend,
        baseBranchForWorktree,
        setupScriptForWorktree,
        worktreeSetupScriptName,
        worktreeCopiesLocalChanges,
      } = workspace;
      const messageIdForSend = newMessageId();
      const worktreeSetupResolution = baseBranchForWorktree
        ? createWorktreeSetupResolution()
        : null;
      worktreeSetupResolutionRef.current = worktreeSetupResolution;
      if (worktreeSetupResolution) {
        setWorktreeSetupPendingAction(null);
      }

      sendInFlightRef.current = true;
      beginLocalDispatch({
        expectedUserMessageId: messageIdForSend,
        ...(baseBranchForWorktree
          ? {
              worktreeSetupStepId: "create-branch" as const,
              setupScriptName: worktreeSetupScriptName,
              copyLocalChanges: worktreeCopiesLocalChanges,
            }
          : {}),
      });

      const composerImagesSnapshot = [...composerImagesForSend];
      const composerFilesSnapshot = [...composerFilesForSend];
      const composerAssistantSelectionsSnapshot = [...composerAssistantSelectionsForSend];
      const composerBrowserAnnotationsSnapshot = composerBrowserAnnotationsForSend.map(
        (annotation) => ({ ...annotation, source: { ...annotation.source } }),
      );
      const composerFileCommentsSnapshot = [...composerFileCommentsForSend];
      const composerTerminalContextsSnapshot = [...sendableComposerTerminalContexts];
      const composerPastedTextsSnapshot = [...sendableComposerPastedTexts];
      const composerPullRequestContextsSnapshot = [...sendableComposerPullRequestContexts];
      const composerSkillsSnapshot = [...selectedComposerSkillsForSend];
      const composerMentionsSnapshot = [...selectedComposerMentionsForSend];
      // Trailing blocks are appended innermost-to-outermost: assistant selections,
      // terminal contexts, file comments, pasted text, pull request contexts, then
      // browser annotations (outermost). The display extractors unwrap them in the
      // reverse order.
      const messageTextForSend = appendBrowserAnnotationsToPrompt(
        appendPullRequestContextsToPrompt(
          appendPastedTextsToPrompt(
            appendFileCommentsToPrompt(
              appendTerminalContextsToPrompt(
                appendAssistantSelectionsToPrompt(
                  promptForSend,
                  composerAssistantSelectionsSnapshot,
                ),
                composerTerminalContextsSnapshot,
              ),
              composerFileCommentsSnapshot,
            ),
            composerPastedTextsSnapshot,
          ),
          composerPullRequestContextsSnapshot,
        ),
        composerBrowserAnnotationsSnapshot,
        messageIdForSend,
      );
      const messageCreatedAt = new Date().toISOString();
      const outgoingTextSeed =
        messageTextForSend ||
        (composerImagesSnapshot.length > 0 ? IMAGE_ONLY_BOOTSTRAP_PROMPT : "");
      const outgoingMessageText = formatOutgoingComposerPrompt({
        provider: selectedProviderForSend,
        model: selectedModelForSend,
        effort: selectedPromptEffortForSend,
        text: outgoingTextSeed,
      });
      const mentionedSkillsForSend = filterPromptSkillReferences(
        outgoingMessageText,
        selectedComposerSkillsForSend,
        selectedProviderForSend,
      );
      const mentionedPluginMentionsForSend = filterPromptProviderMentionReferences(
        outgoingMessageText,
        selectedComposerMentionsForSend,
      );
      const turnAttachmentsPromise = stageUploadComposerAttachments({
        threadId: threadIdForSend,
        images: composerImagesSnapshot,
        files: composerFilesSnapshot,
        assistantSelections: composerAssistantSelectionsSnapshot,
      });
      // Preparation may outlast a failed upload; the original promise still drives rollback.
      void turnAttachmentsPromise.catch(() => undefined);
      const optimisticAttachments = [
        ...composerAssistantSelectionsSnapshot,
        ...composerImagesSnapshot.map((image) => {
          // The queue and the optimistic transcript have independent preview lifetimes.
          const preview = queuedChatTurn === null ? image : cloneComposerImageAttachment(image);
          const sharesQueuedBlob =
            queuedChatTurn !== null &&
            preview.previewUrl === image.previewUrl &&
            image.previewUrl.startsWith("blob:");
          return {
            type: "image" as const,
            id: image.id,
            name: image.name,
            mimeType: image.mimeType,
            sizeBytes: image.sizeBytes,
            ...(sharesQueuedBlob ? {} : { previewUrl: preview.previewUrl }),
          };
        }),
        ...composerFilesSnapshot.map((file) => ({
          type: "file" as const,
          id: file.id,
          name: file.name,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
        })),
      ];
      // Sending the first message flips the centered empty landing into a normal
      // transcript. Clear session-only landing overrides when default-open is enabled;
      // otherwise keep the transition closed.
      if (isCenteredEmptyLanding) {
        setEnvironmentPanelPreferenceOpen(
          resolveEnvironmentPanelPreferenceAfterFirstSend({
            isCenteredEmptyLanding,
            settingsDefaultOpen: settings.environmentPanelDefaultOpen,
            currentPreferenceOpen: environmentPanelPreferenceOpen,
          }),
        );
      }
      setOptimisticUserMessages((existing) => [
        ...existing,
        {
          id: messageIdForSend,
          role: "user",
          text: outgoingMessageText,
          dispatchMode,
          ...(queuedChatTurn === null ? {} : { queuedTurnId: queuedChatTurn.id }),
          ...(optimisticAttachments.length > 0 ? { attachments: optimisticAttachments } : {}),
          ...(mentionedSkillsForSend.length > 0 ? { skills: mentionedSkillsForSend } : {}),
          ...(mentionedPluginMentionsForSend.length > 0
            ? { mentions: mentionedPluginMentionsForSend }
            : {}),
          createdAt: messageCreatedAt,
          streaming: false,
          source: "native",
        },
      ]);
      // Always follow the sent message. When anchoring is enabled, its hook owns
      // the slide to the top; otherwise normal auto-follow keeps the tail visible.
      // Read the current preference after async preflight so toggling it during
      // preparation cannot leave an invisible anchor owning the scroll.
      armTranscriptAutoFollow(threadIdForSend, true);
      const anchorSentMessage = anchorSentMessagesToTopRef.current;
      tailAnchorScrollInFlightRef.current = anchorSentMessage;
      setTailAnchor(
        anchorSentMessage ? { threadId: threadIdForSend, messageId: messageIdForSend } : null,
      );

      setThreadError(threadIdForSend, null);
      if (expiredTerminalContextCount > 0) {
        const toastCopy = buildExpiredTerminalContextToastCopy(
          expiredTerminalContextCount,
          "omitted",
        );
        toastManager.add({
          type: "warning",
          title: toastCopy.title,
          description: toastCopy.description,
        });
      }
      // Queued turns are dispatched from their captured snapshot, so this send path
      // must not clear a separate live draft the user may already be editing.
      if (queuedChatTurn === null) {
        promptHistoryNavigationRef.current = null;
        applyingPromptHistoryNavigationRef.current = false;
        expectedPromptHistoryPromptRef.current = null;
        promptRef.current = "";
        clearComposerDraftContent(threadIdForSend, { preservePreviewUrls: true });
        if (isLivePlanFollowUpSubmission) {
          setComposerDraftInteractionMode(threadIdForSend, interactionModeForSend);
        }
        setComposerHighlightedItemId(null);
        setComposerCursor(0);
        setComposerTrigger(null);
        // A clicked submit button steals focus; return it after the controlled
        // draft reset so rapid follow-up typing lands in the composer.
        scheduleComposerFocus();
      }

      const sent = await executePreparedTurn({
        nextThreadEnvMode,
        nextThreadBranch,
        nextThreadWorktreePath,
        nextAssociatedWorktreePath,
        nextAssociatedWorktreeBranch,
        nextAssociatedWorktreeRef,
        turnDispatchSettings: dispatchSettings,
        computerControlSequenceForSend,
        api,
        targetProjectCwdForSend,
        threadIdForSend,
        worktreeSetupResolution,
        baseBranchForWorktree,
        worktreeCopiesLocalChanges,
        worktreeSetupScriptName,
        selectedModelSelectionForSend,
        selectedModelForSend,
        targetProjectDefaultModelSelectionForSend,
        targetProjectIdForSend,
        title,
        nextRuntimeModeForSend,
        interactionModeForSend,
        nextThreadWorkingDirectory,
        activeThread,
        targetProjectKindForSend,
        setupScriptForWorktree,
        messageCreatedAt,
        turnAttachmentsPromise,
        messageIdForSend,
        providerOptionsForDispatchForSend,
        outgoingMessageText,
        mentionedSkillsForSend,
        mentionedPluginMentionsForSend,
        dispatchMode,
        sourceProposedPlanForSend,
        shouldResumeSettledLocalThread,
        currentActiveGitBranchForSend,
        queuedChatTurn,
        promptForSend,
        composerImagesSnapshot,
        composerFilesSnapshot,
        composerAssistantSelectionsSnapshot,
        composerBrowserAnnotationsSnapshot,
        composerFileCommentsSnapshot,
        composerTerminalContextsSnapshot,
        composerPastedTextsSnapshot,
        composerPullRequestContextsSnapshot,
        composerSkillsSnapshot,
        composerMentionsSnapshot,
      });
      // A message the user sends by hand (or steers from the queue) resumes a queue
      // paused by Stop; it goes first and the queue follows once its turn ends.
      if (sent) resumeQueueAfterSend?.();
      return sent;
    },
    [
      threadId,
      hasLiveTurn,
      isAwaitingTurnStart,
      steerFollowUps,
      lateComposerSendHandlersRef,
      activeThread,
      isConnecting,
      sendPreflightInFlightRef,
      sendInFlightRef,
      composerReplyQuoteRef,
      turnDispatchSettings,
      computerControlChangeSequence,
      showPlanFollowUpPrompt,
      activeProposedPlan,
      canQueueFollowUp,
      clearComposerInput,
      scheduleComposerFocus,
      activeProject,
      threadWorkspaceCwd,
      refreshProviderStatuses,
      isServerThread,
      hasNativeUserMessages,
      chatWorkspaceRoot,
      isHomeChatContainer,
      isGroupContainer,
      resolvedThreadWorktreePath,
      resolvedThreadWorkingDirectory,
      currentActiveGitBranch,
      isContainerLandingProject,
      syncServerShellSnapshot,
      gitBranchSourceCwd,
      setStoreThreadError,
      queryClient,
      isCenteredEmptyLanding,
      setEnvironmentPanelPreferenceOpen,
      environmentPanelPreferenceOpen,
      setTailAnchor,
      setThreadError,
      setComposerHighlightedItemId,
      settings,
      isSendBusy,
      worktreeSetupResolutionRef,
      setWorktreeSetupPendingAction,
      beginLocalDispatch,
      isVoiceTranscribing,
      waitForPendingComposerImages,
      activePendingProgress,
      activePendingUserInputKey,
      pendingUserInputAnswersByRequestIdRef,
      setPendingUserInputAnswersByRequestId,
      composerEditorRef,
      promptRef,
      composerImages,
      composerFiles,
      composerAssistantSelections,
      composerBrowserAnnotations,
      composerFileComments,
      composerTerminalContexts,
      composerPastedTexts,
      composerPullRequestContexts,
      restoredQueuedSourceProposedPlanRef,
      enqueueQueuedComposerTurn,
      setComposerDraftPrompt,
      setComposerTrigger,
      clearProjectDraftThreadId,
      setDraftThreadContext,
      promptHistoryNavigationRef,
      applyingPromptHistoryNavigationRef,
      expectedPromptHistoryPromptRef,
      clearComposerDraftContent,
      setComposerDraftInteractionMode,
      setComposerCursor,
      selectedComposerSkillsRef,
      selectedComposerMentionsRef,
      selectedProvider,
      selectedModel,
      selectedPromptEffort,
      pendingAutomationConversationRef,
      setPendingAutomationConversation,
      pendingAutomationConversation,
      activeThreadIdRef,
      hasLiveTurnRef,
      automationProjects,
      setAutomationDraftWarningContext,
      setAutomationDraftForm,
      setAutomationDraftWarnings,
      setAcknowledgedAutomationWarnings,
      setAutomationDraftOpen,
      armTranscriptAutoFollow,
      tailAnchorScrollInFlightRef,
      prepareAutomationFormForCreate,
      createAutomationFromForm,
      providerStatuses,
      setOptimisticUserMessages,
      executePreparedTurn,
      canSendWithProviderHandoff,
    ],
  );
  return { onSend };
}
