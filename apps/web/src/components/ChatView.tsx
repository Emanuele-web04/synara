import { ComposerReplyNote, type ComposerReply } from "./chat/ComposerReplyNote";
import { CanvasSelectionCard, useCanvasSelectionCard } from "./canvas/CanvasSelectionChip";
import { type LegendListRef } from "@legendapp/list/react";
import {
  parseComputerInvocation,
  resolveComputerInvocationMode,
} from "@synara/shared/computerInvocation";
import { resolveComputerControlDefault } from "../computerControlMode";
import {
  CHECKPOINT_REVERT_FAILED_ACTIVITY_KIND,
  type Mate,
  MessageId,
  OrchestrationThreadActivity,
  PROVIDER_DISPLAY_NAMES,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  ThreadId,
  type AutomationDefinition,
  type EditorId,
  type ModelSelection,
  type ModelSlug,
  type PinnedMessage,
  type PendingClaudeCacheReview,
  type ProjectId,
  type ProjectScript,
  type ProviderInstanceId,
  type ProviderKind,
  type ResolvedKeybindingsConfig,
  type RuntimeMode,
  type ServerProviderStatus,
  type ThreadGoalAchievement,
  type TurnId,
} from "@synara/contracts";
import {
  failedTailTurnHintFor,
  resolveLatestTailUserMessageEditTarget,
} from "@synara/shared/conversationEdit";
import {
  getModelCapabilities,
  resolveApiModelId,
  storedModelDisplaySlug,
} from "@synara/shared/model";
import { isProviderDeliveryBlockDetail } from "@synara/shared/providerDeliveryBlock";
import {
  resolveThreadWorkspaceCwd as resolveSharedThreadWorkspaceCwd,
  resolveThreadBranchSourceCwd,
  resolveThreadWorkspaceState,
} from "@synara/shared/threadEnvironment";
import { threadExportBlockedReason } from "@synara/shared/threadExport";
import { pendingRequestInstanceKey } from "@synara/shared/threadSummary";
import { deriveAssociatedWorktreeMetadata } from "@synara/shared/threadWorkspace";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useCopyThreadIdToClipboard } from "~/hooks/useCopyToClipboard";
import {
  useDesktopTopBarTrafficLightGutterClassName,
  useDesktopTopBarWindowControlsGutterClassName,
} from "~/hooks/useDesktopTopBarGutter";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useIsMobile } from "~/hooks/useMediaQuery";
import { useComputerPreviewBudgetPx } from "~/hooks/useComputerPreviewBudgetPx";
import { useNewChatDefault } from "~/hooks/useNewChatDefault";
import { useRefreshProviderStatusesNow } from "~/hooks/useProviderStatusRefresh";
import { useRepoDiffTotals } from "~/hooks/useRepoDiffTotals";
import { useStableCallback } from "~/hooks/useStableCallback";
import { closeDockTerminalPane } from "~/hooks/useTerminalSurfaceController";
import { useThreadRecap } from "~/hooks/useThreadRecap";
import { useComposerPrediction } from "~/hooks/useComposerPrediction";
import {
  canShowComposerPrediction,
  resolveComposerPredictionInstanceId,
  resolveComposerPredictionTarget,
} from "~/lib/composerPrediction";
import { executionNamespace, readExecutionContext } from "~/lib/hosts/executionContext";
import { SINGLE_CHAT_PANE_SCOPE_ID } from "~/lib/chatPaneScope";
import { flashMessageRow } from "~/lib/flashMessageRow";
import { useMatesStore } from "~/mates/matesStore";
import { formatComposerMentionToken } from "~/lib/composerMentions";
import {
  GIT_WORKING_TREE_DIFF_LIVE_REFETCH_INTERVAL_MS,
  gitBranchesQueryOptions,
  gitCreateDetachedWorktreeMutationOptions,
  gitGithubRepositoryQueryOptions,
  gitStatusQueryOptions,
} from "~/lib/gitReactQuery";
import {
  CheckboxCheckedIcon,
  CheckboxUncheckedIcon,
  CircleQuestionIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  TemporaryThreadIcon,
  FolderIcon,
  WorktreeIcon,
} from "~/lib/icons";
import { getLocalFolderBrowseRootPath } from "~/lib/localFolderMentions";
import { findProviderStatus, resolveVoiceTranscriptionTarget } from "~/lib/providerAvailability";
import { resolveProviderInstanceLabel } from "~/lib/providerInstancePresentation";
import { holdQueuedComposerTurnsForStop } from "~/lib/queuedComposerDrain";
import { resolveAuxiliaryTextGenerationSelection } from "~/lib/textGenerationCapabilities";
import { cn, isMacNavigatorPlatform, newCommandId, newThreadId, randomUUID } from "~/lib/utils";
import { readNativeApi } from "~/nativeApi";
import { dispatchThreadSnoozedUntil, resolveSnoozeDeadline } from "~/lib/threadSnooze";
import {
  ChatLinkActionsContext,
  parseGitHubItemUrl,
  type ChatLinkActions,
} from "~/lib/linkContextMenu";
import { openExternalLink } from "~/lib/linkChips";
import {
  mergeProjectInstructionsIntoThreadNotes,
  useProjectInstructionsStore,
} from "~/projectInstructionsStore";
import { projectScriptRuntimeEnv } from "@synara/shared/projectScripts";
import {
  resolveAppModelSelection,
  resolveAssistantDeliveryMode,
  resolveDefaultProviderInstanceId,
  useAppSettings,
} from "../appSettings";
import {
  collapseExpandedComposerCursor,
  detectComposerTrigger,
  expandCollapsedComposerCursor,
  stripComposerTriggerText,
} from "../composer-logic";
import {
  resolveNewThreadRuntimeMode,
  useComposerDraftStore,
  type ComposerImageAttachment,
  type DraftThreadEnvMode,
} from "../composerDraftStore";
import { composerDraftHasUnsentContent } from "../composerDraftDomain";
import {
  takeComposerActionRequest,
  useComposerActionRequestStore,
} from "../composerActionRequestStore";
import {
  takeComposerFocusRequest,
  useComposerFocusRequestStore,
} from "../composerFocusRequestStore";
import {
  buildGoalSlashCommandPrompt,
  canExecuteSideSlashCommand,
  canOfferForkSlashCommand,
  canOfferReviewSlashCommand,
  canOfferSideSlashCommand,
  hasProviderNativeSlashCommand,
  resolveComposerSlashRootBranch,
} from "../composerSlashCommands";
import { stripDiffSearchParams } from "../diffRouteSearch";
import { isDesktopPresentation } from "~/lib/hosts/workspacePresentation";
import { useFeatureFlags } from "../featureFlags";
import {
  resolveThreadMentionForThreadId,
  useComposerCommandMenuItems,
} from "../hooks/useComposerCommandMenuItems";
import { MCP_CONNECTORS_ON } from "../betaFeatures";
import { useDesignCanvasAccess } from "./canvas/designCanvasAccess";
import { mcpConnectorsQueryOptions } from "../lib/mcpConnectorsReactQuery";
import { providerSupportsMcpConnectors } from "@synara/shared/mcpConnectors";
import { useComposerThreadMentionDrop } from "../hooks/useComposerThreadMentionDrop";
import { splitComposerDropzoneFiles, useComposerDropzone } from "../hooks/useComposerDropzone";
import { useComposerImageIntake } from "../hooks/useComposerImageIntake";
import { useComposerSlashCommands } from "../hooks/useComposerSlashCommands";
import { useClaudeContextCompaction } from "../hooks/useClaudeContextCompaction";
import { useDiffRouteSearch } from "../hooks/useDiffRouteSearch";
import { useHandleNewChat } from "../hooks/useHandleNewChat";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useTheme } from "../hooks/useTheme";
import { useThreadHandoff } from "../hooks/useThreadHandoff";
import { useThreadUnblock } from "../hooks/useThreadUnblock";
import { useThreadWorkspaceHandoff } from "../hooks/useThreadWorkspaceHandoff";
import { useTurnDiffSummaries } from "../hooks/useTurnDiffSummaries";
import { useComputerControlModeChange } from "~/hooks/useComputerControlModeChange";
import { useThreadComputerStateSeed } from "../hooks/useThreadComputerStateSeed";
import {
  useThreadComputerAvailability,
  useThreadComputerControlGeneration,
} from "../computerStateStore";
import { formatShortcutLabel, shortcutLabelForCommand } from "../keybindings";
import { isHomeChatContainerProject } from "../lib/chatProjects";
import { resolveDraftFallbackModelSelection } from "../lib/draftFallbackModelSelection";
import { isGroupContainerProject } from "../lib/groupProjects";
import { appendComposerPromptText } from "../lib/chatReferences";
import { createPastedTextDraft } from "../lib/composerPastedText";
import {
  buildComposerFileAttachmentsFromFiles,
  effectiveComposerAttachmentCount,
} from "../lib/composerSend";
import {
  deriveContextWindowSelectionStatus,
  deriveComposerContextWindowLabel,
  deriveObservedClaudeContextBudget,
  deriveAppliedContextWindowSelection,
  deriveCumulativeCostUsd,
  deriveLatestContextWindowState,
} from "../lib/contextWindow";
import { reconcileDeletedThreadFromClient } from "../lib/deletedThreadClientReconciliation";
import { resolveGroupCoordinatorDisplayName } from "../lib/groupCoordinatorName";
import {
  normalizeRuntimeModeForProvider,
  providerModelSupportsAutoRuntimeMode,
} from "../lib/runtimeMode";
import { addSelectionToSide, startSelectionChat } from "../lib/selectionChat";
import { waitForSidechatCreator } from "../lib/sidechatCreatorRegistry";
import {
  formatSubagentModelLabel,
  resolveSubagentPresentationForThread,
  resolveSubagentThreadStatusKind,
} from "../lib/subagentPresentation";
import {
  insertInlineTerminalContextPlaceholder,
  type TerminalContextSelection,
} from "../lib/terminalContext";
import { registerTerminalContextComposerTarget } from "../lib/terminalContextComposerRegistry";
import {
  resolveDiffEnvironmentState,
  resolveThreadEnvironmentMode,
} from "../lib/threadEnvironment";
import {
  canCreateThreadHandoff,
  canSwitchThreadProviderNow,
  deriveBlockedProviderHandoff,
  ProviderHandoffBackgroundTasksError,
  resolveAvailableHandoffTargets,
  resolveThreadHandoffAvailability,
  type ThreadHandoffTarget,
} from "../lib/threadHandoff";
import { FORK_THREAD_TARGET_LABELS } from "../lib/threadFork";
import { canQuickReviewThread } from "../lib/threadQuickReview";
import { buildDraftThreadRenameCreateInput, dispatchThreadRename } from "../lib/threadRename";
import { useProjectEnvironmentStore } from "../projectEnvironmentStore";
import { proposedPlanTitle } from "../proposedPlan";
import { buildModelSelection, buildNextProviderOptions } from "../providerModelOptions";
import { selectRightDockState, useRightDockStore } from "../rightDockStore";
import { AutomationDialog, automationsForThread } from "../routes/-automations.shared";
import {
  deriveActiveBackgroundTasksState,
  deriveActiveTaskListState,
  derivePhase,
  deriveRunningSubagentTasks,
  deriveTimelineEntries,
  findLatestProposedPlan,
  findSidebarProposedPlan,
  hasActionableProposedPlan,
  deriveLatestTurnLiveness,
  isSessionAliveForSubagents,
  runningSessionActiveTurnId,
  type ActiveTaskListState,
} from "../session-logic";
import {
  resolveSplitViewFocusedThreadId,
  selectSplitView,
  useSplitViewStore,
  type SplitView,
  type SplitViewPanePanelState,
} from "../splitViewStore";
import { useStore } from "../store";
import { mateEngineSync, saveMateEngineNow } from "../mates/mateEngineSync";
import { useIsMateProject } from "../mates/mateHubs";
import { useMateRuleAction } from "./mates/thread/useMateRuleOffer";
import { useCreateProjectDialogStore } from "../createProjectDialogStore";
import { useLatestProjectStore } from "../latestProjectStore";
import { useSpacesUiStore } from "../spacesUiStore";
import { isOrdinarySpaceProject } from "../lib/spaces";
import { resolveLatestProjectTargetIdWithFallback } from "../lib/projectShortcutTargets";
import {
  createComposerThreadMentionSourcesSelector,
  createProjectLastActivityAtSelector,
  createProjectSelector,
  createSidechatSummariesForSourceSelector,
  createThreadSelector,
} from "../storeSelectors";
import { useTemporaryThreadStore } from "../temporaryThreadStore";
import { useTerminalStateStore } from "../terminalStateStore";
import { getThreadFromState } from "../threadDerivation";
import { retryThreadDetailSync } from "../threadDetailSyncRetry";
import { providerAccountsSectionId } from "../settingsNavigation";
import {
  DEFAULT_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type ChatMessage,
  type Thread,
} from "../types";
import { useWorkflowRunUiStore } from "../workflowRunUiStore";
import { useWorkspacePathsStore } from "../workspacePathsStore";
import BranchToolbar, { RuntimeUsageControls } from "./BranchToolbar";
import {
  ACTIVE_TURN_LAYOUT_SETTLE_DELAY_MS,
  DISMISSED_PROVIDER_HEALTH_BANNERS_KEY,
  DismissedProviderHealthBannersSchema,
  PullRequestDialogState,
  appendVoiceTranscriptToPrompt,
  buildCollapsedCursorModelOptionsReset,
  buildLocalDraftThread,
  buildThreadBreadcrumbs,
  canApplyComposerFocus,
  commitAfterRuntimeModePersistence,
  derivePromptHistoryFromMessages,
  deriveRevertTurnCountIndex,
  hasFileUndoSettled,
  resolveActiveThreadTitle,
  type TurnDispatchSettings,
  resolveActiveTurnLiveDiffState,
  resolveCommittedProviderModel,
  resolveDefaultEnvironmentPanelOpen,
  resolveEnvironmentPanelOpen,
  shouldOfferComposerResume,
  resolveComposerHighlightedItemId,
  resolveEnvironmentPanelPreferenceUpdate,
  resolveEnvironmentPanelVisible,
  resolveGitRepoUiState,
  resolveMateFollowUpMode,
  resolveSettledThreadBranchMismatch,
  resolveThreadArtifactWorkspaceRoot,
  resolveThreadDetailHydration,
  resolveWorkingLabel,
  shouldEnableComposerPastedTextCollapse,
  shouldRenderProviderHealthBanner,
  shouldShowResolveApprovalPlaceholder,
  shouldShowComposerProviderInstancePicker,
  shouldStartActiveTurnLayoutGrace,
  turnNeedsProviderHandoff,
  type PendingFileUndo,
} from "./ChatView.logic";
import {
  createRunningChildThreadIdsSelector,
  createThreadLineageSelector,
} from "./ChatView.selectors";
import { ComposerPromptEditor } from "./ComposerPromptEditor";
const PlanSidebar = lazy(() => import("./PlanSidebar"));
import { PullRequestThreadDialog } from "./PullRequestThreadDialog";
import { RenameThreadDialog } from "./RenameThreadDialog";
import { hasUnseenSnoozeReturn, resolveThreadProjectLabel } from "./Sidebar.logic";
import { SidebarHeaderNavigationControls } from "./SidebarHeaderNavigationControls";
import { EmptyChatBackdrop } from "./chat/EmptyChatBackdrop";
import { EmptyChatHero } from "./chat/EmptyChatHero";
import { SponsorLandingBanner } from "./SponsorLandingBanner";
import { ThreadWorktreeHandoffDialog } from "./ThreadWorktreeHandoffDialog";

import { ChatComposerFooter } from "./chat/ChatComposerFooter";
import { ChatHeader, type ChatPaneChrome } from "./chat/ChatHeader";
import { useComposerFocusCancellation } from "./chat/useComposerFocusCancellation";
import { OpenThreadTabStrip } from "./chat/OpenThreadTabStrip";
import { ChatSurfaceHeader } from "./chat/ChatSurfaceHeader";
import { useAsyncUserInputResponse } from "./chat/useAsyncUserInputResponse";
import { BackgroundTaskStopContext } from "./chat/BackgroundTaskRow";
import { ChatTranscriptPane } from "./chat/ChatTranscriptPane";
import { ComposerActiveTaskListCard } from "./chat/ComposerActiveTaskListCard";
import { ComposerBranchMismatchBanner } from "./chat/ComposerBranchMismatchBanner";
import { ComposerCapsule, ComposerCapsuleRow } from "./chat/ComposerCapsule";
import { ComposerColumnFrame } from "./chat/ComposerColumnFrame";
import { ComposerCommandItem, ComposerCommandMenu } from "./chat/ComposerCommandMenu";
import { ComposerBlockedHandoffNotice } from "./chat/ComposerBlockedHandoffNotice";
import { ComposerExpiredUserInputNotice } from "./chat/ComposerExpiredUserInputNotice";
import { ComposerExtrasPanel } from "./chat/ComposerExtrasPanel";
import { ComposerExtrasTrigger } from "./chat/ComposerExtrasTrigger";
import { ComposerGoalHeader } from "./chat/ComposerGoalHeader";
import {
  ComposerUsageLimitCapsules,
  ComposerUsageLimitCard,
  usageLimitCardKey,
} from "./chat/ComposerUsageLimitCapsules";
import { ComposerInputBanners } from "./chat/ComposerInputBanners";
import { ComposerTransportNotice } from "./chat/ComposerTransportNotice";
import { ComposerLiveChangesHeader } from "./chat/ComposerLiveChangesHeader";
import {
  ComposerLocalDirectoryMenu,
  type ComposerLocalDirectoryMenuHandle,
} from "./chat/ComposerLocalDirectoryMenu";
import {
  ComposerModelPicker,
  type ComposerModelSelectionOptions,
} from "./chat/ComposerModelPicker";
import { ProviderInstancePicker } from "./chat/ProviderInstancePicker";
import { ComposerPendingApprovalPanel } from "./chat/ComposerPendingApprovalPanel";
import type {
  ChatPendingApprovalSlotInput,
  ChatTranscriptSlotInput,
} from "./chat/chatTranscriptSlot";
import {
  HubPendingApprovals,
  type HubPendingApprovalsProps,
} from "./chat/group/HubPendingApprovals";
import { ComposerDelegatedThreadsCapsule } from "./chat/ComposerDelegatedThreadsCapsule";
import { ComposerRunningAgentsCapsule } from "./chat/ComposerRunningAgentsCapsule";
import {
  ComposerClaudeCacheReviewPanel,
  isClaudeCacheReviewPanelVisible,
  type ClaudeCacheReviewDecision,
} from "./chat/ComposerClaudeCacheReviewPanel";
import { ComposerPendingUserInputPanel } from "./chat/ComposerPendingUserInputPanel";
import { ComposerQueuedHeader } from "./chat/ComposerQueuedHeader";
import {
  COMPUTER_CONTROL_HINT_EFFORT,
  shouldShowComputerControlEffortHint,
} from "./chat/composerComputerControlHint";
import { ComposerComputerControlEffortHint } from "./chat/ComposerComputerControlEffortHint";
import { ComposerTipRow } from "./chat/ComposerTipRow";
import { COMPOSER_STACKED_PANEL_ICON_CLASS_NAME } from "./chat/composerStackedPanelStyles";
import { ComposerPullRequestAutoFixHint } from "./chat/ComposerPullRequestAutoFixHint";
import { ComposerReferenceAttachments } from "./chat/ComposerReferenceAttachments";
import { ComposerSlashStatusDialog } from "./chat/ComposerSlashStatusDialog";
import { subagentRunPhaseStatusKind, summarizeRunningAgents } from "./chat/SubagentRunCard.logic";
import { collectLeaves } from "../splitView.logic";
import { useOpenSubagentThread } from "./chat/useOpenSubagentThread";
import { useSubagentRunControls } from "./chat/useSubagentRunControls";
import type { SubagentThreadPresentation } from "./chat/SubagentThreadIntro";
import { collectForegroundRunningSubagentStripItems } from "./chat/ComposerSubagentStrip.logic";
import { ContextWindowMeter } from "./chat/ContextWindowMeter";
import { ExpandedImageOverlay } from "./chat/ExpandedImageOverlay";
import { ExpandedImagePreview } from "./chat/ExpandedImagePreview";
import { useExpandedImagePreview } from "./chat/useExpandedImagePreview";
import { ExpiredSidechatNotice } from "./chat/ExpiredSidechatNotice";
import type { MessagesTimelineController } from "./chat/MessagesTimeline";
import {
  deriveTurnDiffSummaryIndex,
  deriveTurnTimingByTurnId,
} from "./chat/MessagesTimeline.logic";
import { NewChatComputerPicker } from "./hosts/ComputerPicker";
import { ProjectPicker } from "./chat/ProjectPicker";
import { ProviderHealthBanner } from "./chat/ProviderHealthBanner";
import { resolveProviderModelLabel } from "./chat/ProviderModelPicker";
import { isMissingCheckpointBaselineActivity } from "../workLog";
import type { RateLimitStatus } from "~/lib/rateLimitStatus";
import { useRateLimitStatus } from "~/hooks/useRateLimitStatus";
import { ThreadDetailHydrationState } from "./chat/ThreadDetailHydrationState";
import { ThreadErrorBanner } from "./chat/ThreadErrorBanner";
import { ChatThreadFindHost } from "./chat/ThreadFindBar";
import { resolveTraitsTriggerSummary } from "./chat/TraitsPicker";
import { TranscriptSelectionActionLayer } from "./chat/TranscriptSelectionActionLayer";
import { WorkflowRunCapsule } from "./chat/WorkflowRunCard";
import { deriveAgentActivityTimelineState } from "./chat/agentActivity.logic";
import {
  ENVIRONMENT_DOCKED_CONTENT_INSET_PX,
  ENVIRONMENT_DOCKED_MIN_COLUMN_WIDTH_PX,
  EnvironmentPanel,
  type EnvironmentPanelProps,
} from "./chat/environment/EnvironmentPanel";
import type { GroupSettingsSection } from "./chat/group/groupSettingsDialog.logic";
import { CoordinatorSuggestions } from "./chat/project/CoordinatorSuggestions";
import {
  shouldShowCoordinatorSuggestions,
  visibleCoordinatorSuggestionChips,
} from "./chat/project/coordinatorSuggestions.logic";
const LazyProjectPanel = lazy(() =>
  import("./chat/project/ProjectPanel").then((module) => ({ default: module.ProjectPanel })),
);
function ProjectPanel(props: React.ComponentProps<typeof LazyProjectPanel>) {
  return (
    <Suspense fallback={null}>
      <LazyProjectPanel {...props} />
    </Suspense>
  );
}

const LibraryPanel = lazy(() =>
  import("./chat/group/LibraryPanel").then((module) => ({
    default: module.LibraryPanel,
  })),
);
import { useHubWorkItems } from "./chat/project/useHubWorkItems";
import { hubWorkItemsBySourceMessage } from "./chat/project/hubWorkItems";
import { useProjectAgentSummaries } from "./chat/project/useProjectAgentSummaries";
import { useProjectAgentSummariesStore } from "./chat/project/useProjectAgentSummaries";
import { GroupPausedBanner } from "./chat/group/GroupPausedBanner";
import { useProjectInstructionsSource } from "./chat/project/useProjectInstructionsSource";
import { resolveProjectPanelEnabled } from "./chat/auxiliary/auxiliaryPanel.logic";
import { useAuxiliarySurface } from "./chat/auxiliary/useAuxiliarySurface";
import {
  createGroupAttentionCountSelector,
  type GroupNeedsAttentionGroup,
} from "./chat/project/groupOverview.logic";
import { usePinnedMessageActions } from "./chat/environment/usePinnedMessageActions";
import {
  CHAT_SURFACE_HEADER_DIVIDER_CLASS_NAME,
  CHAT_SURFACE_HEADER_HEIGHT_CLASS,
  CHAT_SURFACE_HEADER_PADDING_X_CLASS,
  CHAT_SURFACE_HEADER_ROW_CLASS_NAME,
} from "./chat/chatHeaderControls";
import type { LateComposerSendHandlers } from "./chat/chatSendTypes";
import { composerTranscriptBottomInsetPx, useComposerOverlayHeight } from "./chat/composerOverlay";
import {
  CHAT_BACKGROUND_CLASS_NAME,
  CHAT_COLUMN_FRAME_CLASS_NAME,
  CHAT_COLUMN_GUTTER_CLASS_NAME,
  COMPOSER_COLUMN_FRAME_CLASS_NAME,
  COMPOSER_COMMAND_MENU_FLOATING_WRAPPER_CLASS_NAME,
  COMPOSER_EDITOR_PADDING_CLASS_NAME,
  COMPOSER_TOOLBAR_CHIP_TRIGGER_CLASS_NAME,
  COMPOSER_INPUT_SHELL_CLASS_NAME,
  COMPOSER_INPUT_SURFACE_CLASS_NAME,
  COMPOSER_SINGLE_ROW_EDITOR_CLASS_NAME,
  COMPOSER_SINGLE_ROW_SURFACE_CLASS_NAME,
  COMPOSER_TOOLBAR_CAPSULE_HOVER_CLASS_NAME,
  COMPOSER_TOOLBAR_TRIGGER_TEXT_CLASS_NAME,
  ENVIRONMENT_CONTENT_INSET_MOTION_CLASS,
  COMPOSER_PLACEHOLDER_TEXT_CLASS_NAME,
  FILE_DROP_HIGHLIGHT_CLASS_NAME,
} from "./chat/composerPickerStyles";
import { getComposerTraitSelection } from "./chat/composerTraits";
import { deriveFastModeNotice } from "~/lib/fastModeState";
import { AmbientRailSlot } from "./chat/AmbientRailSlot";
import { ComputerPreviewPopover } from "./chat/ComputerPreviewPopover";
import {
  selectThreadComputerPreviewLayout,
  selectThreadComputerPreviewSession,
  useComputerPreviewStore,
} from "../computerPreviewStore";
import { resolveRuntimeModelDescriptor } from "./chat/runtimeModelCapabilities";
import { createThreadFindHighlightStore, type ThreadFindMatch } from "./chat/threadFind.logic";
import { useChatAutomationCreation } from "./chat/useChatAutomationCreation";
import { useChatAutomationSetup } from "./chat/useChatAutomationSetup";
import { useChatComposerCommands } from "./chat/useChatComposerCommands";
import {
  type ChatComposerDraftController,
  useChatComposerDraft,
} from "./chat/useChatComposerDraft";
import { useChatComposerEditing } from "./chat/useChatComposerEditing";
import { useChatKeyboardShortcuts } from "./chat/useChatKeyboardShortcuts";
import { useComposerEffortCycle } from "./chat/useComposerEffortCycle";
import { useChatLocalDispatch } from "./chat/useChatLocalDispatch";
import { useChatPendingInteractions } from "./chat/useChatPendingInteractions";
import { useChatProjectScripts } from "./chat/useChatProjectScripts";
import { useChatProviderModels } from "./chat/useChatProviderModels";
import { useChatProviderStatus } from "./chat/useChatProviderStatus";
import { useChatQueuedTurns } from "./chat/useChatQueuedTurns";
import { useChatRuntimeModes } from "./chat/useChatRuntimeModes";
import { useLiveThreadModelSelection } from "./chat/useLiveThreadModelSelection";
import { useDraftProviderPrewarm } from "../hooks/useDraftProviderPrewarm";
import { useChatTerminalController } from "./chat/useChatTerminalController";
import { useChatTimelineMessages } from "./chat/useChatTimelineMessages";
import { useChatTranscriptScroll } from "./chat/useChatTranscriptScroll";
import { useChatTurnFollowUps } from "./chat/useChatTurnFollowUps";
import { useChatTurnSubmission } from "./chat/useChatTurnSubmission";
import { useChatWorkLog } from "./chat/useChatWorkLog";
import { useChatWorkspaceSelection } from "./chat/useChatWorkspaceSelection";
import { useComposerDiscovery } from "./chat/useComposerDiscovery";
import { useComposerReferences } from "./chat/useComposerReferences";
import { useComposerSingleRow } from "./chat/useComposerSingleRow";
import { useComposerVoiceController } from "./chat/useComposerVoiceController";
import { useStopBackgroundTask } from "./chat/useThreadBackgroundTasks";
import { useThreadErrorToast } from "./chat/useThreadErrorToast";
import { useTranscriptAssistantSelectionAction } from "./chat/useTranscriptAssistantSelectionAction";
import {
  COMPOSER_FOOTER_MODEL_LABEL_TIER,
  COMPOSER_MODEL_LABEL_MIN_VISIBLE_WIDTH_PX,
  composerFooterPlanForTier,
  resolveNextComposerFooterTier,
  shouldUseCompactComposerFooter,
} from "./composerFooterLayout";
import { Button } from "./ui/button";
import { SidebarHeaderTrigger } from "./ui/sidebar";
import { Skeleton } from "./ui/skeleton";
import { toastManager } from "./ui/toast";
import { isSidechatThread, isStandaloneSidechatThread } from "@synara/shared/sidechatThread";
import { useTranslation } from "~/i18n";
import { Translation } from "~/i18n/Translation";

// Lazy so xterm and its addons (~223 KB gzip) stay out of the initial chat bundle until a terminal is opened.
const ThreadTerminalDrawer = lazy(() => import("./ThreadTerminalDrawer"));

const EMPTY_ACTIVITIES: OrchestrationThreadActivity[] = [];
const EMPTY_MESSAGES: ChatMessage[] = [];
const EMPTY_THREAD_SOURCES = [] as const;
const selectNoThreadSources = () => EMPTY_THREAD_SOURCES;
const EMPTY_PINNED_MESSAGES: readonly PinnedMessage[] = [];
const EMPTY_GOAL_ACHIEVEMENTS: readonly ThreadGoalAchievement[] = [];
const EMPTY_PINNED_TEXT: ReadonlyMap<MessageId, string> = new Map();
const EMPTY_KEYBINDINGS: ResolvedKeybindingsConfig = [];

const COMPOSER_EXTRAS_PANEL_ID = "composer-extras-panel";
/** The new-chat strip's secondary chip labels (computer, Temporary): their icon alone where
 *  the strip (a `@container`) is narrower than its full row of labels. */
const EMPTY_LANDING_COMPACT_LABEL_CLASS_NAME = "@max-[34rem]:sr-only";

const EMPTY_AVAILABLE_EDITORS: EditorId[] = [];

const EMPTY_TERMINAL_RUNTIME_ENV: Record<string, string> = {};
const MAX_DISMISSED_PROVIDER_HEALTH_BANNERS = 50;

const EMPTY_DISMISSED_PROVIDER_HEALTH_BANNERS: ReadonlyArray<string> = [];

function getProviderHealthBannerDismissalKey(status: ServerProviderStatus | null): string | null {
  if (!status || status.status === "ready") {
    return null;
  }
  return [
    status.provider,
    status.instanceId ?? status.provider,
    status.status,
    status.available ? "available" : "unavailable",
    status.authStatus,
    status.message?.trim() ?? "",
  ].join("\u001f");
}

function getRateLimitBannerDismissalKey(
  status: RateLimitStatus | null,
  threadId: Thread["id"] | null,
): string | null {
  if (!status || !threadId) {
    return null;
  }
  return [
    threadId,
    status.status,
    status.resetsAt ?? "",
    typeof status.utilization === "number" ? String(Math.round(status.utilization * 100)) : "",
  ].join("\u001f");
}

const VOICE_RECORDER_ACTION_ARM_DELAY_MS = 250;

function warnVoiceGuard(event: string, details?: Record<string, unknown>) {
  if (!import.meta.env.DEV) {
    return;
  }
  if (details) {
    console.warn(`[voice] ${event}`, details);
    return;
  }
  console.warn(`[voice] ${event}`);
}

function ComposerControlSkeleton(props: { widthClassName: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "flex h-8 shrink-0 items-center rounded-md border border-[color:var(--color-border-light)] px-2",
        props.widthClassName,
      )}
    >
      <Skeleton className="h-3.5 w-full rounded-full" />
    </div>
  );
}

function ComposerModelLoadingControl(props: { widthClassName: string }) {
  const { t } = useTranslation();

  return (
    <div
      aria-label={t("chat:providerModelPicker_loadingModels")}
      className={cn(
        "flex h-8 shrink-0 items-center gap-2 rounded-md border border-[color:var(--color-border-light)] px-2 text-muted-foreground",
        props.widthClassName,
      )}
    >
      <RefreshCwIcon aria-hidden="true" className="size-3.5 animate-spin" />
      <span className="truncate text-ui-xs">{t("chat:providerModelPicker_loadingModels")}</span>
    </div>
  );
}

interface ChatViewProps {
  threadId: ThreadId;
  hideHeader?: boolean;
  paneScopeId?: string;
  surfaceMode?: "single" | "split";
  presentationMode?: "default" | "editor";
  isFocusedPane?: boolean;
  panelState?: SplitViewPanePanelState;
  onToggleDiffPanel?: () => void;
  onToggleRightDock?: () => void;
  onToggleDockTerminal?: () => void;
  onToggleBrowserPanel?: () => void;
  onToggleDevicePanel?: () => void;
  onOpenBrowserUrl?: (url: string) => void;
  onOpenTurnDiffPanel?: (turnId: TurnId, filePath?: string) => void;
  onSplitSurface?: () => void;
  viewModeAction?: {
    label: string;
    active: boolean;
    onClick: () => void;
  } | null;
  onCloseThreadPane?: () => void;
  /**
   * A host that keeps chats on its own surface (a mate's chat, a Synara Infinity pane) opens
   * the threads this chat links to itself, in place of navigating: task cards and notices,
   * breadcrumbs, run cards, subagents, source threads and commands that move to a new thread.
   */
  onOpenLinkedThread?: (threadId: ThreadId) => void;
  openHubWorkerThreadId?: ThreadId | null;
  renderTranscript?: (input: ChatTranscriptSlotInput) => ReactNode;
  renderPendingApproval?: (input: ChatPendingApprovalSlotInput) => ReactNode;
  renderHubApprovals?: (input: HubPendingApprovalsProps) => ReactNode;
  composerPlaceholder?: string;
  mateEngine?: Pick<Mate, "id" | "modelSelection"> | null;
  composerStatusTarget?: HTMLElement | null;
  composerReply?: ComposerReply | null;
  /**
   * Controls a canvas host adds to this pane's header (Synara Infinity). The pane is not at
   * the window's edge, so its header drops the window-chrome gutters and drag region.
   */
  paneChrome?: ChatPaneChrome | null;
  /**
   * "auto" (the default) puts the caret in the composer when the chat opens or its pane takes
   * focus. "on-request" leaves it until something asks (requestComposerFocus) or the user
   * clicks the composer: Synara Infinity's panes, where keys drive the canvas until you type.
   */
  composerFocus?: "auto" | "on-request";
  /**
   * Whether this chat's side panel shows, when a host decides it rather than the thread's own
   * dock flag (Synara Infinity's inspector: open and this pane selected).
   */
  rightDockOpen?: boolean;
}

function countTaskIdsOutside(
  taskIds: ReadonlyArray<string> | undefined,
  excluded: ReadonlyArray<string>,
): number {
  if (!taskIds) return 0;
  const excludedIds = new Set(excluded);
  return taskIds.filter((taskId) => !excludedIds.has(taskId)).length;
}

// V8 shares a render's closure context, so memoized command handlers in ChatView can pin prior transcripts across switches.
function useChatThreadActions(
  activeSplitView: SplitView | null,
  projectId: ProjectId | null,
  navigate: ReturnType<typeof useNavigate>,
  t: ReturnType<typeof useTranslation>["t"],
) {
  const { handleNewThread } = useHandleNewThread();
  const { handleNewChat } = useHandleNewChat();
  const removeThreadFromSplitViews = useSplitViewStore((store) => store.removeThreadFromSplitViews);
  const deletePlaceholderTerminalThread = useCallback(
    async (terminalThreadId: ThreadId) => {
      const api = readNativeApi();
      if (!api) return;
      // Body in a nested function: React Compiler's BuildHIR cannot lower value blocks (?., ??, ternary) directly inside a `try` and bails out.
      const deleteEmptyTerminalThread = async () => {
        await api.orchestration.dispatchCommand({
          type: "thread.delete",
          commandId: newCommandId(),
          threadId: terminalThreadId,
        });
        void reconcileDeletedThreadFromClient({
          threadId: terminalThreadId,
          removeDeletedThreadFromClientState:
            useStore.getState().removeDeletedThreadFromClientState,
        });
        useComposerDraftStore.getState().clearDraftThread(terminalThreadId);
        useTerminalStateStore.getState().clearTerminalState(terminalThreadId);
        removeThreadFromSplitViews(terminalThreadId);
        if (activeSplitView) {
          const nextSplitView = useSplitViewStore.getState().splitViewsById[activeSplitView.id];
          const nextThreadId = nextSplitView
            ? resolveSplitViewFocusedThreadId(nextSplitView)
            : null;
          if (nextSplitView && nextThreadId) {
            await navigate({
              to: "/$threadId",
              params: { threadId: nextThreadId },
              replace: true,
              search: () => ({ splitViewId: nextSplitView.id }),
            });
            return;
          }
        }
        await handleNewChat();
      };

      try {
        await deleteEmptyTerminalThread();
      } catch (error) {
        console.error("Failed to delete empty terminal thread after closing its last terminal", {
          threadId: terminalThreadId,
          error,
        });
      }
    },
    [activeSplitView, handleNewChat, navigate, removeThreadFromSplitViews],
  );
  const handleClearConversation = useCallback(async () => {
    if (!projectId) {
      toastManager.add({
        type: "warning",
        title: t("chat:clearIsUnavailable"),
        description: t("chat:openAProjectBeforeStartingAFreshThread"),
      });
      return;
    }
    await handleNewThread(projectId, { entryPoint: "chat" });
  }, [projectId, handleNewThread, t]);
  return { deletePlaceholderTerminalThread, handleClearConversation, handleNewThread };
}

// V8 shares a render scope across callbacks. Keeping focus callbacks here prevents them from chaining old ChatView transcripts.
function useComposerFocus(
  composerEditorRef: ChatComposerDraftController["composerEditorRef"],
  isComposerEditorDisabled: boolean,
) {
  const pendingComposerFocusRef = useRef(false);
  const resolveComposerFocusTarget = useCallback(() => {
    const focused = document.activeElement;
    if (
      focused instanceof HTMLElement &&
      focused.closest('[role="menu"], [role="listbox"], [role="dialog"], [aria-expanded="true"]')
    ) {
      return "owned-elsewhere" as const;
    }
    // Never ask the renderer to focus while another app owns the desktop; on macOS that can activate Synara and switch Spaces.
    const editor = composerEditorRef.current;
    if (
      !editor ||
      !canApplyComposerFocus({
        windowHasFocus: document.hasFocus(),
        editorAvailable: true,
        editorDisabled: isComposerEditorDisabled,
      })
    ) {
      return null;
    }
    return editor;
  }, [composerEditorRef, isComposerEditorDisabled]);
  const focusComposer = useCallback(() => {
    const target = resolveComposerFocusTarget();
    if (target === "owned-elsewhere") {
      pendingComposerFocusRef.current = false;
      return;
    }
    if (!target) {
      pendingComposerFocusRef.current = true;
      return;
    }
    pendingComposerFocusRef.current = false;
    target.focusAtEnd();
  }, [pendingComposerFocusRef, resolveComposerFocusTarget]);
  const toggleComposerFocus = useCallback(() => {
    const editor = composerEditorRef.current;
    if (editor?.isFocused()) {
      pendingComposerFocusRef.current = false;
      editor.blur();
      return;
    }
    focusComposer();
  }, [composerEditorRef, pendingComposerFocusRef, focusComposer]);
  const scheduleComposerFocus = useCallback(() => {
    pendingComposerFocusRef.current = true;
    window.requestAnimationFrame(() => {
      focusComposer();
    });
  }, [pendingComposerFocusRef, focusComposer]);
  return {
    pendingComposerFocusRef,
    resolveComposerFocusTarget,
    focusComposer,
    toggleComposerFocus,
    scheduleComposerFocus,
  };
}

export default function ChatView({
  threadId,
  hideHeader: hideHeaderProp,
  paneScopeId: paneScopeIdProp,
  surfaceMode: surfaceModeProp,
  presentationMode: presentationModeProp,
  isFocusedPane: isFocusedPaneProp,
  panelState,
  onToggleDiffPanel,
  onToggleRightDock,
  onToggleDockTerminal,
  onToggleBrowserPanel,
  onToggleDevicePanel,
  onOpenBrowserUrl,
  onOpenTurnDiffPanel,
  onSplitSurface,
  viewModeAction: viewModeActionProp,
  onCloseThreadPane,
  onOpenLinkedThread,
  openHubWorkerThreadId,
  renderTranscript,
  renderPendingApproval,
  renderHubApprovals,
  composerPlaceholder,
  composerStatusTarget: composerStatusTargetProp,
  composerReply,
  mateEngine,
  paneChrome: paneChromeProp,
  composerFocus: composerFocusProp,
  rightDockOpen: rightDockOpenProp,
}: ChatViewProps) {
  const { t } = useTranslation();

  // An AssignmentPattern in the parameter list makes React Compiler silently bail on this whole component; see chatHotPath.compiler.test.ts.
  const paneScopeId = paneScopeIdProp ?? SINGLE_CHAT_PANE_SCOPE_ID;
  const hideHeader = hideHeaderProp ?? false;
  const surfaceMode = surfaceModeProp ?? "single";
  const presentationMode = presentationModeProp ?? "default";
  const isFocusedPane = isFocusedPaneProp ?? true;
  const viewModeAction = viewModeActionProp ?? null;
  const composerStatusInBar = composerStatusTargetProp !== undefined;
  const isMateChat = renderTranscript !== undefined;
  const composerStatusTarget = composerStatusTargetProp ?? null;
  const paneChrome = paneChromeProp ?? null;
  const composerFocusOnRequest = composerFocusProp === "on-request";
  // The header sits at the window's top edge unless it is the editor rail's or a canvas pane's.
  const headerAtWindowEdge = presentationMode !== "editor" && paneChrome === null;
  const markThreadVisited = useStore((store) => store.markThreadVisited);
  const syncServerShellSnapshot = useStore((store) => store.syncServerShellSnapshot);
  const setStoreThreadError = useStore((store) => store.setError);
  const setStoreThreadWorkspace = useStore((store) => store.setThreadWorkspace);
  const { settings, updateSettings } = useAppSettings();
  const newChatDefault = useNewChatDefault(settings);
  const assistantDeliveryMode = resolveAssistantDeliveryMode(settings);
  const desktopTopBarTrafficLightGutterClassName = useDesktopTopBarTrafficLightGutterClassName();
  const desktopTopBarWindowControlsGutterClassName =
    useDesktopTopBarWindowControlsGutterClassName();
  const setComposerDraftModelSelectionAndSticky = useComposerDraftStore(
    (store) => store.setModelSelectionAndSticky,
  );
  const timestampFormat = settings.timestampFormat;
  const {
    overlayRef: composerOverlayRef,
    overlayHeightPx: composerOverlayHeightPx,
    overlayBottomClearancePx: composerOverlayBottomClearancePx,
  } = useComposerOverlayHeight();
  const composerTranscriptInsetPx = composerTranscriptBottomInsetPx(composerOverlayHeightPx);
  const navigate = useNavigate();
  const designCanvasAccess = useDesignCanvasAccess();
  const { continueThreadHandoff, createThreadHandoff } = useThreadHandoff();
  const rawSearch = useDiffRouteSearch();
  const activeSplitView = useSplitViewStore(
    useMemo(() => selectSplitView(rawSearch.splitViewId ?? null), [rawSearch.splitViewId]),
  );
  const { resolvedTheme } = useTheme();
  const queryClient = useQueryClient();
  const createWorktreeMutation = useMutation(
    gitCreateDetachedWorktreeMutationOptions({ queryClient }),
  );
  const isEditorRail = presentationMode === "editor";
  const environmentEnabled = !isEditorRail && !hideHeader;
  const isInactiveSplitPane = surfaceMode === "split" && !isFocusedPane;
  const draftState = useChatComposerDraft({ threadId });
  const {
    composerDraft,
    prompt,
    composerImages,
    composerFiles,
    composerAssistantSelections,
    composerBrowserAnnotations,
    composerFileComments,
    composerTerminalContexts,
    composerPastedTexts,
    composerPullRequestContexts,
    composerSkills,
    composerMentions,
    queuedComposerTurns,
    composerSendState,
    nonPersistedComposerImageIds,
    durablyPersistedComposerImageIds,
    setComposerDraftPrompt,
    setComposerDraftPromptHistorySavedDraft,
    restoreComposerDraftPromptHistorySavedDraft,
    setComposerDraftModelSelection,
    setComposerDraftProviderModelOptions,
    setComposerDraftRuntimeMode,
    setComposerDraftInteractionMode,
    setComposerDraftComputerControlMode,
    setComposerDraftComputerControl,
    insertQueuedComposerTurn,
    removeQueuedComposerTurnFromDraft,
    removeComposerDraftFile,
    addComposerDraftBrowserAnnotations,
    insertComposerDraftTerminalContext,
    addComposerDraftPastedTexts,
    setComposerDraftTerminalContexts,
    clearComposerDraftContent,
    setDraftThreadContext,
    getDraftThreadByProjectId,
    getDraftThread,
    setProjectDraftThreadId,
    clearProjectDraftThreadId,
    promptRef,
    composerAssistantSelectionsRef,
    composerCursor,
    setComposerCursor,
    composerTrigger,
    setComposerTrigger,
    composerEditorRef,
    promptHistoryNavigationRef,
    applyingPromptHistoryNavigationRef,
    expectedPromptHistoryPromptRef,
    promptHistoryAppliedPromptRef,
    composerImagesRef,
    composerFilesRef,
    restoredQueuedSourceProposedPlanRef,
    setRestoredQueuedSourceProposedPlan,
    setPrompt,
    discardPromptHistoryNavigationForComposerMutation,
    addComposerImagesToDraft,
    addComposerFilesToDraft,
    addComposerAssistantSelectionToDraft,
    addComposerTerminalContextsToDraft,
    addComposerPastedTextsToDraft,
    addComposerFileCommentToDraft,
    removeComposerImageFromDraft,
    clearComposerAssistantSelectionsFromDraft,
    clearComposerFileCommentsFromDraft,
    removeComposerTerminalContextFromDraft,
    removeComposerPastedTextFromDraft,
    addComposerPullRequestContextsToDraft,
    removeComposerPullRequestContextFromDraft,
    removeComposerBrowserAnnotationFromDraft,
    showComposerPastedTextInField,
  } = draftState;
  const draftThread = useComposerDraftStore(
    (store) => store.draftThreadsByThreadId[threadId] ?? null,
  );
  const hasTemporaryThreadMarker = useTemporaryThreadStore((store) =>
    threadId ? store.temporaryThreadIds[threadId] === true : false,
  );
  const markTemporaryThread = useTemporaryThreadStore((store) => store.markTemporaryThread);
  const clearTemporaryThread = useTemporaryThreadStore((store) => store.clearTemporaryThread);
  const markWorkflowRunPaused = useWorkflowRunUiStore((store) => store.markPaused);
  const markWorkflowRunDismissed = useWorkflowRunUiStore((store) => store.markDismissed);
  const serverThread = useStore(useMemo(() => createThreadSelector(threadId), [threadId]));
  const threadDetailSyncState = useStore((state) =>
    threadId ? (state.threadDetailSyncById?.[threadId] ?? null) : null,
  );
  const crossTaskSourceThreadId =
    serverThread?.creationSource && serverThread.sourceThreadId
      ? serverThread.sourceThreadId
      : null;
  const crossTaskSourceThread = useStore((state) =>
    crossTaskSourceThreadId ? (state.threadShellById?.[crossTaskSourceThreadId] ?? null) : null,
  );
  // Read outside the memo: an in-memo optional-chained read mismatches the deps and makes React Compiler skip the component.
  const crossTaskSourceProvider = crossTaskSourceThread?.modelSelection.provider ?? null;
  const crossTaskOrigin = useMemo(
    () =>
      crossTaskSourceThreadId
        ? {
            sourceThreadId: crossTaskSourceThreadId,
            sourceProvider: crossTaskSourceProvider,
          }
        : null,
    [crossTaskSourceProvider, crossTaskSourceThreadId],
  );
  const forkSourceThreadId = serverThread?.sidechatSourceThreadId
    ? null
    : (serverThread?.forkSourceThreadId ?? null);
  const forkSourceTitle = useStore((state) =>
    forkSourceThreadId ? (state.threadShellById?.[forkSourceThreadId]?.title ?? null) : null,
  );
  const forkSource = useMemo(
    () =>
      forkSourceThreadId
        ? {
            sourceThreadId: forkSourceThreadId,
            sourceTitle: forkSourceTitle ?? "chat",
          }
        : null,
    [forkSourceTitle, forkSourceThreadId],
  );
  const fallbackDraftProjectId = draftThread?.projectId ?? null;
  const fallbackDraftProject = useStore(
    useMemo(() => createProjectSelector(fallbackDraftProjectId), [fallbackDraftProjectId]),
  );
  const draftFallbackModelSelection = useMemo<ModelSelection>(
    () =>
      resolveDraftFallbackModelSelection({
        projectDefault: fallbackDraftProject?.defaultModelSelection,
        newChatDefault,
      }),
    [fallbackDraftProject?.defaultModelSelection, newChatDefault],
  );

  const [isDragOverComposer, setIsDragOverComposer] = useState(false);
  const { expandedImage, setExpandedImage, closeExpandedImage, navigateExpandedImage } =
    useExpandedImagePreview();

  const [localDraftErrorsByThreadId, setLocalDraftErrorsByThreadId] = useState<
    Record<ThreadId, string | null>
  >({});

  const [isRevertingCheckpoint, setIsRevertingCheckpoint] = useState(false);
  const [pendingFileUndo, setPendingFileUndo] = useState<PendingFileUndo | null>(null);

  const [planSidebarOpen, setPlanSidebarOpen] = useState(false);
  const [isComposerFooterCompact, setIsComposerFooterCompact] = useState(false);
  const [composerFooterTier, setComposerFooterTier] = useState(0);
  const composerFooterTierRef = useRef(0);
  const composerFooterDemotionWidthsRef = useRef<ReadonlyArray<number | undefined>>([]);
  const composerFooterLayoutSyncRef = useRef<(() => void) | null>(null);

  const [composerCommandPicker, setComposerCommandPicker] = useState<
    null | "fork-target" | "review-target"
  >(null);
  const [isComposerExtrasPanelOpen, setIsComposerExtrasPanelOpen] = useState(false);
  const planSidebarDismissedForTurnRef = useRef<string | null>(null);
  const planSidebarOpenOnNextThreadRef = useRef(false);
  const [composerHighlightedItemId, setComposerHighlightedItemId] = useState<string | null>(null);
  const [pullRequestDialogState, setPullRequestDialogState] = useState<
    (PullRequestDialogState & { threadId: ThreadId }) | null
  >(null);

  const [dismissedProviderHealthBannerKeys, setDismissedProviderHealthBannerKeys] = useLocalStorage(
    DISMISSED_PROVIDER_HEALTH_BANNERS_KEY,
    EMPTY_DISMISSED_PROVIDER_HEALTH_BANNERS,
    DismissedProviderHealthBannersSchema,
  );
  const [dismissedRateLimitBannerKey, setDismissedRateLimitBannerKey] = useState<string | null>(
    null,
  );
  const [collapsedUsageLimitCardKey, setCollapsedUsageLimitCardKey] = useState<string | null>(null);
  const [collapsedPendingUserInputKey, setCollapsedPendingUserInputKey] = useState<string | null>(
    null,
  );
  const [dismissedClaudeSwitchKey, setDismissedClaudeSwitchKey] = useState<string | null>(null);
  const [submittedClaudeSwitchKey, setSubmittedClaudeSwitchKey] = useState<string | null>(null);
  const [isModelPickerOpen, setIsModelPickerOpen] = useState(false);
  const [isTraitsPickerOpen, setIsTraitsPickerOpen] = useState(false);
  const legendListRef = useRef<LegendListRef | null>(null);
  const timelineControllerRef = useRef<MessagesTimelineController | null>(null);
  const [threadFindOpen, setThreadFindOpen] = useState(false);
  const [threadFindFocusNonce, setThreadFindFocusNonce] = useState(0);
  const [threadFindHighlightStore] = useState(() => createThreadFindHighlightStore());
  const handleThreadFindJump = (match: ThreadFindMatch) => {
    if (renderTranscript) {
      flashMessageRow(match.messageId);
      return;
    }
    timelineControllerRef.current?.scrollToMessage(match.messageId, {
      ...(match.segmentIndex === undefined ? {} : { segmentIndex: match.segmentIndex }),
      fineScrollFind: true,
    });
  };
  const handleThreadFindActiveMatchChange = (match: ThreadFindMatch | null) => {
    threadFindHighlightStore.setActiveMatch(match);
    timelineControllerRef.current?.setActiveFindMatch(match);
  };

  useEffect(() => {
    const settle = window.setTimeout(() => {
      setComposerCommandPicker(null);
      setIsComposerExtrasPanelOpen(false);
      setIsModelPickerOpen(false);
      setIsTraitsPickerOpen(false);
      setThreadFindOpen(false);
      threadFindHighlightStore.set(null);
    }, 0);
    return () => window.clearTimeout(settle);
  }, [
    setComposerCommandPicker,
    setIsComposerExtrasPanelOpen,
    setIsModelPickerOpen,
    setIsTraitsPickerOpen,
    setThreadFindOpen,
    threadId,
    threadFindHighlightStore,
  ]);

  const composerFormRef = useRef<HTMLFormElement>(null);
  const composerStatusRowRef = useRef<HTMLDivElement>(null);
  const commitAndPushTriggerRef = useRef<(() => void) | null>(null);
  const onRegisterCommitAndPushTrigger = useCallback(
    (trigger: (() => void) | null) => {
      commitAndPushTriggerRef.current = trigger;
    },
    [commitAndPushTriggerRef],
  );

  const composerFormHeightRef = useRef(0);

  const composerSelectLockRef = useRef(false);
  const composerMenuOpenRef = useRef(false);
  const composerMenuItemsRef = useRef<ComposerCommandItem[]>([]);

  const activeComposerMenuItemRef = useRef<ComposerCommandItem | null>(null);
  const localDirectoryMenuRef = useRef<ComposerLocalDirectoryMenuHandle | null>(null);

  const sendInFlightRef = useMemo(() => ({ threadId, current: false }), [threadId]);
  const sendPreflightInFlightRef = useRef(false);
  const dragDepthRef = useRef(0);
  const terminalOpenByThreadRef = useRef<Record<string, boolean>>({});
  const activatedThreadIdRef = useRef<ThreadId | null>(null);

  const localDraftError = serverThread ? null : (localDraftErrorsByThreadId[threadId] ?? null);
  const localDraftThread = useMemo(
    () =>
      draftThread
        ? buildLocalDraftThread(threadId, draftThread, draftFallbackModelSelection, localDraftError)
        : undefined,
    [draftThread, draftFallbackModelSelection, localDraftError, threadId],
  );
  const activeThread = serverThread ?? localDraftThread;
  useThreadComputerStateSeed(threadId);
  const computerAvailability = useThreadComputerAvailability(threadId);
  const computerControlGeneration =
    useThreadComputerControlGeneration(threadId) ?? composerDraft.computerControlGeneration ?? 0;
  const computerControlAvailable = computerAvailability?.kind === "available";
  const [activeThreadBranchAtActivation, setActiveThreadBranchAtActivation] = useState<{
    threadId: ThreadId;
    branch: string | null;
    isSettled: boolean;
  } | null>(null);
  const [
    settledThreadBranchWarningDismissedThreadId,
    setSettledThreadBranchWarningDismissedThreadId,
  ] = useState<ThreadId | null>(null);
  const pendingThreadBranchActivationRef = useRef<{
    threadId: ThreadId;
    branch: string | null;
    isSettled: boolean;
  } | null>(null);
  useEffect(() => {
    if (!activeThread || activeThreadBranchAtActivation?.threadId === activeThread.id) {
      return;
    }
    // Stored post-paint: writing on the activating commit would re-render the whole chat before first paint; the ref keeps the first capture.
    if (pendingThreadBranchActivationRef.current?.threadId !== activeThread.id) {
      pendingThreadBranchActivationRef.current = {
        threadId: activeThread.id,
        branch: activeThread.branch,
        isSettled: activeThread.settledAt != null,
      };
    }
    const activation = pendingThreadBranchActivationRef.current;
    const settle = window.setTimeout(() => {
      setActiveThreadBranchAtActivation(activation);
      setSettledThreadBranchWarningDismissedThreadId(null);
    }, 0);
    return () => window.clearTimeout(settle);
  }, [
    setActiveThreadBranchAtActivation,
    setSettledThreadBranchWarningDismissedThreadId,
    pendingThreadBranchActivationRef,
    activeThread,
    activeThreadBranchAtActivation?.threadId,
  ]);
  const settledThreadBranchAtActivation =
    activeThreadBranchAtActivation !== null &&
    activeThreadBranchAtActivation.threadId === activeThread?.id &&
    activeThreadBranchAtActivation.isSettled
      ? activeThreadBranchAtActivation.branch
      : activeThread?.branch;
  useEffect(() => {
    if (
      !pendingFileUndo ||
      !hasFileUndoSettled({ pending: pendingFileUndo, thread: activeThread ?? null })
    ) {
      return;
    }
    const settle = window.setTimeout(() => {
      setPendingFileUndo(null);
      setIsRevertingCheckpoint(false);
    }, 0);
    return () => window.clearTimeout(settle);
  }, [setIsRevertingCheckpoint, setPendingFileUndo, activeThread, pendingFileUndo]);
  const [runtimeModeAcknowledgement, setRuntimeModeAcknowledgement] = useState<{
    threadId: ThreadId;
    baseMode: RuntimeMode;
    baseUpdatedAt: string;
    mode: RuntimeMode;
  } | null>(null);
  const serverRuntimeMode = serverThread?.runtimeMode;
  const serverThreadUpdatedAt = serverThread?.updatedAt;
  const acknowledgeRuntimeModeChange = useCallback(
    (mode: RuntimeMode) => {
      if (serverRuntimeMode === undefined || serverThreadUpdatedAt === undefined) return;
      setRuntimeModeAcknowledgement({
        threadId,
        baseMode: serverRuntimeMode,
        baseUpdatedAt: serverThreadUpdatedAt,
        mode,
      });
    },
    [serverRuntimeMode, serverThreadUpdatedAt, threadId],
  );
  const acknowledgedRuntimeMode =
    runtimeModeAcknowledgement?.threadId === threadId &&
    runtimeModeAcknowledgement.baseMode === serverRuntimeMode &&
    runtimeModeAcknowledgement.baseUpdatedAt === serverThreadUpdatedAt
      ? runtimeModeAcknowledgement.mode
      : serverRuntimeMode;
  const runtimeMode =
    acknowledgedRuntimeMode ??
    composerDraft.runtimeMode ??
    activeThread?.runtimeMode ??
    DEFAULT_RUNTIME_MODE;

  const interactionMode =
    composerDraft.interactionMode ?? activeThread?.interactionMode ?? DEFAULT_INTERACTION_MODE;
  const isServerThread = serverThread !== undefined;
  const isLocalDraftThread = !isServerThread && localDraftThread !== undefined;
  const canCheckoutPullRequestIntoThread = isLocalDraftThread;
  const diffOpen = rawSearch.panel === "diff";
  const browserOpen = rawSearch.panel === "browser";
  const resolvedDiffOpen = panelState ? panelState.panel === "diff" : diffOpen;
  const onRespondToAsyncUserInput = useAsyncUserInputResponse(threadId);
  const activeThreadId = activeThread?.id ?? null;
  const activeLatestTurn = activeThread?.latestTurn ?? null;
  // Read once so memos depend on the turn id; a `foo?.bar` read inside a memo makes React Compiler infer `foo` and bail out.
  const activeLatestTurnId = activeLatestTurn?.turnId ?? null;
  const activeLatestTurnState = activeLatestTurn?.state ?? null;
  const isNativeSubagentMessagingUnavailable = Boolean(
    activeThread &&
    (activeThread.creationSource === "provider_native" ||
      activeThread.id.startsWith("subagent:")) &&
    ((activeThread.session?.provider ?? activeThread.modelSelection.provider) === "codex" ||
      activeThread.session?.status !== "running" ||
      activeThread.session.activeTurnId === null ||
      activeLatestTurnState !== "running" ||
      activeLatestTurnId !== activeThread.session.activeTurnId),
  );
  const threadActivities = activeThread?.activities ?? EMPTY_ACTIVITIES;
  const {
    settled: latestTurnSettled,
    live: latestTurnLive,
    activeTurnId: activeTurnIdForTranscript,
    workStartedAt: activeWorkStartedAt,
  } = deriveLatestTurnLiveness({
    latestTurn: activeLatestTurn,
    messages: activeThread?.messages ?? EMPTY_MESSAGES,
    activities: threadActivities,
    session: activeThread?.session ?? null,
  });
  const activeContextWindowState = useMemo(
    () => deriveLatestContextWindowState(threadActivities),
    [threadActivities],
  );
  const activeContextWindow = activeContextWindowState.snapshot;
  const activeCumulativeCostUsd = useMemo(
    () => deriveCumulativeCostUsd(threadActivities),
    [threadActivities],
  );
  const threadProvider = activeThread?.session?.provider ?? activeThread?.modelSelection.provider;
  const quotaInstanceId =
    activeThread?.session?.providerInstanceId ??
    activeThread?.modelSelection.instanceId ??
    threadProvider;
  const activeRateLimitStatus = useRateLimitStatus(
    threadActivities,
    threadProvider,
    quotaInstanceId,
  );
  const enabledRateLimitStatus =
    activeRateLimitStatus?.status === "allowed_warning" && !settings.showRateLimitWarnings
      ? null
      : activeRateLimitStatus;
  const activeRateLimitBannerDismissalKey = useMemo(
    () => getRateLimitBannerDismissalKey(activeRateLimitStatus, activeThread?.id ?? null),
    [activeRateLimitStatus, activeThread?.id],
  );
  const visibleActiveRateLimitStatus =
    activeRateLimitBannerDismissalKey === dismissedRateLimitBannerKey
      ? null
      : enabledRateLimitStatus;
  const activeProjectId = activeThread?.projectId ?? draftThread?.projectId ?? null;
  const activeProject = useStore(
    useMemo(() => createProjectSelector(activeProjectId), [activeProjectId]),
  );
  const { deletePlaceholderTerminalThread, handleClearConversation, handleNewThread } =
    useChatThreadActions(activeSplitView, activeProject?.id ?? null, navigate, t);
  const {
    terminalState,
    terminalFocusRequestId,
    requestTerminalFocus,
    terminalWorkspaceOpen,
    terminalWorkspaceTerminalTabActive,
    terminalWorkspaceChatTabActive,
    setTerminalOpen,
    setTerminalPresentationMode,
    setTerminalWorkspaceLayout,
    setTerminalWorkspaceTab,
    setTerminalMetadataInStore: storeSetTerminalMetadata,
    setTerminalActivityInStore: storeSetTerminalActivity,
    openChatThreadPageInStore: storeOpenChatThreadPage,
    openTerminalThreadPageInStore: storeOpenTerminalThreadPage,
    toggleTerminalVisibility,
    createTerminalFromShortcut,
    openNewFullWidthTerminal,
    closeTerminal,
    handleTerminalSessionExited,
    closeActiveWorkspaceView,
  } = useChatTerminalController({
    threadId,
    activeThreadId,
    activeThread,
    activeProjectPresent: activeProject !== undefined,
    isFocusedPane,
    isServerThread,
    confirmTerminalClose: settings.confirmTerminalTabClose,
    onDeletePlaceholderThread: deletePlaceholderTerminalThread,
  });
  const localProjectInstructions = useProjectInstructionsStore((state) =>
    activeProjectId ? (state.instructionsByProjectId[activeProjectId] ?? "") : "",
  );
  const setProjectInstructions = useProjectInstructionsStore((state) => state.setInstructions);
  const serverProjectInstructions = useProjectInstructionsSource(activeProjectId ?? null);
  const projectInstructions = serverProjectInstructions.serverBacked
    ? serverProjectInstructions.instructions
    : localProjectInstructions;
  const homeDir = useWorkspacePathsStore((state) => state.homeDir);
  const chatWorkspaceRoot = useWorkspacePathsStore((state) => state.chatWorkspaceRoot);
  const studioWorkspaceRoot = useWorkspacePathsStore((state) => state.studioWorkspaceRoot);
  const groupsWorkspaceRoot = useWorkspacePathsStore((state) => state.groupsWorkspaceRoot);
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const isHomeChatContainer = isHomeChatContainerProject(activeProject, {
    homeDir,
    chatWorkspaceRoot,
  });
  const isGroupContainer = isGroupContainerProject(activeProject, {
    homeDir,
    chatWorkspaceRoot,
    studioWorkspaceRoot,
    groupsWorkspaceRoot,
  });
  const isMateHub = useIsMateProject(activeProject?.id);
  const isContainerLandingProject = isHomeChatContainer || isGroupContainer;
  const activeProjectDisplayName = isHomeChatContainer
    ? activeProject?.folderName
    : activeProject?.name;
  const isChatProject = isContainerLandingProject;
  const activeProjectScripts =
    activeProject?.kind === "project" ? activeProject.scripts : undefined;
  // Read once so the memo depends on two fields; the thread object changes identity with every streamed token.
  const activeThreadParentId = activeThread?.parentThreadId ?? null;
  const lineageThreadId = activeThreadParentId ? activeThreadId : null;
  const threadLineageThreads = useStore(
    useMemo(() => createThreadLineageSelector(lineageThreadId), [lineageThreadId]),
  );
  const threadBreadcrumbs = useMemo(
    () =>
      buildThreadBreadcrumbs(
        threadLineageThreads,
        activeThreadId ? { id: activeThreadId, parentThreadId: activeThreadParentId } : null,
      ),
    [activeThreadId, activeThreadParentId, threadLineageThreads],
  );
  const resolvedThreadEnvMode = isGroupContainer
    ? "local"
    : isServerThread
      ? (activeThread?.envMode ?? null)
      : (draftThread?.envMode ?? null);
  const resolvedThreadWorktreePath = isGroupContainer
    ? null
    : isServerThread
      ? (activeThread?.worktreePath ?? null)
      : (draftThread?.worktreePath ?? null);
  const resolvedThreadWorkingDirectory = isServerThread
    ? (activeThread?.workingDirectory ?? null)
    : (draftThread?.workingDirectory ?? null);
  const diffEnvironmentState = resolveDiffEnvironmentState({
    projectCwd: activeProject?.cwd ?? null,
    envMode: resolvedThreadEnvMode,
    worktreePath: resolvedThreadWorktreePath,
  });
  const diffEnvironmentPending = diffEnvironmentState.pending;
  const diffDisabledReason = diffEnvironmentState.disabledReason;
  const repoDiffBadgeRefreshIntervalMs =
    isFocusedPane && latestTurnLive && !diffEnvironmentPending && !resolvedDiffOpen
      ? GIT_WORKING_TREE_DIFF_LIVE_REFETCH_INTERVAL_MS
      : false;
  const activeThreadAssociatedWorktree = useMemo(
    () =>
      deriveAssociatedWorktreeMetadata({
        branch: activeThread?.branch ?? null,
        worktreePath: activeThread?.worktreePath ?? null,
        ...(activeThread?.associatedWorktreePath !== undefined
          ? { associatedWorktreePath: activeThread.associatedWorktreePath }
          : {}),
        ...(activeThread?.associatedWorktreeBranch !== undefined
          ? { associatedWorktreeBranch: activeThread.associatedWorktreeBranch }
          : {}),
        ...(activeThread?.associatedWorktreeRef !== undefined
          ? { associatedWorktreeRef: activeThread.associatedWorktreeRef }
          : {}),
      }),
    [activeThread],
  );

  const openPullRequestDialog = useCallback(
    (reference?: string) => {
      if (!canCheckoutPullRequestIntoThread) {
        return;
      }
      setPullRequestDialogState({
        threadId,
        initialReference: reference ?? null,
        key: Date.now(),
      });
      setComposerHighlightedItemId(null);
    },
    [
      setComposerHighlightedItemId,
      setPullRequestDialogState,
      canCheckoutPullRequestIntoThread,
      threadId,
    ],
  );

  const closePullRequestDialog = useCallback(() => {
    setPullRequestDialogState(null);
  }, [setPullRequestDialogState]);

  const openOrReuseProjectDraftThread = useCallback(
    async (input: {
      branch: string;
      worktreePath: string | null;
      envMode: DraftThreadEnvMode;
      lastKnownPr?: Thread["lastKnownPr"];
    }) => {
      if (!activeProject) {
        throw new Error("No active project is available for this pull request.");
      }
      const draftThreadContext = {
        branch: input.branch,
        worktreePath: input.worktreePath,
        envMode: input.envMode,
        ...(input.lastKnownPr !== undefined ? { lastKnownPr: input.lastKnownPr } : {}),
      };
      const storedDraftThread = getDraftThreadByProjectId(activeProject.id);
      if (storedDraftThread) {
        setDraftThreadContext(storedDraftThread.threadId, draftThreadContext);
        setProjectDraftThreadId(activeProject.id, storedDraftThread.threadId, draftThreadContext);
        if (storedDraftThread.threadId !== threadId) {
          await navigate({
            to: "/$threadId",
            params: { threadId: storedDraftThread.threadId },
          });
        }
        return;
      }

      const activeDraftThread = getDraftThread(threadId);
      if (
        !isServerThread &&
        activeDraftThread?.projectId === activeProject.id &&
        activeDraftThread.entryPoint === "chat"
      ) {
        setDraftThreadContext(threadId, draftThreadContext);
        setProjectDraftThreadId(activeProject.id, threadId, draftThreadContext);
        return;
      }

      clearProjectDraftThreadId(activeProject.id);
      const nextThreadId = newThreadId();
      setProjectDraftThreadId(activeProject.id, nextThreadId, {
        ...draftThreadContext,
        createdAt: new Date().toISOString(),
        runtimeMode: resolveNewThreadRuntimeMode(),
        interactionMode: DEFAULT_INTERACTION_MODE,
      });
      await navigate({
        to: "/$threadId",
        params: { threadId: nextThreadId },
      });
    },
    [
      activeProject,
      clearProjectDraftThreadId,
      getDraftThread,
      getDraftThreadByProjectId,
      isServerThread,
      navigate,
      setDraftThreadContext,
      setProjectDraftThreadId,
      threadId,
    ],
  );

  const handlePreparedPullRequestThread = useCallback(
    async (input: {
      branch: string;
      worktreePath: string | null;
      pullRequest: NonNullable<Thread["lastKnownPr"]>;
    }) => {
      await openOrReuseProjectDraftThread({
        branch: input.branch,
        worktreePath: input.worktreePath,
        envMode: input.worktreePath ? "worktree" : "local",
        lastKnownPr: input.pullRequest,
      });
    },
    [openOrReuseProjectDraftThread],
  );

  const autoReadThreadId = activeThread?.id;
  const activeTurnCompletedAt = activeLatestTurn?.completedAt;
  useEffect(() => {
    if (!autoReadThreadId || isInactiveSplitPane) return;
    if (!latestTurnSettled) return;
    if (!activeTurnCompletedAt) return;
    const turnCompletedAt = Date.parse(activeTurnCompletedAt);
    if (Number.isNaN(turnCompletedAt)) return;
    const visitedAt = getThreadFromState(useStore.getState(), autoReadThreadId)?.lastVisitedAt;
    const lastVisitedAt = visitedAt ? Date.parse(visitedAt) : NaN;
    if (!Number.isNaN(lastVisitedAt) && lastVisitedAt >= turnCompletedAt) return;

    markThreadVisited(autoReadThreadId);
  }, [
    autoReadThreadId,
    activeTurnCompletedAt,
    isInactiveSplitPane,
    latestTurnSettled,
    markThreadVisited,
  ]);

  // Stamp the reminder time rather than now: a client clock behind the server would leave the stamp before it.
  const activeSnoozedUntil = activeThread?.snoozedUntil;
  const activeSnoozeReminderAt = activeThread?.snoozeReminderAt;
  useEffect(() => {
    if (!autoReadThreadId || isInactiveSplitPane || !activeSnoozeReminderAt) return;
    const returned = {
      snoozedUntil: activeSnoozedUntil,
      snoozeReminderAt: activeSnoozeReminderAt,
      lastVisitedAt: getThreadFromState(useStore.getState(), autoReadThreadId)?.lastVisitedAt,
    };
    if (hasUnseenSnoozeReturn(returned))
      markThreadVisited(autoReadThreadId, activeSnoozeReminderAt);
  }, [
    autoReadThreadId,
    isInactiveSplitPane,
    activeSnoozedUntil,
    activeSnoozeReminderAt,
    markThreadVisited,
  ]);

  const { coordinatorThreadIds, summariesByProjectId, summaryFor } = useProjectAgentSummaries();
  const isCoordinatorConversation = Boolean(
    activeThread && coordinatorThreadIds.has(activeThread.id),
  );
  const mateEngineSwitchable =
    mateEngine != null &&
    activeThread != null &&
    canSwitchThreadProviderNow({ thread: activeThread });
  const providerModels = useChatProviderModels({
    threadId,
    activeThread,
    activeProject,
    composerDraft,
    settings,
    newChatDefault,
    resolvedThreadWorktreePath,
    allowProviderHandoff: isServerThread && (!isCoordinatorConversation || mateEngineSwitchable),
  });
  const {
    lockedProvider,
    boundProvider,
    serverConfigQuery,
    selectedProvider,
    providerInstances,
    selectedProviderInstanceId,
    providerModelDiscoveryCwd,
    customModelsByProvider,
    modelOptionsByProvider,
    modelOptionsByProviderInstance,
    loadingModelProviders,
    refreshModels,
    discoveryErrorsByProvider,
    runtimeModelsByProvider,
    runtimeModelsByProviderInstance,
    dynamicAgents,
    selectedProviderRuntimeModelDiscoveryPending,
    composerModelOptions,
    selectedModel,
    selectedRuntimeModel,
    composerProviderState,
    selectedPromptEffort,
    selectedModelSelection,
    providerOptionsForDispatch,
    selectedModelForPickerWithCustomFallback,
    showComposerModelBootstrapSkeleton,
    searchableModelOptions,
  } = providerModels;
  useLiveThreadModelSelection({
    threadId,
    serverModelSelection: mateEngine ? mateEngine.modelSelection : serverThread?.modelSelection,
    composerModelSelection: selectedModelSelection,
    ...(mateEngine ? { sync: mateEngineSync } : {}),
  });
  useDraftProviderPrewarm({
    threadId,
    enabled:
      isLocalDraftThread &&
      (resolvedThreadEnvMode ?? "local") === "local" &&
      resolvedThreadWorktreePath === null &&
      resolvedThreadWorkingDirectory === null,
    projectId: activeProject?.id,
    modelSelection: selectedModelSelection,
    runtimeMode,
    prompt,
  });
  const selectedProviderInstances = useMemo(
    () => providerInstances.filter((instance) => instance.provider === selectedProvider),
    [providerInstances, selectedProvider],
  );
  const selectedProviderInstanceLabel = resolveProviderInstanceLabel(
    selectedProviderInstances,
    selectedProviderInstanceId,
    t,
  );
  const showProviderInstancePicker = shouldShowComposerProviderInstancePicker({
    selectedProviderInstanceId,
    providerInstances: selectedProviderInstances,
  });
  const showExpandedCursorModelVariants = false;
  const composerReferences = useComposerReferences({
    threadId,
    selectedProvider,
    prompt,
    composerSkills,
    composerMentions,
  });
  const {
    selectedComposerSkills,
    selectedComposerMentions,
    updateSelectedComposerSkills,
    updateSelectedComposerMentions,
  } = composerReferences;
  const computerControlMode = resolveComputerInvocationMode({
    messageText: prompt,
    enableComputerControl: resolveComputerControlDefault(settings.computerControlEnabled),
  });
  const enableComputerControl = computerControlMode !== "off";
  const featureFlags = useFeatureFlags();
  const showDebugTaskBanner = import.meta.env.DEV && featureFlags["show-debug-task-banner"];

  const phase = derivePhase(activeThread?.session ?? null);
  const usageLimitInputs = {
    rateLimitStatus: enabledRateLimitStatus,
    recovery: phase !== "running" ? (activeThread?.usageLimitRecovery ?? null) : null,
  };
  const activeUsageLimitCardKey = activeThread
    ? usageLimitCardKey(activeThread.id, usageLimitInputs)
    : null;
  const usageLimitCardOpen =
    activeUsageLimitCardKey !== null && activeUsageLimitCardKey !== collapsedUsageLimitCardKey;
  const isConnecting = phase === "connecting";
  const providerDisplayName =
    PROVIDER_DISPLAY_NAMES[activeThread?.session?.provider ?? selectedProvider];
  const {
    workLogEntries,
    subagentRunThreads,
    backgroundedSubagentToolUseIds,
    subagentTaskEnds,
    subagentRuntimeRetired,
    subagentRunParentId: runningSubagentRunParentId,
    subagentRunLiveTurnId,
    subagentCardScan,
    subagentRootSessionStatus,
    subagentThreadRunRow,
    composerSubagentStripItems,
    subagentRoster,
    stripSourceThreadId,
    workflowRunState,
  } = useChatWorkLog({
    activeThread,
    latestTurnSettled,
    latestTurnLive,
    keepMissingCheckpointNotices: !environmentEnabled,
  });
  const runningSubagentRun = subagentCardScan.latestRunningCard;
  const isSubagentThreadView = Boolean(activeThread?.parentThreadId);
  const runningSubagentTasks = useMemo(
    () =>
      deriveRunningSubagentTasks({
        activities: threadActivities,
        liveTurnId: subagentRunLiveTurnId,
        sessionStatus: subagentRootSessionStatus,
      }),
    [subagentRootSessionStatus, subagentRunLiveTurnId, threadActivities],
  );
  const runningChildParentId = isSessionAliveForSubagents(subagentRootSessionStatus)
    ? runningSubagentRunParentId
    : null;
  const runningChildSourceId = isSubagentThreadView ? activeThreadId : null;
  const runningChildThreadIds = useStore(
    useMemo(
      () => createRunningChildThreadIdsSelector(runningChildParentId, runningChildSourceId),
      [runningChildParentId, runningChildSourceId],
    ),
  );
  const runningAgents = useMemo(
    () =>
      summarizeRunningAgents({
        scan: subagentCardScan,
        tasks: runningSubagentTasks,
        runningChildThreadIds,
        rootThreadId: runningSubagentRunParentId,
        entries: workLogEntries,
        liveTurnId: subagentRunLiveTurnId,
      }),
    [
      runningChildThreadIds,
      runningSubagentRunParentId,
      runningSubagentTasks,
      subagentCardScan,
      subagentRunLiveTurnId,
      workLogEntries,
    ],
  );
  const [openAgentActivityId, setOpenAgentActivityId] = useState<string | null>(null);
  const agentActivityTimelineState = useMemo(
    () => deriveAgentActivityTimelineState(workLogEntries, threadProvider),
    [workLogEntries, threadProvider],
  );
  const openAgentActivityDetail = openAgentActivityId
    ? (agentActivityTimelineState.detailById.get(openAgentActivityId) ?? null)
    : null;
  useEffect(() => {
    const settle = window.setTimeout(() => {
      setOpenAgentActivityId(null);
    }, 0);
    return () => window.clearTimeout(settle);
  }, [setOpenAgentActivityId, activeThread?.id]);
  useEffect(() => {
    if (!openAgentActivityId || agentActivityTimelineState.detailById.has(openAgentActivityId)) {
      return;
    }
    const settle = window.setTimeout(() => {
      setOpenAgentActivityId(null);
    }, 0);
    return () => window.clearTimeout(settle);
  }, [setOpenAgentActivityId, agentActivityTimelineState.detailById, openAgentActivityId]);
  const pendingInteractions = useChatPendingInteractions({
    threadId,
    activeThread,
    runtimeMode,
    promptRef,
    setPrompt,
    setComposerCursor,
    setComposerTrigger,
    setComposerHighlightedItemId,
  });
  const {
    respondingRequestKeys,
    pendingApprovals,
    pendingUserInputs,
    pendingUserInputAnswersByRequestIdRef,
    setPendingUserInputAnswersByRequestId,
    expiredQuestionDrafts,
    activePendingUserInput,
    activePendingUserInputKey,
    activePendingDraftAnswers,
    activePendingQuestionIndex,
    activePendingProgress,
    activePendingQuestion,
    activePendingResolvedAnswers,
    activePendingIsResponding,
    activePendingApproval,
    onRespondToApproval,
    userInputSubmissionVersion,
    onCancelActivePendingUserInput,
    onToggleActivePendingUserInputOption,
    onChangeActivePendingUserInputCustomAnswer,
    onAdvanceActivePendingUserInput,
    onPreviousActivePendingUserInputQuestion,
  } = pendingInteractions;
  const approvalRuleAction = useMateRuleAction(
    threadId,
    activePendingApproval,
    onRespondToApproval,
  );
  const pendingQuestionOpen =
    activePendingUserInputKey !== null &&
    activePendingUserInputKey !== collapsedPendingUserInputKey;
  const activeProposedPlan = useMemo(() => {
    if (!latestTurnSettled) {
      return null;
    }
    return findLatestProposedPlan(
      activeThread?.proposedPlans ?? [],
      activeLatestTurn?.turnId ?? null,
    );
  }, [activeLatestTurn?.turnId, activeThread?.proposedPlans, latestTurnSettled]);
  const sidebarPlanSourceThreadId = !latestTurnSettled
    ? (activeLatestTurn?.sourceProposedPlan?.threadId ?? null)
    : null;
  const sidebarPlanSourceThread = useStore(
    useMemo(() => createThreadSelector(sidebarPlanSourceThreadId), [sidebarPlanSourceThreadId]),
  );
  const activeThreadPlanThreadId = activeThread?.id ?? null;
  const activeThreadPlanProposedPlans = activeThread?.proposedPlans;
  const sidebarPlanSourceThreadPlanId = sidebarPlanSourceThread?.id ?? null;
  const sidebarPlanSourceThreadProposedPlans = sidebarPlanSourceThread?.proposedPlans;
  const sidebarProposedPlan = useMemo(
    () =>
      findSidebarProposedPlan({
        threads: [
          ...(activeThreadPlanThreadId
            ? [
                {
                  id: activeThreadPlanThreadId,
                  proposedPlans: activeThreadPlanProposedPlans ?? [],
                },
              ]
            : []),
          ...(sidebarPlanSourceThreadPlanId &&
          sidebarPlanSourceThreadPlanId !== activeThreadPlanThreadId
            ? [
                {
                  id: sidebarPlanSourceThreadPlanId,
                  proposedPlans: sidebarPlanSourceThreadProposedPlans ?? [],
                },
              ]
            : []),
        ],
        latestTurn: activeLatestTurn,
        latestTurnSettled,
        threadId: activeThreadPlanThreadId,
      }),
    [
      activeLatestTurn,
      activeThreadPlanProposedPlans,
      activeThreadPlanThreadId,
      latestTurnSettled,
      sidebarPlanSourceThreadPlanId,
      sidebarPlanSourceThreadProposedPlans,
    ],
  );
  const planSidebarLabel = sidebarProposedPlan ? t("chat:planDetails") : t("chat:tasks");
  const planSidebarToggleLabel = planSidebarOpen
    ? t("chat:hide2", { value0: planSidebarLabel })
    : planSidebarLabel;
  const planSidebarToggleTitle = t("chat:sidebar", {
    value0: planSidebarOpen ? t("chat:hide") : t("chat:show"),
    value1: planSidebarLabel.toLowerCase(),
  });
  const activeTaskList = useMemo((): ActiveTaskListState | null => {
    if (showDebugTaskBanner) {
      return {
        createdAt: new Date().toISOString(),
        turnId: activeLatestTurn?.turnId ?? null,
        tasks: [
          {
            task: "Inspect banner layout without overlapping transcript text",
            status: "inProgress",
          },
          {
            task: "Confirm compact task banner width",
            status: "pending",
          },
          {
            task: "Verify sidebar task controls",
            status: "completed",
          },
        ],
      };
    }

    // deriveActiveTaskListState falls back to unfinished prior-turn lists, and providers often end a turn without completing every task.
    return latestTurnSettled
      ? null
      : deriveActiveTaskListState(threadActivities, activeLatestTurn?.turnId);
  }, [activeLatestTurn?.turnId, latestTurnSettled, showDebugTaskBanner, threadActivities]);
  const activeBackgroundTasks = useMemo(
    () =>
      latestTurnSettled
        ? null
        : deriveActiveBackgroundTasksState(threadActivities, activeLatestTurn?.turnId ?? undefined),
    [activeLatestTurn?.turnId, latestTurnSettled, threadActivities],
  );

  const showPlanFollowUpPrompt =
    pendingUserInputs.length === 0 &&
    interactionMode === "plan" &&
    latestTurnSettled &&
    hasActionableProposedPlan(activeProposedPlan);

  const localDispatchState = useChatLocalDispatch({
    threadId,
    phase,
    activeLatestTurn,
    activeThread,
    activePendingApproval,
    activePendingUserInput,
  });
  const {
    localDispatch,
    worktreeSetupPendingAction,
    turnTakenOver,
    isSendBusy,
    isAwaitingTurnStart,
    isSettlingTurnDispatch,
    activeWorktreeSetup,
    isPreparingWorktree,
    beginLocalDispatch,
    resetLocalDispatch,
    onResolveWorktreeSetup,
    armLocalDispatchAckFallback,
  } = localDispatchState;
  const hasLiveTurn = phase === "running";
  // Resolve the edit target from raw sequence-ordered messages like the server; createdAt-sorted rows can show the button on a rejected message.
  const editableUserMessageId = useMemo(() => {
    if (!activeThread || !isServerThread) {
      return null;
    }
    const editTarget = resolveLatestTailUserMessageEditTarget({
      messages: activeThread.messages,
      activeTurnId: runningSessionActiveTurnId(activeThread.session),
      failedTailTurn: failedTailTurnHintFor(activeThread.latestTurn),
    });
    return editTarget.editable ? (editTarget.messageId as MessageId) : null;
  }, [activeThread, isServerThread]);
  // Defence in depth: a session stuck at "running" with no turn would swallow queued messages since nothing drains the queue.
  const canQueueFollowUp =
    (hasLiveTurn && activeThread?.session?.activeTurnId != null) ||
    (isAwaitingTurnStart && !isSendBusy);
  const automationState = useChatAutomationSetup({
    threadId,
    hasLiveTurn,
    promptRef,
    setComposerDraftPrompt,
  });
  const {
    automationProjects: threadProjects,
    automationThreads,
    automationData,
    automationDraftForm,
    automationDraftWarnings,
    acknowledgedAutomationWarnings,
    automationDraftOpen,
    setAutomationDraftDialogOpen,
    isAutomationDraftSubmitting,
    setIsAutomationDraftSubmitting,
    automationDraftSubmittingRef,
    pendingAutomationConversation,
    isPendingSetupBubbleId,
    cancelAutomationConversation,
    toggleAutomationWarning,
    updateAutomationDraftForm,
    resetAutomationDraftState,
  } = automationState;
  const isWorking =
    hasLiveTurn || isSendBusy || isConnecting || isRevertingCheckpoint || isAwaitingTurnStart;
  const recoverableTurnId = activeLatestTurnState === "error" ? activeLatestTurnId : null;
  const turnRecoveryDisabled =
    isSendBusy ||
    isConnecting ||
    isWorking ||
    pendingApprovals.length > 0 ||
    pendingUserInputs.length > 0;
  const hasStreamingAssistantText = Boolean(
    activeThread?.messages.findLast((message) => message.role === "assistant" && message.streaming),
  );
  const activeTurnLayoutLive = isWorking || !latestTurnSettled;
  const [keepSettledActiveTurnLayout, setKeepSettledActiveTurnLayout] = useState(false);
  const previousActiveTurnLayoutLiveRef = useRef(activeTurnLayoutLive);
  const previousActiveTurnLayoutKeyRef = useRef<string | null>(null);
  const activeTurnLayoutKey =
    activeThreadId === null ? null : `${activeThreadId}:${activeLatestTurn?.turnId ?? "idle"}`;
  const activeTurnInProgress = activeTurnLayoutLive || keepSettledActiveTurnLayout;
  const isComposerApprovalState = activePendingApproval !== null;
  const isSidechatExpired = Boolean(activeThread?.sidechatExpiredAt);
  const backgroundTaskStopThreadId =
    !environmentEnabled && isServerThread && !isSidechatExpired ? activeThreadId : null;
  const stopBackgroundTask = useStopBackgroundTask(backgroundTaskStopThreadId);
  const isComposerEditorDisabled =
    isConnecting ||
    isComposerApprovalState ||
    isSidechatExpired ||
    isNativeSubagentMessagingUnavailable;
  const canCollapsePastedTextToDraft = shouldEnableComposerPastedTextCollapse({
    isComposerApprovalState,
    hasPendingUserInput: pendingUserInputs.length > 0,
    showPlanFollowUpPrompt,
  });
  const composerFooterHasWideActions = showPlanFollowUpPrompt || activePendingProgress !== null;
  useLayoutEffect(() => {
    if (previousActiveTurnLayoutKeyRef.current !== activeTurnLayoutKey) {
      previousActiveTurnLayoutKeyRef.current = activeTurnLayoutKey;
      previousActiveTurnLayoutLiveRef.current = activeTurnLayoutLive;
      setKeepSettledActiveTurnLayout(false);
      return;
    }

    const shouldStartGrace = shouldStartActiveTurnLayoutGrace({
      previousTurnLayoutLive: previousActiveTurnLayoutLiveRef.current,
      currentTurnLayoutLive: activeTurnLayoutLive,
      latestTurnStartedAt: activeLatestTurn?.startedAt ?? null,
    });
    previousActiveTurnLayoutLiveRef.current = activeTurnLayoutLive;

    if (activeTurnLayoutLive) {
      setKeepSettledActiveTurnLayout(false);
      return;
    }

    if (!shouldStartGrace) {
      return;
    }

    setKeepSettledActiveTurnLayout(true);
    const timeoutId = window.setTimeout(() => {
      setKeepSettledActiveTurnLayout(false);
    }, ACTIVE_TURN_LAYOUT_SETTLE_DELAY_MS);
    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [
    setKeepSettledActiveTurnLayout,
    previousActiveTurnLayoutLiveRef,
    previousActiveTurnLayoutKeyRef,
    activeLatestTurn?.startedAt,
    activeTurnLayoutKey,
    activeTurnLayoutLive,
  ]);

  const { timelineMessages, optimisticUserMessages, setOptimisticUserMessages } =
    useChatTimelineMessages({
      threadId,
      activeThread,
      pendingAutomationConversation,
    });
  const visibleQueuedComposerTurns = useMemo(() => {
    if (optimisticUserMessages.length === 0 || queuedComposerTurns.length === 0) {
      return queuedComposerTurns;
    }
    const optimisticQueueIds = new Set(
      optimisticUserMessages.map((message) => message.queuedTurnId),
    );
    return queuedComposerTurns.filter((turn) => !optimisticQueueIds.has(turn.id));
  }, [optimisticUserMessages, queuedComposerTurns]);
  const promptHistory = useMemo(() => {
    const activeMessages = activeThread?.messages ?? EMPTY_MESSAGES;
    if (optimisticUserMessages.length === 0) {
      return derivePromptHistoryFromMessages(activeMessages);
    }
    const activeMessageIds = new Set(activeMessages.map((message) => message.id));
    const pendingOptimisticMessages = optimisticUserMessages.filter(
      (message) => !activeMessageIds.has(message.id),
    );
    return derivePromptHistoryFromMessages([...activeMessages, ...pendingOptimisticMessages]);
  }, [activeThread?.messages, optimisticUserMessages]);
  const activeGroupSummary = isCoordinatorConversation ? summaryFor(activeThread?.projectId) : null;
  const hubWorkItems = useHubWorkItems(
    isCoordinatorConversation ? (activeThread?.projectId ?? null) : null,
  );
  const hubWorkItemsByMessageId = useMemo(
    () => hubWorkItemsBySourceMessage(hubWorkItems, activeThread?.id),
    [hubWorkItems, activeThread?.id],
  );
  const hubApprovalThreadIds = useMemo(
    () =>
      [
        ...new Set([
          ...(activeGroupSummary?.memberThreadIds ?? []),
          ...hubWorkItems.flatMap((item) => (item.workerThreadId ? [item.workerThreadId] : [])),
        ]),
      ].filter((id) => id !== activeThread?.id),
    [activeGroupSummary?.memberThreadIds, hubWorkItems, activeThread?.id],
  );
  const crossTaskOriginGroupName =
    crossTaskSourceThreadId && coordinatorThreadIds.has(crossTaskSourceThreadId)
      ? (threadProjects.find((project) => project.id === crossTaskSourceThread?.projectId)?.name ??
        null)
      : null;
  const subagentParentThreadId = serverThread?.parentThreadId
    ? (crossTaskSourceThreadId ?? serverThread.parentThreadId)
    : null;
  const subagentParentTitle = crossTaskSourceThread
    ? crossTaskSourceThread.parentThreadId
      ? resolveSubagentPresentationForThread({ thread: crossTaskSourceThread }).primaryLabel
      : crossTaskSourceThread.title
    : null;
  const subagentStartedAt = !subagentParentThreadId
    ? null
    : subagentThreadRunRow?.startedAtMs != null
      ? new Date(subagentThreadRunRow.startedAtMs).toISOString()
      : (serverThread?.messages.find((message) => message.dispatchOrigin === "agent")?.createdAt ??
        serverThread?.createdAt ??
        null);
  const subagentStatusKind = serverThread?.parentThreadId
    ? subagentThreadRunRow
      ? subagentRunPhaseStatusKind(subagentThreadRunRow.phase)
      : latestTurnLive
        ? "running"
        : resolveSubagentThreadStatusKind({
            error: serverThread.error,
            session: serverThread.session,
            latestTurn: serverThread.latestTurn,
          })
    : null;
  const subagentRole = serverThread?.subagentRole ?? null;
  const subagentModelLabel =
    (serverThread
      ? formatSubagentModelLabel(
          storedModelDisplaySlug(
            serverThread.modelSelection.model,
            serverThread.modelSelection.provider,
          ),
        )
      : undefined) ?? null;
  const subagentProvider = serverThread?.modelSelection.provider ?? null;
  const subagentEndedAt =
    subagentThreadRunRow?.endedAtMs != null
      ? new Date(subagentThreadRunRow.endedAtMs).toISOString()
      : (serverThread?.latestTurn?.completedAt ?? null);
  const subagentThread = useMemo<SubagentThreadPresentation | null>(
    () =>
      subagentParentThreadId && subagentProvider
        ? {
            parentThreadId: subagentParentThreadId,
            parentTitle: subagentParentTitle ?? "the parent thread",
            role: subagentRole,
            modelLabel: subagentModelLabel,
            provider: subagentProvider,
            statusKind: subagentStatusKind,
            startedAt: subagentStartedAt,
            endedAt: subagentEndedAt,
          }
        : null,
    [
      subagentEndedAt,
      subagentModelLabel,
      subagentParentThreadId,
      subagentParentTitle,
      subagentProvider,
      subagentRole,
      subagentStartedAt,
      subagentStatusKind,
    ],
  );
  const resolvedCrossTaskOrigin = useMemo(
    () =>
      subagentThread
        ? null
        : crossTaskOrigin && crossTaskOriginGroupName
          ? { ...crossTaskOrigin, coordinatorGroupName: crossTaskOriginGroupName }
          : crossTaskOrigin,
    [crossTaskOrigin, crossTaskOriginGroupName, subagentThread],
  );
  const [coordinatorSettingsOpen, setCoordinatorSettingsOpen] = useState(false);
  const [coordinatorSettingsSection, setCoordinatorSettingsSection] = useState<
    GroupSettingsSection | undefined
  >(undefined);
  const coordinatorSuggestionChips = visibleCoordinatorSuggestionChips({
    hasGoal: activeGroupSummary?.hasGoal,
    instructionsConfigured: activeGroupSummary?.instructionsConfigured,
    linkedProjectCount: activeGroupSummary?.linkedProjectIds?.length ?? 0,
  });
  const showCoordinatorSuggestions =
    isGroupContainer &&
    !isMateHub &&
    coordinatorSuggestionChips.length > 0 &&
    shouldShowCoordinatorSuggestions({
      isCoordinatorThread: isCoordinatorConversation,
      messages: activeThread?.messages ?? EMPTY_MESSAGES,
    });
  const handoffAvailability = resolveThreadHandoffAvailability({
    isGroupContainer,
    isCoordinatorThread: isCoordinatorConversation,
  });
  const canRunDevinQuickReview = Boolean(
    activeThread &&
    isServerThread &&
    canQuickReviewThread({ thread: activeThread, handoffAvailability }),
  );
  const handoffDisabled = !(
    activeThread &&
    activeProject &&
    isServerThread &&
    handoffAvailability.providerHandoff &&
    canCreateThreadHandoff({
      thread: activeThread,
      isBusy: isWorking,
      hasPendingApprovals: pendingApprovals.length > 0,
      hasPendingUserInput: pendingUserInputs.length > 0,
    })
  );
  const providerSwitchBlocked = mateEngine
    ? !(
        activeThread &&
        mateEngineSwitchable &&
        isServerThread &&
        canSwitchThreadProviderNow({
          thread: activeThread,
          isBusy: isWorking,
          hasPendingApprovals: pendingApprovals.length > 0,
          hasPendingUserInput: pendingUserInputs.length > 0,
        })
      )
    : handoffDisabled;
  const activeThreadActivities = activeThread?.activities;
  const activeThreadLatestTurn = activeThread?.latestTurn;
  const activeThreadModelSelection = activeThread?.modelSelection;
  const blockedProviderHandoff = useMemo(
    () =>
      activeThreadActivities && activeThreadLatestTurn !== undefined && activeThreadModelSelection
        ? deriveBlockedProviderHandoff({
            activities: activeThreadActivities,
            latestTurn: activeThreadLatestTurn,
            modelSelection: activeThreadModelSelection,
          })
        : null,
    [activeThreadActivities, activeThreadLatestTurn, activeThreadModelSelection],
  );
  const [dismissedBlockedHandoffId, setDismissedBlockedHandoffId] = useState<string | null>(null);
  const visibleBlockedProviderHandoff =
    blockedProviderHandoff && blockedProviderHandoff.activityId !== dismissedBlockedHandoffId
      ? blockedProviderHandoff
      : null;
  const timelineEntries = useMemo(
    () =>
      deriveTimelineEntries(
        timelineMessages,
        activeThread?.proposedPlans ?? [],
        agentActivityTimelineState.timelineWorkEntries,
        { suppressCoordinatorCheckins: isCoordinatorConversation },
      ),
    [
      activeThread?.proposedPlans,
      agentActivityTimelineState.timelineWorkEntries,
      isCoordinatorConversation,
      timelineMessages,
    ],
  );
  const enteringUserMessageIds = useMemo<ReadonlySet<MessageId>>(
    () => new Set(optimisticUserMessages.map((message) => message.id)),
    [optimisticUserMessages],
  );
  // Kept after the turn settles: collapsing the tail spacer would visibly yank the settled transcript.
  const [tailAnchor, setTailAnchor] = useState<{
    threadId: ThreadId;
    messageId: MessageId;
  } | null>(null);

  const pinnedMessages = activeThread?.pinnedMessages ?? EMPTY_PINNED_MESSAGES;
  const goalAchievements = activeThread?.goalAchievements ?? EMPTY_GOAL_ACHIEVEMENTS;
  const threadNotes = activeThread?.notes ?? "";
  const pinnedMessageIds = useMemo(
    () => new Set(pinnedMessages.map((pin) => pin.messageId)),
    [pinnedMessages],
  );
  const pinnedMessageTextById = useMemo(() => {
    if (!environmentEnabled || pinnedMessageIds.size === 0) return EMPTY_PINNED_TEXT;
    const textById = new Map<MessageId, string>();
    for (const message of timelineMessages) {
      if (pinnedMessageIds.has(message.id)) textById.set(message.id, message.text);
    }
    return textById;
  }, [environmentEnabled, pinnedMessageIds, timelineMessages]);
  const {
    handleTogglePinMessage,
    handleTogglePinnedMessageDone,
    handleUnpinMessage,
    handleRenamePinnedMessage,
    handleNotesChange,
  } = usePinnedMessageActions({ activeThreadId, pinnedMessages });
  const handleTogglePinMessageGuarded = useCallback(
    (messageId: MessageId) => {
      if (isPendingSetupBubbleId(messageId)) {
        return;
      }
      handleTogglePinMessage(messageId);
    },
    [handleTogglePinMessage, isPendingSetupBubbleId],
  );
  // Stable identity: forwarded to memoized MessagesTimeline; an inline arrow would defeat memo() on every keystroke.
  const canPinMessage = useCallback(
    (messageId: MessageId) => !isPendingSetupBubbleId(messageId),
    [isPendingSetupBubbleId],
  );
  const handleCopyProjectInstructionsToNotes = useCallback(() => {
    if (!activeThreadId) {
      return;
    }
    const nextNotes = mergeProjectInstructionsIntoThreadNotes({
      threadNotes,
      projectInstructions,
    });
    if (nextNotes === threadNotes) {
      return;
    }
    void handleNotesChange(activeThreadId, nextNotes)
      .then(() => {
        toastManager.add({
          type: "success",
          title: t("chat:projectInstructionsAddedToNotepad"),
        });
      })
      .catch(() => {});
  }, [activeThreadId, handleNotesChange, projectInstructions, threadNotes, t]);
  const handleJumpToPinnedMessage = useCallback(
    (messageId: MessageId) => {
      timelineControllerRef.current?.scrollToMessage(messageId);
    },
    [timelineControllerRef],
  );

  const threadDetailHydration = resolveThreadDetailHydration({
    isServerThread,
    hasTimelineEntries: timelineEntries.length > 0,
    detailSyncState: threadDetailSyncState,
  });
  // Turn/session updates can arrive before the first transcript row; terminal turns may lack start timestamps after restore/import.
  const hasPendingThreadWork =
    isWorking || (activeLatestTurnState === "running" && !latestTurnSettled);
  const handleRetryThreadDetailSync = useCallback(() => {
    void retryThreadDetailSync(threadId).catch(() => undefined);
  }, [threadId]);
  const activeThreadIsSidechat = Boolean(activeThread && isSidechatThread(activeThread));
  const showSourceSidechats = environmentEnabled && !activeThreadIsSidechat;
  const sourceThreadSidechats = useStore(
    useMemo(
      () =>
        showSourceSidechats
          ? createSidechatSummariesForSourceSelector(threadId)
          : selectNoThreadSources,
      [showSourceSidechats, threadId],
    ),
  );
  // Stable identity: forwarded to memoized MessagesTimeline; building it inline in JSX would defeat memo() on every keystroke.
  const transcriptEmptyStateContent = useMemo((): ReactNode => {
    if (isEditorRail) {
      return <span aria-hidden="true" />;
    }
    if (threadDetailHydration !== "ready") {
      return (
        <ThreadDetailHydrationState
          onRetry={handleRetryThreadDetailSync}
          state={threadDetailHydration}
        />
      );
    }
    return hasPendingThreadWork || activeThreadIsSidechat ? <span aria-hidden="true" /> : undefined;
  }, [
    activeThreadIsSidechat,
    handleRetryThreadDetailSync,
    hasPendingThreadWork,
    isEditorRail,
    threadDetailHydration,
  ]);
  const isCenteredEmptyLanding =
    renderTranscript === undefined &&
    timelineEntries.length === 0 &&
    !hasPendingThreadWork &&
    !activeThread?.parentThreadId &&
    !activeThreadIsSidechat &&
    !isEditorRail &&
    threadDetailHydration === "ready";
  const isEmptyChatLanding =
    isCenteredEmptyLanding && Boolean(homeDir) && isContainerLandingProject;
  const standaloneSidechatContext =
    activeThread && isStandaloneSidechatThread(activeThread) ? activeThread.sidechatContext : null;
  const standaloneSidechatItemNoun =
    standaloneSidechatContext?.itemKind === "issue" ? t("settings:issue") : t("chat:pullRequest");
  const { turnDiffSummaries, inferredCheckpointTurnCountByTurnId } =
    useTurnDiffSummaries(activeThread);
  // Keyed on their own inputs, not the entries array rebuilt per streaming flush, so row memos keep their map identity.
  const turnDiffSummaryByAssistantMessageId = useMemo(
    () =>
      deriveTurnDiffSummaryIndex({
        threadId,
        turnDiffSummaries,
        messages: timelineMessages,
        inferredCheckpointTurnCountByTurnId,
      }).byAssistantMessageId,
    [inferredCheckpointTurnCountByTurnId, threadId, timelineMessages, turnDiffSummaries],
  );
  const activeLatestTurnForTiming = activeThread?.latestTurn ?? null;
  const turnTimingByTurnId = useMemo(
    () =>
      deriveTurnTimingByTurnId({
        turnDiffSummaries,
        latestTurn: activeLatestTurnForTiming,
        activities: threadActivities,
      }),
    [activeLatestTurnForTiming, threadActivities, turnDiffSummaries],
  );
  const revertTurnCountByUserMessageId = useMemo(
    () =>
      deriveRevertTurnCountIndex({
        threadId,
        entries: timelineEntries,
        turnDiffSummaryByAssistantMessageId,
        inferredCheckpointTurnCountByTurnId,
      }).byUserMessageId,
    [
      inferredCheckpointTurnCountByTurnId,
      threadId,
      timelineEntries,
      turnDiffSummaryByAssistantMessageId,
    ],
  );

  const threadWorkspaceCwd = activeProject
    ? resolveSharedThreadWorkspaceCwd({
        projectCwd: activeProject.cwd,
        envMode: resolvedThreadEnvMode,
        worktreePath: resolvedThreadWorktreePath,
        workingDirectory: resolvedThreadWorkingDirectory,
      })
    : null;
  const threadArtifactWorkspaceRoot = resolveThreadArtifactWorkspaceRoot({
    isGroupContainer,
    projectCwd: activeProject?.cwd ?? null,
    threadWorkspaceCwd,
  });
  const gitCwd = threadWorkspaceCwd;
  const gitBranchSourceCwd = isGroupContainer
    ? threadWorkspaceCwd
    : activeProject
      ? resolveThreadBranchSourceCwd({
          projectCwd: activeProject.cwd,
          worktreePath: resolvedThreadWorktreePath,
        })
      : null;

  const branchesQuery = useQuery(gitBranchesQueryOptions(gitBranchSourceCwd));
  const gitStatusQuery = useQuery(gitStatusQueryOptions(gitBranchSourceCwd));
  const localFolderBrowseRootPath = getLocalFolderBrowseRootPath(
    serverConfigQuery.data?.homeDir ?? null,
    isMacNavigatorPlatform(),
  );
  const [isContextWindowMeterOpen, setIsContextWindowMeterOpen] = useState(false);
  const {
    mentionTriggerQuery,
    isLocalFolderBrowserOpen,
    providerPlugins,
    providerNativeCommands,
    providerArtifacts,
    providerSkills,
    workspaceEntries,
    effectiveComposerTrigger,
    effectiveComposerTriggerKind,
    supportsTextNativeReviewCommand,
    isComposerMenuLoading,
    canCompactThread,
    isNativeCommandDiscoveryPending,
  } = useComposerDiscovery({
    threadId,
    selectedProvider,
    selectedProviderInstanceId,
    composerTrigger,
    composerCommandPicker,
    providerModelDiscoveryCwd,
    providerOptionsForDispatch,
    gitCwd,
    piAgentDir: settings.piAgentDir,
    ompAgentDir: settings.ompAgentDir,
    discoverNativeCompaction:
      selectedProvider === "claudeAgent" &&
      (isContextWindowMeterOpen || activeThread?.claudeCacheReview != null),
  });
  const canRequestNativeClaudeCompaction =
    selectedProvider === "claudeAgent" &&
    hasProviderNativeSlashCommand(
      "claudeAgent",
      providerNativeCommands.map((command) => command.name),
      "compact",
    );
  const claudeCompactDisabledReason = !canRequestNativeClaudeCompaction
    ? isNativeCommandDiscoveryPending
      ? "Checking Claude's available commands..."
      : "Compaction is unavailable for this Claude session."
    : hasLiveTurn || isConnecting || (activeBackgroundTasks?.activeCount ?? 0) > 0
      ? "Wait for Claude and its background tasks to finish."
      : activePendingApproval || pendingUserInputs.length > 0
        ? "Resolve the pending request before compacting."
        : null;
  const standaloneClaudeCompactDisabledReason =
    activeThread?.claudeCacheReview != null
      ? "Choose how to resume the held message above."
      : isWorking
        ? "Wait for Claude to finish before compacting."
        : claudeCompactDisabledReason;
  const { compact: onCompactClaudeContext, isSubmitting: isRequestingClaudeCompaction } =
    useClaudeContextCompaction({
      threadId,
      disabledReason: standaloneClaudeCompactDisabledReason,
      onBegin: beginLocalDispatch,
      onAccepted: armLocalDispatchAckFallback,
      onFailure: resetLocalDispatch,
    });
  const cacheReviewMessageId = activeThread?.claudeCacheReview?.messageId;
  const cacheReviewMessage = cacheReviewMessageId
    ? activeThread?.messages.find((entry) => entry.id === cacheReviewMessageId)
    : undefined;
  const cacheReviewIsCompactionRequest = /^\/compact(?:\s|$)/u.test(
    cacheReviewMessage?.text.trim() ?? "",
  );
  const onRespondToClaudeCacheReview = useCallback(
    async (review: PendingClaudeCacheReview, decision: ClaudeCacheReviewDecision) => {
      const api = readNativeApi();
      if (!api) throw new Error("Reconnect before choosing how to resume.");
      await api.orchestration.dispatchCommand({
        type: "thread.claude-cache.respond",
        commandId: newCommandId(),
        threadId,
        messageId: review.messageId,
        reviewId: review.reviewId,
        decision: decision === "never" ? "continue" : decision,
        createdAt: new Date().toISOString(),
      });
      if (decision === "never") updateSettings({ claudeConfirmColdCacheResume: false });
    },
    [threadId, updateSettings],
  );
  const activeRootBranch = useMemo(
    () =>
      resolveComposerSlashRootBranch({
        branches: branchesQuery.data?.branches,
        activeProjectCwd: activeProject?.cwd,
        activeThreadBranch: activeThread?.branch,
      }),
    [activeProject?.cwd, activeThread?.branch, branchesQuery.data?.branches],
  );
  const currentActiveGitBranch = useMemo(() => {
    if (gitStatusQuery.data !== undefined) {
      return gitStatusQuery.data.branch;
    }

    return (
      branchesQuery.data?.branches.find(
        (branch) =>
          branch.current === true &&
          (branch.worktreePath === null ||
            branch.worktreePath === undefined ||
            branch.worktreePath === activeProject?.cwd),
      )?.name ?? null
    );
  }, [activeProject?.cwd, branchesQuery.data?.branches, gitStatusQuery.data]);
  const settledThreadBranchMismatch = resolveSettledThreadBranchMismatch({
    isSettled:
      activeThread?.settledAt != null &&
      settledThreadBranchWarningDismissedThreadId !== activeThread.id,
    isLocalWorkspace: !isGroupContainer && resolvedThreadWorktreePath === null,
    threadBranch: settledThreadBranchAtActivation,
    currentBranch: currentActiveGitBranch,
  });

  const selectedModelCaps = useMemo(
    () => getModelCapabilities(selectedProvider, selectedModel),
    [selectedModel, selectedProvider],
  );
  const supportsFastSlashCommand = selectedModelCaps.supportsFastMode;
  const currentProviderModelOptions = composerModelOptions?.[selectedProvider];
  const { isEffortPreviewOpen, cycleEffort, dismissEffortPreview } = useComposerEffortCycle({
    threadId,
    provider: selectedProvider,
    providerInstanceId: selectedProviderInstanceId,
    model: selectedModel,
    runtimeModel: selectedRuntimeModel,
    modelOptions: currentProviderModelOptions,
    prompt,
  });
  const isComposerModelEffortPickerOpen =
    isModelPickerOpen || isTraitsPickerOpen || isEffortPreviewOpen;
  const fastModeEnabled =
    supportsFastSlashCommand &&
    (currentProviderModelOptions as { fastMode?: boolean } | undefined)?.fastMode === true;
  const composerPromptWithoutActiveSlashTrigger =
    composerTrigger?.kind === "slash-command"
      ? stripComposerTriggerText(prompt, composerTrigger)
      : prompt;
  const canOfferReviewCommand =
    (branchesQuery.data?.isRepo ?? true) &&
    canOfferReviewSlashCommand({
      prompt: composerPromptWithoutActiveSlashTrigger,
      imageCount: composerImages.length,
      terminalContextCount: composerTerminalContexts.length,
      selectedSkillCount: selectedComposerSkills.length,
      selectedMentionCount: selectedComposerMentions.length,
    });
  const canOfferForkCommand =
    isServerThread &&
    activeThread !== undefined &&
    canOfferForkSlashCommand({
      prompt: composerPromptWithoutActiveSlashTrigger,
      imageCount: composerImages.length,
      terminalContextCount: composerTerminalContexts.length,
      selectedSkillCount: selectedComposerSkills.length,
      selectedMentionCount: selectedComposerMentions.length,
      interactionMode,
    });
  const sideSlashCommandContext = {
    imageCount: composerImages.length,
    terminalContextCount: composerTerminalContexts.length,
    selectedSkillCount: selectedComposerSkills.length,
    selectedMentionCount: selectedComposerMentions.length,
    interactionMode,
    isSidechat: activeThread ? isSidechatThread(activeThread) : false,
  } as const;
  const canExecuteSideCommand =
    isServerThread &&
    activeThread !== undefined &&
    canExecuteSideSlashCommand(sideSlashCommandContext);
  const canOfferSideCommand =
    isServerThread &&
    activeThread !== undefined &&
    canOfferSideSlashCommand({
      prompt: composerPromptWithoutActiveSlashTrigger,
      ...sideSlashCommandContext,
    });
  // Export is hidden while running so archives cannot capture a partial response; same predicate as the server's 409 guard.
  const canOfferExportCommand =
    isServerThread &&
    activeThread !== undefined &&
    threadExportBlockedReason(activeThread) === null;
  const canOfferDesignCommand = designCanvasAccess !== "pending" && !hideHeader;
  const connectorsMentionable =
    MCP_CONNECTORS_ON && providerSupportsMcpConnectors(selectedProvider);
  const connectorsQuery = useQuery({
    ...mcpConnectorsQueryOptions(),
    enabled: connectorsMentionable,
  });
  const mentionableConnectors = useMemo(
    () =>
      connectorsMentionable
        ? (connectorsQuery.data ?? []).filter((connector) => connector.status === "connected")
        : [],
    [connectorsMentionable, connectorsQuery.data],
  );
  // A sidebar update can touch thousands of mention candidates; subscribe only while the @ menu needs them.
  const mentionMenuActive = effectiveComposerTriggerKind === "mention";
  const composerThreadSummaries = useStore(
    useMemo(
      () =>
        mentionMenuActive ? createComposerThreadMentionSourcesSelector() : selectNoThreadSources,
      [mentionMenuActive],
    ),
  );
  const composerMates = useMatesStore((state) =>
    mentionMenuActive && state.status === "ready" ? state.data.mates : null,
  );
  const normalComposerMenuItems = useComposerCommandMenuItems({
    composerTrigger: effectiveComposerTrigger,
    provider: selectedProvider,
    providerPlugins,
    providerNativeCommands,
    providerSkills,
    workspaceEntries,
    searchableModelOptions,
    supportsFastSlashCommand,
    canOfferCompactCommand:
      canCompactThread &&
      isServerThread &&
      activeThread?.session !== null &&
      activeThread?.session?.status !== "closed",
    canOfferReviewCommand,
    canOfferForkCommand,
    canOfferSideCommand,
    canOfferExportCommand,
    canOfferDesignCommand,
    providerArtifacts,
    dynamicAgents,
    threadMentionSources: {
      threads: composerThreadSummaries,
      projects: threadProjects,
      currentThreadId: threadId,
    },
    connectors: mentionableConnectors,
    mates: composerMates,
  });
  const composerMenuItems = useMemo(() => {
    if (composerCommandPicker === "fork-target") {
      return [
        {
          id: "fork-target:worktree",
          type: "fork-target" as const,
          target: "worktree" as const,
          label: FORK_THREAD_TARGET_LABELS.worktree,
          description: t("chat:continueInANewWorktree"),
        },
        {
          id: "fork-target:local",
          type: "fork-target" as const,
          target: "local" as const,
          label: FORK_THREAD_TARGET_LABELS.local,
          description:
            activeThread?.worktreePath || activeThread?.envMode === "worktree"
              ? t("chat:continueInThisLocalWorktree")
              : t("chat:continueInTheCurrentLocalThread"),
        },
      ];
    }
    if (composerCommandPicker === "review-target") {
      return [
        {
          id: "review-target:changes",
          type: "review-target" as const,
          target: "changes" as const,
          label: t("chat:reviewUncommittedChanges"),
          description: t("chat:reviewLocalUncommittedChanges"),
        },
        {
          id: "review-target:base-branch",
          type: "review-target" as const,
          target: "base-branch" as const,
          label: t("chat:reviewAgainstBaseBranch"),
          description: t("chat:reviewTheCurrentBranchDiffAgainstItsBase"),
        },
      ];
    }

    return normalComposerMenuItems;
  }, [
    activeThread?.envMode,
    activeThread?.worktreePath,
    composerCommandPicker,
    normalComposerMenuItems,
    t,
  ]);
  const composerMenuOpen = Boolean(composerTrigger || composerCommandPicker);
  const composerExtrasPanelOpen = isComposerExtrasPanelOpen && !composerMenuOpen;
  const composerOverlayOpen = composerMenuOpen || composerExtrasPanelOpen;
  const activeComposerMenuItem = useMemo(
    () =>
      composerMenuItems.find((item) => item.id === composerHighlightedItemId) ??
      composerMenuItems[0] ??
      null,
    [composerHighlightedItemId, composerMenuItems],
  );
  // Keydown can fire as soon as the updated menu commits, before passive effects.
  useLayoutEffect(() => {
    composerMenuOpenRef.current = composerMenuOpen;
    composerMenuItemsRef.current = composerMenuItems;
    activeComposerMenuItemRef.current = activeComposerMenuItem;
  }, [
    composerMenuOpenRef,
    composerMenuItemsRef,
    activeComposerMenuItemRef,
    composerMenuOpen,
    composerMenuItems,
    activeComposerMenuItem,
  ]);
  const nonPersistedComposerImageIdSet = useMemo(() => {
    const durableBlobIds = new Set(
      durablyPersistedComposerImageIds
        .filter((attachment) => Boolean(attachment.blobKey))
        .map((attachment) => attachment.id),
    );
    return new Set(nonPersistedComposerImageIds.filter((id) => !durableBlobIds.has(id)));
  }, [durablyPersistedComposerImageIds, nonPersistedComposerImageIds]);
  const keybindings = serverConfigQuery.data?.keybindings ?? EMPTY_KEYBINDINGS;
  const availableEditors = serverConfigQuery.data?.availableEditors ?? EMPTY_AVAILABLE_EDITORS;
  const { rememberCustomBinaryPathForDispatch, providerStatuses } = useChatProviderStatus({
    activeThread,
    settings,
    configuredProviderStatuses: serverConfigQuery.data?.providers,
  });
  const activeThreadProvider = activeThread?.modelSelection.provider ?? null;
  const activeThreadProviderInstanceId =
    activeThread?.session?.providerInstanceId ?? activeThread?.modelSelection.instanceId;
  const handoffTargets = useMemo(
    () =>
      activeThreadProvider
        ? resolveAvailableHandoffTargets({
            sourceProvider: activeThreadProvider,
            sourceProviderInstanceId: activeThreadProviderInstanceId,
            providerInstances,
            providerStatuses,
          })
        : [],
    [activeThreadProvider, activeThreadProviderInstanceId, providerInstances, providerStatuses],
  );
  const sidechatTargetProviders = useMemo(
    () => [...new Set(handoffTargets.map((target) => target.provider))],
    [handoffTargets],
  );

  const handoffActionLabel = activeThread ? t("chat:handOffThread") : t("chat:createHandoffThread");
  const activeProviderStatus = useMemo(
    () => findProviderStatus(providerStatuses, selectedProvider, selectedProviderInstanceId),
    [selectedProvider, selectedProviderInstanceId, providerStatuses],
  );
  const activeProviderHealthBannerDismissalKey = useMemo(
    () => getProviderHealthBannerDismissalKey(activeProviderStatus),
    [activeProviderStatus],
  );
  const visibleActiveProviderStatus =
    activeProviderHealthBannerDismissalKey &&
    dismissedProviderHealthBannerKeys.includes(activeProviderHealthBannerDismissalKey)
      ? null
      : activeProviderStatus;
  const voiceProviderTarget = useMemo(
    () =>
      resolveVoiceTranscriptionTarget({
        statuses: providerStatuses,
        providerInstances,
        selectedProvider,
        selectedProviderInstanceId,
      }),
    [providerInstances, providerStatuses, selectedProvider, selectedProviderInstanceId],
  );
  const voiceProviderStatus = voiceProviderTarget?.status ?? null;
  const refreshProviderStatuses = useRefreshProviderStatusesNow();
  const activeProjectCwd = activeProject?.cwd ?? null;
  const activeThreadWorktreePath = isGroupContainer ? null : (activeThread?.worktreePath ?? null);
  const hasNativeUserMessages = useMemo(
    () =>
      activeThread?.messages.some(
        (message) =>
          message.role === "user" &&
          (message.source === "native" || message.source === "async-user-input"),
      ) ?? false,
    [activeThread?.messages],
  );
  // Left to React Compiler: the hand-written dep array could not be preserved (it cannot prove threadWorkspaceCwd is unmutated) and bailed out.
  const terminalRuntimeProjectCwd = isGroupContainer ? threadWorkspaceCwd : activeProjectCwd;
  const threadTerminalRuntimeEnv = terminalRuntimeProjectCwd
    ? projectScriptRuntimeEnv({
        project: {
          cwd: terminalRuntimeProjectCwd,
        },
        worktreePath: activeThreadWorktreePath,
      })
    : EMPTY_TERMINAL_RUNTIME_ENV;
  const isGitRepo = resolveGitRepoUiState({
    isGroupContainer,
    queriedIsRepo: branchesQuery.data?.isRepo,
  });
  const showGitActions = isGroupContainer
    ? Boolean(resolvedThreadWorkingDirectory) && isGitRepo
    : !isContainerLandingProject || Boolean(resolvedThreadWorktreePath);
  const repoDiffTotals = useRepoDiffTotals({
    gitCwd: threadWorkspaceCwd,
    isGitRepo,
    refetchInterval: repoDiffBadgeRefreshIntervalMs,
  });
  // repoDiffTotals can include local edits that predate the active agent turn.
  const activeTurnLiveDiffState = useMemo(
    () =>
      resolveActiveTurnLiveDiffState({
        latestTurnId: activeLatestTurn?.turnId ?? null,
        turnDiffSummaries,
        workLogEntries,
      }),
    [activeLatestTurn?.turnId, turnDiffSummaries, workLogEntries],
  );
  const diffPanelShortcutLabel = useMemo(
    () => shortcutLabelForCommand(keybindings, "diff.toggle"),
    [keybindings],
  );
  const modelPickerShortcutLabel = useMemo(
    () =>
      shortcutLabelForCommand(keybindings, "modelPicker.toggle") ??
      formatShortcutLabel({
        key: "m",
        metaKey: false,
        ctrlKey: false,
        shiftKey: true,
        altKey: false,
        modKey: true,
      }),
    [keybindings],
  );
  const onToggleDiff = useCallback(() => {
    if (diffEnvironmentPending && !diffOpen) {
      return;
    }
    if (onToggleDiffPanel) {
      onToggleDiffPanel();
      return;
    }
    void navigate({
      to: "/$threadId",
      params: { threadId },
      replace: true,
      search: (previous) => {
        const rest = stripDiffSearchParams(previous);
        return diffOpen
          ? { ...rest, panel: undefined, diff: undefined }
          : { ...rest, panel: "diff", diff: "1" };
      },
    });
  }, [diffEnvironmentPending, diffOpen, navigate, onToggleDiffPanel, threadId]);
  const onToggleBrowser = useCallback(() => {
    if (onToggleBrowserPanel) {
      onToggleBrowserPanel();
      return;
    }
    void navigate({
      to: "/$threadId",
      params: { threadId },
      replace: true,
      search: (previous) => {
        const rest = stripDiffSearchParams(previous);
        return browserOpen ? { ...rest, panel: undefined } : { ...rest, panel: "browser" };
      },
    });
  }, [browserOpen, navigate, onToggleBrowserPanel, threadId]);
  const openBrowserUrl = useCallback(
    (url: string) => {
      const api = readNativeApi();
      void api?.browser.open({ threadId, initialUrl: url }).catch((error) => {
        toastManager.add({
          type: "error",
          title: t("chat:couldNotOpenRepository"),
          description:
            error instanceof Error ? error.message : t("chat:theInAppBrowserCouldNotOpenGitHub"),
        });
      });
      if (onOpenBrowserUrl) {
        onOpenBrowserUrl(url);
        return;
      }
      void navigate({
        to: "/$threadId",
        params: { threadId },
        replace: true,
        search: (previous) => ({
          ...stripDiffSearchParams(previous),
          panel: "browser",
        }),
      });
    },
    [navigate, onOpenBrowserUrl, threadId, t],
  );
  // Left to the React Compiler to memoize: manual hooks here cannot be preserved.
  const openRightDockPane = useRightDockStore((store) => store.openPane);
  const sidechatHostThreadId = hideHeader ? (activeThread?.sidechatSourceThreadId ?? null) : null;
  const opensPullRequestInCodeReview = hideHeader && standaloneSidechatContext !== null;
  const openLinkInBrowser = hideHeader ? openExternalLink : openBrowserUrl;
  const openGitHubItemLink = (url: string) => {
    const item = parseGitHubItemUrl(url);
    if (!item || !activeProjectId) {
      openLinkInBrowser(url);
      return;
    }
    const { kind, repository, number } = item;
    void queryClient.fetchQuery(gitGithubRepositoryQueryOptions(gitBranchSourceCwd)).then(
      (result) => {
        const belongsToProject = result.repositories.some(
          (candidate) => candidate.nameWithOwner.toLowerCase() === repository.toLowerCase(),
        );
        if (!belongsToProject) {
          openLinkInBrowser(url);
          return;
        }
        if (kind === "issue" || opensPullRequestInCodeReview) {
          void navigate({
            to: "/pull-requests",
            search: {
              kind,
              selectedProjectId: activeProjectId,
              selectedRepo: repository,
              number,
            },
          });
          return;
        }
        openRightDockPane(sidechatHostThreadId ?? threadId, {
          kind: "pullRequest",
          pullRequestProjectId: activeProjectId,
          pullRequestRepository: repository,
          pullRequestNumber: number,
          pullRequestInitialTab: "summary",
        });
      },
      () => openLinkInBrowser(url),
    );
  };
  const chatLinkActions: ChatLinkActions = {
    openInBrowserPanel: openLinkInBrowser,
    openGitHubItem: openGitHubItemLink,
    githubLinkOpenTarget: settings.githubLinkOpenTarget,
  };

  const envLocked = Boolean(
    activeThread &&
    (activeThread.messages.length > 0 ||
      (activeThread.session !== null && activeThread.session.status !== "closed")),
  );
  const isTerminalPrimarySurface = terminalState.entryPoint === "terminal";
  const isTerminalEnvironmentContext =
    isTerminalPrimarySurface || terminalWorkspaceTerminalTabActive;
  const shouldShowProviderHealthBanner = shouldRenderProviderHealthBanner({
    threadEntryPoint: terminalState.entryPoint,
    terminalWorkspaceTerminalTabActive,
  });
  const shouldRenderChatPaneContent = !(
    terminalWorkspaceTerminalTabActive && terminalState.workspaceLayout === "terminal-only"
  );
  const setThreadError = useCallback(
    (targetThreadId: ThreadId | null, error: string | null) => {
      if (!targetThreadId) return;
      if (getThreadFromState(useStore.getState(), targetThreadId)) {
        setStoreThreadError(targetThreadId, error);
        return;
      }
      setLocalDraftErrorsByThreadId((existing) => {
        if ((existing[targetThreadId] ?? null) === error) {
          return existing;
        }
        return {
          ...existing,
          [targetThreadId]: error,
        };
      });
    },
    [setLocalDraftErrorsByThreadId, setStoreThreadError],
  );
  const composerImageAttachmentCount = useCallback(
    () =>
      effectiveComposerAttachmentCount(useComposerDraftStore.getState().draftsByThreadId[threadId]),
    [threadId],
  );
  const commitPreparedComposerImages = useCallback(
    (images: ComposerImageAttachment[]) => addComposerImagesToDraft(images),
    [addComposerImagesToDraft],
  );
  const setComposerImagePreparationError = useCallback(
    (error: string | null) => setThreadError(threadId, error),
    [setThreadError, threadId],
  );
  const {
    addImages: enqueueComposerImages,
    isPreparingImages: isPreparingComposerImages,
    pendingImageCount: pendingComposerImageCount,
    waitForPending: waitForPendingComposerImages,
  } = useComposerImageIntake({
    threadId,
    existingAttachmentCount: composerImageAttachmentCount,
    commitImages: commitPreparedComposerImages,
    onError: setComposerImagePreparationError,
  });

  const {
    pendingComposerFocusRef,
    resolveComposerFocusTarget,
    focusComposer,
    toggleComposerFocus,
    scheduleComposerFocus,
  } = useComposerFocus(composerEditorRef, isComposerEditorDisabled);
  const { change: handleComputerControlModeChange, sequence: computerControlChangeSequence } =
    useComputerControlModeChange({
      threadId,
      setMode: setComposerDraftComputerControlMode,
      focusComposer: scheduleComposerFocus,
    });
  const composerFocusRequestNonce = useComposerFocusRequestStore(
    (store) => store.requestsByThreadId[threadId] ?? 0,
  );
  // An on-request composer drops a focus it still owes once the user leaves typing (Esc or a
  // key on the Infinity canvas, another pane): the caret never comes back on its own later.
  useComposerFocusCancellation({
    enabled: composerFocusOnRequest,
    isFocusedPane,
    pendingFocusRef: pendingComposerFocusRef,
  });
  const takeFocusRequest = useStableCallback((nonce: number) =>
    takeComposerFocusRequest(threadId, nonce),
  );
  useEffect(() => {
    if (composerFocusRequestNonce <= 0) return;
    // An on-request composer acts on each request once, including one made just before it
    // mounted, and never re-applies an old one when it remounts or re-renders.
    const fresh = takeFocusRequest(composerFocusRequestNonce);
    if (composerFocusOnRequest && !fresh) return;
    scheduleComposerFocus();
  }, [composerFocusOnRequest, composerFocusRequestNonce, scheduleComposerFocus, takeFocusRequest]);
  useEffect(() => {
    if (!pendingComposerFocusRef.current) return;
    const frame = window.requestAnimationFrame(() => {
      focusComposer();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [pendingComposerFocusRef, focusComposer, threadId]);
  useEffect(() => {
    let pendingFrame: number | null = null;
    const handleWindowFocus = () => {
      if (!pendingComposerFocusRef.current) return;
      if (pendingFrame !== null) window.cancelAnimationFrame(pendingFrame);
      pendingFrame = window.requestAnimationFrame(() => {
        pendingFrame = null;
        if (!pendingComposerFocusRef.current) return;
        const activeElement = document.activeElement;
        if (
          document.hasFocus() &&
          activeElement &&
          activeElement !== document.body &&
          activeElement !== document.documentElement
        ) {
          pendingComposerFocusRef.current = false;
          return;
        }
        focusComposer();
      });
    };
    window.addEventListener("focus", handleWindowFocus);
    return () => {
      window.removeEventListener("focus", handleWindowFocus);
      if (pendingFrame !== null) window.cancelAnimationFrame(pendingFrame);
    };
  }, [pendingComposerFocusRef, focusComposer]);
  const handleModelPickerOpenChange = useCallback(
    (open: boolean) => {
      dismissEffortPreview();
      setIsModelPickerOpen(open);
      if (open) {
        setIsTraitsPickerOpen(false);
      }
    },
    [dismissEffortPreview, setIsModelPickerOpen, setIsTraitsPickerOpen],
  );
  const handleOpenRecoveryModelPicker = useCallback(
    () => handleModelPickerOpenChange(true),
    [handleModelPickerOpenChange],
  );
  const handleTraitsPickerOpenChange = useCallback(
    (open: boolean) => {
      dismissEffortPreview();
      setIsTraitsPickerOpen(open);
      if (open) {
        setIsModelPickerOpen(false);
      }
    },
    [dismissEffortPreview, setIsModelPickerOpen, setIsTraitsPickerOpen],
  );
  const appendVoiceTranscriptToComposer = useCallback(
    (transcript: string) => {
      const nextPrompt = appendVoiceTranscriptToPrompt(promptRef.current, transcript);
      if (!nextPrompt) {
        return;
      }

      promptRef.current = nextPrompt;
      setPrompt(nextPrompt);
      setComposerCursor(collapseExpandedComposerCursor(nextPrompt, nextPrompt.length));
      setComposerTrigger(detectComposerTrigger(nextPrompt, nextPrompt.length));
      scheduleComposerFocus();
    },
    [promptRef, setComposerCursor, setComposerTrigger, scheduleComposerFocus, setPrompt],
  );
  const {
    isVoiceRecording,
    isVoiceStarting,
    isVoiceWaitingForAudio,
    isVoiceTranscribing,
    voiceWaveformLevels,
    voiceRecordingDurationLabel,
    showVoiceNotesControl,
    startComposerVoiceRecording,
    submitComposerVoiceRecording,
    cancelComposerVoiceRecording,
  } = useComposerVoiceController({
    activeProject,
    activeThreadId: activeThread?.id ?? null,
    threadId,
    selectedProvider,
    selectedProviderInstanceId,
    voiceProviderInstanceId: voiceProviderTarget?.instanceId ?? "codex",
    activeProviderStatus: voiceProviderStatus,
    pendingUserInputCount: pendingUserInputs.length,
    onTranscriptReady: appendVoiceTranscriptToComposer,
    refreshVoiceStatus: refreshProviderStatuses,
    actionArmDelayMs: VOICE_RECORDER_ACTION_ARM_DELAY_MS,
    failureCopy: {
      transcriptionFailedTitle: "Couldn't transcribe voice note",
    },
    onGuardWarning: warnVoiceGuard,
  });
  const [composerAutoSendRequest, setComposerAutoSendRequest] = useState(0);
  const finishComposerVoiceRecordingFromEnter = useCallback(() => {
    const autoSend = settings.voiceEnterBehavior === "send";
    const promptBeforeTranscript = promptRef.current;
    void submitComposerVoiceRecording().then((transcribed) => {
      if (autoSend && transcribed && promptRef.current !== promptBeforeTranscript) {
        setComposerAutoSendRequest((current) => current + 1);
      }
    });
  }, [promptRef, settings.voiceEnterBehavior, submitComposerVoiceRecording]);
  const addTerminalContextToDraft = useCallback(
    (selection: TerminalContextSelection) => {
      if (!activeThreadId) {
        return;
      }
      discardPromptHistoryNavigationForComposerMutation();
      const snapshot = composerEditorRef.current?.readSnapshot() ?? {
        value: promptRef.current,
        cursor: composerCursor,
        expandedCursor: expandCollapsedComposerCursor(promptRef.current, composerCursor),
        selectionCollapsed: true,
        terminalContextIds: composerTerminalContexts.map((context) => context.id),
      };
      const insertion = insertInlineTerminalContextPlaceholder(
        snapshot.value,
        snapshot.expandedCursor,
      );
      const nextCollapsedCursor = collapseExpandedComposerCursor(
        insertion.prompt,
        insertion.cursor,
      );
      const inserted = insertComposerDraftTerminalContext(
        activeThreadId,
        insertion.prompt,
        {
          id: randomUUID(),
          threadId: activeThreadId,
          createdAt: new Date().toISOString(),
          ...selection,
        },
        insertion.contextIndex,
      );
      if (!inserted) {
        return;
      }
      promptRef.current = insertion.prompt;
      setComposerCursor(nextCollapsedCursor);
      setComposerTrigger(detectComposerTrigger(insertion.prompt, insertion.cursor));
      window.requestAnimationFrame(() => {
        composerEditorRef.current?.focusAt(nextCollapsedCursor);
      });
    },
    [
      promptRef,
      setComposerCursor,
      setComposerTrigger,
      composerEditorRef,
      activeThreadId,
      composerCursor,
      composerTerminalContexts,
      discardPromptHistoryNavigationForComposerMutation,
      insertComposerDraftTerminalContext,
    ],
  );
  const canAddTerminalContextToChat = activeThread !== undefined && shouldRenderChatPaneContent;
  const addTerminalContextToDraftRef = useRef(addTerminalContextToDraft);
  useLayoutEffect(() => {
    addTerminalContextToDraftRef.current = addTerminalContextToDraft;
  }, [addTerminalContextToDraftRef, addTerminalContextToDraft]);
  const addRegisteredTerminalContextToDraft = useCallback(
    (selection: TerminalContextSelection) => {
      addTerminalContextToDraftRef.current(selection);
    },
    [addTerminalContextToDraftRef],
  );
  useLayoutEffect(() => {
    if (!canAddTerminalContextToChat) {
      return;
    }
    return registerTerminalContextComposerTarget(paneScopeId, addRegisteredTerminalContextToDraft);
  }, [addRegisteredTerminalContextToDraft, canAddTerminalContextToChat, paneScopeId]);
  const addPastedTextToDraft = useCallback(
    (text: string) => {
      if (!activeThread) {
        return;
      }
      discardPromptHistoryNavigationForComposerMutation();
      addComposerDraftPastedTexts(activeThread.id, [
        createPastedTextDraft({
          id: randomUUID(),
          createdAt: new Date().toISOString(),
          text,
        }),
      ]);
    },
    [activeThread, addComposerDraftPastedTexts, discardPromptHistoryNavigationForComposerMutation],
  );
  // The terminal's panel toggle mirrors the right dock's collapse control: it shows
  // or hides the side panel only when this thread already has a pane to show.
  const storedRightDockOpen = useRightDockStore(
    (store) => selectRightDockState(threadId)(store).open,
  );
  const rightDockOpen = rightDockOpenProp ?? storedRightDockOpen;
  const isMobileViewport = useIsMobile();
  const [mainContentElement, setMainContentElement] = useState<HTMLDivElement | null>(null);
  const [isNarrowChatColumn, setIsNarrowChatColumn] = useState(false);
  useLayoutEffect(() => {
    if (!mainContentElement) return;
    const update = () => {
      const width = mainContentElement.clientWidth;
      setIsNarrowChatColumn(width > 0 && width < ENVIRONMENT_DOCKED_MIN_COLUMN_WIDTH_PX);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(mainContentElement);
    return () => observer.disconnect();
  }, [mainContentElement]);
  const isConstrainedChatLayout =
    isTerminalEnvironmentContext || isMobileViewport || rightDockOpen || surfaceMode === "split";
  const environmentUsesFloatingOverlay = isConstrainedChatLayout || isNarrowChatColumn;
  const environmentDefaultOpen = resolveDefaultEnvironmentPanelOpen({
    environmentEnabled,
    isCenteredEmptyLanding,
    isTerminalPrimarySurface,
    isConstrainedChatLayout,
    settingsDefaultOpen: settings.environmentPanelDefaultOpen,
  });
  const [environmentPanelPreferenceOpen, setEnvironmentPanelPreferenceOpen] = useState<
    boolean | null
  >(null);
  const updateEnvironmentPanelPreference = useCallback(
    (open: boolean, persist: boolean) => {
      const update = resolveEnvironmentPanelPreferenceUpdate({ open, persist });
      setEnvironmentPanelPreferenceOpen(update.userPreferenceOpen);
      if (update.settingsDefaultOpen !== null) {
        updateSettings({ environmentPanelDefaultOpen: update.settingsDefaultOpen });
      }
    },
    // The setter is stable, but React Compiler infers it as a dependency and refuses to compile when the hand-written array omits it.
    [setEnvironmentPanelPreferenceOpen, updateSettings],
  );
  const setEnvironmentPanelOpenPreference = useCallback(
    (open: boolean) => updateEnvironmentPanelPreference(open, true),
    [updateEnvironmentPanelPreference],
  );
  const closeEnvironmentPanelAfterAction = useCallback(
    () => updateEnvironmentPanelPreference(false, false),
    [updateEnvironmentPanelPreference],
  );
  const environmentPanelOpen = resolveEnvironmentPanelOpen({
    defaultOpen: environmentDefaultOpen,
    userPreferenceOpen: environmentPanelPreferenceOpen,
  });
  const environmentPanelVisible = resolveEnvironmentPanelVisible({
    environmentEnabled,
    environmentPanelOpen,
  });
  const projectPanelEnabled = resolveProjectPanelEnabled({
    environmentEnabled,
    isGroupContainer: isGroupContainer && !isMateHub,
  });
  const { auxiliarySurface, chooseAuxiliarySurface, setGroupPanelClosed } = useAuxiliarySurface({
    projectId: activeProjectId,
    projectPanelEnabled,
    environmentPanelVisible,
  });
  const setEnvironmentFromAuxiliary = useCallback(
    (open: boolean) => {
      chooseAuxiliarySurface(open ? "environment" : null);
      setEnvironmentPanelOpenPreference(open);
    },
    [chooseAuxiliarySurface, setEnvironmentPanelOpenPreference],
  );
  const setProjectFromAuxiliary = useCallback(
    (open: boolean) => {
      chooseAuxiliarySurface(open ? "project" : null);
      setGroupPanelClosed(!open);
      if (open) {
        closeEnvironmentPanelAfterAction();
      }
    },
    [chooseAuxiliarySurface, setGroupPanelClosed, closeEnvironmentPanelAfterAction],
  );
  const libraryReturnHub = useRef<ProjectId | null>(null);
  const [activityVisit, setActivityVisit] = useState(0);
  const setLibraryFromAuxiliary = useCallback(
    (open: boolean) => {
      chooseAuxiliarySurface(open ? "library" : null);
      if (open) {
        closeEnvironmentPanelAfterAction();
      }
    },
    [chooseAuxiliarySurface, closeEnvironmentPanelAfterAction],
  );
  const githubRepositoryQuery = useQuery(
    gitGithubRepositoryQueryOptions(gitBranchSourceCwd, environmentPanelVisible),
  );
  const threadRecap = useThreadRecap({
    thread: activeThread,
    cwd: threadWorkspaceCwd,
    enabled: environmentPanelVisible,
    latestTurnSettled,
    codexHomePath: settings.codexHomePath || null,
    providerOptions: providerOptionsForDispatch ?? null,
    textGenerationModelSelection: resolveAuxiliaryTextGenerationSelection({
      provider: selectedProvider,
      modelSelection: selectedModelSelection,
    }),
  });
  const terminalDrawerProps = {
    threadId,
    cwd: gitCwd ?? activeProject?.cwd ?? "",
    runtimeEnv: threadTerminalRuntimeEnv,
    terminalLabelsById: terminalState.terminalLabelsById,
    terminalTitleOverridesById: terminalState.terminalTitleOverridesById,
    terminalCliKindsById: terminalState.terminalCliKindsById,
    activeTerminalId: terminalState.activeTerminalId,
    focusRequestId: terminalFocusRequestId,
    onTerminalSessionExited: handleTerminalSessionExited,
    onTerminalMetadataChange: (
      terminalId: string,
      metadata: {
        cliKind: "codex" | "claude" | "antigravity" | null;
        label: string;
      },
    ) => {
      if (!activeThreadId) return;
      storeSetTerminalMetadata(activeThreadId, terminalId, metadata);
    },
    onTerminalActivityChange: (
      terminalId: string,
      activity: {
        hasRunningSubprocess: boolean;
        agentState: "running" | "attention" | "review" | null;
      },
    ) => {
      if (!activeThreadId) return;
      storeSetTerminalActivity(activeThreadId, terminalId, activity);
    },
    ...(canAddTerminalContextToChat ? { onAddTerminalContext: addTerminalContextToDraft } : {}),
  };
  const {
    runProjectScript,
    saveProjectScript,
    updateProjectScript,
    deleteProjectScript,
    lastInvokedScriptByProjectId,
  } = useChatProjectScripts({
    activeThreadId,
    activeThread,
    activeProject,
    gitCwd,
    isGroupContainer,
    setThreadError,
  });
  const stopActiveThreadSession = useCallback(async () => {
    const api = readNativeApi();
    if (
      !api ||
      !isServerThread ||
      !activeThread ||
      activeThread.session === null ||
      activeThread.session.status === "closed"
    ) {
      return;
    }

    await api.orchestration.dispatchCommand({
      type: "thread.session.stop",
      commandId: newCommandId(),
      threadId: activeThread.id,
      createdAt: new Date().toISOString(),
    });
  }, [activeThread, isServerThread]);
  const {
    handoffBusy,
    worktreeHandoffDialogOpen,
    setWorktreeHandoffDialogOpen,
    worktreeHandoffName,
    setWorktreeHandoffName,
    onHandoffToWorktree,
    onHandoffToLocal,
    confirmWorktreeHandoff,
  } = useThreadWorkspaceHandoff({
    activeProject,
    activeThread,
    activeRootBranch,
    activeThreadAssociatedWorktree,
    isServerThread,
    stopActiveThreadSession,
    runProjectScript,
  });
  const {
    persistRuntimeModeChange,
    handleRuntimeModeChange,
    handleInteractionModeChange,
    resetInteractionMode,
    persistThreadSettingsForNextTurn,
  } = useChatRuntimeModes({
    onRuntimeModePersisted: acknowledgeRuntimeModeChange,
    threadId,
    activeThread,
    serverThread,
    isLocalDraftThread,
    runtimeMode,
    interactionMode,
    selectedProvider,
    selectedRuntimeModel,
    selectedModelSelection,
    activeProviderStatus,
    scheduleComposerFocus,
  });
  // The dismissal ref is written here, not inside a state updater: React may replay updaters.
  const togglePlanSidebar = useCallback(() => {
    if (planSidebarOpen) {
      planSidebarDismissedForTurnRef.current =
        activeTaskList?.turnId ?? sidebarProposedPlan?.turnId ?? "__dismissed__";
    } else {
      planSidebarDismissedForTurnRef.current = null;
    }
    setPlanSidebarOpen(!planSidebarOpen);
  }, [
    planSidebarOpen,
    setPlanSidebarOpen,
    planSidebarDismissedForTurnRef,
    activeTaskList?.turnId,
    sidebarProposedPlan?.turnId,
  ]);

  const {
    showScrollToBottom,
    isUserScrollDetached,
    tailAnchorScrollInFlightRef,
    armTranscriptAutoFollow,
    onTranscriptNavigate,
    onIsAtEndChange,
    onScrollToBottom,
    onMessagesClickCaptureBase,
    onMessagesPointerDownBase,
    onMessagesPointerUpBase,
    onMessagesPointerCancelBase,
    onMessagesScrollBase,
    onMessagesTouchEndBase,
    onMessagesTouchMoveBase,
    onMessagesTouchStartBase,
    onMessagesWheelBase,
    onEmbeddedScrollIntent,
  } = useChatTranscriptScroll({
    activeThreadId,
    legendListRef,
    timelineEntries,
    hasStreamingAssistantText,
    composerTranscriptInsetPx,
    isInactiveSplitPane,
  });
  useLayoutEffect(() => {
    if (settings.anchorSentMessagesToTop) return;
    tailAnchorScrollInFlightRef.current = false;
    setTailAnchor(null);
  }, [settings.anchorSentMessagesToTop, tailAnchorScrollInFlightRef]);
  const selectionChatEnvMode = useProjectEnvironmentStore((state) =>
    activeProject ? state.envModeByProjectId[activeProject.id] : undefined,
  );
  const {
    pendingTranscriptSelectionAction,
    commitTranscriptAssistantSelection,
    dismissTranscriptSelectionAction,
    onMessagesClickCapture,
    onMessagesMouseUp,
    onMessagesPointerCancel,
    onMessagesPointerDown,
    onMessagesPointerUp,
    onMessagesScroll,
    onMessagesTouchEnd,
    onMessagesTouchMove,
    onMessagesTouchStart,
    onMessagesWheel,
  } = useTranscriptAssistantSelectionAction({
    threadId,
    enabled:
      Boolean(activeThread) &&
      !isInactiveSplitPane &&
      !isSidechatExpired &&
      pendingUserInputs.length === 0 &&
      !isComposerApprovalState,
    composerImagesRef,
    composerFilesRef,
    composerAssistantSelectionsRef,
    addComposerAssistantSelectionToDraft,
    canReferenceAssistantSelection: (selection) =>
      !isPendingSetupBubbleId(MessageId.makeUnsafe(selection.assistantMessageId)),
    scheduleComposerFocus,
    onMessagesClickCaptureBase,
    onMessagesPointerCancelBase,
    onMessagesPointerDownBase,
    onMessagesPointerUpBase,
    onMessagesScrollBase,
    onMessagesTouchEndBase,
    onMessagesTouchMoveBase,
    onMessagesTouchStartBase,
    onMessagesWheelBase,
  });

  // Runs for unfocused split panes too: a side chat in a narrow dock is always one, and skipping it left the footer clipped.
  useLayoutEffect(() => {
    const composerForm = composerFormRef.current;
    if (!composerForm) return;
    const measureComposerFormWidth = () => composerForm.clientWidth;
    const syncComposerFooterLayout = () => {
      const composerFormWidth = measureComposerFormWidth();
      const nextCompact = shouldUseCompactComposerFooter(composerFormWidth, {
        hasWideActions: composerFooterHasWideActions,
      });
      setIsComposerFooterCompact((previous) => (previous === nextCompact ? previous : nextCompact));
      const footerRow =
        composerStatusRowRef.current ??
        composerForm.querySelector<HTMLElement>("[data-chat-composer-footer]");
      if (footerRow) {
        const rowOverflows = footerRow.scrollWidth > footerRow.clientWidth + 1;
        const leadingCluster = footerRow.querySelector<HTMLElement>("[data-chat-composer-leading]");
        const leadingClips =
          nextCompact &&
          leadingCluster !== null &&
          leadingCluster.scrollWidth > leadingCluster.clientWidth + 1;
        const modelLabel = footerRow.querySelector<HTMLElement>("[data-composer-model-label]");
        const modelLabelNeedsSpace =
          modelLabel !== null &&
          modelLabel.scrollWidth > modelLabel.clientWidth + 1 &&
          (composerFooterTierRef.current < COMPOSER_FOOTER_MODEL_LABEL_TIER ||
            modelLabel.clientWidth < COMPOSER_MODEL_LABEL_MIN_VISIBLE_WIDTH_PX);
        const nextStep = resolveNextComposerFooterTier({
          currentTier: composerFooterTierRef.current,
          clientWidth: footerRow.clientWidth,
          isOverflowing: rowOverflows || leadingClips || modelLabelNeedsSpace,
          demotionWidths: composerFooterDemotionWidthsRef.current,
        });
        composerFooterDemotionWidthsRef.current = nextStep.demotionWidths;
        if (nextStep.tier !== composerFooterTierRef.current) {
          composerFooterTierRef.current = nextStep.tier;
          setComposerFooterTier(nextStep.tier);
        }
      }
    };
    composerFooterLayoutSyncRef.current = syncComposerFooterLayout;

    const measuredHeight = Math.ceil(composerForm.getBoundingClientRect().height);
    composerFormHeightRef.current = measuredHeight;
    syncComposerFooterLayout();
    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver((entries) => {
      syncComposerFooterLayout();
      const formEntry = entries.find((entry) => entry.target === composerForm);
      if (formEntry) composerFormHeightRef.current = formEntry.contentRect.height;
    });

    observer.observe(composerForm);
    if (composerStatusRowRef.current) observer.observe(composerStatusRowRef.current);
    return () => {
      observer.disconnect();
    };
  }, [
    setIsComposerFooterCompact,
    setComposerFooterTier,
    composerFooterTierRef,
    composerFooterDemotionWidthsRef,
    composerFooterLayoutSyncRef,
    composerFormRef,
    composerFormHeightRef,
    activeThread?.id,
    composerFooterHasWideActions,
    isCenteredEmptyLanding,
  ]);
  const canvasSelectionCard = useCanvasSelectionCard(threadId);
  const composerPrediction = useComposerPrediction({
    target: resolveComposerPredictionTarget({
      enabled:
        settings.showComposerSuggestions &&
        readExecutionContext()?.execution.capabilities.composerPredictions === true &&
        isServerThread &&
        !isEditorRail &&
        !isInactiveSplitPane &&
        !activeThreadIsSidechat,
      hostId: executionNamespace() ?? null,
      threadId: activeThread?.id ?? null,
      providerInstanceId: resolveComposerPredictionInstanceId(activeThread),
      latestTurn: activeLatestTurn,
      latestTurnSettled,
      hasStreamingAssistant: hasStreamingAssistantText,
    }),
    canShow: canShowComposerPrediction({
      prompt,
      hasAttachments:
        composerImages.length > 0 ||
        composerFiles.length > 0 ||
        composerTerminalContexts.length > 0 ||
        composerPastedTexts.length > 0 ||
        composerAssistantSelections.length > 0 ||
        composerBrowserAnnotations.length > 0 ||
        composerPullRequestContexts.length > 0 ||
        composerFileComments.length > 0 ||
        canvasSelectionCard !== null,
      menuOpen: composerMenuOpen,
      hasLiveTurn: isWorking,
      hasQueuedTurns: visibleQueuedComposerTurns.length > 0,
      hasPendingUserInput: pendingUserInputs.length > 0 || activePendingProgress !== null,
      isApprovalState: isComposerApprovalState,
      isReadOnly:
        isSubagentThreadView || isNativeSubagentMessagingUnavailable || isComposerEditorDisabled,
    }),
    prompt,
  });

  const composerSingleRow = useComposerSingleRow({
    formRef: composerFormRef,
    prompt: activePendingProgress ? activePendingProgress.customAnswer : prompt,
    prediction: composerPrediction.ghost,
    eligible:
      !isCenteredEmptyLanding &&
      !isComposerApprovalState &&
      !showPlanFollowUpPrompt &&
      !(pendingAutomationConversation && pendingAutomationConversation.threadId === threadId) &&
      !(serverThread?.snoozedUntil != null && serverThread.archivedAt == null) &&
      !isPreparingComposerImages &&
      composerAssistantSelections.length === 0 &&
      composerBrowserAnnotations.length === 0 &&
      composerFileComments.length === 0 &&
      composerPastedTexts.length === 0 &&
      composerPullRequestContexts.length === 0 &&
      composerFiles.length === 0 &&
      composerImages.length === 0 &&
      canvasSelectionCard === null,
  });

  useEffect(() => {
    const openPlanSidebar = planSidebarOpenOnNextThreadRef.current;
    planSidebarOpenOnNextThreadRef.current = false;
    planSidebarDismissedForTurnRef.current = null;
    const settle = window.setTimeout(() => {
      setPullRequestDialogState(null);
      setRenameDialogOpen(false);

      setPlanSidebarOpen(openPlanSidebar);
    }, 0);
    return () => window.clearTimeout(settle);
  }, [
    setPlanSidebarOpen,
    planSidebarDismissedForTurnRef,
    planSidebarOpenOnNextThreadRef,
    setPullRequestDialogState,
    setRenameDialogOpen,
    activeThread?.id,
  ]);

  const resolvedComposerHighlightedItemId = useMemo(
    () =>
      resolveComposerHighlightedItemId({
        menuOpen: composerMenuOpen,
        highlightedItemId: composerHighlightedItemId,
        items: composerMenuItems,
      }),
    [composerHighlightedItemId, composerMenuItems, composerMenuOpen],
  );
  if (resolvedComposerHighlightedItemId !== composerHighlightedItemId) {
    setComposerHighlightedItemId(resolvedComposerHighlightedItemId);
  }

  useEffect(() => {
    const settle = window.setTimeout(() => {
      setIsRevertingCheckpoint(false);
    }, 0);
    return () => window.clearTimeout(settle);
  }, [setIsRevertingCheckpoint, activeThread?.id]);

  useLayoutEffect(() => {
    if (
      !activeThread?.id ||
      terminalState.terminalOpen ||
      isInactiveSplitPane ||
      composerFocusOnRequest
    ) {
      return;
    }
    // Claim focus in the commit that activates the thread: text typed right behind the
    // shortcut is queued behind this commit and would land on <body> until the next frame.
    // The claim reports no change, so the draft store is not written while the route swaps.
    const target = resolveComposerFocusTarget();
    if (target && target !== "owned-elsewhere") target.claimFocusAtEnd();
    const frame = window.requestAnimationFrame(() => {
      focusComposer();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [
    activeThread?.id,
    composerFocusOnRequest,
    focusComposer,
    isInactiveSplitPane,
    resolveComposerFocusTarget,
    terminalState.terminalOpen,
  ]);

  useLayoutEffect(() => {
    setExpandedImage(null);
    setWorktreeHandoffDialogOpen(false);
  }, [setExpandedImage, setWorktreeHandoffDialogOpen, threadId]);

  useEffect(() => {
    dragDepthRef.current = 0;
    const settle = window.setTimeout(() => {
      setComposerHighlightedItemId(null);
      setComposerCursor(
        collapseExpandedComposerCursor(promptRef.current, promptRef.current.length),
      );
      setComposerTrigger(detectComposerTrigger(promptRef.current, promptRef.current.length));
      setIsDragOverComposer(false);
    }, 0);
    return () => window.clearTimeout(settle);
  }, [
    promptRef,
    setComposerCursor,
    setComposerTrigger,
    setIsDragOverComposer,
    setComposerHighlightedItemId,
    dragDepthRef,
    threadId,
  ]);

  useEffect(() => {
    if (!composerMenuOpen) {
      return;
    }

    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      setComposerCommandPicker(null);
      setComposerHighlightedItemId(null);
      setComposerTrigger(null);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    setComposerTrigger,
    setComposerCommandPicker,
    setComposerHighlightedItemId,
    composerMenuOpen,
  ]);

  const activeWorktreePath = isGroupContainer ? null : activeThread?.worktreePath;
  const envMode: DraftThreadEnvMode = isGroupContainer
    ? "local"
    : isServerThread
      ? resolveThreadEnvironmentMode({
          envMode: activeThread?.envMode,
          worktreePath: activeWorktreePath ?? null,
        })
      : (draftThread?.envMode ?? "local");
  const envState = resolveThreadWorkspaceState({
    envMode: resolvedThreadEnvMode,
    worktreePath: resolvedThreadWorktreePath,
  });

  // Assemble once so send callbacks depend on one value instead of six easy-to-forget ones (commit ca0e72f3e).
  const turnDispatchSettings = useMemo<TurnDispatchSettings>(
    () => ({
      modelSelection: selectedModelSelection,
      providerOptions: providerOptionsForDispatch,
      enableComputerControl,
      computerControlMode,
      computerControlGeneration,
      assistantDeliveryMode,
      runtimeMode,
      interactionMode,
      envMode,
    }),
    [
      assistantDeliveryMode,
      computerControlGeneration,
      computerControlMode,
      enableComputerControl,
      envMode,
      interactionMode,
      providerOptionsForDispatch,
      runtimeMode,
      selectedModelSelection,
    ],
  );

  useEffect(() => {
    if (!activeThreadId) return;
    const previous = terminalOpenByThreadRef.current[activeThreadId] ?? false;
    const current = Boolean(terminalState.terminalOpen);

    if (!previous && current) {
      terminalOpenByThreadRef.current[activeThreadId] = current;
      requestTerminalFocus();
      return;
    } else if (previous && !current) {
      terminalOpenByThreadRef.current[activeThreadId] = current;
      const frame = window.requestAnimationFrame(() => {
        focusComposer();
      });
      return () => {
        window.cancelAnimationFrame(frame);
      };
    }

    terminalOpenByThreadRef.current[activeThreadId] = current;
  }, [
    terminalOpenByThreadRef,
    activeThreadId,
    focusComposer,
    requestTerminalFocus,
    terminalState.terminalOpen,
  ]);

  useEffect(() => {
    if (!activeThreadId) {
      activatedThreadIdRef.current = null;
      return;
    }
    if (activatedThreadIdRef.current === activeThreadId) {
      return;
    }
    activatedThreadIdRef.current = activeThreadId;
    if (terminalState.entryPoint !== "terminal") {
      return;
    }
    storeOpenTerminalThreadPage(activeThreadId);
  }, [activatedThreadIdRef, activeThreadId, storeOpenTerminalThreadPage, terminalState.entryPoint]);

  useEffect(() => {
    if (!terminalWorkspaceOpen) {
      return;
    }

    if (terminalState.workspaceActiveTab === "terminal") {
      requestTerminalFocus();
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      focusComposer();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [
    focusComposer,
    requestTerminalFocus,
    terminalState.workspaceActiveTab,
    terminalWorkspaceOpen,
  ]);

  const onInterrupt = useCallback(async () => {
    const api = readNativeApi();
    if (!api || !activeThread) return;
    const releaseQueueHold = holdQueuedComposerTurnsForStop(activeThread.id);
    await api.orchestration
      .dispatchCommand({
        type: "thread.turn.interrupt",
        requestedBy: "user",
        ...(activeThread.usageLimitRecovery && phase !== "running"
          ? { usageLimitRecoveryId: activeThread.usageLimitRecovery.id }
          : {}),
        commandId: newCommandId(),
        threadId: activeThread.id,
        createdAt: new Date().toISOString(),
      })
      .catch((error: unknown) => {
        releaseQueueHold();
        throw error;
      });
  }, [activeThread, phase]);

  const onInterruptFromStopControl = useCallback(() => {
    void onInterrupt().catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: t("chat:couldNotStopTheCurrentResponse"),
        description:
          error instanceof Error
            ? error.message
            : t("chat:theInterruptRequestFailedTryAgainInAMoment"),
      });
    });
  }, [onInterrupt, t]);

  const onStopWorkflowRun = useCallback(async () => {
    const api = readNativeApi();
    if (!api || !activeThread || !workflowRunState) return;
    await api.orchestration.dispatchCommand({
      type: "thread.task.stop",
      commandId: newCommandId(),
      threadId: activeThread.id,
      taskId: workflowRunState.workflowTaskId,
      createdAt: new Date().toISOString(),
    });
  }, [activeThread, workflowRunState]);

  const {
    backgroundSubagent: onBackgroundSubagentStripItem,
    stopSubagent: onStopSubagentStripItem,
  } = useSubagentRunControls(stripSourceThreadId);

  const onBackgroundAllForegroundSubagentStripItems = useCallback(async () => {
    const foreground = collectForegroundRunningSubagentStripItems(composerSubagentStripItems);
    await Promise.all(foreground.map((item) => onBackgroundSubagentStripItem(item)));
  }, [composerSubagentStripItems, onBackgroundSubagentStripItem]);
  const onPauseWorkflowRun = useCallback(async () => {
    if (!workflowRunState || !activeThreadId) return;
    const { workflowTaskId } = workflowRunState;
    markWorkflowRunPaused(activeThreadId, workflowTaskId);
    await onStopWorkflowRun();
  }, [activeThreadId, markWorkflowRunPaused, onStopWorkflowRun, workflowRunState]);

  const onDismissWorkflowRun = useCallback(() => {
    if (!workflowRunState || !activeThreadId) return;
    const { workflowTaskId } = workflowRunState;
    markWorkflowRunDismissed(activeThreadId, workflowTaskId);
  }, [activeThreadId, markWorkflowRunDismissed, workflowRunState]);

  const onProviderModelSelect = useCallback(
    async (
      provider: ProviderKind,
      model: ModelSlug,
      selectionOptions?: ComposerModelSelectionOptions,
    ) => {
      if (!activeThread) return;
      if (lockedProvider !== null && provider !== lockedProvider) {
        scheduleComposerFocus();
        return;
      }
      const resolvedInstanceId =
        selectionOptions?.instanceId ?? resolveDefaultProviderInstanceId(settings, provider);
      const lockedInstanceId =
        lockedProvider !== null
          ? (activeThread.session?.providerInstanceId ??
            activeThread.modelSelection.instanceId ??
            selectedProviderInstanceId)
          : undefined;
      if (lockedInstanceId && resolvedInstanceId !== lockedInstanceId) {
        scheduleComposerFocus();
        return;
      }
      const resolvedModel = resolveCommittedProviderModel({
        selectedModel: model,
        availableOptions:
          modelOptionsByProviderInstance[resolvedInstanceId] ?? modelOptionsByProvider[provider],
        fallback: () => resolveAppModelSelection(provider, customModelsByProvider, model),
      });
      const runtimeModel = resolveRuntimeModelDescriptor({
        provider,
        model: resolvedModel,
        runtimeModels:
          runtimeModelsByProviderInstance[resolvedInstanceId] ?? runtimeModelsByProvider[provider],
      });
      const nextModelSelection = buildModelSelection(
        provider,
        resolvedModel,
        selectionOptions?.modelOptions,
        provider === "claudeAgent" ? runtimeModel?.supportsAutoMode : undefined,
        { instanceId: resolvedInstanceId },
      );
      const providerStatus = findProviderStatus(providerStatuses, provider, resolvedInstanceId);
      const nextRuntimeMode =
        runtimeMode === "auto" &&
        !providerModelSupportsAutoRuntimeMode(provider, runtimeModel, providerStatus)
          ? "approval-required"
          : normalizeRuntimeModeForProvider(runtimeMode, provider);
      const didCommitSelection = await commitAfterRuntimeModePersistence({
        currentRuntimeMode: runtimeMode,
        nextRuntimeMode,
        persistRuntimeMode: persistRuntimeModeChange,
        commit: () => {
          setComposerDraftModelSelectionAndSticky(activeThread.id, nextModelSelection);
          if (provider === "cursor" && !selectionOptions?.modelOptions) {
            setComposerDraftProviderModelOptions(
              activeThread.id,
              provider,
              undefined,
              buildCollapsedCursorModelOptionsReset({
                provider,
                instanceId: resolvedInstanceId,
                model: resolvedModel,
                showExpandedCursorModelVariants,
              }) ?? {
                persistSticky: true,
                model: resolvedModel,
                instanceId: resolvedInstanceId,
              },
            );
          }
        },
      });
      if (!didCommitSelection) {
        scheduleComposerFocus();
        return;
      }
      scheduleComposerFocus();
    },
    [
      activeThread,
      customModelsByProvider,
      lockedProvider,
      modelOptionsByProvider,
      modelOptionsByProviderInstance,
      persistRuntimeModeChange,
      providerStatuses,
      runtimeMode,
      runtimeModelsByProvider,
      runtimeModelsByProviderInstance,
      scheduleComposerFocus,
      selectedProviderInstanceId,
      settings,
      setComposerDraftModelSelectionAndSticky,
      setComposerDraftProviderModelOptions,
      showExpandedCursorModelVariants,
    ],
  );

  const onProviderInstanceSelect = useCallback(
    (instanceId: ProviderInstanceId) => {
      void onProviderModelSelect(selectedProvider, selectedModelForPickerWithCustomFallback, {
        instanceId,
      });
    },
    [onProviderModelSelect, selectedModelForPickerWithCustomFallback, selectedProvider],
  );
  const openProviderAccountSettings = useCallback(() => {
    void navigate({
      to: "/settings",
      search: {
        section: "accounts",
        target: providerAccountsSectionId(selectedProvider),
      },
    });
  }, [navigate, selectedProvider]);

  const copyThreadIdToClipboard = useCopyThreadIdToClipboard();

  const handleCycleEffort = useCallback(() => {
    if (!cycleEffort()) return false;
    setIsModelPickerOpen(false);
    setIsTraitsPickerOpen(false);
    return true;
  }, [cycleEffort]);

  const closeActiveThreadTabRef = useRef<(() => boolean) | null>(null);
  const onCloseActiveThreadTab = useStableCallback(() => {
    return closeActiveThreadTabRef.current?.() ?? false;
  });
  const onCloseDockTerminalPane = useStableCallback((paneId: string) => {
    if (!activeThreadId) return;
    void closeDockTerminalPane({
      hostThreadId: activeThreadId,
      paneId,
      confirmationEnabled: settings.confirmTerminalTabClose,
    });
  });

  useChatKeyboardShortcuts({
    onToggleDevicePanel,
    onToggleRightDock,
    onToggleDockTerminal,
    onSplitSurface,
    surfaceMode,
    isFocusedPane,
    activeThreadId,
    hasLiveTurn,
    composerFormRef,
    onInterruptFromStopControl,
    composerSubagentStripItems,
    onBackgroundAllForegroundSubagentStripItems,
    isVoiceRecording,
    isVoiceTranscribing,
    onVoiceRecordingEnter: finishComposerVoiceRecordingFromEnter,
    isComposerApprovalState,
    terminalState,
    terminalWorkspaceOpen,
    terminalWorkspaceTerminalTabActive,
    terminalWorkspaceChatTabActive,
    keybindings,
    toggleComposerFocus,
    shouldRenderChatPaneContent,
    setThreadFindOpen,
    setThreadFindFocusNonce,
    handleModelPickerOpenChange,
    scheduleComposerFocus,
    modelOptionsByProvider,
    modelOptionsByProviderInstance,
    selectedProvider,
    selectedProviderInstanceId,
    selectedModel,
    onProviderModelSelect,
    handleTraitsPickerOpenChange,
    cycleEffort: handleCycleEffort,
    toggleTerminalVisibility,
    setTerminalOpen,
    closeTerminal,
    createTerminalFromShortcut,
    openNewFullWidthTerminal,
    closeActiveWorkspaceView,
    setTerminalWorkspaceTab,
    onCloseActiveThreadTab,
    onCloseDockTerminalPane,
    onToggleDiff,
    commitAndPushTriggerRef,
    showGitActions,
    isGitRepo,
    onToggleBrowser,
    copyThreadIdToClipboard,
    activeProject,
    runProjectScript,
    activeThread,
  });

  const toggleComposerVoiceRecording = useCallback(() => {
    if (isVoiceTranscribing) {
      return;
    }
    if (isVoiceRecording) {
      void submitComposerVoiceRecording();
      return;
    }
    void startComposerVoiceRecording();
  }, [
    isVoiceRecording,
    isVoiceTranscribing,
    startComposerVoiceRecording,
    submitComposerVoiceRecording,
  ]);

  const addComposerImages = useCallback(
    (files: readonly File[]) => {
      if (!activeThreadId || files.length === 0 || isSidechatExpired) return;

      if (pendingUserInputs.length > 0) {
        toastManager.add({
          type: "error",
          title: t("chat:attachImagesAfterAnsweringPlanQuestions"),
        });
        return;
      }

      enqueueComposerImages(files);
    },
    [activeThreadId, enqueueComposerImages, isSidechatExpired, pendingUserInputs.length, t],
  );

  const removeComposerImage = (imageId: string) => {
    removeComposerImageFromDraft(imageId);
  };

  const addComposerFiles = useCallback(
    (files: readonly File[]) => {
      if (!activeThreadId || files.length === 0 || isSidechatExpired) return;

      if (pendingUserInputs.length > 0) {
        toastManager.add({
          type: "error",
          title: t("chat:attachFilesAfterAnsweringPlanQuestions"),
        });
        return;
      }

      const { files: nextFiles, error } = buildComposerFileAttachmentsFromFiles({
        files,
        existingAttachmentCount: effectiveComposerAttachmentCount(
          useComposerDraftStore.getState().draftsByThreadId[activeThreadId],
        ),
      });

      const insertedCount = nextFiles.length > 0 ? addComposerFilesToDraft(nextFiles) : 0;
      setThreadError(
        activeThreadId,
        insertedCount < nextFiles.length
          ? `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} references per message.`
          : error,
      );
    },
    [
      activeThreadId,
      addComposerFilesToDraft,
      isSidechatExpired,
      pendingUserInputs.length,
      setThreadError,
      t,
    ],
  );

  const addComposerAttachments = useCallback(
    (files: readonly File[]) => {
      const { imageFiles, genericFiles } = splitComposerDropzoneFiles(files);
      if (imageFiles.length > 0) {
        addComposerImages(imageFiles);
      }
      if (genericFiles.length > 0) {
        addComposerFiles(genericFiles);
      }
    },
    [addComposerFiles, addComposerImages],
  );

  const removeComposerFile = (fileId: string) => {
    discardPromptHistoryNavigationForComposerMutation();
    removeComposerDraftFile(threadId, fileId);
  };

  const {
    onComposerPaste,
    onComposerDragEnter,
    onComposerDragOver,
    onComposerDragLeave,
    onComposerDrop,
  } = useComposerDropzone({
    disabled: isSidechatExpired,
    addImages: addComposerImages,
    fileSupport: {
      genericFiles: "accept",
      addFiles: addComposerFiles,
    },
    appendReferenceText: (referenceText) => appendComposerPromptText(threadId, referenceText),
    appendPathMentions: (paths) => {
      for (const absolutePath of paths) {
        appendComposerPromptText(threadId, formatComposerMentionToken(absolutePath));
      }
    },
    dragDepthRef,
    focusComposer,
    setIsDragOverComposer,
  });

  const { isThreadDragOverComposer, threadMentionDropzoneProps } = useComposerThreadMentionDrop({
    disabled: isSidechatExpired,
    currentThreadId: threadId,
    onDropThread: (droppedThreadId) => {
      const state = useStore.getState();
      const mention = resolveThreadMentionForThreadId({
        threads: createComposerThreadMentionSourcesSelector()(state),
        projects: state.projects,
        currentThreadId: threadId,
        threadId: droppedThreadId,
      });
      if (!mention) {
        toastManager.add({
          type: "error",
          title: t("chat:couldNotReferenceThisChat"),
          description: t("chat:thisChatIsUnavailableOrCannotBeMentionedHere"),
        });
        return;
      }
      discardPromptHistoryNavigationForComposerMutation();
      appendComposerPromptText(threadId, formatComposerMentionToken(mention.name));
      updateSelectedComposerMentions((existing) => [
        ...existing.filter((existingMention) => existingMention.name !== mention.name),
        mention,
      ]);
    },
  });

  const onRevertToTurnCount = useCallback(
    async (turnCount: number) => {
      const api = readNativeApi();
      if (!api || !activeThread || isRevertingCheckpoint) return;

      if (hasLiveTurn || isSendBusy || isConnecting) {
        setThreadError(activeThread.id, "Interrupt the current turn before reverting checkpoints.");
        return;
      }
      const confirmed = await api.dialogs.confirm(
        [
          `Revert this thread to checkpoint ${turnCount}?`,
          "This will discard newer messages and turn diffs in this thread.",
          "This action cannot be undone.",
        ].join("\n"),
      );
      if (!confirmed) {
        return;
      }

      setIsRevertingCheckpoint(true);
      setThreadError(activeThread.id, null);
      try {
        await api.orchestration.dispatchCommand({
          type: "thread.checkpoint.revert",
          commandId: newCommandId(),
          threadId: activeThread.id,
          turnCount,
          scope: "thread",
          createdAt: new Date().toISOString(),
        });
      } catch (err) {
        setThreadError(
          activeThread.id,
          err instanceof Error ? err.message : "Failed to revert thread state.",
        );
      }
      setIsRevertingCheckpoint(false);
    },
    [
      setIsRevertingCheckpoint,
      activeThread,
      hasLiveTurn,
      isConnecting,
      isRevertingCheckpoint,
      isSendBusy,
      setThreadError,
    ],
  );

  const onUndoTurnFiles = useCallback(
    async (turnCounts: readonly number[]) => {
      const api = readNativeApi();
      if (!api || !activeThread || isRevertingCheckpoint || turnCounts.length === 0) return;

      if (hasLiveTurn || isSendBusy || isConnecting) {
        setThreadError(activeThread.id, "Interrupt the current turn before undoing file changes.");
        return;
      }
      const confirmed = await api.dialogs.confirm(
        [
          "Undo the file changes shown in this card?",
          "Earlier file changes will remain available to undo.",
          "Messages and provider conversation history will be kept.",
          "This action cannot be undone.",
        ].join("\n"),
      );
      if (!confirmed) return;

      setIsRevertingCheckpoint(true);
      setThreadError(activeThread.id, null);
      // The server refuses to undo a turn while newer file changes are applied, so revert newest-first and stop at the first failure.
      const orderedTurnCounts = [...new Set(turnCounts)].toSorted((left, right) => right - left);
      const requestedAt = new Date().toISOString();
      setPendingFileUndo({
        threadId: activeThread.id,
        turnCounts: orderedTurnCounts,
        existingFailureActivityIds: activeThread.activities
          .filter((activity) => activity.kind === CHECKPOINT_REVERT_FAILED_ACTIVITY_KIND)
          .map((activity) => activity.id),
      });
      const dispatchReverts = async () => {
        for (const turnCount of orderedTurnCounts) {
          await api.orchestration.dispatchCommand({
            type: "thread.checkpoint.revert",
            commandId: newCommandId(),
            threadId: activeThread.id,
            turnCount,
            scope: "files",
            createdAt: requestedAt,
          });
        }
      };
      await dispatchReverts().catch((err: unknown) => {
        setPendingFileUndo(null);
        setIsRevertingCheckpoint(false);
        setThreadError(
          activeThread.id,
          err instanceof Error ? err.message : "Failed to undo file changes.",
        );
      });
    },
    [
      setIsRevertingCheckpoint,
      setPendingFileUndo,
      activeThread,
      hasLiveTurn,
      isConnecting,
      isRevertingCheckpoint,
      isSendBusy,
      setThreadError,
    ],
  );

  // Stable: it reads the whole thread, which changes with every streamed token.
  const onCreateHandoffThread = useStableCallback(async (target: ThreadHandoffTarget) => {
    if (!activeThread || handoffDisabled) {
      return;
    }

    try {
      await createThreadHandoff(activeThread, target.provider, target.instanceId);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: t("chat:toast_couldNotCreateHandoffThread"),
        description:
          error instanceof Error
            ? error.message
            : t("chat:toast_couldNotCreateHandoffThreadDescription"),
      });
    }
  });

  const onContinueHandoffInThread = useStableCallback(async (target: ThreadHandoffTarget) => {
    if (!activeThread || handoffDisabled) {
      return;
    }

    try {
      await continueThreadHandoff(activeThread, target.provider, target.instanceId);
    } catch (error) {
      if (error instanceof ProviderHandoffBackgroundTasksError) return;
      toastManager.add({
        type: "error",
        title: "Could not hand off this thread",
        description:
          error instanceof Error
            ? error.message
            : "An error occurred while handing off the thread.",
      });
    }
  });

  const onStopTasksAndSwitchProvider = useStableCallback(async () => {
    if (!activeThread || !blockedProviderHandoff) {
      return;
    }
    const target = blockedProviderHandoff.info.targetModelSelection;
    try {
      await continueThreadHandoff(activeThread, target.provider, target.instanceId, target, {
        stopBackgroundTasks: true,
      });
      scheduleComposerFocus();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: t("chat:couldNotHandOffThisThread"),
        description:
          error instanceof Error
            ? error.message
            : t("chat:anErrorOccurredWhileHandingOffTheThread"),
      });
    }
  });

  const clearComposerInput = useCallback(
    (threadId: ThreadId) => {
      promptHistoryNavigationRef.current = null;
      applyingPromptHistoryNavigationRef.current = false;
      expectedPromptHistoryPromptRef.current = null;
      promptRef.current = "";
      setRestoredQueuedSourceProposedPlan(threadId, null);
      clearComposerDraftContent(threadId);
      updateSelectedComposerSkills([]);
      updateSelectedComposerMentions([]);
      setComposerHighlightedItemId(null);
      setComposerCursor(0);
      setComposerTrigger(null);
    },
    [
      promptRef,
      setComposerCursor,
      setComposerTrigger,
      promptHistoryNavigationRef,
      applyingPromptHistoryNavigationRef,
      expectedPromptHistoryPromptRef,
      setComposerHighlightedItemId,
      clearComposerDraftContent,
      setRestoredQueuedSourceProposedPlan,
      updateSelectedComposerMentions,
      updateSelectedComposerSkills,
    ],
  );

  const automationCreation = useChatAutomationCreation({
    threadId,
    activeProject,
    automationDraftSubmittingRef,
    isServerThread,
    activeThread,
    providerOptionsForDispatch,
    setIsAutomationDraftSubmitting,
    queryClient,
    clearComposerInput,
    resetAutomationDraftState,
    activeThreadAssociatedWorktree,
    threadNotes,
    selectedModelSelection,
    runtimeMode,
    interactionMode,
    automationDraftForm,
    automationDraftWarnings,
    acknowledgedAutomationWarnings,
  });
  const { submitAutomationDraft } = automationCreation;

  const lateComposerSendHandlersRef = useRef<LateComposerSendHandlers | null>(null);
  const {
    setQueuedSteerGate,
    removeQueuedComposerTurn,
    onSteerQueuedComposerTurn,
    onEditQueuedComposerTurn,
    queuePause,
    steerInFlight,
    onResumeQueuedComposerTurns,
    onEditPausedQueuedComposerTurn,
  } = useChatQueuedTurns({
    threadId,
    queuedComposerTurns,
    activeThread,
    promptRef,
    clearComposerDraftContent,
    setComposerDraftPrompt,
    setDraftThreadContext,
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
    setRestoredQueuedSourceProposedPlan,
    setComposerDraftModelSelection,
    setComposerDraftRuntimeMode,
    setComposerDraftInteractionMode,
    setComposerDraftComputerControlMode,
    setComposerDraftComputerControl,
    setComposerCursor,
    setComposerTrigger,
    scheduleComposerFocus,
    removeQueuedComposerTurnFromDraft,
    lateComposerSendHandlersRef,
    insertQueuedComposerTurn,
    phase,
    localDispatch,
    isLocalDraftThread,
    activeLatestTurn,
    isConnecting,
    activePendingApproval,
    activePendingProgress,
    pendingUserInputs,
    hasPendingCacheReview: activeThread?.claudeCacheReview != null,
    sendInFlightRef,
    sendPreflightInFlightRef,
  });

  const canSendWithProviderHandoff = useStableCallback(
    (modelSelection?: ModelSelection): boolean => {
      const target = modelSelection ?? selectedModelSelection;
      if (
        !activeThread ||
        !providerSwitchBlocked ||
        !turnNeedsProviderHandoff({ thread: activeThread, modelSelection: target })
      ) {
        return true;
      }
      const targetName =
        target.provider === activeThread.modelSelection.provider
          ? (providerInstances.find((instance) => instance.instanceId === target.instanceId)
              ?.label ?? target.provider)
          : (PROVIDER_DISPLAY_NAMES[target.provider] ?? target.provider);
      toastManager.add({
        type: "error",
        title: `Cannot switch to ${targetName} yet`,
        description:
          "Wait for the current turn to finish and answer any pending request, then send again.",
      });
      return false;
    },
  );
  const prepareProviderHandoffForSend = useStableCallback(
    async (threadForSend: Thread, selectionForSend: ModelSelection): Promise<void> => {
      if (mateEngine) {
        await saveMateEngineNow(threadForSend.id, selectionForSend);
        return;
      }
      await continueThreadHandoff(
        threadForSend,
        selectionForSend.provider,
        selectionForSend.instanceId,
        selectionForSend,
      );
    },
  );

  const mateFollowUpMode = isMateChat
    ? resolveMateFollowUpMode(
        activeThread?.session?.provider ?? activeThread?.modelSelection.provider ?? "",
      )
    : null;
  const composerReplyQuoteRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    composerReplyQuoteRef.current = composerReply?.quote ?? null;
  }, [composerReply]);
  const { onSend: submitComposerTurn } = useChatTurnSubmission({
    threadId,
    composerReplyQuoteRef,
    hasLiveTurn,
    ...(mateFollowUpMode ? { mateFollowUpMode } : {}),
    canSendWithProviderHandoff,
    prepareProviderHandoffForSend,
    lateComposerSendHandlersRef,
    activeThread,
    isConnecting,
    sendPreflightInFlightRef,
    sendInFlightRef,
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
    setStoreThreadWorkspace,
    createWorktreeMutation,
    isLocalDraftThread,
    threadNotes,
    setSettledThreadBranchWarningDismissedThreadId,
    setQueuedSteerGate,
    planSidebarDismissedForTurnRef,
    setPlanSidebarOpen,
    settings,
    isVoiceTranscribing,
    waitForPendingComposerImages,
    armTranscriptAutoFollow,
    tailAnchorScrollInFlightRef,
    providerStatuses,
    rememberCustomBinaryPathForDispatch,
    setOptimisticUserMessages,
    runProjectScript,
    persistThreadSettingsForNextTurn,
    draftState,
    providerModels,
    composerReferences,
    pendingInteractions,
    localDispatchState,
    automationState,
    automationCreation,
  });

  const {
    onSubmitPlanFollowUp,
    onResumeTurn,
    onEditUserMessage,
    onResumeWorkflowRun,
    onImplementPlanInNewThread,
  } = useChatTurnFollowUps({
    threadId,
    activeThread,
    isServerThread,
    isConnecting,
    sendInFlightRef,
    setThreadError,
    setTailAnchor,
    anchorSentMessagesToTop: settings.anchorSentMessagesToTop,
    turnDispatchSettings,
    computerControlChangeSequence,
    setComposerDraftComputerControlMode,
    activeProposedPlan,
    setQueuedSteerGate,
    planSidebarDismissedForTurnRef,
    setPlanSidebarOpen,
    isRevertingCheckpoint,
    setIsRevertingCheckpoint,
    isSendBusy,
    beginLocalDispatch,
    armLocalDispatchAckFallback,
    resetLocalDispatch,
    selectedProvider,
    selectedModel,
    selectedPromptEffort,
    setOptimisticUserMessages,
    armTranscriptAutoFollow,
    tailAnchorScrollInFlightRef,
    persistThreadSettingsForNextTurn,
    canSendWithProviderHandoff,
    prepareProviderHandoffForSend,
    setComposerDraftInteractionMode,
    rememberCustomBinaryPathForDispatch,
    workflowRunState,
    lateComposerSendHandlersRef,
    activeThreadId,
    markWorkflowRunDismissed,
    activeProject,
    activeThreadAssociatedWorktree,
    syncServerShellSnapshot,
    planSidebarOpenOnNextThreadRef,
    navigate,
  });

  const setPromptFromTraits = useCallback(
    (nextPrompt: string) => {
      const currentPrompt = promptRef.current;
      if (nextPrompt === currentPrompt) {
        scheduleComposerFocus();
        return;
      }
      promptRef.current = nextPrompt;
      setPrompt(nextPrompt);
      const nextCursor = collapseExpandedComposerCursor(nextPrompt, nextPrompt.length);
      setComposerCursor(nextCursor);
      setComposerTrigger(detectComposerTrigger(nextPrompt, nextPrompt.length));
      scheduleComposerFocus();
    },
    [promptRef, setComposerCursor, setComposerTrigger, scheduleComposerFocus, setPrompt],
  );
  const selectedProviderModelOptions = composerModelOptions?.[selectedProvider];
  const composerTraitSelection = getComposerTraitSelection(
    selectedProvider,
    selectedModel,
    prompt,
    selectedProviderModelOptions,
    selectedRuntimeModel,
    t,
  );
  const runtimeUsageContextWindow = activeContextWindow;
  const switchesClaudeAccount =
    selectedProvider === "claudeAgent" &&
    activeThread?.modelSelection.provider === "claudeAgent" &&
    (selectedModelSelection.instanceId ?? selectedProvider) !==
      (activeThread.modelSelection.instanceId ?? selectedProvider);
  const claudeSwitchKey =
    (activeThread?.messages.length ?? 0) > 0 &&
    boundProvider === "claudeAgent" &&
    activeThread?.modelSelection.provider === "claudeAgent" &&
    (selectedProvider !== "claudeAgent" ||
      switchesClaudeAccount ||
      resolveApiModelId(selectedModelSelection) !== resolveApiModelId(activeThread.modelSelection))
      ? JSON.stringify([
          threadId,
          resolveApiModelId(activeThread.modelSelection),
          selectedProvider,
          selectedModelSelection.instanceId,
          resolveApiModelId(selectedModelSelection),
        ])
      : null;
  if (
    claudeSwitchKey === null &&
    (dismissedClaudeSwitchKey !== null || submittedClaudeSwitchKey !== null)
  ) {
    setDismissedClaudeSwitchKey(null);
    setSubmittedClaudeSwitchKey(null);
  }
  const showComposerResume =
    !showPlanFollowUpPrompt &&
    !composerSendState.hasSendableContent &&
    shouldOfferComposerResume({
      isServerThread,
      messages: activeThread?.messages ?? EMPTY_MESSAGES,
      latestTurn: activeLatestTurn,
      hasLiveWork: isWorking,
      hasPendingRequests: pendingApprovals.length > 0 || pendingUserInputs.length > 0,
      hasUsageLimitRecovery: activeThread?.usageLimitRecovery != null,
      hasQueuedTurns: visibleQueuedComposerTurns.length > 0,
      hasCacheReview: activeThread?.claudeCacheReview != null,
      deliveryBlocked: isProviderDeliveryBlockDetail(activeThread?.error),
    });
  const onResumeFromComposer = useCallback(() => {
    void onResumeTurn();
  }, [onResumeTurn]);
  const [submittingMateThread, setSubmittingMateThread] = useState<ThreadId | null>(null);
  const canStartMateSubmission = useStableCallback(
    () => isMateChat && !hasPendingThreadWork && !sendPreflightInFlightRef.current,
  );
  const onSend = useCallback(
    async (...args: Parameters<typeof submitComposerTurn>) => {
      if (isNativeSubagentMessagingUnavailable) {
        args[0]?.preventDefault();
        return false;
      }
      if (showComposerResume && args[2] === undefined) {
        args[0]?.preventDefault();
        return onResumeTurn();
      }
      const switchKeyForSend = claudeSwitchKey;
      const startMate = args[2] === undefined && canStartMateSubmission();
      if (startMate) setSubmittingMateThread(threadId);
      const submission = submitComposerTurn(...args);
      const accepted = await (startMate
        ? submission.finally(() => {
            setSubmittingMateThread((current) => (current === threadId ? null : current));
          })
        : submission);
      if (accepted && switchKeyForSend !== null && args[2] === undefined) {
        setSubmittedClaudeSwitchKey(switchKeyForSend);
      }
      if (accepted && args[2] === undefined) composerReply?.onClear();
      return accepted;
    },
    [
      canStartMateSubmission,
      claudeSwitchKey,
      composerReply,
      isNativeSubagentMessagingUnavailable,
      onResumeTurn,
      showComposerResume,
      submitComposerTurn,
      threadId,
    ],
  );
  const showClaudeModelSwitchNote =
    claudeSwitchKey !== null &&
    claudeSwitchKey !== dismissedClaudeSwitchKey &&
    claudeSwitchKey !== submittedClaudeSwitchKey &&
    !isSendBusy &&
    !isConnecting &&
    !isRevertingCheckpoint &&
    !isAwaitingTurnStart &&
    !activePendingApproval &&
    pendingUserInputs.length === 0 &&
    activeThread?.claudeCacheReview == null;
  const appliedContextWindowSelection = useMemo(
    () => deriveAppliedContextWindowSelection(threadActivities),
    [threadActivities],
  );
  const contextWindowSelectionStatus = useMemo(
    () =>
      deriveContextWindowSelectionStatus({
        activeSnapshot: runtimeUsageContextWindow,
        ...(selectedProvider === "claudeAgent"
          ? { appliedValue: appliedContextWindowSelection }
          : {}),
        selectedValue:
          selectedProvider === "claudeAgent" ? composerTraitSelection.contextWindow : null,
      }),
    [
      runtimeUsageContextWindow,
      composerTraitSelection.contextWindow,
      selectedProvider,
      appliedContextWindowSelection,
    ],
  );
  const observedClaudeContextBudget = useMemo(
    () => deriveObservedClaudeContextBudget(threadActivities),
    [threadActivities],
  );
  const composerContextWindowLabel = deriveComposerContextWindowLabel({
    provider: selectedProvider,
    model: selectedModel,
    snapshot: runtimeUsageContextWindow,
    status: contextWindowSelectionStatus,
    observedBudget: observedClaudeContextBudget,
  });
  // Claude reports the speed it actually serves; the selection is only a request.
  const composerFastModeNotice = useMemo(
    () => (selectedProvider === "claudeAgent" ? deriveFastModeNotice(threadActivities, t) : null),
    [selectedProvider, threadActivities, t],
  );
  const composerFooterControlsPlan = useMemo(
    () => composerFooterPlanForTier(composerFooterTier, Boolean(runtimeUsageContextWindow)),
    [composerFooterTier, runtimeUsageContextWindow],
  );
  const composerFooterModelLabel = resolveProviderModelLabel({
    provider: selectedProvider,
    lockedProvider,
    model: selectedModelForPickerWithCustomFallback,
    modelOptionsByProvider,
    modelOptionsByProviderInstance,
    selectedProviderInstanceId,
  });
  const composerFooterTraitsSummary = resolveTraitsTriggerSummary(
    {
      provider: selectedProvider,
      model: selectedModelForPickerWithCustomFallback,
      prompt,
      modelOptions: selectedProviderModelOptions,
      ...(selectedRuntimeModel ? { runtimeModel: selectedRuntimeModel } : {}),
      runtimeAgents: dynamicAgents,
    },
    t,
  );
  const composerFooterPlanInputsKey = [
    selectedProviderInstanceLabel,
    composerFooterModelLabel,
    composerFooterTraitsSummary.summaryText,
    composerContextWindowLabel,
    Boolean(runtimeUsageContextWindow),
  ].join(":");
  useLayoutEffect(() => {
    composerFooterDemotionWidthsRef.current = [];
    composerFooterTierRef.current = 0;
    setComposerFooterTier(0);
    composerFooterLayoutSyncRef.current?.();
  }, [
    setComposerFooterTier,
    composerFooterTierRef,
    composerFooterDemotionWidthsRef,
    composerFooterLayoutSyncRef,
    composerFooterPlanInputsKey,
  ]);
  useLayoutEffect(() => {
    composerFooterLayoutSyncRef.current?.();
  }, [composerFooterLayoutSyncRef, composerFooterTier]);
  const composerModelEffortPickerWidthClassName = isComposerFooterCompact ? "w-40" : "w-44 sm:w-52";
  const handleComposerModelEffortPickerOpenChange = useCallback(
    (open: boolean) => {
      if (open) {
        handleModelPickerOpenChange(true);
      } else {
        dismissEffortPreview();
        setIsModelPickerOpen(false);
        setIsTraitsPickerOpen(false);
      }
    },
    [
      dismissEffortPreview,
      setIsModelPickerOpen,
      setIsTraitsPickerOpen,
      handleModelPickerOpenChange,
    ],
  );
  // Handlers read live thread and draft state and are recreated per token or keystroke; one identity stops children re-rendering.
  const handleProviderModelChange = useStableCallback(onProviderModelSelect);
  const composerModelAndTraitsControls = showComposerModelBootstrapSkeleton ? (
    selectedProviderRuntimeModelDiscoveryPending ? (
      <ComposerModelLoadingControl widthClassName={composerModelEffortPickerWidthClassName} />
    ) : (
      <ComposerControlSkeleton widthClassName={composerModelEffortPickerWidthClassName} />
    )
  ) : (
    <ComposerModelPicker
      collapseAccountName={!composerFooterControlsPlan.showAccountName}
      hideContextWindowLabel={!composerFooterControlsPlan.showContextWindowLabel}
      contextWindowLabel={composerContextWindowLabel}
      showEffortBars={
        settings.composerEffortBars &&
        composerFooterControlsPlan.showEffortBars &&
        !composerStatusInBar
      }
      showEffortLabel={settings.composerEffortLabel}
      fastModeNotice={composerFastModeNotice}
      effortControl={settings.composerEffortSlider ? "slider" : "menu"}
      provider={selectedProvider}
      model={selectedModelForPickerWithCustomFallback}
      lockedProvider={lockedProvider}
      providers={providerStatuses}
      modelOptionsByProvider={modelOptionsByProvider}
      modelOptionsByProviderInstance={modelOptionsByProviderInstance}
      loadingModelProviders={loadingModelProviders}
      onRefreshModels={refreshModels}
      discoveryErrorsByProvider={discoveryErrorsByProvider}
      hiddenProviders={settings.hiddenProviders}
      providerOrder={settings.providerOrder}
      providerInstances={providerInstances}
      selectedProviderInstanceId={selectedProviderInstanceId}
      threadId={threadId}
      runtimeModel={selectedRuntimeModel}
      runtimeModelsByProvider={runtimeModelsByProvider}
      runtimeModelsByProviderInstance={runtimeModelsByProviderInstance}
      runtimeAgents={dynamicAgents}
      modelOptions={selectedProviderModelOptions}
      prompt={prompt}
      onPromptChange={setPromptFromTraits}
      onProviderModelChange={handleProviderModelChange}
      onSelectionCommitted={scheduleComposerFocus}
      open={isComposerModelEffortPickerOpen}
      onOpenChange={handleComposerModelEffortPickerOpenChange}
      shortcutLabel={modelPickerShortcutLabel}
    />
  );
  const composerPickerControls = (
    <>
      {showProviderInstancePicker ? (
        showComposerModelBootstrapSkeleton ? (
          <ComposerControlSkeleton widthClassName={isComposerFooterCompact ? "w-10" : "w-32"} />
        ) : (
          <ProviderInstancePicker
            provider={selectedProvider}
            providerInstances={providerInstances}
            providers={providerStatuses}
            selectedProviderInstanceId={selectedProviderInstanceId}
            selectionLocked={lockedProvider !== null}
            compact={isComposerFooterCompact}
            hideLabel={!composerFooterControlsPlan.showAccountName}
            onProviderInstanceChange={onProviderInstanceSelect}
            onManageAccounts={openProviderAccountSettings}
          />
        )
      ) : null}
      {composerModelAndTraitsControls}
    </>
  );
  const toggleFastMode = useCallback(() => {
    if (!composerTraitSelection.caps.supportsFastMode) {
      scheduleComposerFocus();
      return;
    }
    setComposerDraftProviderModelOptions(
      threadId,
      selectedProvider,
      buildNextProviderOptions(selectedProvider, selectedProviderModelOptions, {
        fastMode: !composerTraitSelection.fastModeEnabled,
      }),
      { instanceId: selectedProviderInstanceId, persistSticky: true },
    );
    scheduleComposerFocus();
  }, [
    composerTraitSelection.caps.supportsFastMode,
    composerTraitSelection.fastModeEnabled,
    scheduleComposerFocus,
    selectedProvider,
    selectedProviderInstanceId,
    selectedProviderModelOptions,
    setComposerDraftProviderModelOptions,
    threadId,
  ]);
  const {
    onEnvModeChange,
    handleResetWorkspaceToHome,
    handleSelectWorkspaceRoot,
    handleSelectProjectForEmptyDraft,
    handleCreateProjectFromPickerPath,
  } = useChatWorkspaceSelection({
    threadId,
    activeThread,
    activeProject,
    activeRootBranch,
    gitBranches: branchesQuery.data?.branches,
    isServerThread,
    isLocalDraftThread,
    isHomeChatContainer,
    isGroupContainer,
    hasNativeUserMessages,
    composerEditorRef,
    scheduleComposerFocus,
    newChatDefault,
  });

  const {
    applyPromptReplacement,
    resolveActiveComposerTrigger,
    applyComposerTriggerReplacement,
    handleSelectLocalDirectoryMention,
    handleNavigateLocalFolder,
    setComposerPromptValue,
    clearComposerSlashDraft,
  } = useChatComposerEditing({
    threadId,
    promptRef,
    activePendingProgress,
    activePendingUserInputKey,
    pendingUserInputAnswersByRequestIdRef,
    setPendingUserInputAnswersByRequestId,
    setPrompt,
    setComposerCursor,
    setComposerTrigger,
    composerEditorRef,
    composerCursor,
    composerTerminalContexts,
    setComposerHighlightedItemId,
    setRestoredQueuedSourceProposedPlan,
    clearComposerDraftContent,
    scheduleComposerFocus,
  });

  const onSendVisualChoice = useCallback(
    (message: string) => {
      const draft = (
        composerEditorRef.current?.readSnapshot()?.value ?? promptRef.current
      ).trimEnd();
      const stagedDraft = useComposerDraftStore.getState().draftsByThreadId[threadId];
      const hasStagedContext =
        isPreparingComposerImages ||
        (stagedDraft !== undefined &&
          (composerDraftHasUnsentContent({ ...stagedDraft, prompt: "" }) ||
            stagedDraft.skills.length > 0 ||
            stagedDraft.mentions.length > 0));
      if (draft.length > 0 || hasStagedContext) {
        setComposerPromptValue(draft.length > 0 ? `${draft}\n\n${message}` : message);
        return;
      }
      setComposerPromptValue(message);
      setComposerAutoSendRequest((current) => current + 1);
    },
    [composerEditorRef, promptRef, setComposerPromptValue, threadId, isPreparingComposerImages],
  );

  const handleEnableComputerControlFromDenial = useCallback(() => {
    const currentPrompt = composerEditorRef.current?.readSnapshot()?.value ?? promptRef.current;
    if (!parseComputerInvocation(currentPrompt)) {
      setComposerPromptValue(`/computer-use ${currentPrompt}`);
    }
    handleComputerControlModeChange("request");
  }, [composerEditorRef, promptRef, setComposerPromptValue, handleComputerControlModeChange]);

  const slashEditorActions = useMemo(
    () => ({
      resolveActiveComposerTrigger,
      applyPromptReplacement,
      clearComposerSlashDraft,
      setComposerPromptValue,
      scheduleComposerFocus,
      setComposerHighlightedItemId,
    }),
    [
      setComposerHighlightedItemId,
      applyPromptReplacement,
      clearComposerSlashDraft,
      resolveActiveComposerTrigger,
      scheduleComposerFocus,
      setComposerPromptValue,
    ],
  );

  const {
    handleForkFromMessage,
    handleForkTargetSelection,
    handleReviewTargetSelection,
    isSlashStatusDialogOpen,
    setIsSlashStatusDialogOpen,
    handleStandaloneSlashCommand,
    handleSlashCommandSelection,
    clearThreadGoal,
    setThreadGoalPaused,
  } = useComposerSlashCommands({
    activeProject,
    activeThread,
    activeRootBranch,
    isServerThread,
    isLocalDraftThread,
    supportsFastSlashCommand,
    canOfferCompactCommand:
      canCompactThread &&
      isServerThread &&
      activeThread?.session !== null &&
      activeThread?.session?.status !== "closed",
    canExecuteSideCommand,
    sidechatTargetProviders: sidechatTargetProviders,
    canOfferExportCommand,
    canRunDevinQuickReview,
    canOfferDesignCommand,
    designCanvasLocked: designCanvasAccess === "locked",
    openDesignLibrary: () => void navigate({ to: "/canvas" }),
    supportsTextNativeReviewCommand,
    fastModeEnabled,
    providerNativeCommands,
    providerCommandDiscoveryCwd: providerModelDiscoveryCwd,
    selectedProvider,
    currentProviderModelOptions,
    selectedModelSelection,
    runtimeMode,
    interactionMode,
    threadId,
    syncServerShellSnapshot,
    navigateToThread: (nextThreadId, options) =>
      onOpenLinkedThread
        ? Promise.resolve(onOpenLinkedThread(nextThreadId))
        : navigate({
            to: "/$threadId",
            params: { threadId: nextThreadId },
            ...(options?.splitViewId
              ? { search: () => ({ splitViewId: options.splitViewId }) }
              : {}),
          }),
    handleClearConversation,
    handleInteractionModeChange,
    handleRuntimeModeChange,
    openContextBreakdown: () => setIsContextWindowMeterOpen(true),
    openForkTargetPicker: () => {
      setComposerCommandPicker("fork-target");
      setComposerHighlightedItemId("fork-target:worktree");
    },
    openReviewTargetPicker: () => {
      setComposerCommandPicker("review-target");
      setComposerHighlightedItemId("review-target:changes");
    },
    setComposerDraftProviderModelOptions,
    editorActions: slashEditorActions,
  });

  const insertGoalSlashCommandInComposer = useCallback(() => {
    const currentPrompt = promptRef.current;
    if (/^\s*\/goal\b/i.test(currentPrompt)) {
      scheduleComposerFocus();
      return;
    }
    setComposerPromptValue(buildGoalSlashCommandPrompt(currentPrompt));
  }, [promptRef, scheduleComposerFocus, setComposerPromptValue]);

  const editThreadGoalInComposer = useCallback(() => {
    const currentGoal = activeThread?.goal?.trim();
    if (!activeThread || !currentGoal) {
      return;
    }
    const nextPrompt = buildGoalSlashCommandPrompt(currentGoal);
    promptRef.current = nextPrompt;
    clearComposerDraftContent(activeThread.id);
    setComposerDraftPrompt(activeThread.id, nextPrompt);
    setComposerCursor(collapseExpandedComposerCursor(nextPrompt, nextPrompt.length));
    setComposerTrigger(detectComposerTrigger(nextPrompt, nextPrompt.length));
    scheduleComposerFocus();
  }, [
    promptRef,
    setComposerCursor,
    setComposerTrigger,
    activeThread,
    clearComposerDraftContent,
    scheduleComposerFocus,
    setComposerDraftPrompt,
  ]);

  // Refreshed in a layout effect: the queued dispatcher can run from the same commit's follow-up work and must not see old handlers.
  useLayoutEffect(() => {
    lateComposerSendHandlersRef.current = {
      send: onSend,
      submitPlanFollowUp: onSubmitPlanFollowUp,
      advanceActivePendingUserInput: onAdvanceActivePendingUserInput,
      handleStandaloneSlashCommand,
    };
  });

  useEffect(() => {
    if (composerAutoSendRequest === 0) return;
    void lateComposerSendHandlersRef.current?.send();
  }, [composerAutoSendRequest]);

  // A surface outside the chat (Synara Infinity's dock) sends through this composer or stops
  // its turn: the same send (after any draft here) and Stop as the composer's own buttons.
  const composerActionRequest = useComposerActionRequestStore(
    (store) => store.requestsByThreadId[threadId],
  );
  useEffect(() => {
    if (!composerActionRequest) return;
    if (!takeComposerActionRequest(composerActionRequest, paneScopeId)) return;
    const action = composerActionRequest.action;
    if (action.kind === "interrupt") {
      onInterruptFromStopControl();
      return;
    }
    const draft = (composerEditorRef.current?.readSnapshot()?.value ?? promptRef.current).trimEnd();
    setComposerPromptValue(draft.length > 0 ? `${draft}\n\n${action.text}` : action.text);
    setComposerAutoSendRequest((current) => current + 1);
  }, [
    composerActionRequest,
    composerEditorRef,
    onInterruptFromStopControl,
    paneScopeId,
    promptRef,
    setComposerPromptValue,
  ]);

  const {
    onSelectComposerItem,
    onComposerMenuItemHighlighted,
    onPromptChange,
    onComposerCommandKey,
  } = useChatComposerCommands({
    threadId,
    composerSelectLockRef,
    setComposerCommandPicker,
    setComposerHighlightedItemId,
    handleForkTargetSelection,
    handleReviewTargetSelection,
    resolveActiveComposerTrigger,
    applyComposerTriggerReplacement,
    handleNavigateLocalFolder,
    localFolderBrowseRootPath,
    handleSlashCommandSelection,
    selectedProvider,
    scheduleComposerFocus,
    updateSelectedComposerSkills,
    updateSelectedComposerMentions,
    onProviderModelSelect,
    composerMenuItems,
    composerHighlightedItemId,
    activePendingQuestion,
    activePendingUserInput,
    promptHistoryNavigationRef,
    restoreComposerDraftPromptHistorySavedDraft,
    promptRef,
    setPrompt,
    expectedPromptHistoryPromptRef,
    onChangeActivePendingUserInputCustomAnswer,
    setComposerDraftPromptHistorySavedDraft,
    applyingPromptHistoryNavigationRef,
    promptHistory,
    promptHistoryAppliedPromptRef,
    restoredQueuedSourceProposedPlanRef,
    setRestoredQueuedSourceProposedPlan,
    composerCommandPicker,
    composerTerminalContexts,
    setComposerDraftTerminalContexts,
    setComposerCursor,
    setComposerTrigger,
    clearComposerSlashDraft,
    composerMenuOpenRef,
    onSend,
    settings,
    hasLiveTurn,
    isAwaitingTurnStart,
    isLocalFolderBrowserOpen,
    localDirectoryMenuRef,
    composerMenuItemsRef,
    activeComposerMenuItemRef,
    activePendingProgress,
    isComposerApprovalState,
    pendingUserInputs,
    composerDraft,
    composerEditorRef,
    composerPrediction: composerPrediction.controller,
  });
  const onExpandTimelineImage = useCallback(
    (preview: ExpandedImagePreview) => {
      setExpandedImage(preview);
    },
    [setExpandedImage],
  );

  const onOpenTurnDiff = useCallback(
    (turnId: TurnId, filePath?: string) => {
      if (diffEnvironmentPending) {
        return;
      }
      if (onOpenTurnDiffPanel) {
        onOpenTurnDiffPanel(turnId, filePath);
        return;
      }
      void navigate({
        to: "/$threadId",
        params: { threadId },
        search: (previous) => {
          const rest = stripDiffSearchParams(previous);
          return filePath
            ? {
                ...rest,
                panel: "diff",
                diff: "1",
                diffTurnId: turnId,
                diffFilePath: filePath,
              }
            : { ...rest, panel: "diff", diff: "1", diffTurnId: turnId };
        },
      });
    },
    [diffEnvironmentPending, navigate, onOpenTurnDiffPanel, threadId],
  );
  const onReviewComposerLiveChanges = useCallback(() => {
    if (!activeTurnLiveDiffState.turnId) {
      return;
    }
    onOpenTurnDiff(activeTurnLiveDiffState.turnId);
  }, [activeTurnLiveDiffState.turnId, onOpenTurnDiff]);
  const onNavigateToThread = useCallback(
    (nextThreadId: ThreadId) =>
      onOpenLinkedThread
        ? Promise.resolve(onOpenLinkedThread(nextThreadId))
        : navigate({
            to: "/$threadId",
            params: { threadId: nextThreadId },
            search: (previous) =>
              isEditorRail
                ? { ...stripDiffSearchParams(previous), view: "editor" }
                : stripDiffSearchParams(previous),
          }),
    [isEditorRail, navigate, onOpenLinkedThread],
  );
  const activeThreadIdForSubagentRuns = activeThread?.id ?? null;
  // A subagent opens in a split beside this chat instead of replacing it.
  const openSubagentThreadInSplit = useOpenSubagentThread({
    hostThreadId: activeThreadIdForSubagentRuns,
    splitViewId: rawSearch.splitViewId ?? null,
    onNavigate: onNavigateToThread,
  });
  const hubMembers = useMemo(() => new Set(hubApprovalThreadIds), [hubApprovalThreadIds]);
  const openFullHubThread = useCallback(
    (id: ThreadId) => {
      storeOpenChatThreadPage(id);
      return navigate({ to: "/$threadId", params: { threadId: id }, search: {} });
    },
    [navigate, storeOpenChatThreadPage],
  );
  const openHubDetail = useOpenSubagentThread({
    hostThreadId: activeThreadIdForSubagentRuns,
    splitViewId: rawSearch.splitViewId ?? null,
    hubMemberIds: hubMembers,
    onNavigate: onNavigateToThread,
  });
  const openHubThread = useCallback(
    (id: ThreadId) => {
      if (!isCoordinatorConversation || isMobileViewport || isMateChat || !hubMembers.has(id))
        return onNavigateToThread(id);
      openHubDetail(id);
      return Promise.resolve();
    },
    [
      isCoordinatorConversation,
      isMobileViewport,
      isMateChat,
      hubMembers,
      onNavigateToThread,
      openHubDetail,
    ],
  );
  const visibleHubThreads = useMemo(
    () =>
      activeSplitView
        ? new Set(collectLeaves(activeSplitView.root).map((leaf) => leaf.threadId))
        : undefined,
    [activeSplitView],
  );
  // A host surface opens a subagent where it keeps chats, not in a split.
  const onOpenSubagentThread = useCallback(
    (nextThreadId: ThreadId): ReturnType<typeof openSubagentThreadInSplit> => {
      if (!onOpenLinkedThread) return openSubagentThreadInSplit(nextThreadId);
      onOpenLinkedThread(nextThreadId);
      return "navigate";
    },
    [onOpenLinkedThread, openSubagentThreadInSplit],
  );
  const subagentRunContext = useMemo(
    () =>
      activeThreadIdForSubagentRuns
        ? {
            parentThreadId: runningSubagentRunParentId,
            liveTurnId: subagentRunLiveTurnId,
            threads: subagentRunThreads,
            backgroundedProviderThreadIds: backgroundedSubagentToolUseIds,
            taskEndByToolUseId: subagentTaskEnds,
            runtimeRetired: subagentRuntimeRetired,
            onOpenThread: onOpenSubagentThread,
            onStop: onStopSubagentStripItem,
            onBackground: onBackgroundSubagentStripItem,
          }
        : null,
    [
      activeThreadIdForSubagentRuns,
      runningSubagentRunParentId,
      subagentRunLiveTurnId,
      subagentTaskEnds,
      subagentRuntimeRetired,
      backgroundedSubagentToolUseIds,
      onBackgroundSubagentStripItem,
      onOpenSubagentThread,
      onStopSubagentStripItem,
      subagentRunThreads,
    ],
  );
  const onOpenAutomation = useCallback(
    (automationId: string) => {
      void navigate({
        to: "/automations/$automationId",
        params: { automationId },
      });
    },
    [navigate],
  );
  const onOpenThreadSplit = useCallback(
    (nextThreadId: ThreadId) => {
      if (onOpenLinkedThread) {
        onOpenLinkedThread(nextThreadId);
        return;
      }
      const ownerProjectId =
        useStore.getState().sidebarThreadSummaryById[nextThreadId]?.projectId ?? activeProjectId;
      if (!ownerProjectId) return;
      const splitViewId = useSplitViewStore.getState().createFromThread({
        sourceThreadId: nextThreadId,
        ownerProjectId,
      });
      void navigate({
        to: "/$threadId",
        params: { threadId: nextThreadId },
        replace: true,
        search: () => ({ splitViewId }),
      });
    },
    [activeProjectId, onOpenLinkedThread, navigate],
  );
  const activeProjectIdForNewChat = activeProject?.id ?? null;
  const onNewEditorChat = useCallback(() => {
    if (!activeProjectIdForNewChat) {
      return;
    }
    void handleNewThread(activeProjectIdForNewChat, undefined, {
      search: (previous) => ({ ...stripDiffSearchParams(previous), view: "editor" }),
    });
  }, [activeProjectIdForNewChat, handleNewThread]);
  const onOpenEditorChat = useCallback(
    (nextThreadId: ThreadId) => {
      storeOpenChatThreadPage(nextThreadId);
      return onNavigateToThread(nextThreadId);
    },
    [onNavigateToThread, storeOpenChatThreadPage],
  );
  const onOpenEditorTerminal = useCallback(() => {
    if (!activeThreadId) return;
    setTerminalPresentationMode("workspace");
    setTerminalWorkspaceLayout("terminal-only");
    setTerminalWorkspaceTab("terminal");
    requestTerminalFocus();
  }, [
    activeThreadId,
    requestTerminalFocus,
    setTerminalPresentationMode,
    setTerminalWorkspaceLayout,
    setTerminalWorkspaceTab,
  ]);
  const onCloseEditorTerminal = useCallback(() => {
    void closeTerminal(terminalState.activeTerminalId);
  }, [closeTerminal, terminalState.activeTerminalId]);
  const onRevertUserMessage = useCallback(
    (messageId: MessageId) => {
      const targetTurnCount = revertTurnCountByUserMessageId.get(messageId);
      if (typeof targetTurnCount !== "number") {
        return;
      }
      void onRevertToTurnCount(targetTurnCount);
    },
    [onRevertToTurnCount, revertTurnCountByUserMessageId],
  );
  const onRunProjectScriptFromHeader = useStableCallback((script: ProjectScript) => {
    void runProjectScript(script);
  });
  const onNewThreadFromHeader = useStableCallback(() => {
    const state = useStore.getState();
    if (!state.threadsHydrated) return;
    const spaceId = useSpacesUiStore.getState().activeSpaceId;
    const projects = state.projects.filter(
      (project) =>
        (project.spaceId ?? null) === spaceId &&
        isOrdinarySpaceProject(project, useWorkspacePathsStore.getState()),
    );
    const currentProjectId = projects.find((project) => project.id === activeProject?.id)?.id;
    const targetProjectId =
      currentProjectId ??
      resolveLatestProjectTargetIdWithFallback(
        projects,
        useLatestProjectStore.getState().latestProjectId,
        createProjectLastActivityAtSelector()(state),
      );
    if (!targetProjectId) {
      useCreateProjectDialogStore.getState().setOpen(true);
      return;
    }
    void handleNewThread(targetProjectId);
  });
  const dismissActiveThreadError = useCallback(() => {
    if (!activeThread) return;
    setThreadError(activeThread.id, null);
  }, [activeThread, setThreadError]);
  const dismissThreadError = useCallback(
    (errorThreadId: ThreadId) => {
      setThreadError(errorThreadId, null);
    },
    [setThreadError],
  );
  const clearThreadErrorAfterUnblock = useCallback(
    (unblockedThreadId: ThreadId) => {
      setThreadError(unblockedThreadId, null);
    },
    [setThreadError],
  );
  const { unblockThread, unblockingThreadId } = useThreadUnblock({
    threadId: activeThread?.id ?? null,
    onUnblocked: clearThreadErrorAfterUnblock,
  });
  const unblockingActiveThread =
    activeThread !== undefined && unblockingThreadId === activeThread.id;
  useThreadErrorToast({
    threadId: activeThread?.id ?? null,
    onDismiss: dismissThreadError,
    onUnblock: unblockThread,
    unblockingThreadId,
  });
  const dismissActiveProviderHealthBanner = useCallback(() => {
    if (!activeProviderHealthBannerDismissalKey) return;
    setDismissedProviderHealthBannerKeys((current) => {
      if (current.includes(activeProviderHealthBannerDismissalKey)) {
        return current;
      }
      return [activeProviderHealthBannerDismissalKey, ...current].slice(
        0,
        MAX_DISMISSED_PROVIDER_HEALTH_BANNERS,
      );
    });
  }, [activeProviderHealthBannerDismissalKey, setDismissedProviderHealthBannerKeys]);
  const dismissActiveRateLimitBanner = useCallback(() => {
    if (!activeRateLimitBannerDismissalKey) return;
    setDismissedRateLimitBannerKey(activeRateLimitBannerDismissalKey);
  }, [setDismissedRateLimitBannerKey, activeRateLimitBannerDismissalKey]);
  const previewSession = useComputerPreviewStore(selectThreadComputerPreviewSession(threadId));
  const previewLayout = useComputerPreviewStore(selectThreadComputerPreviewLayout(threadId));
  const projectPanelVisible = projectPanelEnabled && auxiliarySurface === "project";
  const libraryPanelVisible = projectPanelEnabled && auxiliarySurface === "library";
  const [hasOpenedLibrary, setHasOpenedLibrary] = useState(false);
  if (libraryPanelVisible && !hasOpenedLibrary) setHasOpenedLibrary(true);
  const environmentPanelVisibleEffective =
    environmentPanelVisible && auxiliarySurface !== "project" && auxiliarySurface !== "library";
  const environmentAppliesContentInset =
    (environmentPanelVisibleEffective || projectPanelVisible || libraryPanelVisible) &&
    !environmentUsesFloatingOverlay;
  const environmentOverlayVariant = environmentUsesFloatingOverlay ? "floating" : "docked";
  const environmentInsetPx = environmentAppliesContentInset
    ? ENVIRONMENT_DOCKED_CONTENT_INSET_PX
    : 0;
  const previewBudgetPx = useComputerPreviewBudgetPx({
    column: mainContentElement,
    environmentInsetPx,
    size: settings.computerPreviewSize === "large" ? "large" : "compact",
  });
  const composerEffortOptionId = composerTraitSelection.primarySelectDescriptor?.id ?? "effort";
  const applyComputerControlEffortHint = useCallback(() => {
    setComposerDraftProviderModelOptions(
      threadId,
      selectedProvider,
      buildNextProviderOptions(selectedProvider, selectedProviderModelOptions, {
        [composerEffortOptionId]: COMPUTER_CONTROL_HINT_EFFORT,
      }),
      { model: selectedModelForPickerWithCustomFallback, persistSticky: true },
    );
    updateSettings({ dismissedComputerControlEffortHint: true });
    scheduleComposerFocus();
  }, [
    composerEffortOptionId,
    scheduleComposerFocus,
    selectedModelForPickerWithCustomFallback,
    selectedProvider,
    selectedProviderModelOptions,
    setComposerDraftProviderModelOptions,
    threadId,
    updateSettings,
  ]);
  const dismissComputerControlEffortHint = useCallback(() => {
    updateSettings({ dismissedComputerControlEffortHint: true });
    scheduleComposerFocus();
  }, [scheduleComposerFocus, updateSettings]);

  // Only built when the Group panel applies; no manual useMemo, the compiler owns this scope (see chatHotPath.compiler.test.ts).
  const projectPanelGroup: GroupNeedsAttentionGroup | undefined =
    projectPanelEnabled && activeProject
      ? {
          projectId: activeProject.id,
          coordinatorThreadId:
            summariesByProjectId.get(activeProject.id)?.coordinatorThreadId ?? null,
          memberThreadIds: isCoordinatorConversation
            ? hubMembers
            : new Set(summariesByProjectId.get(activeProject.id)?.memberThreadIds ?? []),
          needsYouThreadIds: new Set(
            summariesByProjectId.get(activeProject.id)?.needsYouThreadIds ?? [],
          ),
        }
      : undefined;
  const attentionCount = useStore(createGroupAttentionCountSelector(projectPanelGroup));
  const groupPanelDefaultModelSelection = useMemo<ModelSelection>(
    () =>
      resolveDraftFallbackModelSelection({
        projectDefault: activeProject?.defaultModelSelection,
        newChatDefault,
      }),
    [activeProject?.defaultModelSelection, newChatDefault],
  );

  const toggleComposerExtras = useStableCallback(() => {
    setIsComposerExtrasPanelOpen((open) => !open);
    scheduleComposerFocus();
  });
  const handlePromptChange = useStableCallback(onPromptChange);
  const handleComposerCommandKey = useStableCallback(onComposerCommandKey);
  const handleComposerPaste = useStableCallback(onComposerPaste);
  const handleCollapsePastedText = useStableCallback(addPastedTextToDraft);
  const handleEnvModeChange = useStableCallback(onEnvModeChange);
  const handleHandoffToWorktree = useStableCallback(onHandoffToWorktree);
  const handleHandoffToLocal = useStableCallback(onHandoffToLocal);
  const handleConfirmWorktreeHandoff = useStableCallback(confirmWorktreeHandoff);
  const handleResetInteractionMode = useStableCallback(resetInteractionMode);
  const closeAgentActivityDetail = useStableCallback(() => setOpenAgentActivityId(null));
  const onShowRunningAgents = useStableCallback(() => {
    if (!activeThreadId) return;
    openRightDockPane(activeThreadId, { kind: "subagents" });
    closeEnvironmentPanelAfterAction();
  });

  if (!activeThread) {
    return (
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col text-muted-foreground",
          CHAT_BACKGROUND_CLASS_NAME,
        )}
      >
        {!hideHeader && !isDesktopPresentation && (
          <header className={cn(CHAT_SURFACE_HEADER_DIVIDER_CLASS_NAME, "px-3 py-2 md:hidden")}>
            <div className="flex items-center gap-2">
              <SidebarHeaderTrigger className="size-7 shrink-0" />
              <span className="text-ui-lg font-medium text-[var(--color-text-foreground)]">
                {t("chat:views_threads")}
              </span>
            </div>
          </header>
        )}
        {!hideHeader && isDesktopPresentation && (
          <div
            className={cn(
              CHAT_SURFACE_HEADER_ROW_CLASS_NAME,
              "drag-region px-5",
              desktopTopBarTrafficLightGutterClassName,
              desktopTopBarWindowControlsGutterClassName,
            )}
          >
            <SidebarHeaderNavigationControls />
            <span className="text-ui leading-snug text-[var(--color-text-foreground-tertiary)]">
              {t("chat:noActiveThread")}
            </span>
          </div>
        )}
        <div className="flex flex-1 items-center justify-center">
          <div className="text-center">
            <p className="text-ui leading-snug">{t("chat:selectAThreadOrCreateANewOneTo")}</p>
          </div>
        </div>
      </div>
    );
  }

  const showOpenThreadTabs =
    settings.showOpenThreadTabs && !isMobileViewport && surfaceMode === "single" && !isEditorRail;

  const activeThreadDisplayTitle = resolveActiveThreadTitle({
    title: isCoordinatorConversation
      ? resolveGroupCoordinatorDisplayName({
          coordinatorName: activeGroupSummary?.coordinatorName ?? null,
          threadTitle: activeThread.title,
          groupName: activeProjectDisplayName ?? activeProject?.name ?? activeThread.title,
          remoteName: activeProject?.remoteName ?? null,
        })
      : activeThread.title,
    subagentTitle: activeThread.parentThreadId
      ? resolveSubagentPresentationForThread({
          thread: activeThread,
          threads: threadLineageThreads,
        }).fullLabel
      : null,
    isHomeChat: isChatProject,
    isEmpty: timelineEntries.length === 0,
  });

  const handleRenameActiveThread = async (newTitle: string) => {
    const outcome = await dispatchThreadRename({
      threadId: activeThread.id,
      newTitle,
      unchangedTitles: [activeThread.title],
      createIfMissing: isLocalDraftThread
        ? buildDraftThreadRenameCreateInput(activeThread)
        : undefined,
    }).catch((error) => {
      toastManager.add({
        type: "error",
        title: t("chat:toast_failedToRenameThread"),
        description: error instanceof Error ? error.message : t("common:proposedPlan_unknownError"),
      });
      throw error;
    });

    if (outcome === "empty") {
      toastManager.add({
        type: "warning",
        title: t("chat:toast_threadTitleCannotBeEmpty"),
      });
      return;
    }
    if (outcome === "unchanged" || outcome === "unavailable") {
      return;
    }
  };

  const runtimeUsageControlsProps = {
    provider: selectedProvider,
    runtimeModel: selectedRuntimeModel,
    providerStatus: activeProviderStatus,
    runtimeMode,
    activeRuntimeMode: activeThread?.session?.activeTurnId
      ? activeThread.session.runtimeMode
      : undefined,
    onRuntimeModeChange: handleRuntimeModeChange,
    contextWindow: runtimeUsageContextWindow,
    cumulativeCostUsd: activeCumulativeCostUsd,
    activeContextWindowLabel: contextWindowSelectionStatus.activeLabel,
    pendingContextWindowLabel: contextWindowSelectionStatus.pendingSelectedLabel,
  };
  const relocateComposerLeadingControls = composerFooterControlsPlan.relocateLeadingControls;
  const composerStatusBelow = !isCenteredEmptyLanding;
  const composerExtrasTrigger = (
    <ComposerExtrasTrigger
      open={isComposerExtrasPanelOpen}
      panelId={COMPOSER_EXTRAS_PANEL_ID}
      onToggle={toggleComposerExtras}
    />
  );
  const composerContextMeter =
    (composerStatusBelow || (!isVoiceRecording && !isVoiceTranscribing)) &&
    runtimeUsageContextWindow &&
    composerFooterControlsPlan.showContextMeter ? (
      <ContextWindowMeter
        usage={runtimeUsageContextWindow}
        showClaudeCache={activeThread?.session?.provider === "claudeAgent"}
        open={isContextWindowMeterOpen}
        onOpenChange={setIsContextWindowMeterOpen}
        {...(selectedProvider === "claudeAgent" &&
        activeThread?.session?.provider === "claudeAgent" &&
        isServerThread
          ? {
              compactAction: {
                disabledReason: standaloneClaudeCompactDisabledReason,
                isSubmitting: isRequestingClaudeCompaction,
                onCompact: onCompactClaudeContext,
              },
            }
          : {})}
        {...(activeCumulativeCostUsd != null ? { cumulativeCostUsd: activeCumulativeCostUsd } : {})}
        {...(contextWindowSelectionStatus.activeLabel !== undefined
          ? {
              activeWindowLabel: contextWindowSelectionStatus.activeLabel,
            }
          : {})}
        {...(contextWindowSelectionStatus.pendingSelectedLabel !== undefined
          ? {
              pendingWindowLabel: contextWindowSelectionStatus.pendingSelectedLabel,
            }
          : {})}
      />
    ) : null;
  const renderComposerLeadingControls = (options: { iconOnly: boolean }) => (
    <>
      {composerExtrasTrigger}
      {!isVoiceRecording && !isVoiceTranscribing ? (
        <RuntimeUsageControls
          {...runtimeUsageControlsProps}
          className="shrink-0"
          hideLabel={options.iconOnly}
        />
      ) : null}
    </>
  );
  const branchToolbarProps = {
    threadId: activeThread.id,
    onEnvModeChange: handleEnvModeChange,
    envLocked,
    threadDetailReady: threadDetailHydration === "ready",
    ...(handoffAvailability.workspaceHandoff
      ? {
          onHandoffToWorktree: handleHandoffToWorktree,
          onHandoffToLocal: handleHandoffToLocal,
          handoffBusy,
        }
      : {}),
    onComposerFocusRequest: scheduleComposerFocus,
    ...(isGroupContainer ? { fixedLocalWorkspaceCwd: threadWorkspaceCwd } : {}),
    ...(canCheckoutPullRequestIntoThread
      ? { onCheckoutPullRequestRequest: openPullRequestDialog }
      : {}),
  };
  const mateComposerStatusRow = composerStatusTarget ? (
    <div
      ref={composerStatusRowRef}
      data-chat-composer-status-row=""
      className="flex min-w-0 items-center gap-1 overflow-hidden"
    >
      <div className="flex shrink-0 items-center gap-2">{composerPickerControls}</div>
      <RuntimeUsageControls {...runtimeUsageControlsProps} className="shrink-0" />
    </div>
  ) : null;
  const showEmptyLandingBranchToolbar =
    isCenteredEmptyLanding && activeProject?.kind === "project" && !isHomeChatContainer;
  const isThreadTemporary = draftThread?.isTemporary === true || hasTemporaryThreadMarker;
  const toggleDraftTemporary = () => {
    const next = !isThreadTemporary;
    setDraftThreadContext(threadId, { isTemporary: next });
    if (next) {
      markTemporaryThread(threadId);
    } else {
      clearTemporaryThread(threadId);
    }
  };
  const showEmptyLandingProjectPicker =
    isCenteredEmptyLanding && isLocalDraftThread && activeProject?.kind === "project";
  const showContainerChatWorkspacePicker =
    isEmptyChatLanding && (isHomeChatContainer || isGroupContainer);
  const emptyLandingProjectChip =
    !showContainerChatWorkspacePicker &&
    !showEmptyLandingProjectPicker &&
    activeProjectDisplayName ? (
      <span
        className={cn(
          "inline-flex min-w-0 max-w-56 shrink items-center gap-2 overflow-hidden rounded-full px-2 py-1 sm:max-w-64",
          COMPOSER_TOOLBAR_TRIGGER_TEXT_CLASS_NAME,
        )}
      >
        <FolderIcon className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{activeProjectDisplayName}</span>
      </span>
    ) : null;
  const showEmptyLandingControls =
    isCenteredEmptyLanding &&
    (isEmptyChatLanding ||
      showEmptyLandingProjectPicker ||
      emptyLandingProjectChip !== null ||
      showEmptyLandingBranchToolbar);
  const emptyLandingControls = showEmptyLandingControls ? (
    <div
      data-empty-landing-controls="true"
      // Top strip of the composer tray on the empty landing: the project / environment /
      // branch chips wrap above the normal new-chat composer card. A size container: where
      // the strip is narrow (a Synara Infinity pane, a phone) the computer and Temporary
      // chips fold to their icons, then Worktree, so the project and branch keep their names.
      className="@container flex min-h-8 w-full min-w-0 flex-nowrap items-center gap-x-1.5 overflow-hidden px-1 pb-1 pt-0.5 sm:min-h-7"
    >
      {isLocalDraftThread ? (
        <NewChatComputerPicker labelClassName={EMPTY_LANDING_COMPACT_LABEL_CLASS_NAME} />
      ) : null}
      {showContainerChatWorkspacePicker ? (
        <ProjectPicker
          align="start"
          side="top"
          triggerVariant="ghost"
          triggerClassName={COMPOSER_TOOLBAR_CHIP_TRIGGER_CLASS_NAME}
          showResetToHome={Boolean(
            isGroupContainer ? resolvedThreadWorkingDirectory : resolvedThreadWorktreePath,
          )}
          selectedWorkspaceRoot={
            isGroupContainer ? resolvedThreadWorkingDirectory : resolvedThreadWorktreePath
          }
          onSelectWorkspaceRoot={handleSelectWorkspaceRoot}
          onResetToHome={handleResetWorkspaceToHome}
          {...(!isGroupContainer
            ? {
                onSelectProject: handleSelectProjectForEmptyDraft,
                onCreateProjectFromPath: handleCreateProjectFromPickerPath,
              }
            : {})}
        />
      ) : showEmptyLandingProjectPicker ? (
        <ProjectPicker
          align="start"
          side="top"
          triggerVariant="ghost"
          triggerClassName={COMPOSER_TOOLBAR_CHIP_TRIGGER_CLASS_NAME}
          selectionMode="project"
          selectedProjectId={activeProject.id}
          selectedWorkspaceRoot={activeProject.cwd}
          showResetToHome
          onSelectProject={handleSelectProjectForEmptyDraft}
          onCreateProjectFromPath={handleCreateProjectFromPickerPath}
          onResetToHome={handleResetWorkspaceToHome}
        />
      ) : (
        emptyLandingProjectChip
      )}
      <div
        aria-hidden={showEmptyLandingBranchToolbar ? undefined : true}
        // Sized by its branch, not by what is left over: with a zero basis the branch was
        // the first thing squeezed out of a narrow strip, before any chip gave way.
        className={cn(
          "flex min-w-0 flex-[1_1_auto] items-center transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none",
          showEmptyLandingBranchToolbar
            ? "translate-y-0 opacity-100"
            : "pointer-events-none opacity-0",
        )}
      >
        {showEmptyLandingBranchToolbar ? (
          <BranchToolbar
            {...branchToolbarProps}
            className="mx-0 min-w-0 flex-1 !justify-start !px-0 !pb-0 !pt-0"
            showBranchSelector={isGitRepo}
          />
        ) : null}
      </div>
      {showEmptyLandingBranchToolbar ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-pressed={isThreadTemporary}
          onClick={toggleDraftTemporary}
          title={
            isThreadTemporary
              ? t("chat:temporaryChat_tooltipKeep")
              : t("chat:temporaryChat_tooltipMake")
          }
          aria-label={t("chat:temporaryChat_ariaLabel")}
          className={cn(
            "ml-auto shrink-0 gap-1.5 whitespace-nowrap px-2 @min-[34rem]:px-2.5",
            COMPOSER_TOOLBAR_CAPSULE_HOVER_CLASS_NAME,
            COMPOSER_TOOLBAR_TRIGGER_TEXT_CLASS_NAME,
            isThreadTemporary && "!text-[var(--color-text-accent)]",
          )}
        >
          <TemporaryThreadIcon className="size-3.5" />
          <span className={EMPTY_LANDING_COMPACT_LABEL_CLASS_NAME}>
            {t("chat:temporaryChat_label")}
          </span>
        </Button>
      ) : null}
      {showEmptyLandingBranchToolbar && (isGitRepo || envMode === "worktree") ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          role="checkbox"
          aria-checked={envMode === "worktree"}
          data-slot="checkbox"
          onClick={() => onEnvModeChange(envMode === "worktree" ? "local" : "worktree")}
          title={t("common:worktreeMode_worktree")}
          className={cn(
            "shrink-0 gap-1.5 whitespace-nowrap px-2 @min-[34rem]:px-2.5 [:hover,[data-pressed]]:bg-transparent data-pressed:bg-transparent",
            COMPOSER_TOOLBAR_TRIGGER_TEXT_CLASS_NAME,
          )}
        >
          {/* The narrowest strip keeps the worktree glyph beside the box instead of the word. */}
          <WorktreeIcon aria-hidden="true" className="hidden size-3.5 @max-[24rem]:block" />
          <span className="@max-[24rem]:sr-only">{t("common:worktreeMode_worktree")}</span>
          {envMode === "worktree" ? (
            <CheckboxCheckedIcon className="size-4" />
          ) : (
            <CheckboxUncheckedIcon className={cn("size-4", COMPOSER_PLACEHOLDER_TEXT_CLASS_NAME)} />
          )}
        </Button>
      ) : null}
    </div>
  ) : null;

  const threadAutomationItems = automationsForThread(
    automationData.definitions,
    activeThread.id,
  ).map((definition) => ({ definition }));

  // Read from the two inputs, not the thread object, so the list keeps its identity while the thread streams.
  const environmentSidechats = activeThreadIsSidechat
    ? null
    : sourceThreadSidechats.map((sidechat) => ({
        id: sidechat.id,
        title: sidechat.title,
        expiredAt: sidechat.sidechatExpiredAt ?? null,
      }));
  const environmentPanelProps: Omit<EnvironmentPanelProps, "open" | "variant"> = {
    gitCwd: threadWorkspaceCwd,
    openInTarget: threadWorkspaceCwd,
    githubRepository: githubRepositoryQuery.data?.repository ?? null,
    githubRepositories: githubRepositoryQuery.data?.repositories ?? [],
    isGitRepo,
    keybindings,
    availableEditors,
    activeThreadId: activeThread.id,
    activeProvider: activeThread.session?.provider ?? activeThread.modelSelection.provider,
    activeProviderInstanceId: quotaInstanceId,
    rateLimitStatus: enabledRateLimitStatus,
    checkpointBaselineUnavailable:
      environmentEnabled &&
      Boolean(activeLatestTurnId) &&
      (activeThread.turnDiffSummaries.some(
        (summary) => summary.turnId === activeLatestTurnId && summary.status === "missing",
      ) ||
        threadActivities.some((activity) => {
          if (!isMissingCheckpointBaselineActivity(activity)) return false;
          if (activity.turnId === activeLatestTurnId) return true;
          const payload = activity.payload;
          return (
            activity.turnId === null &&
            payload !== null &&
            typeof payload === "object" &&
            "messageId" in payload &&
            activeThread.messages.some(
              (message) =>
                message.id === payload.messageId && message.turnId === activeLatestTurnId,
            )
          );
        })),
    isGroupChat: isGroupContainer,
    groupFolderPath: isGroupContainer ? resolvedThreadWorkingDirectory : null,
    showGitActions,
    diffOpen: resolvedDiffOpen,
    threadAutomations: threadAutomationItems,
    sidechats: environmentSidechats,
    subagentRoster,
    diffDisabledReason,
    diffTotals: repoDiffTotals,
    branchToolbar: activeThreadIsSidechat ? null : branchToolbarProps,
    recap: threadRecap,
    pinnedMessages,
    pinnedMessageTextById,
    notes: threadNotes,
    activeProjectId,
    projectInstructions,
    canCopyProjectInstructionsToNotes: !isLocalDraftThread,
    onProjectInstructionsChange: serverProjectInstructions.serverBacked
      ? serverProjectInstructions.onChange
      : setProjectInstructions,
    onCopyProjectInstructionsToNotes: handleCopyProjectInstructionsToNotes,
    onToggleDiff,
    onOpenAutomation: (definition: AutomationDefinition) => onOpenAutomation(definition.id),
    onOpenGithubRepository: openBrowserUrl,
    onOpenThread: openHubThread,
    onJumpToPinnedMessage: handleJumpToPinnedMessage,
    onTogglePinnedMessageDone: handleTogglePinnedMessageDone,
    onUnpinMessage: handleUnpinMessage,
    onRenamePinnedMessage: handleRenamePinnedMessage,
    onNotesChange: handleNotesChange,
    onOpenEditorView: viewModeAction?.onClick ?? null,
    ...(activeProjectScripts !== undefined
      ? {
          projectActions: {
            scripts: activeProjectScripts,
            onRunScript: onRunProjectScriptFromHeader,
            onAddScript: saveProjectScript,
            onUpdateScript: updateProjectScript,
            onDeleteScript: deleteProjectScript,
          },
        }
      : {}),
    onClose: closeEnvironmentPanelAfterAction,
    onRegisterCommitAndPushTrigger,
  };
  const previewReservesInset =
    environmentOverlayVariant === "docked" &&
    settings.autoOpenComputerPane &&
    previewSession?.phase === "live" &&
    (previewLayout?.hasFrame === true || previewLayout?.hasVisibleStatus === true) &&
    previewLayout?.floating !== true;
  const previewInsetPx = previewReservesInset
    ? Math.min(previewLayout?.width ?? previewBudgetPx, previewBudgetPx) + 24
    : 0;
  const contentInsetRightPx =
    environmentInsetPx + previewInsetPx > 0 ? environmentInsetPx + previewInsetPx : undefined;
  const environmentHeaderState = environmentEnabled
    ? {
        open: environmentPanelVisibleEffective,
        attention: enabledRateLimitStatus !== null,
        onOpenChange: setEnvironmentFromAuxiliary,
      }
    : null;
  const projectHeaderState = projectPanelEnabled
    ? {
        open: projectPanelVisible,
        onOpenChange: (open: boolean) => {
          libraryReturnHub.current = null;
          if (open) setActivityVisit((visit) => visit + 1);
          setProjectFromAuxiliary(open);
        },
        attention: attentionCount > 0,
        attentionCount,
      }
    : null;
  const libraryHeaderState = projectPanelEnabled
    ? {
        open: libraryPanelVisible,
        onOpenChange: (open: boolean) => {
          libraryReturnHub.current = null;
          setLibraryFromAuxiliary(open);
        },
      }
    : null;
  const showComposerLiveChangesHeader = latestTurnLive && activeTurnLiveDiffState.hasChanges;
  const showComposerActiveTaskListCard = Boolean(activeTaskList && !planSidebarOpen);
  const activeThreadGoalText = activeThread?.goal?.trim() ?? "";
  const showComposerComputerControlEffortHint = shouldShowComputerControlEffortHint({
    enableComputerControl,
    computerControlAvailable,
    dismissed: settings.dismissedComputerControlEffortHint,
    provider: selectedProvider,
    traits: composerTraitSelection,
  });
  const startReplacementSidechat = () => {
    if (!activeThread) return;
    const standalone = isStandaloneSidechatThread(activeThread);
    const creatorHostId = standalone ? activeThread.id : activeThread.sidechatSourceThreadId;
    if (!creatorHostId) return;
    void waitForSidechatCreator(creatorHostId)
      .then((createSidechat) => {
        if (!createSidechat) {
          toastManager.add({
            type: "warning",
            title: t("chat:sideChatIsUnavailable"),
            description: standalone
              ? t("chat:openTheItemInCodeReviewBeforeStartingA")
              : t("chat:openTheParentChatBeforeStartingAReplacementSide"),
          });
          return;
        }
        return createSidechat();
      })
      .catch((error) => {
        toastManager.add({
          type: "error",
          title: t("chat:couldNotStartSideChat2"),
          description:
            error instanceof Error
              ? error.message
              : t("chat:anErrorOccurredWhileCreatingTheSideChat"),
        });
      });
  };
  const composerBackgroundTaskCount = workflowRunState
    ? countTaskIdsOutside(activeBackgroundTasks?.taskIds, workflowRunState.taskIds)
    : (activeBackgroundTasks?.activeCount ?? 0);

  const composerStatusRow =
    composerStatusBelow && !composerStatusInBar ? (
      <div
        ref={composerStatusRowRef}
        data-chat-composer-status-row=""
        className="@container flex min-h-8 w-full min-w-0 flex-wrap items-center gap-1 px-0.5 pb-0.5 pt-1"
      >
        <RuntimeUsageControls {...runtimeUsageControlsProps} className="shrink-0" />
        <div className="ml-auto flex min-w-0 shrink items-center gap-2 pr-0.5">
          {composerPickerControls}
          {composerContextMeter ? <span className="ms-1 flex">{composerContextMeter}</span> : null}
        </div>
      </div>
    ) : null;

  const composerSection = shouldRenderChatPaneContent ? (
    <div
      className={cn(isCenteredEmptyLanding ? "w-full overflow-visible" : "contents")}
      data-chat-composer-slot=""
      data-empty-landing-composer-block={isCenteredEmptyLanding ? "true" : undefined}
    >
      <form
        ref={composerFormRef}
        onSubmit={onSend}
        className="relative z-10 w-full overflow-visible"
        data-chat-composer-form="true"
        data-composer-tray-host={composerStatusInBar ? undefined : ""}
        data-chat-pane-scope={paneScopeId}
      >
        <ComposerColumnFrame>
          <div>
            <ComposerCapsuleRow>
              <ComposerTransportNotice />
              <ComposerUsageLimitCapsules
                {...usageLimitInputs}
                showWarning={!environmentEnabled && visibleActiveRateLimitStatus !== null}
                cardOpen={usageLimitCardOpen}
                onOpenCard={() => setCollapsedUsageLimitCardKey(null)}
                onDismissWarning={dismissActiveRateLimitBanner}
                onCancelRecovery={onInterruptFromStopControl}
              />
              {showComposerLiveChangesHeader ? (
                <ComposerLiveChangesHeader
                  fileCount={activeTurnLiveDiffState.fileCount}
                  additions={activeTurnLiveDiffState.additions}
                  deletions={activeTurnLiveDiffState.deletions}
                  onReview={
                    activeTurnLiveDiffState.turnId ? onReviewComposerLiveChanges : undefined
                  }
                />
              ) : null}
              {activeTaskList && showComposerActiveTaskListCard ? (
                <ComposerActiveTaskListCard
                  activeTaskList={activeTaskList}
                  backgroundTaskCount={composerBackgroundTaskCount}
                  onOpenSidebar={() => setPlanSidebarOpen(true)}
                />
              ) : null}
              {workflowRunState ? (
                <WorkflowRunCapsule
                  workflowRun={workflowRunState}
                  onOpenThread={openHubThread}
                  onStop={onStopWorkflowRun}
                  onPause={onPauseWorkflowRun}
                  onResume={onResumeWorkflowRun}
                  onDismiss={onDismissWorkflowRun}
                />
              ) : null}
              {activeThreadGoalText.length > 0 && activeThread ? (
                <ComposerGoalHeader
                  goal={activeThreadGoalText}
                  goalStartedAt={activeThread.goalStartedAt}
                  goalPausedAt={activeThread.goalPausedAt}
                  canPause={isServerThread}
                  queued={activeThread.messages.some(
                    (message) =>
                      message.role === "user" &&
                      message.dispatchMode === "queue" &&
                      (message.turnId === undefined || message.turnId === null) &&
                      message.text.trim() === `/goal ${activeThreadGoalText}`,
                  )}
                  onEdit={editThreadGoalInComposer}
                  onSetPaused={async (paused) => {
                    await setThreadGoalPaused(paused);
                  }}
                  onClear={clearThreadGoal}
                />
              ) : null}
              {runningAgents.count > 0 ? (
                <ComposerRunningAgentsCapsule
                  count={runningAgents.count}
                  onShow={onShowRunningAgents}
                />
              ) : null}
              {isServerThread ? (
                <ComposerDelegatedThreadsCapsule
                  creatorThreadId={activeThread.id}
                  onOpenThread={openHubThread}
                />
              ) : null}
              {showComposerComputerControlEffortHint ? (
                <ComposerComputerControlEffortHint
                  onApply={applyComputerControlEffortHint}
                  onDismiss={dismissComputerControlEffortHint}
                />
              ) : null}
              {showClaudeModelSwitchNote ? (
                <ComposerTipRow
                  icon={
                    <RefreshCwIcon
                      aria-hidden="true"
                      className={COMPOSER_STACKED_PANEL_ICON_CLASS_NAME}
                    />
                  }
                  message={
                    selectedProvider !== "claudeAgent"
                      ? "Chat context uses the new provider’s allowance."
                      : switchesClaudeAccount
                        ? "Chat context uses the new account’s allowance."
                        : "Next reply may use more Claude allowance."
                  }
                  onDismiss={() => setDismissedClaudeSwitchKey(claudeSwitchKey)}
                  testId="composer-claude-model-switch-note"
                />
              ) : null}
              <ComposerPullRequestAutoFixHint
                threadId={threadId}
                isServerThread={isServerThread}
                pullRequest={gitStatusQuery.data?.pr ?? null}
                isWorking={isWorking}
              />
              {!activePendingApproval &&
              pendingUserInputs.length > 0 &&
              activePendingUserInputKey !== null &&
              !pendingQuestionOpen ? (
                <ComposerCapsule
                  icon={<CircleQuestionIcon aria-hidden="true" className="size-3.5 shrink-0" />}
                  onClick={() => setCollapsedPendingUserInputKey(null)}
                  ariaLabel={t("chat:composerPendingUserInputPanel_showQuestion")}
                  title={activePendingQuestion?.question}
                  contentDir="auto"
                  testId="composer-pending-question-capsule"
                >
                  {activePendingQuestion?.question ??
                    t("chat:composerPendingUserInputPanel_questionPending")}
                </ComposerCapsule>
              ) : null}
            </ComposerCapsuleRow>
            {isSidechatExpired ? (
              <ExpiredSidechatNotice onStartNew={startReplacementSidechat} />
            ) : null}
            <ComposerQueuedHeader
              queuedTurns={visibleQueuedComposerTurns}
              onSteer={onSteerQueuedComposerTurn}
              onRemove={removeQueuedComposerTurn}
              onEdit={onEditQueuedComposerTurn}
              pause={queuePause}
              onResume={onResumeQueuedComposerTurns}
              resumeDisabled={activeThread?.usageLimitRecovery != null}
              onEditPaused={onEditPausedQueuedComposerTurn}
              cwd={threadWorkspaceCwd ?? undefined}
            />
            {settledThreadBranchMismatch ? (
              <div className="pb-2">
                <ComposerBranchMismatchBanner {...settledThreadBranchMismatch} />
              </div>
            ) : null}
            {composerReply ? (
              <div className="pb-2">
                <ComposerReplyNote reply={composerReply} />
              </div>
            ) : null}
            {isCoordinatorConversation && activeThread ? (
              renderHubApprovals ? (
                renderHubApprovals({
                  threadIds: hubApprovalThreadIds,
                  hubProjectId: activeThread.projectId,
                  coordinatorThreadId: activeThread.id,
                  openWorkerThreadId: openHubWorkerThreadId ?? null,
                  onOpenThread: openHubThread,
                })
              ) : (
                <HubPendingApprovals
                  visibleThreads={visibleHubThreads}
                  threadIds={hubApprovalThreadIds}
                  hubProjectId={activeThread.projectId}
                  coordinatorThreadId={activeThread.id}
                  openWorkerThreadId={openHubWorkerThreadId ?? null}
                  onOpenThread={openHubThread}
                />
              )
            ) : null}
            {renderTranscript ? null : activePendingApproval ? (
              <div className="pb-2">
                {renderPendingApproval ? (
                  renderPendingApproval({
                    approval: activePendingApproval,
                    pendingCount: pendingApprovals.length,
                    isResponding: respondingRequestKeys.includes(
                      pendingRequestInstanceKey(
                        activePendingApproval.requestId,
                        activePendingApproval.lifecycleGeneration,
                      ),
                    ),
                    onRespond: onRespondToApproval,
                  })
                ) : (
                  <ComposerPendingApprovalPanel
                    approval={activePendingApproval}
                    pendingCount={pendingApprovals.length}
                    isResponding={respondingRequestKeys.includes(
                      pendingRequestInstanceKey(
                        activePendingApproval.requestId,
                        activePendingApproval.lifecycleGeneration,
                      ),
                    )}
                    onRespond={onRespondToApproval}
                    ruleAction={approvalRuleAction}
                  />
                )}
              </div>
            ) : pendingUserInputs.length > 0 && pendingQuestionOpen ? (
              <div className="pb-2">
                <ComposerPendingUserInputPanel
                  pendingUserInputs={pendingUserInputs}
                  submissionVersion={userInputSubmissionVersion}
                  isResponding={activePendingIsResponding}
                  answers={activePendingDraftAnswers}
                  questionIndex={activePendingQuestionIndex}
                  onToggleOption={onToggleActivePendingUserInputOption}
                  onAdvance={onAdvanceActivePendingUserInput}
                  onPrevious={onPreviousActivePendingUserInputQuestion}
                  onCancel={onCancelActivePendingUserInput}
                  onHide={() => setCollapsedPendingUserInputKey(activePendingUserInputKey)}
                />
              </div>
            ) : null}
            {usageLimitCardOpen ? (
              <div className="pb-2">
                <ComposerUsageLimitCard
                  {...usageLimitInputs}
                  provider={threadProvider}
                  instanceId={quotaInstanceId}
                  onCollapse={() => setCollapsedUsageLimitCardKey(activeUsageLimitCardKey)}
                  onCancelRecovery={onInterruptFromStopControl}
                  onChangeModel={() => handleModelPickerOpenChange(true)}
                />
              </div>
            ) : null}
            {activeThread?.claudeCacheReview &&
            isClaudeCacheReviewPanelVisible(activeThread.claudeCacheReview) ? (
              <div className="pb-2">
                <ComposerClaudeCacheReviewPanel
                  key={`${threadId}:${activeThread.claudeCacheReview.reviewId}`}
                  review={activeThread.claudeCacheReview}
                  compactDisabledReason={claudeCompactDisabledReason}
                  isCompactionRequest={cacheReviewIsCompactionRequest}
                  onRespond={onRespondToClaudeCacheReview}
                />
              </div>
            ) : null}
            {visibleBlockedProviderHandoff ? (
              <ComposerBlockedHandoffNotice
                key={visibleBlockedProviderHandoff.activityId}
                blocked={visibleBlockedProviderHandoff}
                onStopTasksAndSwitch={onStopTasksAndSwitchProvider}
                onDismiss={() =>
                  setDismissedBlockedHandoffId(visibleBlockedProviderHandoff.activityId)
                }
              />
            ) : null}
            {expiredQuestionDrafts[0] &&
            pendingUserInputs.length === 0 &&
            !activePendingApproval ? (
              <ComposerExpiredUserInputNotice
                threadId={threadId}
                requestKey={expiredQuestionDrafts[0][0]}
                draft={expiredQuestionDrafts[0][1]}
                onRestore={(nextPrompt) => {
                  promptRef.current = nextPrompt;
                  setComposerCursor(collapseExpandedComposerCursor(nextPrompt, nextPrompt.length));
                  scheduleComposerFocus();
                }}
              />
            ) : null}
          </div>
          <div
            className={cn(
              COMPOSER_INPUT_SHELL_CLASS_NAME,
              composerProviderState.composerFrameClassName,
              composerOverlayOpen && !isComposerApprovalState && "overflow-visible",
              isSidechatExpired && "pointer-events-none opacity-60",
              isThreadDragOverComposer && "ring-1 ring-info/65",
            )}
            aria-disabled={isSidechatExpired}
            data-composer-tray={composerStatusInBar ? undefined : ""}
            data-composer-layout={composerSingleRow ? "row" : undefined}
            {...threadMentionDropzoneProps}
          >
            {emptyLandingControls}
            <div
              data-chat-composer-surface=""
              className={cn(
                COMPOSER_INPUT_SURFACE_CLASS_NAME,
                composerProviderState.composerSurfaceClassName,
                composerSingleRow && COMPOSER_SINGLE_ROW_SURFACE_CLASS_NAME,
                composerOverlayOpen && !isComposerApprovalState && "overflow-visible",
              )}
            >
              <ComposerInputBanners
                roundedTopReset={false}
                planFollowUp={
                  !activePendingApproval &&
                  pendingUserInputs.length === 0 &&
                  showPlanFollowUpPrompt &&
                  activeProposedPlan
                    ? {
                        id: activeProposedPlan.id,
                        title: proposedPlanTitle(activeProposedPlan.planMarkdown) ?? null,
                      }
                    : null
                }
                automationSetup={
                  !activePendingApproval &&
                  pendingUserInputs.length === 0 &&
                  pendingAutomationConversation &&
                  pendingAutomationConversation.threadId === threadId
                    ? { onCancel: cancelAutomationConversation }
                    : null
                }
                snooze={
                  serverThread?.snoozedUntil != null && serverThread.archivedAt == null
                    ? {
                        snoozedUntil: serverThread.snoozedUntil,
                        onReturnNow: () => void dispatchThreadSnoozedUntil(serverThread.id, null),
                        onReschedule: (duration) =>
                          void dispatchThreadSnoozedUntil(
                            serverThread.id,
                            resolveSnoozeDeadline(duration, Date.now()).toISOString(),
                          ),
                      }
                    : null
                }
              />
              <div
                className={cn(
                  composerSingleRow
                    ? COMPOSER_SINGLE_ROW_EDITOR_CLASS_NAME
                    : COMPOSER_EDITOR_PADDING_CLASS_NAME,
                  composerSingleRow && (isVoiceRecording || isVoiceTranscribing) && "hidden",
                  composerOverlayOpen && !isComposerApprovalState && "overflow-visible",
                )}
              >
                {composerOverlayOpen && !isComposerApprovalState ? (
                  <div className={COMPOSER_COMMAND_MENU_FLOATING_WRAPPER_CLASS_NAME}>
                    {composerExtrasPanelOpen ? (
                      <ComposerExtrasPanel
                        panelId={COMPOSER_EXTRAS_PANEL_ID}
                        interactionMode={interactionMode}
                        showAskMode={selectedProvider === "devin"}
                        supportsFastMode={composerTraitSelection.caps.supportsFastMode}
                        fastModeEnabled={composerTraitSelection.fastModeEnabled}
                        threadId={threadId}
                        onAddAttachments={addComposerAttachments}
                        onToggleFastMode={toggleFastMode}
                        onInteractionModeChange={handleInteractionModeChange}
                        onInsertGoal={insertGoalSlashCommandInComposer}
                        onClose={() => {
                          setIsComposerExtrasPanelOpen(false);
                          scheduleComposerFocus();
                        }}
                      />
                    ) : isLocalFolderBrowserOpen ? (
                      <ComposerLocalDirectoryMenu
                        mentionQuery={mentionTriggerQuery}
                        rootLabel={localFolderBrowseRootPath ?? "Local folders unavailable"}
                        homeDir={serverConfigQuery.data?.homeDir ?? null}
                        onSelectEntry={(absolutePath) =>
                          handleSelectLocalDirectoryMention(absolutePath)
                        }
                        onNavigateFolder={handleNavigateLocalFolder}
                        handleRef={localDirectoryMenuRef}
                      />
                    ) : (
                      <ComposerCommandMenu
                        items={composerMenuItems}
                        resolvedTheme={resolvedTheme}
                        isLoading={isComposerMenuLoading}
                        triggerKind={
                          composerCommandPicker !== null
                            ? "slash-command"
                            : effectiveComposerTriggerKind
                        }
                        activeItemId={activeComposerMenuItem?.id ?? null}
                        onHighlightedItemChange={onComposerMenuItemHighlighted}
                        onSelect={onSelectComposerItem}
                      />
                    )}
                  </div>
                ) : null}
                {!isComposerApprovalState &&
                  pendingUserInputs.length === 0 &&
                  isPreparingComposerImages && (
                    <div
                      className="flex items-center gap-1.5 px-1 text-ui leading-snug text-muted-foreground"
                      role="status"
                    >
                      <LoaderCircleIcon className="size-3.5 animate-spin" />
                      {t("chat:optimizing")}{" "}
                      {pendingComposerImageCount === 1 ? t("common:image") : t("chat:images")}…
                    </div>
                  )}
                {!isComposerApprovalState &&
                  pendingUserInputs.length === 0 &&
                  (canvasSelectionCard !== null ||
                    composerAssistantSelections.length > 0 ||
                    composerBrowserAnnotations.length > 0 ||
                    composerFileComments.length > 0 ||
                    composerPastedTexts.length > 0 ||
                    composerPullRequestContexts.length > 0 ||
                    composerFiles.length > 0 ||
                    composerImages.length > 0 ||
                    durablyPersistedComposerImageIds.length > 0) && (
                    <ComposerReferenceAttachments
                      leadingAttachment={
                        canvasSelectionCard ? (
                          <CanvasSelectionCard card={canvasSelectionCard} />
                        ) : null
                      }
                      assistantSelections={composerAssistantSelections}
                      browserAnnotations={composerBrowserAnnotations}
                      fileComments={composerFileComments}
                      pastedTexts={composerPastedTexts}
                      pullRequestContexts={composerPullRequestContexts}
                      files={composerFiles}
                      images={composerImages}
                      persistedImages={durablyPersistedComposerImageIds}
                      nonPersistedImageIdSet={nonPersistedComposerImageIdSet}
                      onExpandImage={setExpandedImage}
                      onRemoveAssistantSelections={clearComposerAssistantSelectionsFromDraft}
                      onRemoveBrowserAnnotation={removeComposerBrowserAnnotationFromDraft}
                      onRemoveFileComments={clearComposerFileCommentsFromDraft}
                      onRemovePastedText={removeComposerPastedTextFromDraft}
                      onShowPastedTextInField={showComposerPastedTextInField}
                      onRemovePullRequestContext={removeComposerPullRequestContextFromDraft}
                      onRemoveFile={removeComposerFile}
                      onRemoveImage={removeComposerImage}
                    />
                  )}
                <ComposerPromptEditor
                  key={threadId}
                  ref={composerEditorRef}
                  value={
                    isComposerApprovalState
                      ? ""
                      : activePendingProgress
                        ? activePendingProgress.customAnswer
                        : prompt
                  }
                  cursor={composerCursor}
                  terminalContexts={
                    !isComposerApprovalState && pendingUserInputs.length === 0
                      ? composerTerminalContexts
                      : []
                  }
                  mentionReferences={selectedComposerMentions}
                  onRemoveTerminalContext={removeComposerTerminalContextFromDraft}
                  onChange={handlePromptChange}
                  onCommandKeyDown={handleComposerCommandKey}
                  onPaste={handleComposerPaste}
                  {...(canCollapsePastedTextToDraft
                    ? { onCollapsePastedText: handleCollapsePastedText }
                    : {})}
                  placeholder={
                    isNativeSubagentMessagingUnavailable
                      ? t("chat:subagentReadOnly")
                      : shouldShowResolveApprovalPlaceholder({
                            isComposerApprovalState,
                            isMateChat,
                          })
                        ? t("chat:placeholder_resolveApproval")
                        : activePendingProgress
                          ? activePendingProgress.activeQuestion?.allowCustomAnswer === false
                            ? ""
                            : activePendingProgress.activeQuestion?.options.length === 0
                              ? t("chat:placeholder_typeAnswer")
                              : t("chat:orTypeYourOwnAnswer")
                          : showPlanFollowUpPrompt && activeProposedPlan
                            ? t("chat:placeholder_refinePlan")
                            : activeThread?.parentThreadId
                              ? t("chat:messageThisSubagent")
                              : (hasLiveTurn || steerInFlight) && !isMateChat
                                ? t("chat:placeholder_followUp")
                                : standaloneSidechatContext
                                  ? t("chat:askAboutItem", { item: standaloneSidechatItemNoun })
                                  : (composerPlaceholder ?? t("chat:doAnythingInSynara"))
                  }
                  prediction={composerPrediction.ghost}
                  disabled={
                    isComposerEditorDisabled ||
                    activePendingProgress?.activeQuestion?.allowCustomAnswer === false
                  }
                  singleLine={composerSingleRow}
                />
              </div>
              {activePendingApproval && !renderTranscript ? null : (
                <ChatComposerFooter
                  layout={composerSingleRow ? "row" : "block"}
                  isComposerFooterCompact={isComposerFooterCompact}
                  leadingControls={
                    composerStatusBelow
                      ? composerExtrasTrigger
                      : relocateComposerLeadingControls
                        ? null
                        : renderComposerLeadingControls({ iconOnly: false })
                  }
                  composerPickerControls={composerStatusBelow ? null : composerPickerControls}
                  contextMeter={composerStatusBelow ? null : composerContextMeter}
                  interactionMode={interactionMode}
                  resetInteractionMode={handleResetInteractionMode}
                  sidebarAction={
                    activeTaskList || sidebarProposedPlan || planSidebarOpen
                      ? {
                          title: planSidebarToggleTitle,
                          label: planSidebarToggleLabel,
                          onClick: togglePlanSidebar,
                        }
                      : null
                  }
                  voice={{
                    enabled: showVoiceNotesControl,
                    recording: isVoiceRecording,
                    starting: isVoiceStarting,
                    waitingForAudio: isVoiceWaitingForAudio,
                    transcribing: isVoiceTranscribing,
                    durationLabel: voiceRecordingDurationLabel,
                    waveformLevels: voiceWaveformLevels,
                    onCancel: cancelComposerVoiceRecording,
                    onSubmit: submitComposerVoiceRecording,
                    onToggle: toggleComposerVoiceRecording,
                  }}
                  pendingInput={
                    activePendingProgress
                      ? {
                          progress: activePendingProgress,
                          responding: activePendingIsResponding,
                          answersComplete: Boolean(activePendingResolvedAnswers),
                        }
                      : null
                  }
                  submission={{
                    phase,
                    steerInFlight,
                    recoveryStopAvailable: isProviderDeliveryBlockDetail(activeThread?.error),
                    usageLimitStopAvailable:
                      activeThread?.usageLimitRecovery != null && phase !== "running",
                    busy: isSendBusy,
                    connecting: isConnecting,
                    expired: isSidechatExpired || isNativeSubagentMessagingUnavailable,
                    hasPendingCacheReview: activeThread?.claudeCacheReview != null,
                    preparingImages: isPreparingComposerImages,
                    preparingWorktree: isPreparingWorktree,
                    hasContent: composerSendState.hasSendableContent,
                    hasPendingUserInputs: pendingUserInputs.length > 0,
                    showPlanFollowUp: showPlanFollowUpPrompt,
                    hasPrompt: prompt.trim().length > 0,
                    onInterrupt: onInterruptFromStopControl,
                    onImplementInNewThread: onImplementPlanInNewThread,
                    ...(isMateChat ? { sendsWhileRunning: true } : {}),
                    ...(showComposerResume && !isMateChat
                      ? { onResume: onResumeFromComposer }
                      : {}),
                  }}
                />
              )}
            </div>
            {composerStatusRow}
          </div>
        </ComposerColumnFrame>
      </form>
    </div>
  ) : null;

  const chatView = (
    <div
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
        CHAT_BACKGROUND_CLASS_NAME,
      )}
      onDragEnter={onComposerDragEnter}
      onDragOver={onComposerDragOver}
      onDragLeave={onComposerDragLeave}
      onDrop={onComposerDrop}
    >
      <div
        aria-hidden
        className={cn(
          FILE_DROP_HIGHLIGHT_CLASS_NAME,
          "z-50",
          isDragOverComposer ? "opacity-100" : "opacity-0",
        )}
      />
      <ChatSurfaceHeader
        hidden={hideHeader}
        className={cn(
          CHAT_SURFACE_HEADER_DIVIDER_CLASS_NAME,
          // A canvas pane's header keeps a tight, even inset (no window-width step); it is the
          // containing block of the pane's move grip, which sits over its start padding.
          !isEditorRail &&
            (paneChrome === null ? CHAT_SURFACE_HEADER_PADDING_X_CLASS : "relative px-3"),
          "flex items-center",
          isEditorRail ? "h-10" : CHAT_SURFACE_HEADER_HEIGHT_CLASS,
          isDesktopPresentation && paneChrome === null && "drag-region",
          // The editor-rail chat header sits in the editor's second row (inside the
          // right-side chat pane), not flush against the window edges — the editor's
          // own top bar already reserves both desktop window-control gutters. Applying
          // them here just leaves redundant empty space on the sides. A canvas pane's
          // header is not at the window's edge either.
          headerAtWindowEdge && desktopTopBarTrafficLightGutterClassName,
          headerAtWindowEdge && desktopTopBarWindowControlsGutterClassName,
        )}
      >
        <ChatHeader
          activeThreadId={activeThread.id}
          activeThreadTitle={activeThreadDisplayTitle}
          activeThreadEntryPoint={terminalState.entryPoint}
          activeProvider={activeThread.session?.provider ?? activeThread.modelSelection.provider}
          activeProjectName={isEditorRail ? undefined : activeProjectDisplayName}
          projectCrumb={
            !showOpenThreadTabs &&
            !isEditorRail &&
            !isContainerLandingProject &&
            activeProject?.kind === "project"
              ? {
                  name: resolveThreadProjectLabel(activeProject),
                  cwd: activeProject.cwd,
                  appearance: activeProject.appearance ?? null,
                }
              : null
          }
          threadBreadcrumbs={threadBreadcrumbs}
          {...(isEditorRail
            ? { className: cn(CHAT_SURFACE_HEADER_PADDING_X_CLASS, "h-full") }
            : {})}
          {...(showOpenThreadTabs
            ? {
                threadTabs: (
                  <OpenThreadTabStrip
                    activeThreadId={activeThread.id}
                    keybindings={keybindings}
                    closeActiveTabRef={closeActiveThreadTabRef}
                    onRenameActiveThread={() => setRenameDialogOpen(true)}
                    onNewThread={
                      activeProjectScripts !== undefined || isHomeChatContainer
                        ? onNewThreadFromHeader
                        : null
                    }
                  />
                ),
              }
            : {})}
          isSidechat={isSidechatThread(activeThread)}
          hideSidebarControls={isEditorRail || paneChrome !== null}
          hideHandoffControls={terminalWorkspaceTerminalTabActive || isEditorRail}
          minimalChrome={isCenteredEmptyLanding}
          isGitRepo={isGitRepo}
          openInTarget={threadWorkspaceCwd}
          activeProjectScripts={isEditorRail ? undefined : activeProjectScripts}
          preferredScriptId={
            activeProject ? (lastInvokedScriptByProjectId[activeProject.id] ?? null) : null
          }
          keybindings={keybindings}
          availableEditors={availableEditors}
          diffToggleShortcutLabel={diffPanelShortcutLabel}
          handoffActionLabel={handoffActionLabel}
          handoffDisabled={handoffDisabled}
          handoffActionTargets={handoffTargets}
          showHandoffAction={handoffAvailability.providerHandoff && settings.showHeaderHandoff}
          showHeaderActions={settings.showHeaderActions}
          gitCwd={threadWorkspaceCwd}
          diffTotals={repoDiffTotals}
          showGitActions={showGitActions && !isEditorRail}
          showDiffToggle={!isEditorRail}
          diffOpen={resolvedDiffOpen}
          diffDisabledReason={diffDisabledReason}
          rightDockOpen={rightDockOpen}
          {...(onToggleRightDock ? { onToggleRightDock } : {})}
          environment={isEditorRail ? null : environmentHeaderState}
          projectPanel={isEditorRail ? null : projectHeaderState}
          libraryPanel={isEditorRail ? null : libraryHeaderState}
          surfaceMode={surfaceMode}
          editorChatControls={
            isEditorRail && activeProject
              ? {
                  projectId: activeProject.id,
                  activeSurface: terminalWorkspaceTerminalTabActive ? "terminal" : "chat",
                  terminalAvailable: terminalState.terminalOpen,
                  terminalHasRunningActivity: terminalState.runningTerminalIds.length > 0,
                  onNewChat: onNewEditorChat,
                  onNewTerminal: onOpenEditorTerminal,
                  onOpenChat: onOpenEditorChat,
                  onOpenTerminal: onOpenEditorTerminal,
                  onCloseTerminal: onCloseEditorTerminal,
                }
              : null
          }
          onRunProjectScript={onRunProjectScriptFromHeader}
          onAddProjectScript={saveProjectScript}
          onUpdateProjectScript={updateProjectScript}
          onDeleteProjectScript={deleteProjectScript}
          onToggleDiff={onToggleDiff}
          onRegisterCommitAndPushTrigger={onRegisterCommitAndPushTrigger}
          onCreateHandoff={onCreateHandoffThread}
          onContinueHandoff={onContinueHandoffInThread}
          onNavigateToThread={onNavigateToThread}
          onRenameThread={() => setRenameDialogOpen(true)}
          {...(onCloseThreadPane ? { onCloseThreadPane } : {})}
          paneChrome={paneChrome}
        />
      </ChatSurfaceHeader>

      {shouldRenderChatPaneContent ? (
        <ChatThreadFindHost
          open={threadFindOpen}
          focusNonce={threadFindFocusNonce}
          timelineEntries={timelineEntries}
          threadId={threadId}
          className={cn(
            terminalWorkspaceTerminalTabActive && "invisible",
            headerAtWindowEdge && desktopTopBarWindowControlsGutterClassName,
          )}
          onClose={() => setThreadFindOpen(false)}
          onJump={handleThreadFindJump}
          onHighlightChange={threadFindHighlightStore.set}
          onActiveMatchChange={handleThreadFindActiveMatchChange}
        />
      ) : null}

      <RenameThreadDialog
        open={renameDialogOpen}
        currentTitle={activeThread.title}
        onOpenChange={setRenameDialogOpen}
        onSave={handleRenameActiveThread}
      />
      {automationDraftForm ? (
        <AutomationDialog
          open={automationDraftOpen}
          form={automationDraftForm}
          projects={threadProjects}
          threads={automationThreads}
          warnings={automationDraftWarnings}
          acknowledgedWarningIds={acknowledgedAutomationWarnings}
          onToggleWarning={toggleAutomationWarning}
          onOpenChange={setAutomationDraftDialogOpen}
          onFormChange={updateAutomationDraftForm}
          onSubmit={submitAutomationDraft}
          busy={isAutomationDraftSubmitting}
        />
      ) : null}

      <ProviderHealthBanner
        status={shouldShowProviderHealthBanner ? visibleActiveProviderStatus : null}
        onDismiss={dismissActiveProviderHealthBanner}
      />
      <div
        ref={setMainContentElement}
        className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
      >
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div
            // `inert`, not aria-hidden: hiding a subtree that still holds focus (the composer
            // or the terminal) is blocked by the browser; inert also releases that focus.
            inert={terminalWorkspaceTerminalTabActive}
            className={cn(
              "flex min-h-0 min-w-0 flex-1 flex-col",
              terminalWorkspaceTerminalTabActive ? "pointer-events-none invisible" : "",
            )}
          >
            {shouldRenderChatPaneContent && isCenteredEmptyLanding ? (
              <div
                className={cn(
                  "chat-pane-enter relative flex min-h-0 flex-1 flex-col",
                  CHAT_COLUMN_GUTTER_CLASS_NAME,
                )}
              >
                {/* A pane on a surface that draws the backdrop itself (Synara Infinity) keeps
                    its own surface clear, or the scene would repeat inside every empty pane. */}
                {settings.showAsciiBackground &&
                !terminalWorkspaceTerminalTabActive &&
                paneChrome === null ? (
                  <EmptyChatBackdrop
                    style={settings.emptyChatBackdropStyle}
                    intensity={settings.emptyChatBackdropIntensity}
                  />
                ) : null}
                <div className="relative flex min-h-0 flex-1 items-center justify-center">
                  {/* Pinned to the top so the heading stays optically centered; hidden on
                      short panes where it would crowd the heading, and in a Synara Infinity
                      pane, where it would repeat in every empty chat on the canvas. */}
                  {paneChrome === null ? (
                    <div
                      data-empty-chat-backdrop-quiet=""
                      className="absolute inset-x-0 top-4 flex justify-center px-6 [@media(max-height:620px)]:hidden"
                    >
                      <SponsorLandingBanner className="w-full max-w-[520px]" />
                    </div>
                  ) : null}
                  <EmptyChatHero
                    className={CHAT_COLUMN_FRAME_CLASS_NAME}
                    // A combobox contributes its (empty) value, not its text, to the
                    // heading's name, which read as "What should we do in ?".
                    headingAriaLabel={
                      isEmptyChatLanding
                        ? undefined
                        : t("chat:whatShouldWeDoIn", {
                            value0: activeProjectDisplayName ?? t("chat:emptyState_thisFolder"),
                          })
                    }
                    heading={
                      isEmptyChatLanding ? (
                        t("chat:emptyState_whatToWorkOn")
                      ) : (
                        <Translation
                          message="chat:emptyLandingProjectHeading"
                          components={{
                            project: showEmptyLandingProjectPicker ? (
                              <ProjectPicker
                                align="center"
                                side="bottom"
                                selectionMode="project"
                                selectedProjectId={activeProject.id}
                                selectedWorkspaceRoot={activeProject.cwd}
                                showResetToHome
                                onSelectProject={handleSelectProjectForEmptyDraft}
                                onCreateProjectFromPath={handleCreateProjectFromPickerPath}
                                onResetToHome={handleResetWorkspaceToHome}
                                renderTrigger={
                                  <button
                                    type="button"
                                    data-testid="empty-landing-heading-project-trigger"
                                    className="cursor-pointer rounded-sm text-inherit underline decoration-dotted decoration-[1.5px] underline-offset-[6px] transition-colors duration-150 ease-out hover:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 motion-reduce:transition-none"
                                  >
                                    {activeProjectDisplayName ?? t("chat:emptyState_thisFolder")}
                                  </button>
                                }
                              />
                            ) : (
                              <span className="text-inherit">
                                {activeProjectDisplayName ?? t("chat:emptyState_thisFolder")}
                              </span>
                            ),
                          }}
                        />
                      )
                    }
                  />
                </div>
                <div className="relative w-full shrink-0 pb-3 sm:pb-4">
                  {activeThread.error ? (
                    <div className="flex shrink-0 justify-center px-3 pt-2">
                      <ThreadErrorBanner
                        error={activeThread.error}
                        onDismiss={dismissActiveThreadError}
                        onUnblock={unblockThread}
                        unblocking={unblockingActiveThread}
                      />
                    </div>
                  ) : null}
                  {composerSection}
                  {relocateComposerLeadingControls ? (
                    <div className={COMPOSER_COLUMN_FRAME_CLASS_NAME}>
                      <div className="flex w-full items-center gap-1">
                        <div className="flex shrink-0 items-center gap-1 pl-1">
                          {renderComposerLeadingControls({ iconOnly: true })}
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {shouldRenderChatPaneContent && !isCenteredEmptyLanding ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
                  {renderTranscript ? (
                    renderTranscript({
                      hasPendingTurn:
                        (hasPendingThreadWork || submittingMateThread === threadId) &&
                        !isRevertingCheckpoint,
                      contentInsetBottomPx: composerTranscriptInsetPx,
                      threadDetailHydration,
                      onRetryThreadDetailSync: handleRetryThreadDetailSync,
                      threadError: activeThread?.error ?? null,
                      onDismissThreadError: dismissActiveThreadError,
                      onUnblockThread: unblockThread,
                      unblockingThread: unblockingActiveThread,
                      recoverableTurnId,
                      turnRecoveryDisabled,
                      onContinueFailedTurn: onResumeTurn,
                      onChangeRecoveryModel: handleOpenRecoveryModelPicker,
                      onExpandImage: onExpandTimelineImage,
                      pendingApprovals,
                      respondingRequestKeys,
                      onRespondToApproval,
                      pendingUserInput: {
                        input: activePendingUserInput,
                        progress: activePendingProgress,
                        question: activePendingQuestion,
                        isResponding: activePendingIsResponding,
                        onToggleOption: onToggleActivePendingUserInputOption,
                        onAdvance: onAdvanceActivePendingUserInput,
                        onPrevious: onPreviousActivePendingUserInputQuestion,
                        onCancel: onCancelActivePendingUserInput,
                      },
                    })
                  ) : (
                    <ChatTranscriptPane
                      activeThreadId={activeThread.id}
                      activeTurnId={activeTurnIdForTranscript}
                      agentActivityDetail={openAgentActivityDetail}
                      hasMessages={timelineEntries.length > 0}
                      isWorking={isWorking}
                      workingLabel={resolveWorkingLabel({
                        isSettlingTurnDispatch,
                        isSendBusy,
                        turnTakenOver,
                        isConnecting,
                        providerName: providerDisplayName,
                        awaitingApproval: activePendingApproval !== null,
                        awaitingUserInput: pendingUserInputs.length > 0,
                      })}
                      worktreeSetup={activeWorktreeSetup}
                      worktreeSetupPendingAction={worktreeSetupPendingAction}
                      onResolveWorktreeSetup={onResolveWorktreeSetup}
                      activeTurnInProgress={activeTurnInProgress}
                      liveSubagentRunEntryIds={subagentCardScan.liveCardEntryIds}
                      subagentRun={subagentRunContext}
                      runningSubagentRun={runningAgents.count > 0 ? null : runningSubagentRun}
                      subagentThread={subagentThread}
                      collapseFinishedTurns={settings.collapseFinishedTurns}
                      activeTurnStartedAt={activeWorkStartedAt}
                      listRef={legendListRef}
                      timelineControllerRef={timelineControllerRef}
                      findHighlightStore={threadFindHighlightStore}
                      pinnedMessageIds={pinnedMessageIds}
                      canPinMessage={canPinMessage}
                      onTogglePinMessage={handleTogglePinMessageGuarded}
                      onForkFromMessage={handleForkFromMessage}
                      goalAchievements={goalAchievements}
                      enteringUserMessageIds={enteringUserMessageIds}
                      tailAnchorMessageId={
                        settings.anchorSentMessagesToTop &&
                        tailAnchor !== null &&
                        tailAnchor.threadId === activeThread.id
                          ? tailAnchor.messageId
                          : null
                      }
                      tailAnchorScrollInFlightRef={tailAnchorScrollInFlightRef}
                      crossTaskOrigin={resolvedCrossTaskOrigin}
                      forkSource={forkSource}
                      isTemporaryThread={isThreadTemporary}
                      isLocalDraft={isLocalDraftThread}
                      isProjectImport={activeThread.isProjectImport === true}
                      timelineEntries={timelineEntries}
                      messageChangeSignal={timelineMessages}
                      turnDiffSummaryByAssistantMessageId={turnDiffSummaryByAssistantMessageId}
                      turnTimingByTurnId={turnTimingByTurnId}
                      conversationOnly={isCoordinatorConversation}
                      hubWorkItemsByMessageId={hubWorkItemsByMessageId}
                      threadError={activeThread?.error ?? null}
                      recoverableTurnId={recoverableTurnId}
                      turnRecoveryDisabled={turnRecoveryDisabled}
                      onContinueFailedTurn={onResumeTurn}
                      onChangeRecoveryModel={handleOpenRecoveryModelPicker}
                      unblockingThread={unblockingActiveThread}
                      onDismissThreadError={dismissActiveThreadError}
                      onUnblockThread={unblockThread}
                      onOpenTurnDiff={onOpenTurnDiff}
                      onOpenThread={openHubThread}
                      onOpenAutomation={onOpenAutomation}
                      computerControlEnabled={enableComputerControl}
                      onEnableComputerControl={handleEnableComputerControlFromDenial}
                      revertTurnCountByUserMessageId={revertTurnCountByUserMessageId}
                      onRevertUserMessage={onRevertUserMessage}
                      onUndoTurnFiles={onUndoTurnFiles}
                      onEditUserMessage={onEditUserMessage}
                      onRespondToAsyncUserInput={onRespondToAsyncUserInput}
                      editableUserMessageId={editableUserMessageId}
                      isRevertingCheckpoint={isRevertingCheckpoint}
                      onExpandTimelineImage={onExpandTimelineImage}
                      followLiveOutput={!isUserScrollDetached}
                      animateTailAnchorSlide={!hasStreamingAssistantText}
                      onIsAtEndChange={onIsAtEndChange}
                      onNavigate={onTranscriptNavigate}
                      markdownCwd={threadWorkspaceCwd ?? undefined}
                      resolvedTheme={resolvedTheme}
                      chatFontSizePx={settings.chatFontSizePx}
                      timestampFormat={timestampFormat}
                      messageTrailAudioSource={settings.messageTrailAudioSource}
                      messageTrailMicrophoneId={settings.messageTrailMicrophoneId}
                      workspaceRoot={threadArtifactWorkspaceRoot ?? undefined}
                      keybindings={keybindings}
                      availableEditors={availableEditors}
                      emptyStateContent={transcriptEmptyStateContent}
                      emptyStateProjectName={activeProjectDisplayName}
                      terminalWorkspaceTerminalTabActive={terminalWorkspaceTerminalTabActive}
                      onMessagesScroll={onMessagesScroll}
                      onMessagesClickCapture={onMessagesClickCapture}
                      onMessagesMouseUp={onMessagesMouseUp}
                      onMessagesWheel={onMessagesWheel}
                      onEmbeddedScrollIntent={onEmbeddedScrollIntent}
                      onSendVisualChoice={onSendVisualChoice}
                      onMessagesPointerDown={onMessagesPointerDown}
                      onMessagesPointerUp={onMessagesPointerUp}
                      onMessagesPointerCancel={onMessagesPointerCancel}
                      onMessagesTouchStart={onMessagesTouchStart}
                      onMessagesTouchMove={onMessagesTouchMove}
                      onMessagesTouchEnd={onMessagesTouchEnd}
                      onOpenAgentActivity={setOpenAgentActivityId}
                      onCloseAgentActivityDetail={closeAgentActivityDetail}
                      scrollButtonVisible={showScrollToBottom}
                      onScrollToBottom={onScrollToBottom}
                      contentInsetRightPx={contentInsetRightPx}
                      contentInsetBottomPx={composerTranscriptInsetPx}
                      contentInsetBottomClearancePx={composerOverlayBottomClearancePx}
                    />
                  )}
                  {isCoordinatorConversation && activeGroupSummary?.pausedAt ? (
                    <div
                      className={cn(
                        CHAT_COLUMN_GUTTER_CLASS_NAME,
                        showCoordinatorSuggestions ? "pb-2" : "pb-28",
                      )}
                    >
                      <GroupPausedBanner
                        projectId={activeThread!.projectId}
                        onResume={async () => {
                          const api = readNativeApi();
                          if (!api?.projectAgent || !activeThread) return;
                          const overview = await api.projectAgent
                            .resumeGroup({
                              requestId: crypto.randomUUID(),
                              projectId: activeThread.projectId,
                            })
                            .catch(() => null);
                          if (overview) {
                            useProjectAgentSummariesStore.getState().applyOverview(overview);
                          }
                        }}
                      />
                    </div>
                  ) : null}
                  {showCoordinatorSuggestions ? (
                    <CoordinatorSuggestions
                      chips={coordinatorSuggestionChips}
                      composerHeightPx={composerOverlayHeightPx}
                      onOpenSettings={(section) => {
                        setCoordinatorSettingsSection(section);
                        setCoordinatorSettingsOpen(true);
                      }}
                    />
                  ) : null}
                </div>

                <div className="relative z-10 w-full shrink-0">
                  <div
                    ref={composerOverlayRef}
                    className={cn(
                      "pointer-events-none absolute inset-x-0 bottom-full w-full overflow-visible",
                      ENVIRONMENT_CONTENT_INSET_MOTION_CLASS,
                      CHAT_COLUMN_GUTTER_CLASS_NAME,
                    )}
                    style={contentInsetRightPx ? { paddingRight: contentInsetRightPx } : undefined}
                  >
                    <div className="pointer-events-auto">{composerSection}</div>
                  </div>
                  <div
                    data-chat-composer-bottom-gap=""
                    className={composerStatusInBar ? "pt-3" : "pb-1.5"}
                  />
                  {composerStatusTarget
                    ? createPortal(mateComposerStatusRow, composerStatusTarget)
                    : null}
                </div>
              </div>
            ) : null}

            {shouldRenderChatPaneContent && pullRequestDialogState?.threadId === threadId ? (
              <PullRequestThreadDialog
                key={pullRequestDialogState.key}
                open
                cwd={threadArtifactWorkspaceRoot}
                initialReference={pullRequestDialogState.initialReference}
                onOpenChange={(open) => {
                  if (!open) {
                    closePullRequestDialog();
                  }
                }}
                onPrepared={handlePreparedPullRequestThread}
              />
            ) : null}
          </div>

          {terminalWorkspaceOpen ? (
            <div
              inert={!terminalWorkspaceTerminalTabActive}
              className={cn(
                "absolute inset-0 min-h-0 min-w-0 transition-all duration-200 ease-out",
                terminalWorkspaceTerminalTabActive
                  ? "translate-y-0 opacity-100"
                  : "pointer-events-none translate-y-1 opacity-0",
              )}
            >
              <Suspense fallback={null}>
                <ThreadTerminalDrawer
                  key={`${activeThread.id}-workspace`}
                  {...terminalDrawerProps}
                  isVisible={terminalWorkspaceTerminalTabActive}
                />
              </Suspense>
            </div>
          ) : null}

          {environmentEnabled ? (
            <EnvironmentPanel
              {...environmentPanelProps}
              open={environmentPanelVisibleEffective}
              variant={environmentOverlayVariant}
              railBottom={
                previewSession ? (
                  <AmbientRailSlot envOpen={environmentPanelVisible}>
                    <ComputerPreviewPopover
                      key={threadId}
                      threadId={threadId}
                      maxWidthPx={previewBudgetPx}
                      size={settings.computerPreviewSize === "large" ? "large" : "compact"}
                    />
                  </AmbientRailSlot>
                ) : undefined
              }
            />
          ) : null}
          {projectPanelEnabled ? (
            <ProjectPanel
              key={String(activeProjectId) + ":" + activityVisit}
              onOpenLibrary={() => {
                libraryReturnHub.current = activeProjectId;
                setLibraryFromAuxiliary(true);
              }}
              open={projectPanelVisible}
              variant={environmentOverlayVariant}
              projectId={activeProjectId}
              projectName={activeProjectDisplayName ?? activeProject?.name ?? "Project"}
              workspacePath={activeProject?.cwd ?? ""}
              defaultModelSelection={groupPanelDefaultModelSelection}
              importedInstructions={projectInstructions}
              onOpenCoordinator={(threadId) => onNavigateToThread(threadId)}
              onOpenThread={openHubThread}
              onOpenFullThread={openFullHubThread}
              onOpenThreadSplit={onOpenThreadSplit}
              onOpenAutomation={onOpenAutomation}
              onClose={() => setProjectFromAuxiliary(false)}
              settingsDialogOpen={coordinatorSettingsOpen}
              settingsInitialSection={coordinatorSettingsSection}
              onSettingsDialogOpenChange={(open) => {
                setCoordinatorSettingsOpen(open);
                if (!open) setCoordinatorSettingsSection(undefined);
              }}
            />
          ) : null}
          {projectPanelEnabled && (libraryPanelVisible || hasOpenedLibrary) ? (
            <Suspense fallback={null}>
              <LibraryPanel
                key={activeProjectId}
                memberThreadIds={hubApprovalThreadIds}
                open={libraryPanelVisible}
                variant={environmentOverlayVariant}
                projectId={activeProjectId}
                onClose={() => {
                  if (libraryReturnHub.current === activeProjectId) setProjectFromAuxiliary(true);
                  else setLibraryFromAuxiliary(false);
                  libraryReturnHub.current = null;
                }}
              />
            </Suspense>
          ) : null}
        </div>

        {planSidebarOpen ? (
          <Suspense fallback={null}>
            <PlanSidebar
              activeTaskList={activeTaskList}
              activeProposedPlan={sidebarProposedPlan}
              markdownCwd={threadWorkspaceCwd ?? undefined}
              workspaceRoot={threadArtifactWorkspaceRoot ?? undefined}
              timestampFormat={timestampFormat}
              onClose={() => {
                setPlanSidebarOpen(false);
                const turnKey = activeTaskList?.turnId ?? sidebarProposedPlan?.turnId ?? null;
                if (turnKey) {
                  planSidebarDismissedForTurnRef.current = turnKey;
                }
              }}
            />
          </Suspense>
        ) : null}
      </div>

      <ComposerSlashStatusDialog
        open={isSlashStatusDialogOpen}
        onOpenChange={setIsSlashStatusDialogOpen}
        selectedModel={selectedModel}
        fastModeEnabled={fastModeEnabled}
        selectedPromptEffort={
          composerTraitSelection.effortLevels.find((level) => level.value === selectedPromptEffort)
            ?.label ?? selectedPromptEffort
        }
        interactionMode={interactionMode}
        envMode={envMode}
        envState={envState}
        branch={activeThread?.branch ?? activeRootBranch}
        contextWindow={activeContextWindow}
        cumulativeCostUsd={activeCumulativeCostUsd}
        rateLimitStatus={activeRateLimitStatus}
        activeContextWindowLabel={contextWindowSelectionStatus.activeLabel}
        pendingContextWindowLabel={contextWindowSelectionStatus.pendingSelectedLabel}
      />

      <ThreadWorktreeHandoffDialog
        open={worktreeHandoffDialogOpen}
        worktreeName={worktreeHandoffName}
        busy={handoffBusy}
        onWorktreeNameChange={setWorktreeHandoffName}
        onOpenChange={setWorktreeHandoffDialogOpen}
        onConfirm={handleConfirmWorktreeHandoff}
      />
      {!isInactiveSplitPane && activeProject && !isSidechatExpired ? (
        <TranscriptSelectionActionLayer
          key={threadId}
          action={pendingTranscriptSelectionAction}
          defaultEnvMode={selectionChatEnvMode ?? settings.defaultThreadEnvMode}
          canUseWorktree={isGitRepo && !isContainerLandingProject}
          canAddToSide={isServerThread && !isSidechatThread(activeThread)}
          onDismiss={dismissTranscriptSelectionAction}
          onAddToChat={commitTranscriptAssistantSelection}
          onAddToSide={(selection) =>
            addSelectionToSide({
              selection,
              project: activeProject,
              sourceThread: activeThread,
              selectedModelSelection,
              runtimeMode,
            })
          }
          onNewChat={(selection, prompt, envMode, intent) =>
            startSelectionChat({
              selection,
              prompt,
              envMode,
              intent,
              projectId: activeProject.id,
              projectCwd: activeProject.cwd,
              modelSelection: selectedModelSelection,
              selectedPromptEffort,
              providerOptionsForDispatch,
              runtimeMode,
              createThread: handleNewThread,
            })
          }
        />
      ) : null}
      <ExpandedImageOverlay
        expandedImage={expandedImage}
        onClose={closeExpandedImage}
        onNavigate={navigateExpandedImage}
        // Over the whole window: a split, dock or Infinity pane would clip (and scale) it.
        portalToBody
      />
    </div>
  );
  return (
    <ChatLinkActionsContext.Provider value={chatLinkActions}>
      <BackgroundTaskStopContext.Provider
        value={backgroundTaskStopThreadId ? stopBackgroundTask : null}
      >
        {chatView}
      </BackgroundTaskStopContext.Provider>
    </ChatLinkActionsContext.Provider>
  );
}
