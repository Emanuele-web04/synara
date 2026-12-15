import type { MessageId, ModelSelection, ThreadId } from "@synara/contracts";
import type { QueryClient, UseMutationResult } from "@tanstack/react-query";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { useRefreshProviderStatusesNow } from "~/hooks/useProviderStatusRefresh";
import type { gitCreateDetachedWorktreeMutationOptions } from "~/lib/gitReactQuery";
import type { AppSettings } from "../../appSettings";
import type { QueuedComposerChatTurn, QueuedComposerPlanFollowUp } from "../../composerDraftStore";
import type { useComposerImageIntake } from "../../hooks/useComposerImageIntake";
import type { PendingUserInputDraftAnswer } from "../../pendingUserInput";
import type { LatestProposedPlanState } from "../../session-logic";
import type { useStore } from "../../store";
import type { Project, Thread } from "../../types";
import type { MateFollowUpMode, QueuedSteerGate, TurnDispatchSettings } from "../ChatView.logic";
import type { useChatAutomationCreation } from "./useChatAutomationCreation";
import type { useChatAutomationSetup } from "./useChatAutomationSetup";
import type { ChatComposerDraftController } from "./useChatComposerDraft";
import type { useChatLocalDispatch } from "./useChatLocalDispatch";
import type { useChatPendingInteractions } from "./useChatPendingInteractions";
import type { useChatProjectScripts } from "./useChatProjectScripts";
import type { useChatProviderModels } from "./useChatProviderModels";
import type { useChatProviderStatus } from "./useChatProviderStatus";
import type { useChatRuntimeModes } from "./useChatRuntimeModes";
import type { useChatTimelineMessages } from "./useChatTimelineMessages";
import type { useChatTranscriptScroll } from "./useChatTranscriptScroll";
import type { useComposerReferences } from "./useComposerReferences";
import type { useComposerVoiceController } from "./useComposerVoiceController";

export interface PlanFollowUpSubmission {
  text: string;
  interactionMode: "default" | "plan";
  dispatchMode: "queue" | "steer";
  queuedTurn?: QueuedComposerPlanFollowUp;
  resumeQueueAfterSend?: () => void;
}

/** A later-declared binding read earlier makes React Compiler bail ("Cannot access variable before it is declared"), so use one ref. */

export interface LateComposerSendHandlers {
  readonly send: (
    event?: { preventDefault: () => void },
    dispatchMode?: "queue" | "steer",
    queuedTurn?: QueuedComposerChatTurn,
  ) => Promise<boolean>;
  readonly submitPlanFollowUp: (submission: PlanFollowUpSubmission) => Promise<boolean>;
  readonly advanceActivePendingUserInput: (
    answerOverrides?: Record<string, PendingUserInputDraftAnswer>,
  ) => boolean;
  readonly handleStandaloneSlashCommand: (
    trimmedPrompt: string,
    options: { readonly promptOnly: boolean },
  ) => Promise<StandaloneSlashCommandResult>;
}

export type StandaloneSlashCommandResult = boolean | { readonly prompt: string };

export interface ChatTurnSubmissionInput {
  threadId: ThreadId;
  hasLiveTurn: boolean;
  mateFollowUpMode?: MateFollowUpMode | undefined;
  canSendWithProviderHandoff?: ((modelSelection?: ModelSelection) => boolean) | undefined;
  prepareProviderHandoffForSend?:
    | ((thread: Thread, modelSelection: ModelSelection) => Promise<void>)
    | undefined;
  lateComposerSendHandlersRef: RefObject<LateComposerSendHandlers | null>;
  activeThread: Thread | undefined;
  isConnecting: boolean;
  sendPreflightInFlightRef: RefObject<boolean>;
  sendInFlightRef: RefObject<boolean>;
  composerReplyQuoteRef?: RefObject<string | null>;
  showPlanFollowUpPrompt: boolean;
  activeProposedPlan: LatestProposedPlanState | null;
  canQueueFollowUp: boolean;
  clearComposerInput: (threadId: ThreadId) => void;
  scheduleComposerFocus: () => void;
  activeProject: Project | undefined;
  threadWorkspaceCwd: string | null;
  refreshProviderStatuses: ReturnType<typeof useRefreshProviderStatusesNow>;
  isServerThread: boolean;
  hasNativeUserMessages: boolean;
  chatWorkspaceRoot: string | null;
  isHomeChatContainer: boolean;
  isGroupContainer: boolean;
  resolvedThreadWorktreePath: string | null;
  resolvedThreadWorkingDirectory: string | null;
  currentActiveGitBranch: string | null;
  isContainerLandingProject: boolean;
  syncServerShellSnapshot: ReturnType<typeof useStore.getState>["syncServerShellSnapshot"];
  gitBranchSourceCwd: string | null;
  setStoreThreadError: (threadId: ThreadId, error: string | null) => void;
  queryClient: QueryClient;
  isCenteredEmptyLanding: boolean;
  setEnvironmentPanelPreferenceOpen: Dispatch<SetStateAction<boolean | null>>;
  environmentPanelPreferenceOpen: boolean | null;
  setTailAnchor: Dispatch<SetStateAction<{ threadId: ThreadId; messageId: MessageId } | null>>;
  setThreadError: (targetThreadId: ThreadId | null, error: string | null) => void;
  setComposerHighlightedItemId: Dispatch<SetStateAction<string | null>>;
  setStoreThreadWorkspace: ReturnType<typeof useStore.getState>["setThreadWorkspace"];
  createWorktreeMutation: UseMutationResult<
    Awaited<
      ReturnType<
        NonNullable<ReturnType<typeof gitCreateDetachedWorktreeMutationOptions>["mutationFn"]>
      >
    >,
    Error,
    Parameters<
      NonNullable<ReturnType<typeof gitCreateDetachedWorktreeMutationOptions>["mutationFn"]>
    >[0]
  >;
  isLocalDraftThread: boolean;
  threadNotes: string;
  setSettledThreadBranchWarningDismissedThreadId: Dispatch<SetStateAction<ThreadId | null>>;
  setQueuedSteerGate: Dispatch<SetStateAction<QueuedSteerGate | null>>;
  planSidebarDismissedForTurnRef: RefObject<string | null>;
  setPlanSidebarOpen: Dispatch<SetStateAction<boolean>>;
  settings: AppSettings;
  isVoiceTranscribing: ReturnType<typeof useComposerVoiceController>["isVoiceTranscribing"];
  waitForPendingComposerImages: ReturnType<typeof useComposerImageIntake>["waitForPending"];
  turnDispatchSettings: TurnDispatchSettings;
  computerControlChangeSequence: RefObject<number>;
  armTranscriptAutoFollow: ReturnType<typeof useChatTranscriptScroll>["armTranscriptAutoFollow"];
  tailAnchorScrollInFlightRef: ReturnType<
    typeof useChatTranscriptScroll
  >["tailAnchorScrollInFlightRef"];
  providerStatuses: ReturnType<typeof useChatProviderStatus>["providerStatuses"];
  rememberCustomBinaryPathForDispatch: ReturnType<
    typeof useChatProviderStatus
  >["rememberCustomBinaryPathForDispatch"];
  setOptimisticUserMessages: ReturnType<
    typeof useChatTimelineMessages
  >["setOptimisticUserMessages"];
  runProjectScript: ReturnType<typeof useChatProjectScripts>["runProjectScript"];
  persistThreadSettingsForNextTurn: ReturnType<
    typeof useChatRuntimeModes
  >["persistThreadSettingsForNextTurn"];
  draftState: Pick<
    ChatComposerDraftController,
    | "composerImages"
    | "composerFiles"
    | "composerAssistantSelections"
    | "composerBrowserAnnotations"
    | "composerFileComments"
    | "composerTerminalContexts"
    | "composerPastedTexts"
    | "composerPullRequestContexts"
    | "setComposerDraftPrompt"
    | "setComposerDraftInteractionMode"
    | "enqueueQueuedComposerTurn"
    | "clearComposerDraftContent"
    | "setDraftThreadContext"
    | "clearProjectDraftThreadId"
    | "promptRef"
    | "setComposerCursor"
    | "setComposerTrigger"
    | "composerEditorRef"
    | "promptHistoryNavigationRef"
    | "applyingPromptHistoryNavigationRef"
    | "expectedPromptHistoryPromptRef"
    | "restoredQueuedSourceProposedPlanRef"
    | "setRestoredQueuedSourceProposedPlan"
    | "discardPromptHistoryNavigationForComposerMutation"
  >;
  providerModels: Pick<
    ReturnType<typeof useChatProviderModels>,
    "selectedProvider" | "selectedModel" | "selectedPromptEffort"
  >;
  composerReferences: Pick<
    ReturnType<typeof useComposerReferences>,
    | "selectedComposerSkillsRef"
    | "selectedComposerMentionsRef"
    | "updateSelectedComposerSkills"
    | "updateSelectedComposerMentions"
  >;
  pendingInteractions: Pick<
    ReturnType<typeof useChatPendingInteractions>,
    | "pendingUserInputAnswersByRequestIdRef"
    | "setPendingUserInputAnswersByRequestId"
    | "activePendingUserInputKey"
    | "activePendingProgress"
  >;
  localDispatchState: Pick<
    ReturnType<typeof useChatLocalDispatch>,
    | "worktreeSetupResolutionRef"
    | "setWorktreeSetupPendingAction"
    | "isSendBusy"
    | "isAwaitingTurnStart"
    | "beginLocalDispatch"
    | "failLocalDispatchWorktreeSetup"
    | "resetLocalDispatch"
    | "clearLocalDispatchWorktreeSetup"
    | "armLocalDispatchAckFallback"
    | "scheduleFailedWorktreeSetupDispatchReset"
  >;
  automationState: Pick<
    ReturnType<typeof useChatAutomationSetup>,
    | "automationProjects"
    | "setAutomationDraftForm"
    | "setAutomationDraftWarnings"
    | "setAutomationDraftWarningContext"
    | "setAcknowledgedAutomationWarnings"
    | "setAutomationDraftOpen"
    | "pendingAutomationConversation"
    | "setPendingAutomationConversation"
    | "activeThreadIdRef"
    | "pendingAutomationConversationRef"
    | "hasLiveTurnRef"
  >;
  automationCreation: Pick<
    ReturnType<typeof useChatAutomationCreation>,
    "createAutomationFromForm" | "prepareAutomationFormForCreate"
  >;
}
