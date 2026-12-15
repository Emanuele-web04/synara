import { CanvasIcon } from "~/lib/icons";
import {
  dispatchSelectedWorkspaceChatCreation,
  openWorkspacePath,
} from "../lib/hosts/workspaceCommands";
import {
  OPEN_CREATE_PROJECT_EVENT,
  type WorkspaceSidebarKeyboardEvent,
} from "../lib/hosts/workspaceFrame";
import { WorkspaceProjectItem, WorkspaceThreadRow } from "./hosts/WorkspaceProjects";
import { useRemoteThreadHandoffMenu } from "./hosts/RemoteThreadHandoffDialog";
import { SidebarProjectRowContent } from "./SidebarProjectRowContent";
import {
  readAvailableWorkspaceNavigation,
  readWorkspaceSessions,
  useWorkspaceSessions,
  type WorkspaceSession,
} from "../lib/hosts/workspaceSessions";
import {
  workspaceActivityRows,
  workspaceThreadKey,
  deriveWorkspaceProjectThreadRows,
  mergeSidebarProjects,
  mergeSidebarChats,
  remoteSidebarProjects,
  type WorkspaceProjectEntry,
  type WorkspaceThreadEntry,
} from "../lib/hosts/workspaceSidebar";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { executionKey } from "../lib/hosts/executionContext";
import * as Schema from "effect/Schema";
import { CATALOG_OPEN_EVENT } from "~/lib/projectCatalog/navigation";
import { readExecutionContext } from "~/lib/hosts/executionContext";
import { checkoutKey, type CheckoutRef } from "~/lib/projectCatalog/model";
import { APP_RAIL_LABEL_KEYS } from "./AppRail";
import { PR_STATE_LABEL_KEYS } from "./pullRequest/pullRequestStatePresentation";
import { THREAD_STATUS_LABEL_KEYS } from "./Sidebar.logic";
import { useProjectImportDialogStore } from "~/projectImport/projectImportDialogStore";
// FILE: Sidebar.tsx
// Purpose: Renders the project/thread sidebar, including row status, sorting, and thread actions.
// Exports: Sidebar

import {
  AddPlusIcon,
  ArchiveIcon,
  BookIcon,
  BotIcon,
  BugReportIcon,
  CircleQuestionIcon,
  ClockIcon,
  CodeReviewIcon,
  CopyIcon,
  CustomizeIcon,
  FeedbackIcon,
  GitBranchIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  GiftIcon,
  InboxIcon,
  KanbanIcon,
  TasksIcon,
  KeyboardIcon,
  BellIcon,
  type LucideIcon,
  NewThreadIcon,
  PencilIcon,
  PinIcon,
  PlayIcon,
  SearchIcon,
  StopFilledIcon,
  TemporaryThreadIcon,
  TerminalIcon,
  Trash2,
  TriangleAlertIcon,
  WorktreeIcon,
  XIcon,
} from "~/lib/icons";
import { createCentralIconComponent } from "~/lib/central-icons";
import {
  PR_STATE_PRESENTATION_ICONS,
  resolvePrStatePresentation,
} from "~/components/pullRequest/pullRequestStatePresentation";
import { PinStatusIcon, pinActionLabel } from "~/lib/pin";
import { useTasksNeedingAttention, useTodoEventSubscription } from "./tasks/useTodos";
import { THREAD_CONTEXT_MENU_ICONS } from "~/lib/contextMenuIcons";
import {
  getActiveComposerSendThreadIds,
  subscribeComposerSends,
} from "~/lib/composerSendOwnership";
import { autoAnimate } from "@formkit/auto-animate";
import {
  Fragment,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  lazy,
  startTransition,
  useMemo,
  useRef,
  useSyncExternalStore,
  Suspense,
  useState,
  type DragEvent as ReactDragEvent,
  type ComponentType,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  DndContext,
  type DragCancelEvent,
  type CollisionDetection,
  PointerSensor,
  type DragStartEvent,
  closestCorners,
  pointerWithin,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { CSS } from "@dnd-kit/utilities";
import {
  type AutomationDefinition,
  MAX_PINNED_PROJECTS,
  type DesktopUpdateState,
  type OrchestrationShellSnapshot,
  type OrchestrationThreadPullRequest,
  PROVIDER_DISPLAY_NAMES,
  ProjectId,
  SpaceId,
  ThreadId,
  type ResolvedKeybindingsConfig,
  WS_GITHUB_PROJECT_PROVISIONING_CAPABILITY,
} from "@synara/contracts";
import { isGenericChatThreadTitle } from "@synara/shared/chatThreads";
import { parseGitHubRepositoryNameWithOwnerFromPullRequestUrl } from "@synara/shared/githubRepository";
import { getDefaultModel } from "@synara/shared/model";
import { pluralize } from "~/i18n/pluralize";
import { resolveThreadWorkspaceCwd } from "@synara/shared/threadEnvironment";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import {
  type SidebarProjectSortOrder,
  type SidebarThreadSortOrder,
  getProviderInstanceOptions,
  type ProviderInstanceOption,
  useAppSettings,
} from "../appSettings";
import { useNewChatDefault } from "../hooks/useNewChatDefault";
import { resolveTasksSurfaceSlot, type SidebarNavItemId } from "../sidebarNavOrdering";
import { useTasksSurfaceEnabled } from "../tasksSurface";
import {
  buildRailItemOrder,
  isRailItemAvailable,
  normalizeHiddenRailItems,
  normalizeRailItemOrder,
  railItemCanHide,
  type RailOrderableItemId,
  railProjectShortcutKey,
  railSpaceShortcutKey,
  resolveActiveRailShortcutKey,
  resolveRailShortcuts,
  toggleRailShortcutKey,
} from "../appRail.logic";
import { useRailShellStore } from "../railShellStore";
import { isElectron } from "../env";
import { formatRelativeTime } from "../lib/relativeTime";
import {
  isMacNavigatorPlatform,
  newCommandId,
  newProjectId,
  newThreadId,
  randomUUID,
} from "../lib/utils";
import { isOrdinarySpaceProject } from "../lib/spaces";
import {
  buildGitHubProjectProvisionRequest,
  recoverGitHubProjectRegistration,
  runProjectProvisionWithCancellationRecovery,
} from "../lib/githubProjectProvisioning";
import { reconcileDeletedThreadsFromClient } from "../lib/deletedThreadClientReconciliation";
import { deleteProjectFromClient } from "../lib/projectDelete";
import { persistAppStateNow, useStore } from "../store";
import { deepEqualJson } from "../storeNormalization";
import { useThreadIdsWithPendingDraft } from "../composerDraftStore";
import { getThreadFromState } from "../threadDerivation";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  shouldShowThreadJumpHints,
  spaceJumpCommandForIndex,
  spaceJumpIndexFromCommand,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
} from "../keybindings";
import {
  collectSnoozedThreadIds,
  createAllThreadsSelector,
  createProjectLastActivityAtSelector,
  createSidebarDisplayThreadsSelector,
  isSidebarThreadVisible,
} from "../storeSelectors";
import { derivePendingApprovals, derivePendingUserInputs } from "../session-logic";
import { useActivityThreads } from "../hooks/useActivityThreads";
import { useCommittedPathname } from "../hooks/useCommittedPathname";
import { ProviderIcon } from "./ProviderIcon";
import { resolveThreadDisplayProvider } from "~/lib/threadDisplayProvider";
import { countNeedsYouActions, groupInboxThreads } from "./inbox/inbox.logic";
import {
  resolveThreadPullRequestFallback,
  type ThreadPullRequest,
  useThreadPullRequests,
} from "../hooks/useThreadPullRequests";
import {
  providerComposerCapabilitiesQueryOptions,
  providerModelsQueryOptions,
} from "../lib/providerDiscoveryReactQuery";
import {
  buildThreadImportCandidates,
  filterThreadImportTargetsByCapabilities,
  type ThreadImportTarget,
} from "../lib/threadImport";
import {
  resolveCurrentProjectTargetId,
  resolveLatestProjectTargetIdWithFallback,
  resolveNewThreadTarget,
} from "../lib/projectShortcutTargets";
import {
  githubInboxListQueryOptions,
  githubInboxQueryKeys,
  githubInboxReviewBadgeQueryOptions,
  pullRequestQueryKeys,
} from "../lib/pullRequestReactQuery";
import { prefetchModelsForNewThread } from "../lib/providerModelPrefetch";
import { resolveProviderDiscoveryCwd } from "../lib/providerDiscovery";
import { modelQueryOptionsForProviderInstance } from "../hooks/useProviderModelCatalog";
import {
  hasReconciledServerProviderStatuses,
  serverConfigQueryOptions,
} from "../lib/serverReactQuery";
import {
  onNativeApiServerCapabilitiesChange,
  readNativeApi,
  readNativeApiServerCapability,
} from "../nativeApi";
import { isHomeChatContainerProject, prewarmHomeChatProject } from "../lib/chatProjects";
import { createGroupProject, isGroupContainerProject, postGroupPickup } from "../lib/groupProjects";
import { useProjectEnvironmentStore } from "../projectEnvironmentStore";
import { useComposerDraftStore } from "../composerDraftStore";
import { useLatestProjectStore } from "../latestProjectStore";
import {
  resolveThreadEnvironmentPresentation,
  type ForkThreadTarget,
} from "../lib/threadEnvironment";
import { canForkThread, dispatchThreadFork, FORK_THREAD_TARGET_LABELS } from "../lib/threadFork";
import { contextMenuGroup } from "../lib/contextMenuGroup";
import { registerThreadContextMenu, type ThreadContextMenuOptions } from "../lib/threadContextMenu";
import { gitBranchesQueryOptions } from "../lib/gitReactQuery";
import { resolveComposerSlashRootBranch } from "../composerSlashCommands";
import { dispatchThreadRename } from "../lib/threadRename";
import { quotePosixShellArgument } from "../lib/shellQuote";
import { useStableValue } from "~/hooks/useStableValue";
import { type SidebarThreadSummary, type Thread } from "../types";
import {
  useAutomationList,
  formatCadence,
  groupAutomationsByContinuedThread,
} from "../routes/-automations.shared";
import { useIsMobile } from "../hooks/useMediaQuery";
import { shouldRenderTerminalWorkspace } from "./ChatView.logic";
import { isModelPickerShortcutScopeActive } from "./chat/ComposerModelPicker.logic";
import {
  APP_RAIL_GLYPH_CLASS_NAME,
  AppRail,
  AppRailPortal,
  appRailButtonClassName,
  railCentralGlyphs,
  railItemGlyphs,
  railProjectGlyphs,
  type AppRailItem,
  type RailPreviewRow,
  useAppRailSlot,
} from "./AppRail";
import {
  type SidebarCustomizeItem,
  SidebarCustomizeHeader,
  SidebarCustomizeList,
} from "./SidebarCustomizeList";
import { AppRailMoreMenu } from "./AppRailMoreMenu";
import { AppRailUsage } from "./AppRailUsage";
import { ProjectSidebarIcon } from "./ProjectSidebarIcon";
import { ThreadHoverCardContent } from "./ThreadHoverCardContent";
import { ProjectHoverCardContent } from "./ProjectHoverCardContent";
import {
  SIDEBAR_HOVER_CARD_POPUP_PROPS,
  SIDEBAR_HOVER_CARD_SURFACE_CLASS_NAME,
  SIDEBAR_HOVER_CARD_TRIGGER_PROPS,
} from "./sidebarHoverCardStyles";
import {
  abbreviateHomePath,
  createProjectHoverCardAnchor,
  createThreadHoverCardAnchor,
} from "./sidebarHoverCardAnchors";
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "./ui/preview-card";
import {
  type ActivityGroupMode,
  type ActivityScopeSelection,
  buildActivityViewModel,
  findNextThreadNeedingAttention,
  hasActivityNeedingAttention,
  resolveActivityPriorityTier,
  resolveChildThreadsTier,
  resolveChildThreadsTone,
} from "./SidebarActivityView.logic";
import {
  ActivityThreadRow,
  SidebarActivityView,
  SidebarSnoozedThreadsSection,
} from "./SidebarActivityView";
import { DesktopUpdateRailButton } from "./DesktopUpdateRailButton";
import { SidebarIconButton, sidebarIconButtonSlotClass } from "./SidebarIconButton";
import { scopeInboxItemsToProjects } from "./pullRequest/pullRequestList.logic";
import { useSpaceProjectIds, useSpacesEnabled } from "../hooks/useSpacesEnabled";
import { SidebarPrimaryAction } from "./SidebarPrimaryAction";
import { SIDEBAR_PANEL_TITLE_CLASS_NAME, SidebarPanelTitle } from "./SidebarPanelTitle";
import { SidebarMetaChipStack } from "./SidebarMetaChip";
import { SidebarRowHoverActions } from "./SidebarRowHoverActions";
import { SidebarSectionToolbar } from "./SidebarSectionToolbar";
import { SidebarGlyph, sidebarGlyphClass } from "./sidebarGlyphs";
import { SidebarStatusTrailingGlyph } from "./SidebarStatusTrailingGlyph";
import { ThreadArchiveActionButton } from "./ThreadArchiveActionButton";
import { ThreadPinToggleButton } from "./ThreadPinToggleButton";
import {
  SidebarThreadRowContent,
  type SidebarThreadTerminalStatus,
} from "./SidebarThreadRowContent";
import { resolveDraftFallbackModelSelection } from "../lib/draftFallbackModelSelection";
import { SidebarGroupsSurface } from "./SidebarGroupsSurface";
import {
  activateThreadWhenHydrated,
  isGroupThreadRoute,
  resolveGroupChatTargetProjectId,
} from "./SidebarGroupsSurface.logic";

import { useProjectAgentSummaries } from "./chat/project/useProjectAgentSummaries";
import type { EditProjectValue } from "./EditProjectDialog";
import { RenameThreadDialog } from "./RenameThreadDialog";
import { SNOOZE_PRESETS } from "../lib/threadSnooze";
import { useMateProjectIds, withoutMateHubs } from "../mates/mateHubs";
import { useMatesLiveSync, useMatesStore } from "../mates/matesStore";
import { useMateEditor } from "./mates/editor/mateEditorStore";
import { useOpenMate } from "./mates/matesNav";
import { openSidebarMate, sidebarMateOrder } from "../mates/remoteMates.logic";
import { MatesSidebar } from "./mates/shell/MatesSidebar";
import { matesNeedsYouCount } from "../mates/matesState.logic";
import { useChatRecapsUnreadCount, useReadOpenChatRecap } from "../chatRecaps/useChatRecapsSidebar";
import { GROUPS_ON, INBOX_ON, MATES_ON, isBetaFeatureOn } from "../betaFeatures";
import { inboxChatOpens } from "../chatRecaps/chatRecapsStore";
import { sortEntriesByVersionDesc, type WhatsNewEntry } from "../whatsNew/logic";

const LazyReleaseHistoryDialog = lazy(() => import("./ReleaseHistoryDialog"));
// Panels and dialogs that stay closed at startup load on demand; `warmSidebarChunks`
// fetches them once the workspace has hydrated so a first open does not wait on them.
const loadRailAutomationsPanel = () => import("./RailAutomationsPanel");
const loadGroupSettingsDialog = () => import("./chat/group/GroupSettingsDialog");
const loadEditProjectDialog = () => import("./EditProjectDialog");
const loadRelocateProjectDialog = () => import("./RelocateProjectDialog");
const loadSnoozeUntilDialog = () => import("./SnoozeUntilDialog");
const LazyRailAutomationsPanel = lazy(() =>
  loadRailAutomationsPanel().then((module) => ({ default: module.RailAutomationsPanel })),
);
const LazyGroupSettingsDialog = lazy(() =>
  loadGroupSettingsDialog().then((module) => ({ default: module.GroupSettingsDialog })),
);
const LazyEditProjectDialog = lazy(() =>
  loadEditProjectDialog().then((module) => ({ default: module.EditProjectDialog })),
);
const LazyRelocateProjectDialog = lazy(() =>
  loadRelocateProjectDialog().then((module) => ({ default: module.RelocateProjectDialog })),
);
const LazySnoozeUntilDialog = lazy(() =>
  loadSnoozeUntilDialog().then((module) => ({ default: module.SnoozeUntilDialog })),
);
function warmSidebarChunks(): void {
  for (const load of [
    loadRailAutomationsPanel,
    loadGroupSettingsDialog,
    loadEditProjectDialog,
    loadRelocateProjectDialog,
    loadSnoozeUntilDialog,
  ]) {
    void load().catch(() => undefined);
  }
}
// The palette stays in the sidebar chunk: it opens from a shortcut and takes typing at
// once, so it must never wait on a network fetch.
import { SidebarSearchPalette, type SidebarSearchPaletteMode } from "./SidebarSearchPalette";
import { useWarmAfterHydration } from "../hooks/usePreloadRouteChunks";
import { useHandleNewChat } from "../hooks/useHandleNewChat";
import { useHandleNewGroupChat } from "../hooks/useHandleNewGroupChat";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useProviderStatusesForLocalConfig } from "../hooks/useProviderStatusesForLocalConfig";
import { summarizeProviderAccounts } from "../lib/providerAccountSummary";
import { useThreadHandoff } from "../hooks/useThreadHandoff";
import { useCreateProjectDialogStore } from "../createProjectDialogStore";
import { useFeedbackDialogStore } from "../feedbackDialogStore";
import { openExternalLink } from "~/lib/linkChips";
import { selectThreadTerminalState, useTerminalStateStore } from "../terminalStateStore";
import { toastManager } from "./ui/toast";
import {
  normalizeSidebarProjectThreadListCwd,
  persistSidebarUiState,
  readSidebarUiState,
  subscribeSidebarUiState,
} from "./Sidebar.uiState";
import {
  getArm64IntelBuildWarningDescription,
  getDesktopUpdateActionError,
  getDesktopUpdateAlreadyCurrentNotice,
  getDesktopUpdateErrorSignature,
  isDesktopUpdateButtonDisabled,
  isDesktopUpdateInstallInFlight,
  resolveDesktopUpdateButtonAction,
  shouldRecommendManualDesktopDownload,
  shouldShowArm64IntelBuildWarning,
  shouldShowDesktopUpdateButton,
  shouldToastDesktopUpdateActionResult,
} from "./desktopUpdate.logic";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "./ui/alert";
import { Button } from "./ui/button";
import { Popover, PopoverPopup } from "./ui/popover";
import { StatusDot } from "./ui/status-chip";
import { DisclosureChevron } from "./ui/DisclosureChevron";
import { SidebarChildThreadsChip } from "./SidebarChildThreadsChip";
import { Input } from "./ui/input";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { ShortcutKbd } from "./ui/kbd";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "./ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useOptionalSidebar,
} from "./ui/sidebar";
import { useThreadSelectionStore } from "../threadSelectionStore";
import {
  excludeHiddenProjectAgentCoordinatorThreads,
  derivePinnedProjectIdsForSidebar,
  deriveSidebarProjectData,
  createSidebarThreadHoverAnchorId,
  findWorkspaceRootMatch,
  canSnoozeSidebarThread,
  mayBelongToGroup,
  getPinnedThreadsForSidebar,
  orderPinnedProjectsForSidebar,
  pullRequestRepositoryConfigFingerprint,
  getNextVisibleSidebarThreadId,
  getSidebarThreadIdsToPrewarm,
  getVisibleSidebarEntriesForPreview,
  groupSidebarThreadsByProjectId,
  mergeGroupMemberThreadsIntoProjectBuckets,
  partitionSidebarThreadsByProjectIds,
  filterSidebarThreadsBySpace,
  isLatestPinnedProjectMutation,
  isProjectsSidebarSurface,
  pruneProjectThreadListPagingForCollapsedProjects,
  recoverExistingAddProjectTarget,
  runExclusiveProjectAddition,
  resolveAutomationCountBadge,
  resolvePullRequestReviewBadge,
  resolveSidebarRootThreadId,
  resolveSidebarThreadListPaging,
  DEBUG_FEATURE_FLAGS_MENU_STORAGE_KEY,
  resolveProjectEmptyState,
  resolveProjectStatusIndicator,
  resolveSettingsBackTarget,
  type SettingsBackTarget,
  resolveSidebarNewThreadEnvMode,
  resolveSidebarProjectRowLabel,
  resolveThreadHoverCardMetadata,
  resolveThreadProjectLabel,
  resolveThreadRowAriaLabel,
  resolveThreadRowClassName,
  resolveThreadStatusPill,
  resolveThreadStatusTrailingIndicator,
  type SidebarDerivedProjectData,
  type SidebarProjectEntry,
  agentCreatedAncestorIds,
  collectAgentCreatedDescendants,
  collectNestedChildThreads,
  groupAgentCreatedChildren,
  orderAgentCreatedChildrenFirst,
  groupSidebarThreadFamilies,
  nestAgentCreatedThreadEntries,
  type SidebarActionBadge,
  type SidebarView,
  shouldShowDebugFeatureFlagsMenu,
  shouldPrunePinnedThreads,
  shouldClearThreadSelectionOnMouseDown,
  sortProjectsForSidebar,
  sortThreadsForSidebar,
} from "./Sidebar.logic";
import type { LastThreadRoute } from "../chatRouteRestore";
import { useCopyPathToClipboard, useCopyThreadIdToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import {
  disclosureContentClassName,
  disclosureShellClassName,
  DISCLOSURE_INNER_CLASS,
} from "~/lib/disclosureMotion";
import { createClientPointMenuAnchor } from "~/lib/clientPointMenuAnchor";
import {
  canCreateThreadHandoff,
  resolveAvailableHandoffTargets,
  resolveThreadHandoffAvailability,
  resolveThreadHandoffBadgeLabel,
  type ThreadHandoffTarget,
} from "../lib/threadHandoff";
import { isTerminalFocused } from "../lib/terminalFocus";
import { beginThreadDrag, endThreadDrag } from "../lib/threadDrag";
import { useDiffRouteSearch } from "../hooks/useDiffRouteSearch";
import {
  normalizeSettingsSection,
  settingsPageSearch,
  type SettingsSectionId,
} from "../settingsNavigation";
import {
  sidebarHoverRevealHideClassName,
  SIDEBAR_CHILD_CHIP_GAP_PX,
  SIDEBAR_CHILD_CHIP_WIDTH_PX,
  SIDEBAR_CHILD_INDENT_PX,
  SIDEBAR_CHILD_STEM_CLASS_NAME,
  SIDEBAR_HEADER_LEADING_ACTION_CLASS_NAME,
  SIDEBAR_HEADER_LEADING_ACTION_REVEAL_CLASS_NAME,
  SIDEBAR_THREAD_ROW_FIRST_LINE_CENTER_CLASS_NAME,
  SIDEBAR_THREAD_GLYPH_CENTER_PX,
  SIDEBAR_THREAD_ROW_PADDING_PX,
  SIDEBAR_PROJECT_GROUP_CLASS_NAME,
  SIDEBAR_SESSION_HEIGHT_CLASS_NAME,
  SIDEBAR_HEADER_ROW_CLASS_NAME,
  SIDEBAR_NESTED_LIST_GAP_CLASS_NAME,
  SIDEBAR_NESTED_LIST_OFFSET_CLASS_NAME,
  SIDEBAR_ROW_ACTIVE_CLASS_NAME,
  SIDEBAR_ROW_FOCUS_CLASS_NAME,
  SIDEBAR_ROW_HOVER_CLASS_NAME,
  SIDEBAR_PROJECT_NAME_CLASS_NAME,
  SIDEBAR_ROW_IDLE_TEXT_CLASS_NAME,
  SIDEBAR_ROW_SNOOZE_REMINDER_CLASS_NAME,
  SIDEBAR_ROW_LABEL_TEXT_CLASS_NAME,
  SIDEBAR_SECTION_LABEL_CLASS_NAME,
  SIDEBAR_EMPTY_STATE_CLASS_NAME,
} from "../sidebarRowStyles";
import { AccountFooterControl } from "./account/AccountFooterControl";
import { SettingsSidebarNav } from "./SettingsSidebarNav";
import { ComposerPickerMenuPopup } from "./chat/ComposerPickerMenuPopup";
import { selectSplitView, useSplitViewStore } from "../splitViewStore";
import { useRightDockStore } from "../rightDockStore";
import { useTemporaryThreadStore } from "../temporaryThreadStore";
import { useThreadActivationController } from "../hooks/useThreadActivationController";
import {
  firstLocalServerUrl,
  useSidebarProjectRunController,
} from "../hooks/useSidebarProjectRunController";
import { useSidebarThreadActions } from "../hooks/useSidebarThreadActions";
import {
  useHeldSidebarThreadSortKeys,
  useIsPointerWithin,
} from "../hooks/useSidebarThreadOrderHold";
import { useThreadActionShortcuts } from "../hooks/useThreadActionShortcuts";
import { usePinnedProjectAgentsStore } from "../pinnedProjectAgentsStore";
import { usePinnedProjectsStore } from "../pinnedProjectsStore";
import { reconcileOptimisticPinState, unionPinnedProjectIds } from "../pinning.logic";
import { useThreadDetailPrewarm } from "../threadDetailPrewarm";
import { hasThreadDetailResumeCursor } from "../threadDetailResumeCursors";
import { retainThreadDetailSubscription } from "../threadDetailSubscriptionRetention";
import { useWorkspacePathsStore } from "../workspacePathsStore";
import {
  areSidebarSearchThreadListsEqual,
  workspaceSidebarSearch,
  type SidebarSearchHost,
  type SidebarSearchAction,
  type SidebarSearchProject,
  type SidebarSearchThread,
} from "./SidebarSearchPalette.logic";
import { useFocusedChatContext } from "../focusedChatContext";
import { waitForRecoverableProjectInReadModel } from "../lib/projectCreateRecovery";
import {
  createOrRecoverProjectFromPath,
  PROJECT_CREATE_EXISTING_SYNC_ERROR,
} from "../lib/projectCreation";
import { useSpacesUiStore } from "../spacesUiStore";
import { useRemoteProjectSpacesStore } from "../remoteProjectSpacesStore";
import {
  CreateProjectDialog,
  type CreateProjectSubmitOptions,
  type CreateProjectSubmitValue,
} from "./CreateProjectDialog";
import { SpaceEditorDialog } from "./SpaceEditorDialog";
import { useSpacesController } from "./useSpacesController";
import { SpaceIcon } from "./SpaceIcon";
import { MoveProjectToSpaceMenu } from "./MoveProjectToSpaceMenu";
import { SpaceProjectPickerDialog } from "./SpaceProjectPickerDialog";
import {
  PROJECT_SPACE_DRAG_MIME,
  SpaceProjectHeader,
  SpaceSwitcher,
  type SpaceActivityTone,
} from "./SpaceSwitcher";
import {
  SIDEBAR_CONTEXT_MENU_ICON_CLASS_NAME,
  SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME,
  SIDEBAR_CONTEXT_MENU_PANEL_CLASS_NAME,
  SidebarContextMenuIcon,
} from "./sidebarContextMenuStyles";
import {
  groupItemsBySpace,
  spaceDisplayIcon,
  spaceDisplayName,
  resolveActiveSpaceId,
  spaceKey,
} from "../lib/spaceGrouping";
import { isSidechatThread } from "@synara/shared/sidechatThread";
import { t, useTranslation } from "~/i18n";

// Central glyphs for the sidebar section-header buttons (expand/collapse, sort, add).
const ExpandAllIcon = createCentralIconComponent("expand-45");
const CollapseAllIcon = createCentralIconComponent("minimize-45");
const SortFilterIcon = createCentralIconComponent("filter-2");
const BackArrowIcon = createCentralIconComponent("arrow-left");

const EMPTY_KEYBINDINGS: ResolvedKeybindingsConfig = [];
const subscribeGitHubProvisioningCapability = (listener: () => void) =>
  onNativeApiServerCapabilitiesChange(listener);
const readGitHubProvisioningCapability = () =>
  readNativeApiServerCapability(WS_GITHUB_PROJECT_PROVISIONING_CAPABILITY);
const readGitHubProvisioningServerCapability = () => false;
const THREAD_PREVIEW_LIMIT = 5;
// Each "Show more" click reveals this many extra rows; "Show less" hides them again page by page.
const THREAD_PREVIEW_PAGE_SIZE = 5;
// Mouse clicks must not focus the paging buttons, or the focus ring lingers as a solid block
// after the click; they should only light up on hover/press. Keyboard focus is unaffected.
const preventFocusOnMouseDown = (event: React.MouseEvent) => {
  event.preventDefault();
};
const SIDEBAR_SORT_LABELS: Record<SidebarProjectSortOrder, string> = {
  updated_at: "Last user message",
  created_at: "Created at",
  manual: "Manual",
};
const SIDEBAR_THREAD_SORT_LABELS: Record<SidebarThreadSortOrder, string> = {
  updated_at: "Last user message",
  created_at: "Created at",
};
const SIDEBAR_LIST_ANIMATION_OPTIONS = {
  duration: 180,
  easing: "ease-out",
} as const;
const EMPTY_THREAD_JUMP_LABELS = new Map<string, string>();
const ADD_PROJECT_SNAPSHOT_CATCH_UP_MAX_ATTEMPTS = 6;
const ADD_PROJECT_SNAPSHOT_CATCH_UP_DELAY_MS = 50;
/** Snap the optimistic segment selection back if the navigation never lands. */
const EMPTY_PROJECT_SIDEBAR_DATA: ReadonlyMap<ProjectId, SidebarDerivedProjectData> = new Map();
const DebugFeatureFlagsMenu = import.meta.env.DEV
  ? lazy(() =>
      import("./DebugFeatureFlagsMenu").then((module) => ({
        default: module.DebugFeatureFlagsMenu,
      })),
    )
  : null;

type ProjectContextMenuId =
  | "open-in-finder"
  | "open-in-kanban"
  | "copy-path"
  | "relocate"
  | "start-dev"
  | "stop-dev"
  | "open-dev-server"
  | "rename"
  | "edit-project-agent"
  | "toggle-pin-project-agent"
  | "toggle-pin"
  | "archive-threads"
  | "delete-threads"
  | "delete";

type ProjectContextMenuState = {
  projectId: ProjectId;
  position: { x: number; y: number };
};

// Sidebar right-click menus (project rows, Space tabs) share one chrome; see
// sidebarContextMenuStyles.
const PROJECT_CONTEXT_MENU_PANEL_CLASS_NAME = SIDEBAR_CONTEXT_MENU_PANEL_CLASS_NAME;
const PROJECT_CONTEXT_MENU_ITEM_CLASS_NAME = SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME;
const PROJECT_CONTEXT_MENU_ICON_CLASS_NAME = SIDEBAR_CONTEXT_MENU_ICON_CLASS_NAME;

// Same gap and tone as the Chats header chevron.
const PROJECT_ROW_CHEVRON_CLASS_NAME = "-ml-1 text-[var(--color-text-foreground-tertiary)]";

function ProjectContextMenuIcon({ icon }: { icon: LucideIcon }) {
  return <SidebarContextMenuIcon icon={icon} />;
}

type DebugFeatureFlagsWindow = Window & {
  synaraShowFeatureFlags?: () => void;
  synaraHideFeatureFlags?: () => void;
};

function readDebugFeatureFlagsMenuVisibility(): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  try {
    return shouldShowDebugFeatureFlagsMenu({
      isDev: import.meta.env.DEV,
      hostname: window.location.hostname,
      storageValue: window.localStorage.getItem(DEBUG_FEATURE_FLAGS_MENU_STORAGE_KEY),
    });
  } catch {
    return false;
  }
}

function threadJumpLabelMapsEqual(
  left: ReadonlyMap<string, string>,
  right: ReadonlyMap<string, string>,
): boolean {
  if (left === right) {
    return true;
  }
  if (left.size !== right.size) {
    return false;
  }
  for (const [threadId, label] of left) {
    if (right.get(threadId) !== label) {
      return false;
    }
  }
  return true;
}

// Resolve the visible numbered-thread hints from the active keybinding config.
function buildThreadJumpLabelMap(input: {
  keybindings: ResolvedKeybindingsConfig;
  platform: string;
  terminalOpen: boolean;
  threadJumpCommandByThreadId: ReadonlyMap<
    string,
    NonNullable<ReturnType<typeof threadJumpCommandForIndex>>
  >;
}): ReadonlyMap<string, string> {
  if (input.threadJumpCommandByThreadId.size === 0) {
    return EMPTY_THREAD_JUMP_LABELS;
  }

  const shortcutLabelOptions = {
    platform: input.platform,
    context: {
      terminalFocus: false,
      terminalOpen: input.terminalOpen,
    },
  } as const;
  const mapping = new Map<string, string>();
  for (const [threadId, command] of input.threadJumpCommandByThreadId) {
    const label = shortcutLabelForCommand(input.keybindings, command, shortcutLabelOptions);
    if (label) {
      mapping.set(threadId, label);
    }
  }
  return mapping.size > 0 ? mapping : EMPTY_THREAD_JUMP_LABELS;
}
function WorktreeBadgeGlyph({ className }: { className?: string }) {
  return <WorktreeIcon aria-hidden="true" className={sidebarGlyphClass("meta", className)} />;
}

/** Pulsing green dot shown before a project name while a dev run is live. */
function ProjectRunIndicatorDot({ className }: { className?: string }) {
  const { t } = useTranslation();

  return (
    <StatusDot
      aria-hidden="true"
      title={t("workspace:status_devServerRunning")}
      className={cn("bg-emerald-400 motion-safe:animate-pulse", className)}
    />
  );
}

/** Meta chips fade on row hover so pin/archive actions can occupy the same slot. */
const THREAD_ROW_META_CHIP_HOVER_FADE_CLASS_NAME = cn(
  "flex shrink-0 items-center",
  sidebarHoverRevealHideClassName("thread-row"),
);

/** Status glyph slot; matches the 15px meta-chip column so trailing icons stay compact. */
function threadRowStatusSlotClassName(toneClassName?: string): string {
  return cn(
    "flex w-[15px] shrink-0 items-center justify-center leading-none tabular-nums",
    sidebarHoverRevealHideClassName("thread-row"),
    // Nudge the timestamp a hair above the meta scale while still tracking the user's
    // typography setting (the CSS var is always set; the 11px is just an SSR fallback).
    "text-[length:calc(var(--app-font-size-ui-meta,11px)+0.5px)]",
    toneClassName ?? "text-[var(--color-text-foreground-tertiary)]",
  );
}

function resolveWorktreeBadgeLabel(
  thread: Pick<Thread, "envMode" | "worktreePath">,
): string | null {
  return resolveThreadEnvironmentPresentation({
    envMode: thread.envMode,
    worktreePath: thread.worktreePath,
  }).worktreeBadgeLabel;
}

/** User message the coordinator receives when a thread is handed to a group. */
function groupPickupMessageText(sourceThread: Pick<Thread, "id" | "title">): string {
  return `A thread was handed to this hub for you to pick up: "${sourceThread.title ?? "Untitled thread"}" (thread id ${sourceThread.id}). Use synara_read_thread to read it and continue the work it was doing.`;
}

type ThreadMetaChip = {
  id: "automation" | "handoff" | "fork" | "worktree" | "pr";
  tooltip: string;
  icon: ReactNode;
};

/**
 * Back-to-front order: first = behind, last = in front.
 * Priority lowest -> highest: handoff -> fork -> worktree.
 */
function resolveThreadRowMetaChips(input: {
  thread: Pick<Thread, "forkSourceThreadId" | "envMode" | "worktreePath" | "handoff">;
  includeHandoffBadge: boolean;
  /**
   * When the leading provider avatar already renders the source → target handoff
   * pair, the trailing handoff chip is a redundant double icon and is dropped.
   */
  handoffShownInAvatar?: boolean;
  /** Heartbeat automations targeting this thread; surfaced as an at-a-glance clock chip. */
  threadAutomations?: readonly AutomationDefinition[] | undefined;
}): ThreadMetaChip[] {
  const chips: ThreadMetaChip[] = [];
  const threadAutomations = input.threadAutomations;
  if (threadAutomations && threadAutomations.length > 0) {
    const anyEnabled = threadAutomations.some((automation) => automation.enabled);
    const firstAutomation = threadAutomations[0]!;
    const tooltip =
      threadAutomations.length === 1
        ? t("common:symbol9", {
            value0: firstAutomation.name,
            value1: firstAutomation.enabled
              ? formatCadence(firstAutomation.schedule)
              : t("automation:detail_paused"),
          })
        : t("workspace:automations", { value0: threadAutomations.length });
    chips.push({
      id: "automation",
      tooltip,
      icon: (
        <SidebarGlyph
          icon={ClockIcon}
          variant="meta"
          className={
            anyEnabled
              ? "text-[var(--color-text-foreground-tertiary)]"
              : "text-[var(--color-text-foreground-tertiary)]"
          }
        />
      ),
    });
  }

  const handoffBadgeLabel = resolveThreadHandoffBadgeLabel(input.thread);
  if (input.includeHandoffBadge && !input.handoffShownInAvatar && handoffBadgeLabel) {
    chips.push({
      id: "handoff",
      tooltip: handoffBadgeLabel,
      icon: (
        <SidebarGlyph
          icon={GitBranchIcon}
          variant="meta"
          className="text-[var(--color-text-foreground-tertiary)]"
        />
      ),
    });
  }

  if (input.thread.forkSourceThreadId) {
    chips.push({
      id: "fork",
      tooltip: t("workspace:card_forkedThread"),
      icon: (
        <SidebarGlyph
          icon={GitBranchIcon}
          variant="meta"
          className="text-emerald-600 dark:text-emerald-300/90"
        />
      ),
    });
  }

  const worktreeBadgeLabel = resolveWorktreeBadgeLabel(input.thread);
  if (worktreeBadgeLabel) {
    chips.push({
      id: "worktree",
      tooltip: worktreeBadgeLabel,
      icon: <WorktreeBadgeGlyph className="text-[var(--color-text-foreground-tertiary)]" />,
    });
  }

  return chips;
}

// The thread's PR state, as a plain meta chip that closes the row (the hover card's PR
// row is the clickable way to open it).
function resolveThreadRowPrChip(pr: NonNullable<ThreadPullRequest>): ThreadMetaChip {
  const presentation = resolvePrStatePresentation(pr);
  return {
    id: "pr",
    tooltip: t("workspace:symbol4", {
      value0: pr.number,
      value1: t(PR_STATE_LABEL_KEYS[presentation.label]),
      value2: pr.title,
    }),
    icon: (
      <SidebarGlyph
        icon={PR_STATE_PRESENTATION_ICONS[presentation.iconKind]}
        variant="meta"
        className={presentation.colorClass}
      />
    ),
  };
}

function terminalStatusFromThreadState(input: {
  runningTerminalIds: string[];
  terminalAttentionStatesById: Record<string, "attention" | "review">;
}): SidebarThreadTerminalStatus | null {
  const terminalAttentionStates = Object.values(input.terminalAttentionStatesById ?? {});
  if (terminalAttentionStates.includes("attention")) {
    return {
      label: "Terminal input needed",
      colorClass: "text-amber-600 dark:text-amber-300/90",
      pulse: false,
    };
  }
  if ((input.runningTerminalIds?.length ?? 0) > 0) {
    return {
      label: "Terminal process running",
      colorClass: "text-teal-600 dark:text-teal-300/90",
      pulse: true,
    };
  }
  if (terminalAttentionStates.includes("review")) {
    return {
      label: "Terminal task completed",
      colorClass: "text-emerald-600 dark:text-emerald-300/90",
      pulse: false,
    };
  }
  return null;
}

type SortableProjectHandleProps = Pick<
  ReturnType<typeof useSortable>,
  "attributes" | "listeners" | "setActivatorNodeRef"
>;

function ProjectSortMenu({
  projectSortOrder,
  onProjectSortOrderChange,
  ...threadSortMenuProps
}: ThreadSortMenuProps & {
  projectSortOrder: SidebarProjectSortOrder;
  onProjectSortOrderChange: (sortOrder: SidebarProjectSortOrder) => void;
}) {
  const { t } = useTranslation();

  return (
    <Menu>
      <SidebarIconButton
        render={<MenuTrigger />}
        icon={SortFilterIcon}
        label={t("workspace:sort_sortProjects")}
        tooltip={t("workspace:sort_sortProjects")}
        tooltipSide="right"
      />
      <ComposerPickerMenuPopup align="end" side="bottom" className="min-w-44">
        <MenuGroup>
          <div className="px-2 py-1 sm:text-ui leading-snug font-medium text-muted-foreground">
            {t("workspace:sort_sortProjects")}
          </div>
          <MenuRadioGroup
            value={projectSortOrder}
            onValueChange={(value) => {
              onProjectSortOrderChange(value as SidebarProjectSortOrder);
            }}
          >
            {(Object.entries(SIDEBAR_SORT_LABELS) as Array<[SidebarProjectSortOrder, string]>).map(
              ([value, label]) => (
                <MenuRadioItem
                  key={value}
                  value={value}
                  className="min-h-7 py-1 sm:text-ui leading-snug"
                >
                  {label}
                </MenuRadioItem>
              ),
            )}
          </MenuRadioGroup>
        </MenuGroup>
        <MenuGroup>
          <div className="px-2 pt-2 pb-1 sm:text-ui leading-snug font-medium text-muted-foreground">
            {t("workspace:sort_sortThreads")}
          </div>
          <ThreadSortMenuItems {...threadSortMenuProps} />
        </MenuGroup>
      </ComposerPickerMenuPopup>
    </Menu>
  );
}

const SYNARA_DOCS_URL = "https://trysynara.com/docs";

// Cached once the user opens the Help menu; keeps the 365 KB changelog out of initial boot.
let cachedHelpMenuReleaseEntries: readonly WhatsNewEntry[] | null = null;
function loadHelpMenuReleaseEntries(): Promise<readonly WhatsNewEntry[]> {
  if (cachedHelpMenuReleaseEntries) return Promise.resolve(cachedHelpMenuReleaseEntries);
  return import("../whatsNew/entries").then(({ WHATS_NEW_ENTRIES }) => {
    cachedHelpMenuReleaseEntries = sortEntriesByVersionDesc(WHATS_NEW_ENTRIES).slice(0, 3);
    return cachedHelpMenuReleaseEntries;
  });
}

// Footer help menu; swapped out for the desktop-update pill while an update is
// available (see SidebarFooter).
function SidebarHelpMenu({
  onOpenShortcuts,
  onOpenFeedback,
  onCustomizeSidebar,
  inRail: inRailProp,
}: {
  onOpenShortcuts: () => void;
  onOpenFeedback: () => void;
  /** Null hides the entry (e.g. on surfaces without the primary nav block). */
  onCustomizeSidebar: (() => void) | null;
  /** Rail layout: the trigger takes the rail button look and the menu opens to the side. */
  inRail?: boolean;
}) {
  const { t } = useTranslation();

  const inRail = inRailProp ?? false;
  const [releaseEntries, setReleaseEntries] = useState<readonly WhatsNewEntry[]>(
    () => cachedHelpMenuReleaseEntries ?? [],
  );
  // `openCount` keys the dialog so each open remounts the accordion — its rows
  // capture `defaultOpen` in mount state, so a stale mount would ignore a
  // newly selected version.
  const [releaseHistory, setReleaseHistory] = useState<{
    readonly open: boolean;
    readonly version: string | null;
    readonly openCount: number;
  }>({ open: false, version: null, openCount: 0 });

  const openReleaseHistory = (version: string | null) => {
    setReleaseHistory((prev) => ({ open: true, version, openCount: prev.openCount + 1 }));
  };

  return (
    <>
      <Menu
        onOpenChange={(open) => {
          if (open && releaseEntries.length === 0) {
            void loadHelpMenuReleaseEntries().then(setReleaseEntries);
          }
        }}
      >
        <SidebarIconButton
          render={<MenuTrigger />}
          icon={CircleQuestionIcon}
          label={t("workspace:help")}
          tooltip={t("workspace:help")}
          {...(inRail
            ? {
                tooltipSide: "right" as const,
                tooltipClassName: "transition-none",
                iconClassName: APP_RAIL_GLYPH_CLASS_NAME,
                className: appRailButtonClassName(false),
              }
            : {})}
        />
        <ComposerPickerMenuPopup
          align="end"
          side={inRail ? "right" : "top"}
          className="w-64 min-w-64"
        >
          <MenuGroup>
            <div className="px-2 py-1 sm:text-ui leading-snug font-medium text-muted-foreground">
              {t("workspace:whatSNew")}
            </div>
            {releaseEntries.map((entry) => (
              <MenuItem
                key={entry.version}
                className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}
                onClick={() => openReleaseHistory(entry.version)}
              >
                <span className="min-w-0 flex-1 truncate">
                  {entry.features[0]?.title ?? t("workspace:version", { value0: entry.version })}
                </span>
                <span className="shrink-0 text-muted-foreground tabular-nums">{entry.date}</span>
              </MenuItem>
            ))}
            <MenuItem
              className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}
              onClick={() => openReleaseHistory(null)}
            >
              <SidebarContextMenuIcon icon={GiftIcon} />
              <span>{t("workspace:fullChangelog")}</span>
            </MenuItem>
          </MenuGroup>
          <MenuSeparator />
          <MenuGroup>
            {onCustomizeSidebar ? (
              <MenuItem
                className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}
                onClick={onCustomizeSidebar}
              >
                <SidebarContextMenuIcon icon={CustomizeIcon} />
                <span>{t("workspace:customizeSidebar")}</span>
              </MenuItem>
            ) : null}
            <MenuItem className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME} onClick={onOpenShortcuts}>
              <SidebarContextMenuIcon icon={KeyboardIcon} />
              <span>{t("common:advanced_keybindings")}</span>
            </MenuItem>
            <MenuItem className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME} onClick={onOpenFeedback}>
              <SidebarContextMenuIcon icon={FeedbackIcon} />
              <span>{t("workspace:sendFeedback")}</span>
            </MenuItem>
            <MenuItem
              className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}
              onClick={() => openExternalLink(SYNARA_DOCS_URL)}
            >
              <SidebarContextMenuIcon icon={BookIcon} />
              <span>{t("workspace:docs")}</span>
            </MenuItem>
          </MenuGroup>
        </ComposerPickerMenuPopup>
      </Menu>
      {releaseHistory.open ? (
        <Suspense fallback={null}>
          <LazyReleaseHistoryDialog
            key={releaseHistory.openCount}
            open={releaseHistory.open}
            onOpenChange={(open) => {
              setReleaseHistory((prev) => ({ ...prev, open }));
            }}
            defaultExpandedVersion={releaseHistory.version}
          />
        </Suspense>
      ) : null}
    </>
  );
}

export type ThreadSortMenuProps = {
  threadSortOrder: SidebarThreadSortOrder;
  onThreadSortOrderChange: (sortOrder: SidebarThreadSortOrder) => void;
  threadAttentionFirst: boolean;
  onThreadAttentionFirstChange: (attentionFirst: boolean) => void;
};

function ThreadSortMenuItems({
  threadSortOrder,
  onThreadSortOrderChange,
  threadAttentionFirst,
  onThreadAttentionFirstChange,
}: ThreadSortMenuProps) {
  const { t } = useTranslation();

  return (
    <>
      <MenuRadioGroup
        value={threadSortOrder}
        onValueChange={(value) => {
          onThreadSortOrderChange(value as SidebarThreadSortOrder);
        }}
      >
        {(
          Object.entries(SIDEBAR_THREAD_SORT_LABELS) as Array<[SidebarThreadSortOrder, string]>
        ).map(([value, label]) => (
          <MenuRadioItem key={value} value={value} className="min-h-7 py-1 sm:text-ui leading-snug">
            {label}
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
      {/* "Created at" is a plain creation-time list, so the toggle only applies to activity order. */}
      <MenuCheckboxItem
        variant="switch"
        checked={threadAttentionFirst}
        disabled={threadSortOrder === "created_at"}
        onCheckedChange={(checked) => {
          onThreadAttentionFirstChange(checked === true);
        }}
        className="min-h-7 py-1 sm:text-ui leading-snug"
      >
        {t("workspace:workingAndUnreadOnTop")}
      </MenuCheckboxItem>
    </>
  );
}

export function ChatSortMenu(props: ThreadSortMenuProps) {
  const { t } = useTranslation();

  return (
    <Menu>
      <SidebarIconButton
        render={<MenuTrigger />}
        icon={SortFilterIcon}
        label={t("workspace:sort_sortChats")}
        tooltip={t("workspace:sort_sortChats")}
        tooltipSide="top"
      />
      <ComposerPickerMenuPopup align="end" side="bottom" className="min-w-44">
        <MenuGroup>
          <div className="px-2 py-1 sm:text-ui leading-snug font-medium text-muted-foreground">
            {t("workspace:sort_sortChats")}
          </div>
          <ThreadSortMenuItems {...props} />
        </MenuGroup>
      </ComposerPickerMenuPopup>
    </Menu>
  );
}

/** Everything a primary nav row needs, keyed by `SidebarNavItemId` so persisted
 *  order/visibility settings can drive both the live rows and the customize card. */
type SidebarNavItemDescriptor = {
  readonly icon: ComponentType<{ className?: string }>;
  readonly iconClassName?: string;
  readonly label: string;
  readonly active: boolean;
  readonly badge: SidebarActionBadge | null;
  readonly onClick: () => void;
  readonly onMouseEnter?: () => void;
  readonly onFocus?: () => void;
};

function ProjectDragArea({
  isMobile,
  children,
  ...handlers
}: Pick<
  React.ComponentProps<typeof DndContext>,
  "onDragStart" | "onDragEnd" | "onDragCancel" | "children"
> & { isMobile: boolean }) {
  const projectDnDSensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
  );
  const projectCollisionDetection = useCallback<CollisionDetection>((args) => {
    // Only the header itself is a drop target, never the nested project list.
    const point = args.pointerCoordinates;
    if (point) {
      const space = args.droppableContainers.find(({ id, node }) => {
        if (!String(id).startsWith("space:")) return false;
        const rect = node.current?.getBoundingClientRect();
        return (
          rect &&
          point.x >= rect.left &&
          point.x <= rect.right &&
          point.y >= rect.top &&
          point.y <= rect.bottom
        );
      });
      if (space) return [{ id: space.id }];
    }
    const pointerCollisions = pointerWithin(args).filter(
      ({ id }) => !String(id).startsWith("space:"),
    );
    if (pointerCollisions.length > 0) {
      return pointerCollisions;
    }

    // A near miss must never file a project into another space.
    return closestCorners(args).filter((item) => !String(item.id).startsWith("space"));
  }, []);

  return (
    <div className={isMobile ? "flex min-h-0 min-w-0 flex-1 flex-col" : "contents"}>
      <DndContext
        sensors={projectDnDSensors}
        collisionDetection={projectCollisionDetection}
        modifiers={[restrictToVerticalAxis, restrictToFirstScrollableAncestor]}
        {...handlers}
      >
        {children}
      </DndContext>
    </div>
  );
}

function SortableProjectItem({
  projectId,
  disabled: disabledProp,
  children,
}: {
  projectId: string;
  disabled?: boolean;
  children: (handleProps: SortableProjectHandleProps) => React.ReactNode;
}) {
  // Default resolved in the body — see SidebarPrimaryAction.
  const disabled = disabledProp ?? false;
  const {
    attributes,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
    isDragging,
    isOver,
  } = useSortable({ id: projectId, disabled });
  return (
    <li
      ref={setNodeRef}
      style={{
        transform: CSS.Translate.toString(transform),
        transition,
      }}
      className={`group/menu-item relative rounded-md ${
        isDragging ? "z-20 opacity-80" : ""
      } ${isOver && !isDragging ? "ring-1 ring-primary/40" : ""}`}
      data-sidebar="menu-item"
      data-slot="sidebar-menu-item"
    >
      {children({ attributes, listeners, setActivatorNodeRef })}
    </li>
  );
}

/**
 * Header Activity toggle: a bell that lights up in the accent tone while the
 * Activity view is on, with an unread dot when completions are waiting.
 */
export function SidebarActivityBellButton({
  active,
  showUnreadDot,
  shortcutLabel,
  onClick,
}: {
  active: boolean;
  showUnreadDot: boolean;
  shortcutLabel: string | null;
  onClick: () => void;
}) {
  const { t } = useTranslation();

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-app-tour="activity"
            aria-label={
              active ? t("workspace:switchToClassicView") : t("workspace:switchToActivityView")
            }
            aria-pressed={active}
            onClick={onClick}
            className={cn(
              "relative inline-flex shrink-0 cursor-pointer items-center justify-center transition-colors",
              sidebarIconButtonSlotClass("header"),
              SIDEBAR_ROW_FOCUS_CLASS_NAME,
              active
                ? "bg-[color-mix(in_srgb,var(--color-text-accent)_15%,transparent)] text-[var(--color-text-accent)]"
                : "sidebar-icon-button text-[var(--color-text-foreground-tertiary)] hover:text-foreground",
            )}
          >
            <BellIcon className={sidebarGlyphClass("leading")} />
            {showUnreadDot ? (
              <span
                aria-hidden
                className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-[var(--color-text-accent)] ring-2 ring-[var(--sidebar-background,var(--background))]"
              />
            ) : null}
          </button>
        }
      />
      <TooltipPopup side="bottom">
        {t("workspace:activityView", { value0: shortcutLabel ? ` (${shortcutLabel})` : "" })}
      </TooltipPopup>
    </Tooltip>
  );
}

const SIDEBAR_SURFACE_PICKER_COPY: Record<SidebarView, { title: string; description: string }> = {
  threads: { title: "Synara", description: "workspace:buildDebugShip" },
  groups: { title: "common:hubs", description: "workspace:coordinatedAcrossRepos" },
};

/**
 * App-switcher style surface picker: a compact pill with the active surface
 * name that opens a menu of surfaces, each with a one-line description and a
 * check on the active entry.
 */
export function SidebarSurfacePicker({
  views,
  activeView,
  onSelectView,
  onPrewarmView,
}: {
  views: ReadonlyArray<SidebarView>;
  activeView: SidebarView;
  onSelectView: (view: SidebarView) => void;
  onPrewarmView?: (view: SidebarView) => void;
}) {
  const { t } = useTranslation();

  const activeCopy = SIDEBAR_SURFACE_PICKER_COPY[activeView];

  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            aria-label={t("workspace:switchSidebarSurface")}
            className={cn(
              "flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5",
              SIDEBAR_ROW_FOCUS_CLASS_NAME,
              SIDEBAR_ROW_HOVER_CLASS_NAME,
            )}
          />
        }
      >
        <span className={SIDEBAR_PANEL_TITLE_CLASS_NAME}>{t(activeCopy.title)}</span>
        <DisclosureChevron open className="text-[var(--color-text-foreground-tertiary)]" />
      </MenuTrigger>
      <ComposerPickerMenuPopup
        align="start"
        side="bottom"
        className="sidebar-surface-picker-menu min-w-64"
      >
        <MenuRadioGroup
          className="flex flex-col gap-0.5"
          value={activeView}
          onValueChange={(value) => {
            const view = value as SidebarView;
            onPrewarmView?.(view);
            onSelectView(view);
          }}
        >
          {views.map((view) => {
            const copy = SIDEBAR_SURFACE_PICKER_COPY[view];
            return (
              <MenuRadioItem
                key={view}
                value={view}
                // Base UI radio items keep the menu open by default; this picker is a
                // one-shot surface switch, so selecting an entry should dismiss it.
                closeOnClick
                className="items-center rounded-[10px] data-checked:bg-[var(--color-background-button-secondary-hover)]"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-ui-lg font-medium leading-none text-foreground">
                    {t(copy.title)}
                  </span>
                  <span className="text-ui-sm leading-snug text-muted-foreground">
                    {t(copy.description)}
                  </span>
                </span>
              </MenuRadioItem>
            );
          })}
        </MenuRadioGroup>
      </ComposerPickerMenuPopup>
    </Menu>
  );
}

/** Pinned rows sit flush (`px-2`), with no gutter before the glyph. */
const PINNED_ROW_PADDING_PX = 8;

function renderListSectionHeader(
  label: ReactNode,
  toolbar: ReactNode,
  options?: { revealOnHover?: boolean },
) {
  return (
    <div className="group/project-header relative my-1">
      <div
        className={cn(
          "flex min-h-8 w-full min-w-0 items-center pl-2 pr-[4.75rem]",
          SIDEBAR_SECTION_LABEL_CLASS_NAME,
        )}
      >
        <span className="truncate">{label}</span>
      </div>
      <SidebarSectionToolbar placement="overlay" revealOnHover={options?.revealOnHover ?? true}>
        {toolbar}
      </SidebarSectionToolbar>
    </div>
  );
}

function renderChildThreadStems(
  nesting:
    | Pick<
        SidebarProjectEntry,
        "depth" | "childCount" | "childrenCollapsed" | "isLastChild" | "guideContinues"
      >
    | undefined,
  rowPaddingPx: number,
) {
  const depth = nesting?.depth ?? 0;
  const stemX = (level: number) =>
    rowPaddingPx + level * SIDEBAR_CHILD_INDENT_PX + SIDEBAR_THREAD_GLYPH_CENTER_PX;
  const stems: ReactNode[] = [];
  for (let level = 0; level < depth - 1; level += 1) {
    if (nesting?.guideContinues?.[level] !== true) {
      continue;
    }
    stems.push(
      <span
        key={level}
        aria-hidden="true"
        className={cn(SIDEBAR_CHILD_STEM_CLASS_NAME, "-inset-y-px border-l")}
        style={{ left: stemX(level) }}
      />,
    );
  }
  if (depth > 0) {
    const parentX = stemX(depth - 1);
    const isLast = nesting?.isLastChild === true;
    // The hook stops 4px short of this row's glyph.
    const hookWidthPx = stemX(depth) - SIDEBAR_THREAD_GLYPH_CENTER_PX - 4 - parentX;
    const parentStemStyle: CSSProperties = isLast
      ? { left: parentX, width: hookWidthPx }
      : { left: parentX };
    stems.push(
      <span
        key="parent"
        aria-hidden="true"
        className={cn(
          SIDEBAR_CHILD_STEM_CLASS_NAME,
          isLast
            ? "-top-px h-[calc(var(--app-density-row-height,1.75rem)/2+1px)] rounded-bl-md border-b border-l"
            : "-inset-y-px border-l",
        )}
        style={parentStemStyle}
      />,
    );
  }
  if ((nesting?.childCount ?? 0) > 0 && !nesting?.childrenCollapsed) {
    stems.push(
      <span
        key="own"
        aria-hidden="true"
        className={cn(
          SIDEBAR_CHILD_STEM_CLASS_NAME,
          "top-[calc(var(--app-density-row-height,1.75rem)/2+9px)] -bottom-px border-l",
        )}
        style={{ left: stemX(depth) }}
      />,
    );
  }
  return stems;
}

export default function Sidebar() {
  const { t, formatLocale } = useTranslation();

  const githubProvisioningAvailable = useSyncExternalStore(
    subscribeGitHubProvisioningCapability,
    readGitHubProvisioningCapability,
    readGitHubProvisioningServerCapability,
  );
  const [showDebugFeatureFlagsMenu, setShowDebugFeatureFlagsMenu] = useState(
    readDebugFeatureFlagsMenuVisibility,
  );
  const projects = useStore((store) => store.projects);
  const spaces = useStore((store) => store.spaces);
  // Selection state only; the handlers and sync effects live in useSpacesController.
  const spacesEnabled = useSpacesEnabled();
  const hasSpaces = spacesEnabled && spaces.length > 0;
  const showAllProjects = useSpacesUiStore((store) => store.allProjects);
  const allProjects = !spacesEnabled || showAllProjects;
  const storedActiveSpaceId = useSpacesUiStore((store) => store.activeSpaceId);
  const pendingActiveSpaceId = useSpacesUiStore(
    (store) => store.pendingActiveSpace?.spaceId ?? null,
  );
  const activeSpaceId = allProjects
    ? null
    : resolveActiveSpaceId(storedActiveSpaceId, spaces, pendingActiveSpaceId);
  const threadsHydrated = useStore((store) => store.threadsHydrated);
  // Nav destinations live in the rail (portaled next to this panel) and the panel shows
  // Home or Spaces.
  const isMobile = useIsMobile();
  const showAccountRow = useOptionalSidebar()?.open || isMobile;
  const railActiveItem = useRailShellStore((store) => store.activeItem);
  const railPanelView = useRailShellStore((store) => store.panelView);
  const railSpacesProjectId = useRailShellStore((store) => store.spacesProjectId);
  const selectRailPanelItem = useRailShellStore((store) => store.selectPanelItem);
  const selectRailRouteItem = useRailShellStore((store) => store.selectRouteItem);
  const openRailSpacesProject = useRailShellStore((store) => store.openSpacesProject);
  const closeRailSpacesProject = useRailShellStore((store) => store.closeSpacesProject);
  const reconcileRailShell = useRailShellStore((store) => store.reconcile);
  const sidebarThreadSummaryById = useStore((store) => store.sidebarThreadSummaryById);
  const syncServerShellSnapshot = useStore((store) => store.syncServerShellSnapshot);
  const markThreadVisited = useStore((store) => store.markThreadVisited);
  const markThreadUnread = useStore((store) => store.markThreadUnread);
  const toggleProject = useStore((store) => store.toggleProject);
  const setProjectExpanded = useStore((store) => store.setProjectExpanded);
  const setAllProjectsExpanded = useStore((store) => store.setAllProjectsExpanded);
  const collapseProjectsExcept = useStore((store) => store.collapseProjectsExcept);
  const reorderProjects = useStore((store) => store.reorderProjects);
  const renameProjectLocally = useStore((store) => store.renameProjectLocally);
  const setProjectAppearanceLocally = useStore((store) => store.setProjectAppearanceLocally);
  const removeDeletedProjectFromClientState = useStore(
    (store) => store.removeDeletedProjectFromClientState,
  );
  const terminalStateByThreadId = useTerminalStateStore((state) => state.terminalStateByThreadId);
  const clearTerminalState = useTerminalStateStore((state) => state.clearTerminalState);
  const openChatThreadPage = useTerminalStateStore((state) => state.openChatThreadPage);
  const openTerminalThreadPage = useTerminalStateStore((state) => state.openTerminalThreadPage);
  const clearProjectDraftThreads = useComposerDraftStore((store) => store.clearProjectDraftThreads);
  const draftThreadsByThreadId = useComposerDraftStore((store) => store.draftThreadsByThreadId);
  const activeComposerSendThreadIds = useSyncExternalStore(
    subscribeComposerSends,
    getActiveComposerSendThreadIds,
    getActiveComposerSendThreadIds,
  );
  const temporaryThreadIds = useTemporaryThreadStore((store) => store.temporaryThreadIds);
  const persistedGlobalPinnedProjectIds = usePinnedProjectsStore((store) => store.pinnedProjectIds);
  const persistedSpacePinnedById = usePinnedProjectsStore((store) => store.pinnedBySpace);
  // All-projects mode reads every pin: a project pinned inside a space must stay
  // pinned when spaces are turned off, or the section contradicts "shows all projects".
  const persistedPinnedProjectIds = useMemo(
    () =>
      allProjects
        ? unionPinnedProjectIds(persistedGlobalPinnedProjectIds, persistedSpacePinnedById)
        : persistedSpacePinnedById[spaceKey(activeSpaceId)],
    [activeSpaceId, allProjects, persistedGlobalPinnedProjectIds, persistedSpacePinnedById],
  );
  const pinProjectLocally = usePinnedProjectsStore((store) => store.pinProject);
  const unpinProject = usePinnedProjectsStore((store) => store.unpinProject);
  const restoreProjectPin = usePinnedProjectsStore((store) => store.restoreProjectPin);
  const prunePinnedProjects = usePinnedProjectsStore((store) => store.prunePinnedProjects);
  const pinnedProjectAgentIds = usePinnedProjectAgentsStore((store) => store.pinnedProjectAgentIds);
  const toggleProjectAgentPinned = usePinnedProjectAgentsStore(
    (store) => store.toggleProjectAgentPinned,
  );
  const prunePinnedProjectAgents = usePinnedProjectAgentsStore(
    (store) => store.prunePinnedProjectAgents,
  );
  const homeDir = useWorkspacePathsStore((store) => store.homeDir);
  const chatWorkspaceRoot = useWorkspacePathsStore((store) => store.chatWorkspaceRoot);
  const studioWorkspaceRoot = useWorkspacePathsStore((store) => store.studioWorkspaceRoot);
  const groupsWorkspaceRoot = useWorkspacePathsStore((store) => store.groupsWorkspaceRoot);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const pathname = useCommittedPathname();
  const isOnGroupsRoute = pathname.startsWith("/hubs") || pathname.startsWith("/groups");
  const activeWorkspaceSearch = useLocation({ select: (location) => location.searchStr });
  const workspaceSurfaceHref =
    pathname === "/remote" ? (new URLSearchParams(activeWorkspaceSearch).get("path") ?? "") : null;
  const workspaceSurfacePath =
    workspaceSurfaceHref === null ? pathname : workspaceSurfaceHref.split("?")[0]!;
  const isOnSettings = workspaceSurfacePath === "/settings";
  const isOnKanban = workspaceSurfacePath.startsWith("/kanban");
  const isOnTasks = workspaceSurfacePath.startsWith("/tasks");
  const isOnAutomations = workspaceSurfacePath.startsWith("/automations");
  const isOnPullRequests = workspaceSurfacePath.startsWith("/pull-requests");
  const isOnCanvas =
    workspaceSurfacePath === "/canvas" || workspaceSurfacePath.startsWith("/canvas/");
  const isOnInbox = workspaceSurfacePath.startsWith("/inbox");
  const isOnMates = workspaceSurfacePath.startsWith("/mates");
  // SynMate's rail badge: mates waiting on the user.
  const matesNeedsYou = useMatesStore((store) => matesNeedsYouCount(store.data));
  // Cmd-K finds mates by name and starts a new one.
  const matesMates = useMatesStore((store) => store.data.mates);
  const openMate = useOpenMate();
  const openMateCreate = useMateEditor((store) => store.openCreate);
  // The rail badge follows mates across the app, not only on the Mates page.
  useMatesLiveSync();
  // Lightweight read of automations to drive the sidebar count badge. Shares the
  // ["automations"] query cache with the Automations route (and its live stream updates).
  const automationListQuery = useAutomationList();
  const spaceProjectIds = useSpaceProjectIds();
  const scopedAutomations = useMemo(() => {
    const definitions = automationListQuery.data?.definitions;
    return spaceProjectIds
      ? definitions?.filter((row) => spaceProjectIds.has(row.projectId))
      : definitions;
  }, [spaceProjectIds, automationListQuery.data]);
  const automationCountBadge = useMemo(
    () => resolveAutomationCountBadge(scopedAutomations?.length, t),
    [scopedAutomations, t],
  );
  // Subscribe to Tasks unless the connected server has refused it.
  const tasksSurfaceEnabled = useTasksSurfaceEnabled();
  useTodoEventSubscription(tasksSurfaceEnabled);
  const tasksNeedingAttention = useTasksNeedingAttention(tasksSurfaceEnabled);
  const tasksNeedingAttentionCount = tasksNeedingAttention.length;
  const tasksAttentionBadge = useMemo(
    () =>
      tasksNeedingAttentionCount > 0
        ? {
            text: String(tasksNeedingAttentionCount),
            accessibleLabel: t("workspace:tasksNeedYou", { count: tasksNeedingAttentionCount }),
          }
        : null,
    [tasksNeedingAttentionCount, t],
  );
  const pullRequestRepositoryConfig = useMemo(
    () => pullRequestRepositoryConfigFingerprint(projects),
    [projects],
  );
  const previousPullRequestRepositoryConfigRef = useRef(pullRequestRepositoryConfig);
  useEffect(() => {
    if (previousPullRequestRepositoryConfigRef.current === pullRequestRepositoryConfig) return;
    previousPullRequestRepositoryConfigRef.current = pullRequestRepositoryConfig;
    void queryClient.invalidateQueries({ queryKey: githubInboxQueryKeys.all });
    void queryClient.invalidateQueries({ queryKey: pullRequestQueryKeys.all });
  }, [pullRequestRepositoryConfig, queryClient]);
  const { settings: appSettings, serverSettings, updateSettings } = useAppSettings();
  // The badge observes the open inbox list and shares its server snapshot, so an open inbox makes
  // it free; with the inbox closed it refreshes every 15 minutes.
  const pullRequestsReviewingQuery = useQuery({
    ...githubInboxReviewBadgeQueryOptions(appSettings.githubInboxSort),
    enabled: projects.some((project) => project.kind === "project"),
  });
  const pullRequestsReviewBadge = resolvePullRequestReviewBadge(pullRequestsReviewingQuery.data, t);
  // Heartbeat automations grouped by their target thread, so each thread row can show a
  // clock chip indicating an automation is attached (mirrors the Environment panel section).
  const automationsByThreadId = useMemo(
    () => groupAutomationsByContinuedThread(automationListQuery.data?.definitions ?? []),
    [automationListQuery.data],
  );
  const sidebarProviderInstances = useMemo(
    () => getProviderInstanceOptions(appSettings),
    [appSettings],
  );
  const newChatDefault = useNewChatDefault(appSettings);
  // Projects is always available; Groups and the standalone Chats footer can be hidden
  // independently from Settings.
  const chatsSectionVisible = appSettings.showChatsSection;
  const groupsSectionVisible = GROUPS_ON && appSettings.showGroupsSection;
  // Mates are Hubs too, but SynMate lists them: the Hubs UI skips them.
  const mateProjectIds = useMateProjectIds();
  const { handleNewThread } = useHandleNewThread();
  const { handleNewChat } = useHandleNewChat();
  const { handleNewGroupChat } = useHandleNewGroupChat();
  const { continueThreadHandoff, createThreadHandoff } = useThreadHandoff();
  const routeThreadId = useParams({
    strict: false,
    select: (params) => (params.threadId ? ThreadId.makeUnsafe(params.threadId) : null),
  });
  const pendingThreadRowAnchorRef = useRef<{
    threadId: ThreadId;
    row: HTMLElement;
    viewport: HTMLElement;
    top: number;
    scrollTop: number;
  } | null>(null);
  useLayoutEffect(() => {
    const anchor = pendingThreadRowAnchorRef.current;
    pendingThreadRowAnchorRef.current = null;
    if (
      !anchor ||
      anchor.threadId !== routeThreadId ||
      !anchor.row.isConnected ||
      anchor.viewport.scrollTop !== anchor.scrollTop
    ) {
      return;
    }
    // Keep the activated row in place when navigation changes the rows above it.
    // Native anchoring can instead hold an earlier row; scroll bounds still apply.
    anchor.viewport.scrollTop += anchor.row.getBoundingClientRect().top - anchor.top;
  }, [routeThreadId]);
  const routeProjectId = useParams({
    strict: false,
    select: (params) =>
      typeof params.projectId === "string" ? ProjectId.makeUnsafe(params.projectId) : null,
  });
  const routeSearch = useDiffRouteSearch();
  const settingsSectionSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const activeSettingsSection = normalizeSettingsSection(
    workspaceSurfaceHref === null
      ? settingsSectionSearch.section
      : new URLSearchParams(workspaceSurfaceHref.split("?")[1] ?? "").get("section"),
  );
  const activeSplitView = useSplitViewStore(
    useMemo(() => selectSplitView(routeSearch.splitViewId ?? null), [routeSearch.splitViewId]),
  );
  const splitViewsById = useSplitViewStore((store) => store.splitViewsById);

  useEffect(() => {
    const api = readNativeApi();
    if (!api || !threadsHydrated || projects.length > 0) {
      return;
    }

    let cancelled = false;
    // The sidebar is the visible empty-state owner. If startup hydrated empty
    // before the desktop projection caught up, ask the lightweight shell endpoint once.
    void api.orchestration
      .getShellSnapshot()
      .then((snapshot) => {
        if (
          cancelled ||
          (snapshot.spaces.length === 0 &&
            snapshot.projects.length === 0 &&
            snapshot.threads.length === 0)
        ) {
          return;
        }
        syncServerShellSnapshot(snapshot);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [projects.length, syncServerShellSnapshot, threadsHydrated]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const canInstallConsoleCommand = shouldShowDebugFeatureFlagsMenu({
      isDev: import.meta.env.DEV,
      hostname: window.location.hostname,
      storageValue: "true",
    });
    if (!canInstallConsoleCommand) {
      return;
    }

    const debugWindow = window as DebugFeatureFlagsWindow;
    const updateVisibility = () => {
      setShowDebugFeatureFlagsMenu(readDebugFeatureFlagsMenuVisibility());
    };
    const showFeatureFlags = () => {
      window.localStorage.setItem(DEBUG_FEATURE_FLAGS_MENU_STORAGE_KEY, "true");
      updateVisibility();
    };
    const hideFeatureFlags = () => {
      window.localStorage.removeItem(DEBUG_FEATURE_FLAGS_MENU_STORAGE_KEY);
      updateVisibility();
    };

    debugWindow.synaraShowFeatureFlags = showFeatureFlags;
    debugWindow.synaraHideFeatureFlags = hideFeatureFlags;
    window.addEventListener("storage", updateVisibility);
    updateVisibility();

    return () => {
      window.removeEventListener("storage", updateVisibility);
      if (debugWindow.synaraShowFeatureFlags === showFeatureFlags) {
        delete debugWindow.synaraShowFeatureFlags;
      }
      if (debugWindow.synaraHideFeatureFlags === hideFeatureFlags) {
        delete debugWindow.synaraHideFeatureFlags;
      }
    };
  }, []);
  const setSplitFocusedPane = useSplitViewStore((store) => store.setFocusedPane);
  const openRightDockPane = useRightDockStore((store) => store.openPane);
  // Query defaults are applied after destructuring: a default inside the destructuring
  // pattern makes React Compiler bail out on the whole Sidebar component.
  const keybindingsQuery = useQuery({
    ...serverConfigQueryOptions(),
    select: (config) => config.keybindings,
  });
  const keybindings = keybindingsQuery.data ?? EMPTY_KEYBINDINGS;
  const serverCwdQuery = useQuery({
    ...serverConfigQueryOptions(),
    select: (config) => config.cwd ?? null,
  });
  const serverCwd = serverCwdQuery.data ?? null;
  const providerStatuses = useProviderStatusesForLocalConfig();
  // Settings navigation badges accounts that still need a sign-in and searches them by name.
  const settingsAccountSummary = isOnSettings
    ? summarizeProviderAccounts(appSettings, providerStatuses)
    : null;
  // Declared next to `keybindings` (rather than further down) because the project-row render
  // helpers above read these labels. A const declared after the closure that captures it
  // widens its inferred mutable range and makes React Compiler drop the memoization of every
  // hook that depends on it. See Sidebar.compiler.test.ts.
  const newThreadShortcutLabel =
    shortcutLabelForCommand(keybindings, "chat.new") ??
    shortcutLabelForCommand(keybindings, "chat.newLatestProject");
  const newChatShortcutLabel =
    shortcutLabelForCommand(keybindings, "chat.newChat") ??
    shortcutLabelForCommand(keybindings, "chat.newLocal");
  const newTerminalThreadShortcutLabel = shortcutLabelForCommand(keybindings, "chat.newTerminal");
  const searchShortcutLabel =
    shortcutLabelForCommand(keybindings, "sidebar.search") ??
    (isMacNavigatorPlatform() ? t("workspace:k") : t("workspace:ctrlK"));
  const activityShortcutLabel = shortcutLabelForCommand(keybindings, "sidebar.activity");
  const importThreadShortcutLabel =
    shortcutLabelForCommand(keybindings, "sidebar.importThread") ??
    (isMacNavigatorPlatform() ? t("workspace:i") : t("workspace:ctrlI"));
  const addProjectShortcutLabel =
    shortcutLabelForCommand(keybindings, "sidebar.addProject") ??
    (isMacNavigatorPlatform() ? t("workspace:o") : t("workspace:ctrlShiftO"));
  const usageSettingsShortcutLabel = shortcutLabelForCommand(keybindings, "settings.usage");
  const { activeProjectId: focusedProjectId } = useFocusedChatContext();
  const latestProjectId = useLatestProjectStore((state) => state.latestProjectId);
  // Shared with the composer project picker, which opens this same dialog.
  const projectDestination = useCreateProjectDialogStore((state) => state.destination);
  const createProjectDialogOpen = useCreateProjectDialogStore((state) => state.isOpen);
  const setCreateProjectDialogOpen = useCreateProjectDialogStore((state) => state.setOpen);
  // The open flag lives in a module store now, so it outlives this sidebar: close the
  // dialog with it, or a remounted sidebar would reopen a stale modal over everything.
  useEffect(() => () => setCreateProjectDialogOpen(false), [setCreateProjectDialogOpen]);
  useEffect(() => {
    const open = () => setCreateProjectDialogOpen(true);
    window.addEventListener(OPEN_CREATE_PROJECT_EVENT, open);
    return () => window.removeEventListener(OPEN_CREATE_PROJECT_EVENT, open);
  }, [setCreateProjectDialogOpen]);

  const [searchPaletteOpen, setSearchPaletteOpen] = useState(false);
  const [automationCreateOpen, setAutomationCreateOpen] = useState(false);
  // Match the dialog's previous panel-local lifetime when leaving Automations.
  if (!isOnAutomations && automationCreateOpen) setAutomationCreateOpen(false);
  const openFeedbackDialog = useFeedbackDialogStore((state) => state.openDialog);
  const openBugReport = useFeedbackDialogStore((state) => state.openBugReport);
  const [searchPaletteMode, setSearchPaletteMode] = useState<SidebarSearchPaletteMode>("search");
  const projectAdditionLockRef = useRef(false);
  const [renameDialogThreadId, setRenameDialogThreadId] = useState<ThreadId | null>(null);
  const [snoozeDialogThreadId, setSnoozeDialogThreadId] = useState<ThreadId | null>(null);
  const [snoozeDialogMounted, setSnoozeDialogMounted] = useState(false);
  useEffect(() => {
    if (snoozeDialogThreadId !== null) setSnoozeDialogMounted(true);
  }, [snoozeDialogThreadId]);
  useWarmAfterHydration(warmSidebarChunks);
  const [projectAgentDialogState, setProjectAgentDialogState] = useState<{
    projectId: ProjectId;
    mode: "onboarding" | "edit";
    /** Posted to the coordinator as its first turn once onboarding saves. */
    firstMessage?: string;
    /** The dialog opening also created the group — Cancel may offer discard. */
    discardable?: boolean;
  } | null>(null);
  // A coordinator activation scheduled from onboarding outlives the dialog: its
  // poll/timeout must not yank the user to that thread after they have moved on,
  // so keep its cancel handle and drop it on unmount and on the first navigation
  // after it was scheduled.
  const pendingCoordinatorActivationRef = useRef<{
    readonly cancel: () => void;
    readonly pathname: string;
  } | null>(null);
  useEffect(() => {
    const pending = pendingCoordinatorActivationRef.current;
    if (pending && pending.pathname !== pathname) {
      pending.cancel();
      pendingCoordinatorActivationRef.current = null;
    }
  }, [pathname]);
  useEffect(
    () => () => {
      pendingCoordinatorActivationRef.current?.cancel();
      pendingCoordinatorActivationRef.current = null;
    },
    [],
  );
  // The project stays set after close so the dialog can play its exit transition.
  const [editProjectDialog, setEditProjectDialog] = useState<{
    projectId: ProjectId;
    open: boolean;
  } | null>(null);
  const [relocateProjectDialogId, setRelocateProjectDialogId] = useState<ProjectId | null>(null);
  const [projectContextMenuState, setProjectContextMenuState] =
    useState<ProjectContextMenuState | null>(null);
  // "Show more" paging state: extra pages of THREAD_PREVIEW_PAGE_SIZE rows per project cwd.
  const [threadListExtraPagesByProjectCwd, setThreadListExtraPagesByProjectCwd] = useState<
    ReadonlyMap<string, number>
  >(() => new Map(Object.entries(readSidebarUiState().projectThreadListExtraPagesByCwd)));
  const [chatSectionExpanded, setChatSectionExpanded] = useState(
    () => readSidebarUiState().chatSectionExpanded,
  );
  const [chatThreadListExtraPages, setChatThreadListExtraPages] = useState(
    () => readSidebarUiState().chatThreadListExtraPages,
  );
  const [dismissedThreadStatusKeyByThreadId, setDismissedThreadStatusKeyByThreadId] = useState<
    Record<string, string>
  >(() => readSidebarUiState().dismissedThreadStatusKeyByThreadId);
  const [lastThreadRoute, setLastThreadRoute] = useState(
    () => readSidebarUiState().lastThreadRoute,
  );
  const [activityViewEnabled, setActivityViewEnabled] = useState(
    () => readSidebarUiState().activityViewEnabled,
  );
  // Lives here, not in SidebarActivityView, so it survives the view unmounting
  // (opening Settings swaps the sidebar surface) and reloads.
  const [activityScope, setActivityScope] = useState<ActivityScopeSelection>(
    () => readSidebarUiState().activityScope,
  );
  const [activityGroupMode, setActivityGroupMode] = useState<ActivityGroupMode>(
    () => readSidebarUiState().activityGroupMode,
  );
  const [activityVisibleThreadIds, setActivityVisibleThreadIds] = useState<readonly ThreadId[]>([]);
  const [classicSnoozedVisibleThreadIds, setClassicSnoozedVisibleThreadIds] = useState<
    readonly ThreadId[]
  >([]);
  const handleActivityVisibleThreadIdsChange = useCallback((threadIds: readonly ThreadId[]) => {
    setActivityVisibleThreadIds((current) => {
      if (
        current.length === threadIds.length &&
        current.every((threadId, index) => threadId === threadIds[index])
      ) {
        return current;
      }
      return [...threadIds];
    });
  }, []);
  // Sidebar UI state is stored as one blob. Adopt the complete external write
  // so this tab cannot persist stale paging, dismissal, or route fields over a
  // newer tab merely because the Activity toggle changed there.
  useEffect(
    () =>
      subscribeSidebarUiState((state) => {
        setChatSectionExpanded(state.chatSectionExpanded);
        setChatThreadListExtraPages(state.chatThreadListExtraPages);
        setThreadListExtraPagesByProjectCwd(
          new Map(Object.entries(state.projectThreadListExtraPagesByCwd)),
        );
        setDismissedThreadStatusKeyByThreadId(state.dismissedThreadStatusKeyByThreadId);
        setLastThreadRoute(state.lastThreadRoute);
        setActivityViewEnabled(state.activityViewEnabled);
        setActivityScope(state.activityScope);
        setActivityGroupMode(state.activityGroupMode);
      }),
    [],
  );
  // The swap unmounts one full surface and mounts the other; a transition keeps
  // the click responsive instead of blocking the main thread on large sidebars.
  const setActivityViewEnabledSmoothly = useCallback((enabled: boolean) => {
    startTransition(() => {
      setActivityViewEnabled(enabled);
    });
  }, []);
  const [optimisticActiveThreadId, setOptimisticActiveThreadId] = useState<ThreadId | null>(null);
  const lastThreadRenameTapRef = useRef<{
    threadId: ThreadId;
    timestamp: number;
  } | null>(null);
  const dragInProgressRef = useRef(false);
  const suppressProjectClickAfterDragRef = useRef(false);
  const optimisticPinnedStateByProjectIdRef = useRef(new Map<ProjectId, boolean>());
  const latestPinnedMutationVersionByProjectIdRef = useRef(new Map<ProjectId, number>());
  const [desktopUpdateState, setDesktopUpdateState] = useState<DesktopUpdateState | null>(null);
  const [installingDesktopUpdate, setInstallingDesktopUpdate] = useState(false);
  const [optimisticPinnedStateByProjectId, setOptimisticPinnedStateByProjectId] = useState<
    ReadonlyMap<ProjectId, boolean>
  >(() => new Map());
  // Dedupes the manual-download fallback toast so a single failure surfaced by
  // both the click handler and the install-watchdog push only notifies once.
  const lastDesktopUpdateErrorToastSignatureRef = useRef<string | null>(null);
  const selectedThreadIds = useThreadSelectionStore((s) => s.selectedThreadIds);
  const toggleThreadSelection = useThreadSelectionStore((s) => s.toggleThread);
  const rangeSelectTo = useThreadSelectionStore((s) => s.rangeSelectTo);
  const clearSelection = useThreadSelectionStore((s) => s.clearSelection);
  const removeFromSelection = useThreadSelectionStore((s) => s.removeFromSelection);
  const setSelectionAnchor = useThreadSelectionStore((s) => s.setAnchor);

  // Row layout (a collapsed folder's open row, the preview cap's forced reveal)
  // follows the route, not the pointer-down optimistic id. Rebuilding the list
  // between press and release moves the row out from under the pointer, so the
  // click never fires and the thread never opens.
  const routeActiveSidebarThreadId = resolveSidebarRootThreadId(
    routeThreadId,
    sidebarThreadSummaryById,
  );
  // Hidden child routes reveal their root row without treating that root as the open chat.
  const activeSidebarThreadId = optimisticActiveThreadId ?? routeThreadId;
  const visualActiveSidebarThreadId =
    pathname === "/remote" ? null : (optimisticActiveThreadId ?? routeActiveSidebarThreadId);
  const hideAutomationRunThreads = !appSettings.showAutomationRunThreads;
  const nestChildThreads = appSettings.nestAgentCreatedThreads;
  // Parents whose agent-created children are folded away (default empty = expanded).
  const [collapsedChildParentIds, setCollapsedChildParentIds] = useState<ReadonlySet<ThreadId>>(
    () => new Set(),
  );
  const toggleChildParentCollapsed = useCallback((threadId: ThreadId) => {
    setCollapsedChildParentIds((previous) => {
      const next = new Set(previous);
      if (!next.delete(threadId)) next.add(threadId);
      return next;
    });
  }, []);
  const selectSidebarTreeThreads = useMemo(
    () => createSidebarDisplayThreadsSelector({ hideAutomationRunThreads }),
    [hideAutomationRunThreads],
  );
  const sidebarTreeThreads = useStore(selectSidebarTreeThreads);
  const selectProjectLastActivityAt = useMemo(() => createProjectLastActivityAtSelector(), []);
  const projectLastActivityAt = useStore(selectProjectLastActivityAt);
  const { summaryFor, summariesByProjectId, coordinatorThreadIds, membersLoaded } =
    useProjectAgentSummaries();
  // The bell and Inbox read current threads. Activity also receives snoozed rows
  // for its separate section, so badges never point at work the user set aside.
  const {
    sidebarThreads,
    displaySidebarThreads,
    groupProjectIdSet,
    groupThreads: groupSidebarThreads,
    visibleNonGroupThreads: visibleNonGroupSidebarThreads,
    activityNonGroupThreads: activityNonGroupSidebarThreads,
  } = useActivityThreads({ hideAutomationRunThreads });
  const agentChildrenByThreadId = useMemo(
    () => (nestChildThreads ? groupAgentCreatedChildren(sidebarThreads) : null),
    [nestChildThreads, sidebarThreads],
  );
  // Opening a child unfolds its creators once, so it shows among its siblings; folding again
  // afterwards sticks until another thread is opened.
  const unfoldedForThreadIdRef = useRef<ThreadId | null>(null);
  useEffect(() => {
    const activeId = routeActiveSidebarThreadId;
    const alreadyUnfoldedForThisThread = !activeId || unfoldedForThreadIdRef.current === activeId;
    if (!nestChildThreads || alreadyUnfoldedForThisThread) {
      return;
    }
    if (!sidebarThreads.some((thread) => thread.id === activeId)) {
      return;
    }
    unfoldedForThreadIdRef.current = activeId;
    setCollapsedChildParentIds((previous) => {
      if (previous.size === 0) return previous;
      const ancestors = new Set(agentCreatedAncestorIds(activeId, sidebarThreads));
      return [...ancestors].some((id) => previous.has(id))
        ? new Set([...previous].filter((id) => !ancestors.has(id)))
        : previous;
    });
  }, [nestChildThreads, routeActiveSidebarThreadId, sidebarThreads]);
  const displaySidebarTreeThreads = useMemo(
    () => excludeHiddenProjectAgentCoordinatorThreads(sidebarTreeThreads, coordinatorThreadIds),
    [coordinatorThreadIds, sidebarTreeThreads],
  );
  const { nonGroupThreads: nonGroupSidebarTreeThreads, groupThreads: groupSidebarTreeThreads } =
    useMemo(
      () =>
        partitionSidebarThreadsByProjectIds(
          displaySidebarTreeThreads,
          groupProjectIdSet,
          summariesByProjectId,
          mateProjectIds,
        ),
      [displaySidebarTreeThreads, groupProjectIdSet, mateProjectIds, summariesByProjectId],
    );
  // Inbox is available in every build.
  const inboxAvailable = INBOX_ON;
  // Inbox chat recaps (Beta): their unread messages count on the badge too, and the open chat's
  // recaps are read as they land.
  const unreadChatRecaps = useChatRecapsUnreadCount();
  useReadOpenChatRecap(activeSidebarThreadId);
  const inboxBadge = useMemo(() => {
    if (!inboxAvailable) return null;
    const count = countNeedsYouActions(
      visibleNonGroupSidebarThreads,
      activeSidebarThreadId,
      dismissedThreadStatusKeyByThreadId,
    );
    const labels = [
      ...(count > 0
        ? [
            t("workspace:you", {
              value0: count,
              value1: pluralize(count, "thread needs", "threads need"),
            }),
          ]
        : []),
      ...(unreadChatRecaps > 0
        ? [t("workspace:inboxChat_unreadCount", { count: unreadChatRecaps })]
        : []),
    ];
    return labels.length > 0
      ? { text: String(count + unreadChatRecaps), accessibleLabel: labels.join(", ") }
      : null;
  }, [
    activeSidebarThreadId,
    dismissedThreadStatusKeyByThreadId,
    inboxAvailable,
    unreadChatRecaps,
    visibleNonGroupSidebarThreads,
    t,
  ]);
  const dismissThreadStatus = useCallback(
    (threadId: ThreadId, statusKey: string | null | undefined) => {
      if (!statusKey) {
        return;
      }
      setDismissedThreadStatusKeyByThreadId((current) => {
        if (current[threadId] === statusKey) {
          return current;
        }
        return {
          ...current,
          [threadId]: statusKey,
        };
      });
    },
    [],
  );
  const clearDismissedThreadStatus = useCallback((threadId: ThreadId) => {
    setDismissedThreadStatusKeyByThreadId((current) => {
      if (!(threadId in current)) {
        return current;
      }
      const next = { ...current };
      delete next[threadId];
      return next;
    });
  }, []);
  const handleMarkThreadUnread = useCallback(
    (threadId: ThreadId) => {
      clearDismissedThreadStatus(threadId);
      markThreadUnread(threadId);
    },
    [clearDismissedThreadStatus, markThreadUnread],
  );
  const canSnoozeThread = useCallback(
    (
      thread: Pick<
        SidebarThreadSummary,
        | "id"
        | "projectId"
        | "creationSource"
        | "sourceThreadId"
        | "parentThreadId"
        | "sidechatSourceThreadId"
        | "sidechatContext"
      >,
    ) =>
      canSnoozeSidebarThread({
        thread,
        groupProjectIds: groupProjectIdSet,
        summariesByProjectId,
        coordinatorThreadIds,
        membersLoaded,
      }),
    [groupProjectIdSet, summariesByProjectId, coordinatorThreadIds, membersLoaded],
  );
  const resolveThreadStatusForSidebar = useCallback(
    (thread: SidebarThreadSummary) => {
      const dismissedStatusKey = dismissedThreadStatusKeyByThreadId[thread.id];
      return resolveThreadStatusPill({
        thread: dismissedStatusKey === undefined ? thread : { ...thread, dismissedStatusKey },
        hasPendingApprovals: thread.hasPendingApprovals,
        hasPendingUserInput: thread.hasPendingUserInput,
        isPreparingWorktree:
          activeComposerSendThreadIds.has(thread.id) &&
          thread.envMode === "worktree" &&
          thread.latestTurn === null &&
          thread.session === null,
      });
    },
    [activeComposerSendThreadIds, dismissedThreadStatusKeyByThreadId],
  );
  const resolveActivityPriorityTierForSidebar = useCallback(
    (thread: SidebarThreadSummary) =>
      resolveActivityPriorityTier(resolveThreadStatusForSidebar(thread)),
    [resolveThreadStatusForSidebar],
  );
  // Drives the dot on the header Activity bell: another chat waiting on an answer or
  // with unseen work, by Priority's tiers.
  const hasUnreadActivity = useMemo(
    () =>
      hasActivityNeedingAttention(
        visibleNonGroupSidebarThreads,
        activeSidebarThreadId,
        resolveActivityPriorityTierForSidebar,
      ),
    [activeSidebarThreadId, resolveActivityPriorityTierForSidebar, visibleNonGroupSidebarThreads],
  );

  useEffect(() => {
    if (!optimisticActiveThreadId) {
      return;
    }
    if (routeThreadId === optimisticActiveThreadId) {
      // The route caught up; drop the optimistic override on the next tick. Async
      // setState keeps this out of render, and activeSidebarThreadId already resolves
      // to the same thread via `optimistic ?? route`, so the deferral is invisible.
      const settle = window.setTimeout(() => {
        setOptimisticActiveThreadId((current) =>
          current === optimisticActiveThreadId ? null : current,
        );
      }, 0);
      return () => window.clearTimeout(settle);
    }

    const timeout = window.setTimeout(() => {
      if (pendingThreadRowAnchorRef.current?.threadId === optimisticActiveThreadId) {
        pendingThreadRowAnchorRef.current = null;
      }
      setOptimisticActiveThreadId((current) =>
        current === optimisticActiveThreadId ? null : current,
      );
    }, 1_500);
    return () => window.clearTimeout(timeout);
  }, [optimisticActiveThreadId, routeThreadId]);

  const clearThreadNotification = useCallback(
    (threadId: ThreadId) => {
      const thread = sidebarThreadSummaryById[threadId];
      if (!thread) {
        return;
      }
      const threadStatus = resolveThreadStatusForSidebar(thread);
      if (!threadStatus?.dismissible) {
        return;
      }
      if (threadStatus.label === "Completed") {
        markThreadVisited(threadId, thread.latestTurn?.completedAt ?? undefined);
        return;
      }
      if (threadStatus.label === "Reminder") {
        markThreadVisited(threadId, thread.snoozeReminderAt ?? undefined);
        return;
      }
      dismissThreadStatus(threadId, threadStatus.dismissalKey);
    },
    [
      dismissThreadStatus,
      markThreadVisited,
      resolveThreadStatusForSidebar,
      sidebarThreadSummaryById,
    ],
  );
  const routeTerminalState = routeThreadId
    ? selectThreadTerminalState(terminalStateByThreadId, routeThreadId)
    : null;
  const terminalOpen = routeTerminalState?.terminalOpen ?? false;
  const terminalWorkspaceOpen = shouldRenderTerminalWorkspace({
    presentationMode: routeTerminalState?.presentationMode ?? "drawer",
    terminalOpen,
  });
  const projectById = useMemo(
    () => new Map(projects.map((project) => [project.id, project] as const)),
    [projects],
  );
  const filterThreadsToActiveSpace = useCallback(
    (threads: readonly SidebarThreadSummary[]) => {
      const state = useStore.getState();
      const selection = useSpacesUiStore.getState();
      return filterSidebarThreadsBySpace({
        threads,
        // A move can be confirmed between renders; navigation must use its live membership.
        projectById: new Map(state.projects.map((project) => [project.id, project])),
        spaceId: resolveActiveSpaceId(
          selection.activeSpaceId,
          state.spaces,
          selection.pendingActiveSpace?.spaceId,
        ),
        paths: { homeDir, chatWorkspaceRoot, studioWorkspaceRoot, groupsWorkspaceRoot },
      });
    },
    [chatWorkspaceRoot, groupsWorkspaceRoot, homeDir, studioWorkspaceRoot],
  );
  const {
    pinnedThreadIds,
    pinnedThreadIdSet,
    toggleThreadPinned,
    setThreadSettledWithToast,
    setThreadSnoozedUntil,
    snoozeThread,
    settledOverrideByThreadId,
    deleteThread,
    confirmAndDeleteThread,
    archiveThread,
    archiveThreadWithUndo,
    confirmAndArchiveThread,
    archiveAllThreadsInProject,
    deleteProjectThreads,
  } = useSidebarThreadActions({
    activeSplitView,
    appSettings,
    clearTerminalState,
    ...(!allProjects ? { filterThreadsToActiveSpace } : {}),
    handleNewChat,
    projectById,
    routeSplitViewId: routeSearch.splitViewId ?? null,
    routeThreadId,
    sidebarThreads,
    sidebarTreeThreads,
    sidebarThreadSummaryById,
    threadsHydrated,
  });
  useThreadActionShortcuts({
    enabled: !isOnSettings,
    keybindings,
    routeThreadId,
    activeSplitView,
    threadById: sidebarThreadSummaryById,
    terminalStateByThreadId,
    canSnooze: canSnoozeThread,
    onArchive: confirmAndArchiveThread,
    onSnooze: setSnoozeDialogThreadId,
    onMarkUnread: handleMarkThreadUnread,
  });
  const snoozedSidebarThreads = useMemo(
    () =>
      buildActivityViewModel({
        threads: activityNonGroupSidebarThreads,
        pinnedThreadIdSet,
      }).snoozed,
    [activityNonGroupSidebarThreads, pinnedThreadIdSet],
  );
  const draftThreadIdSet = useThreadIdsWithPendingDraft();
  // Keep background project-script scans and local-server polls off the
  // initial hydration frame so thread detail rendering finishes uncontested.
  const [projectRunDiscoveryReady, setProjectRunDiscoveryReady] = useState(false);
  useEffect(() => {
    if (!threadsHydrated || projectRunDiscoveryReady) return;
    const timeoutId = window.setTimeout(() => {
      setProjectRunDiscoveryReady(true);
    }, 500);
    return () => window.clearTimeout(timeoutId);
  }, [projectRunDiscoveryReady, threadsHydrated]);
  const {
    projectRunsByProjectId,
    projectRunServerByProjectId,
    projectRunDialogProjectId,
    projectRunDialogProject,
    projectRunDialogExistingRun,
    projectRunDialogCommandDraft,
    setProjectRunDialogCommandDraft,
    projectRunDialogCommandIsValid,
    openProjectRunDialog,
    closeProjectRunDialog,
    handleConfirmProjectRun,
    handleStopProjectRun,
    handleOpenProjectRunServer,
  } = useSidebarProjectRunController({
    projects,
    projectById,
    homeDir,
    chatWorkspaceRoot,
    deferDiscovery: !projectRunDiscoveryReady,
  });
  // Resolve the active thread's project for real threads AND not-yet-persisted draft threads.
  // Without the draft fallback, opening a fresh group chat (a draft at /$threadId) would drop
  // out of the Groups surface and snap the segmented picker back to Projects.
  const activeRouteProjectId = routeThreadId
    ? (sidebarThreadSummaryById[routeThreadId]?.projectId ??
      draftThreadsByThreadId[routeThreadId]?.projectId ??
      null)
    : null;
  const activeRouteProject = activeRouteProjectId
    ? (projectById.get(activeRouteProjectId) ?? null)
    : null;
  // A remote computer's Hubs routes and studio threads keep the Groups segment active.
  const workspaceSessions = useWorkspaceSessions();
  const remoteGroupActive = useMemo(() => {
    if (pathname !== "/remote") return false;
    const params = new URLSearchParams(activeWorkspaceSearch);
    const session = workspaceSessions.find(
      (entry) => entry.host.executionScope.environmentId === params.get("environment"),
    );
    const remotePath = params.get("path")?.split("?")[0];
    if (["/hubs", "/groups", "/studio"].includes(remotePath ?? "")) return true;
    const thread = session?.summary?.threads.find((entry) => `/${entry.id}` === remotePath);
    return (
      session?.summary?.projects.some(
        (project) => project.id === thread?.projectId && project.section === "studio",
      ) ?? false
    );
  }, [pathname, activeWorkspaceSearch, workspaceSessions]);
  // Use the list's validated containers and member index: a hub worker's projectId
  // points at its execution repo, which must not move its chat out of Hubs. A mate's task
  // is listed in its project (Hubs does not list mates), so it opens on the Chats surface.
  const isOnGroups =
    remoteGroupActive ||
    isOnGroupsRoute ||
    isGroupThreadRoute({
      threadId: routeThreadId,
      projectId: activeRouteProjectId,
      groupProjectIds: groupProjectIdSet,
      summariesByProjectId,
      mateProjectIds,
    });
  useEffect(() => {
    reconcileRailShell({
      pathname,
      onStudioSurface: isOnGroups,
      projectIds: threadsHydrated ? new Set(projects.map((project) => project.id)) : null,
    });
  }, [isOnGroups, pathname, projects, reconcileRailShell, threadsHydrated]);
  const ordinarySpaceProjects = useMemo(
    () =>
      projects.filter((project) =>
        isOrdinarySpaceProject(project, {
          homeDir,
          chatWorkspaceRoot,
          studioWorkspaceRoot,
          groupsWorkspaceRoot,
        }),
      ),
    [chatWorkspaceRoot, groupsWorkspaceRoot, homeDir, projects, studioWorkspaceRoot],
  );

  // Only one segment's pinned threads are ever rendered at a time, so derive a single
  // memo from the already-partitioned active list instead of computing both segments'
  // pinned lists on every render (hooks can't be conditional, but the inputs can be).
  const activeSpaceNonGroupSidebarTreeThreads = useMemo(
    () =>
      allProjects
        ? nonGroupSidebarTreeThreads
        : filterSidebarThreadsBySpace({
            threads: nonGroupSidebarTreeThreads,
            projectById,
            spaceId: activeSpaceId,
            paths: { homeDir, chatWorkspaceRoot, studioWorkspaceRoot, groupsWorkspaceRoot },
          }),
    [
      activeSpaceId,
      allProjects,
      chatWorkspaceRoot,
      groupsWorkspaceRoot,
      homeDir,
      nonGroupSidebarTreeThreads,
      projectById,
      studioWorkspaceRoot,
    ],
  );
  const pinnedThreads = useMemo(
    () =>
      getPinnedThreadsForSidebar(
        isOnGroups ? groupSidebarTreeThreads : activeSpaceNonGroupSidebarTreeThreads,
        pinnedThreadIds,
      ),
    [activeSpaceNonGroupSidebarTreeThreads, isOnGroups, pinnedThreadIds, groupSidebarTreeThreads],
  );
  // Rendering and keyboard navigation share the same visible pinned families.
  const visiblePinnedEntries = useMemo<SidebarProjectEntry[]>(() => {
    const pinnedEntry = (thread: SidebarThreadSummary): SidebarProjectEntry => ({
      kind: "thread",
      rowId: thread.id,
      thread,
    });
    if (!nestChildThreads || pinnedThreads.length === 0) {
      return pinnedThreads.map(pinnedEntry);
    }
    const pinned = new Set(pinnedThreadIds);
    const families = groupSidebarThreadFamilies(
      nestAgentCreatedThreadEntries(
        isOnGroups ? groupSidebarTreeThreads : activeSpaceNonGroupSidebarTreeThreads,
        collapsedChildParentIds,
        pinned,
      ),
    );
    const byRootId = new Map<ThreadId, SidebarProjectEntry[]>();
    for (const family of families) {
      const root = family[0];
      if (root && pinned.has(root.rowId)) {
        byRootId.set(root.rowId, family);
      }
    }
    return pinnedThreads.flatMap((thread) => byRootId.get(thread.id) ?? [pinnedEntry(thread)]);
  }, [
    activeSpaceNonGroupSidebarTreeThreads,
    collapsedChildParentIds,
    groupSidebarTreeThreads,
    isOnGroups,
    nestChildThreads,
    pinnedThreadIds,
    pinnedThreads,
  ]);
  const openPrLink = useCallback(
    (event: MouseEvent<HTMLElement>, prUrl: string) => {
      event.preventDefault();
      event.stopPropagation();

      const api = readNativeApi();
      if (!api) {
        toastManager.add({
          type: "error",
          title: t("git:linkOpeningIsUnavailable"),
        });
        return;
      }

      void api.shell.openExternal(prUrl).catch((error) => {
        toastManager.add({
          type: "error",
          title: t("git:toast_unableToOpenPrLink"),
          description:
            error instanceof Error ? error.message : t("common:proposedPlan_unknownError"),
        });
      });
    },
    [t],
  );
  const projectCwdById = useMemo(
    () => new Map(projects.map((project) => [project.id, project.cwd] as const)),
    [projects],
  );
  const projectByIdRef = useRef(projectById);
  useEffect(() => {
    projectByIdRef.current = projectById;
  }, [projectById]);
  const setOptimisticProjectPinned = useCallback((projectId: ProjectId, isPinned: boolean) => {
    optimisticPinnedStateByProjectIdRef.current.set(projectId, isPinned);
    setOptimisticPinnedStateByProjectId((current) => {
      if (current.get(projectId) === isPinned) {
        return current;
      }
      const next = new Map(current);
      next.set(projectId, isPinned);
      return next;
    });
  }, []);
  const clearOptimisticProjectPinned = useCallback((projectId: ProjectId) => {
    optimisticPinnedStateByProjectIdRef.current.delete(projectId);
    setOptimisticPinnedStateByProjectId((current) => {
      if (!current.has(projectId)) {
        return current;
      }
      const next = new Map(current);
      next.delete(projectId);
      return next;
    });
  }, []);
  const dispatchProjectPinnedState = useCallback(
    async (projectId: ProjectId, isPinned: boolean) => {
      const api = readNativeApi();
      if (!api) return;
      await api.orchestration.dispatchCommand({
        type: "project.meta.update",
        commandId: newCommandId(),
        projectId,
        isPinned,
      });
    },
    [],
  );
  const showProjectPinLimit = useCallback(() => {
    toastManager.add({
      type: "warning",
      title: t("workspace:toast_projectPinLimitReached"),
      description: t("workspace:youCanPinUpToProjects", { value0: MAX_PINNED_PROJECTS }),
    });
  }, [t]);
  const setProjectPinned = useCallback(
    async (projectId: ProjectId, isPinned: boolean) => {
      const api = readNativeApi();
      if (!api) return;
      const project = projectByIdRef.current.get(projectId);
      if (!project || project.kind !== "project") {
        return;
      }
      const requestVersion =
        (latestPinnedMutationVersionByProjectIdRef.current.get(projectId) ?? 0) + 1;
      latestPinnedMutationVersionByProjectIdRef.current.set(projectId, requestVersion);

      const pinsBefore = usePinnedProjectsStore.getState();
      setOptimisticProjectPinned(projectId, isPinned);
      if (isPinned) {
        const accepted = pinProjectLocally(projectId);
        if (!accepted) {
          clearOptimisticProjectPinned(projectId);
          showProjectPinLimit();
          return;
        }
      } else {
        unpinProject(projectId);
      }

      try {
        await dispatchProjectPinnedState(projectId, isPinned);
      } catch (error) {
        if (
          !isLatestPinnedProjectMutation({
            projectId,
            requestVersion,
            latestMutationVersionByProjectId: latestPinnedMutationVersionByProjectIdRef.current,
          })
        ) {
          return;
        }

        restoreProjectPin(projectId, pinsBefore);
        clearOptimisticProjectPinned(projectId);
        throw error;
      }
    },
    [
      clearOptimisticProjectPinned,
      dispatchProjectPinnedState,
      pinProjectLocally,
      restoreProjectPin,
      setOptimisticProjectPinned,
      unpinProject,
      showProjectPinLimit,
    ],
  );
  const toggleScopedProjectPin = useCallback(
    (target: { projectId: ProjectId } | { checkout: string }) => {
      const local = usePinnedProjectsStore.getState();
      const remote = useRemoteProjectSpacesStore.getState();
      const localPins = local.pinnedBySpace[spaceKey(activeSpaceId)] ?? [];
      const pinned =
        "projectId" in target
          ? localPins.includes(target.projectId)
          : remote.pinnedSpaceByCheckout[target.checkout] === activeSpaceId;
      if (!pinned) {
        let count = localPins.length;
        for (const session of workspaceSessions) {
          const environmentId = session.host.executionScope.environmentId;
          for (const project of session.summary?.projects ?? []) {
            const key = checkoutKey({ environmentId, projectId: project.id });
            if (remote.pinnedSpaceByCheckout[key] === activeSpaceId) count++;
          }
        }
        if (count >= MAX_PINNED_PROJECTS) return showProjectPinLimit();
      }
      if ("projectId" in target) {
        local.toggleSpaceProjectPin(activeSpaceId, target.projectId);
      } else {
        remote.togglePin(target.checkout, activeSpaceId);
      }
    },
    [activeSpaceId, showProjectPinLimit, workspaceSessions],
  );
  const toggleProjectPinned = useCallback(
    (projectId: ProjectId) => {
      if (!allProjects) {
        const project = projectByIdRef.current.get(projectId);
        if (!project || (project.spaceId ?? null) !== activeSpaceId) return;
        toggleScopedProjectPin({ projectId });
        return;
      }
      const optimisticPinned = optimisticPinnedStateByProjectIdRef.current.get(projectId);
      const pinnedState = usePinnedProjectsStore.getState();
      const locallyPinned =
        pinnedState.pinnedProjectIds.includes(projectId) ||
        Object.values(pinnedState.pinnedBySpace).some((pins) => pins.includes(projectId));
      const serverPinned = projectByIdRef.current.get(projectId)?.isPinned === true;
      const isPinned = optimisticPinned ?? (locallyPinned || serverPinned);
      void setProjectPinned(projectId, !isPinned).catch((error) => {
        console.error("Failed to update pinned project state", {
          projectId,
          error,
        });
        toastManager.add({
          type: "error",
          title: isPinned
            ? t("workspace:toast_unableToUnpinProject")
            : t("workspace:toast_unableToPinProject"),
          description: error instanceof Error ? error.message : undefined,
        });
      });
    },
    [activeSpaceId, allProjects, setProjectPinned, toggleScopedProjectPin, t],
  );
  useEffect(() => {
    if (optimisticPinnedStateByProjectId.size === 0) {
      return;
    }

    const serverPinnedStateByProjectId = new Map(
      projects.map((project) => [project.id, project.isPinned === true] as const),
    );
    // Reconciliation drops optimistic entries the server has confirmed while syncing
    // the mirror ref. Deferring the setState off render (async is allowed) leaves the
    // derived pinned lists unchanged, since a confirmed entry is redundant either way.
    const settle = window.setTimeout(() => {
      // The ref mirrors the state map, so settle it here rather than inside the pure updater.
      const settledMirrorIds = reconcileOptimisticPinState({
        optimisticPinnedStateById: optimisticPinnedStateByProjectIdRef.current,
        serverPinnedStateById: serverPinnedStateByProjectId,
      }).settledIds;
      for (const projectId of settledMirrorIds) {
        optimisticPinnedStateByProjectIdRef.current.delete(projectId);
      }
      setOptimisticPinnedStateByProjectId(
        (current) =>
          reconcileOptimisticPinState({
            optimisticPinnedStateById: current,
            serverPinnedStateById: serverPinnedStateByProjectId,
          }).optimisticPinnedStateById,
      );
    }, 0);
    return () => window.clearTimeout(settle);
  }, [optimisticPinnedStateByProjectId, projects]);
  const focusMostRecentThreadForProject = useCallback(
    (projectId: ProjectId) => {
      // Only navigate to threads the sidebar actually shows — focusing a hidden
      // automation-run thread would select a row the user can't see.
      const latestThread = sortThreadsForSidebar(
        displaySidebarThreads.filter(
          (thread) =>
            thread.projectId === projectId &&
            isSidebarThreadVisible(thread, { hideAutomationRunThreads }),
        ),
        appSettings.sidebarThreadSortOrder,
        { attentionFirst: appSettings.sidebarThreadAttentionFirst },
      )[0];
      if (!latestThread) return;

      void navigate({
        to: "/$threadId",
        params: { threadId: latestThread.id },
      });
    },
    [
      appSettings.sidebarThreadAttentionFirst,
      appSettings.sidebarThreadSortOrder,
      displaySidebarThreads,
      hideAutomationRunThreads,
      navigate,
    ],
  );

  const openOrCreateProjectThreadFromSnapshot = useCallback(
    async (projectId: ProjectId, snapshot: OrchestrationShellSnapshot): Promise<boolean> => {
      // The store may already contain events newer than this response. Rank
      // each candidate from its coherent normalized summary, including visits.
      const summaries = useStore.getState().sidebarThreadSummaryById;
      const latestThread = sortThreadsForSidebar(
        snapshot.threads
          .flatMap((thread) => {
            const summary = summaries[thread.id];
            return summary ? [summary] : [];
          })
          .filter(
            (thread) =>
              thread.projectId === projectId &&
              !thread.parentThreadId &&
              (thread.archivedAt ?? null) === null &&
              thread.snoozedUntil == null &&
              !isSidechatThread(thread),
          ),
        appSettings.sidebarThreadSortOrder,
        { attentionFirst: appSettings.sidebarThreadAttentionFirst },
      )[0];
      if (latestThread) {
        await navigate({
          to: "/$threadId",
          params: { threadId: latestThread.id },
        });
        return true;
      }

      return (await handleNewThread(projectId).catch(() => null)) !== null;
    },
    [
      appSettings.sidebarThreadAttentionFirst,
      appSettings.sidebarThreadSortOrder,
      handleNewThread,
      navigate,
    ],
  );

  const openExistingProjectFromSnapshot = useCallback(
    async (projectId: ProjectId, snapshot: OrchestrationShellSnapshot): Promise<boolean> => {
      const existingProject =
        snapshot.projects.find((candidate) => candidate.id === projectId) ?? null;
      if (!existingProject) {
        return false;
      }

      // The store may already contain events newer than this response. Rank
      // each candidate from its coherent normalized summary, including visits.
      const summaries = useStore.getState().sidebarThreadSummaryById;
      const latestThread = sortThreadsForSidebar(
        snapshot.threads
          .flatMap((thread) => {
            const summary = summaries[thread.id];
            return summary ? [summary] : [];
          })
          .filter(
            (thread) =>
              thread.projectId === projectId &&
              !thread.parentThreadId &&
              (thread.archivedAt ?? null) === null &&
              thread.snoozedUntil == null,
          ),
        appSettings.sidebarThreadSortOrder,
        { attentionFirst: appSettings.sidebarThreadAttentionFirst },
      )[0];
      if (latestThread) {
        await navigate({
          to: "/$threadId",
          params: { threadId: latestThread.id },
        });
        return true;
      }

      setProjectExpanded(projectId, true);
      return (await handleNewThread(projectId).catch(() => null)) !== null;
    },
    [
      appSettings.sidebarThreadAttentionFirst,
      appSettings.sidebarThreadSortOrder,
      handleNewThread,
      navigate,
      setProjectExpanded,
    ],
  );

  // Poll the server read model briefly after project.create so we only recover from fresh state.
  const waitForProjectInSnapshot = useCallback(
    async (
      api: NonNullable<ReturnType<typeof readNativeApi>>,
      projectId: ProjectId,
      workspaceRoot?: string,
    ): Promise<{
      project: OrchestrationShellSnapshot["projects"][number] | null;
      snapshot: OrchestrationShellSnapshot | null;
    }> =>
      waitForRecoverableProjectInReadModel({
        projectId,
        ...(workspaceRoot ? { workspaceRoot } : {}),
        loadSnapshot: () => api.orchestration.getShellSnapshot().catch(() => null),
        maxAttempts: ADD_PROJECT_SNAPSHOT_CATCH_UP_MAX_ATTEMPTS,
        delayMs: ADD_PROJECT_SNAPSHOT_CATCH_UP_DELAY_MS,
      }),
    [],
  );

  const waitForProjectWorkspaceRootInSnapshot = useCallback(
    async (
      api: NonNullable<ReturnType<typeof readNativeApi>>,
      workspaceRoot: string,
    ): Promise<{
      project: OrchestrationShellSnapshot["projects"][number] | null;
      snapshot: OrchestrationShellSnapshot | null;
    }> =>
      waitForRecoverableProjectInReadModel({
        workspaceRoot,
        loadSnapshot: () => api.orchestration.getShellSnapshot().catch(() => null),
        maxAttempts: ADD_PROJECT_SNAPSHOT_CATCH_UP_MAX_ATTEMPTS,
        delayMs: ADD_PROJECT_SNAPSHOT_CATCH_UP_DELAY_MS,
      }),
    [],
  );

  // Keep add-project recovery on the same fresh-snapshot path for create, duplicate, and existing-project flows.
  const recoverExistingProjectFromServer = useCallback(
    async (
      api: NonNullable<ReturnType<typeof readNativeApi>>,
      projectId: ProjectId,
    ): Promise<boolean> => {
      const { project, snapshot } = await waitForProjectInSnapshot(api, projectId);
      if (snapshot) {
        syncServerShellSnapshot(snapshot);
      }
      if (!project || !snapshot) {
        return false;
      }

      return openExistingProjectFromSnapshot(project.id, snapshot);
    },
    [openExistingProjectFromSnapshot, syncServerShellSnapshot, waitForProjectInSnapshot],
  );

  const recoverExistingProjectByWorkspaceRootFromServer = useCallback(
    async (
      api: NonNullable<ReturnType<typeof readNativeApi>>,
      workspaceRoot: string,
    ): Promise<boolean> => {
      const { project, snapshot } = await waitForProjectWorkspaceRootInSnapshot(api, workspaceRoot);
      if (snapshot) {
        syncServerShellSnapshot(snapshot);
      }
      if (!project || !snapshot) {
        return false;
      }

      return openExistingProjectFromSnapshot(project.id, snapshot);
    },
    [
      openExistingProjectFromSnapshot,
      syncServerShellSnapshot,
      waitForProjectWorkspaceRootInSnapshot,
    ],
  );

  const handleOpenProjectFromSearch = useCallback(
    (projectId: string) => {
      const typedProjectId = ProjectId.makeUnsafe(projectId);
      // Match focusMostRecentThreadForProject's visibility filter: if a project's only
      // threads are hidden automation runs, fall through to creating a fresh thread
      // instead of focusing nothing.
      const hasProjectThread = sidebarThreads.some(
        (thread) =>
          thread.projectId === typedProjectId &&
          isSidebarThreadVisible(thread, { hideAutomationRunThreads }),
      );
      if (hasProjectThread) {
        focusMostRecentThreadForProject(typedProjectId);
        return;
      }

      void handleNewThread(typedProjectId);
    },
    [focusMostRecentThreadForProject, handleNewThread, hideAutomationRunThreads, sidebarThreads],
  );

  useEffect(() => {
    if (!threadsHydrated) return;
    const open = (ref: CheckoutRef | null) => {
      if (!ref || ref.environmentId !== readExecutionContext()?.execution.environmentId) return;
      if (!projects.some((project) => project.id === ref.projectId)) {
        toastManager.add({
          type: "error",
          title: "This checkout is no longer available on this computer",
        });
        return;
      }
      handleOpenProjectFromSearch(ref.projectId);
    };
    const listener = (event: Event) => open((event as CustomEvent<CheckoutRef>).detail);
    window.addEventListener(CATALOG_OPEN_EVENT, listener);
    return () => {
      window.removeEventListener(CATALOG_OPEN_EVENT, listener);
    };
  }, [threadsHydrated, projects, handleOpenProjectFromSearch]);

  // Shared resolver behind resolveBackToGroupsTarget/resolveBackToThreadsTarget (and the
  // settings-back path below) — differs only in which segment's thread list and draft ids are
  // passed in.
  const resolveBackTargetForThreads = useCallback(
    (threads: readonly SidebarThreadSummary[], extraAvailableThreadIds?: ReadonlySet<string>) => {
      const latestThread =
        sortThreadsForSidebar(threads, appSettings.sidebarThreadSortOrder, {
          attentionFirst: appSettings.sidebarThreadAttentionFirst,
        })[0] ?? null;
      const availableThreadIds = new Set<string>(threads.map((thread) => thread.id));
      if (extraAvailableThreadIds) {
        for (const threadId of extraAvailableThreadIds) {
          availableThreadIds.add(threadId);
        }
      }
      return resolveSettingsBackTarget({
        lastThreadRoute,
        availableThreadIds,
        availableSplitViewIds: new Set(
          Object.keys(splitViewsById).filter((splitViewId) => splitViewsById[splitViewId]),
        ),
        latestThreadId: latestThread?.id ?? null,
      });
    },
    [
      appSettings.sidebarThreadAttentionFirst,
      appSettings.sidebarThreadSortOrder,
      lastThreadRoute,
      splitViewsById,
    ],
  );

  // Fresh unsent chats have a route id but no persisted sidebar summary yet. Keep those draft
  // routes valid return targets — scoped to whichever segment the draft's project belongs to —
  // for both the settings back button and the segment switcher.
  const groupDraftThreadIds = useMemo(() => {
    const draftThreadIds = new Set<string>();
    for (const [threadId, draft] of Object.entries(draftThreadsByThreadId)) {
      if (groupProjectIdSet.has(draft.projectId)) {
        draftThreadIds.add(threadId);
      }
    }
    return draftThreadIds;
  }, [draftThreadsByThreadId, groupProjectIdSet]);
  const nonGroupDraftThreadIds = useMemo(() => {
    const draftThreadIds = new Set<string>();
    for (const [threadId, draft] of Object.entries(draftThreadsByThreadId)) {
      if (!groupProjectIdSet.has(draft.projectId)) {
        draftThreadIds.add(threadId);
      }
    }
    return draftThreadIds;
  }, [draftThreadsByThreadId, groupProjectIdSet]);

  // Where the Groups segment lands, resolved directly (remembered Groups route, else the latest
  // group chat) instead of bouncing through the "/hubs" splash route — that extra hop +
  // async redirect is what made the segment switch feel sluggish. Mirrors
  // resolveBackToThreadsTarget so both segments restore the thread you were last on.
  // Archived chats are excluded, matching the /hubs landing: the sidebar hides them, so
  // neither the segment switch nor settings back may resurrect one.
  const activeGroupSidebarThreads = useMemo(
    () => groupSidebarThreads.filter((thread) => (thread.archivedAt ?? null) === null),
    [groupSidebarThreads],
  );
  const resolveBackToGroupsTarget = useCallback(
    () => resolveBackTargetForThreads(activeGroupSidebarThreads, groupDraftThreadIds),
    [activeGroupSidebarThreads, resolveBackTargetForThreads, groupDraftThreadIds],
  );

  const resolveBackToThreadsTarget = useCallback(
    () => resolveBackTargetForThreads(visibleNonGroupSidebarThreads, nonGroupDraftThreadIds),
    [nonGroupDraftThreadIds, resolveBackTargetForThreads, visibleNonGroupSidebarThreads],
  );

  // Navigates to a resolved settings-back / segment-switch target. Returns whether it navigated
  // to a thread so callers can fall back to creating a fresh chat/home route otherwise.
  const navigateToBackTarget = useCallback(
    (target: SettingsBackTarget) => {
      if (target.kind !== "thread") {
        return false;
      }
      // The route swap re-renders the whole sidebar surface plus the destination
      // ChatView in one go; run it as a transition so urgent click feedback (the
      // segmented picker's optimistic thumb) paints first instead of freezing
      // until the heavy render commits.
      startTransition(() => {
        void navigate({
          to: "/$threadId",
          params: { threadId: ThreadId.makeUnsafe(target.threadId) },
          search: () => ({
            splitViewId: target.splitViewId,
          }),
        });
      });
      return true;
    },
    [navigate],
  );

  // Settings is reachable from either segment (Threads or Groups) and from routes outside the
  // sidebar entirely (see EnvironmentPanel, __root, etc.), so we can't infer "which segment was
  // active" from the route once we're already on /settings. Instead we remember the last active
  // segment continuously (mirrors the lastThreadRoute tracking below) and use that on the way
  // back. This keeps the back button from bouncing across segments when the remembered thread
  // route is stale (e.g. its thread was deleted): the segment-scoped resolver falls back to that
  // *same* segment's latest thread instead of the globally most-recent thread.
  const lastActiveSidebarSegmentRef = useRef<"groups" | "threads">("threads");
  useEffect(() => {
    if (isOnSettings) {
      return;
    }
    lastActiveSidebarSegmentRef.current = isOnGroups ? "groups" : "threads";
  }, [isOnSettings, isOnGroups]);

  // Shared Groups fallback: the /hubs index route restores the last group thread or shows
  // the Groups empty state, so landing there is the no-implicit-creation fallback.
  const openGroupChatFallback = useCallback(() => {
    void navigate({ to: "/hubs" });
  }, [navigate]);

  const handleSidebarViewChange = useCallback(
    (view: SidebarView) => {
      if (view === "groups") {
        // Remembered route first — it already treats stored group drafts as valid targets
        // (resolveBackToGroupsTarget includes groupDraftThreadIds), so switching back to Groups
        // returns to the thread you were on, not an old empty draft.
        if (navigateToBackTarget(resolveBackToGroupsTarget())) {
          return;
        }
        openGroupChatFallback();
        return;
      }

      if (navigateToBackTarget(resolveBackToThreadsTarget())) {
        return;
      }

      // Reuse the stored home-chat draft when one exists (same as the "New chat"
      // button) so switching back to the Chats view never destroys an in-progress
      // draft; only mint a fresh draft when there is nothing to resume.
      void handleNewChat();
    },
    [
      handleNewChat,
      navigateToBackTarget,
      openGroupChatFallback,
      resolveBackToGroupsTarget,
      resolveBackToThreadsTarget,
    ],
  );

  // The `/hubs` route owns the hidden-section redirect (a hidden Groups tab
  // also hides the section surface only) — the sidebar must not bounce group
  // threads opened from search, split view, or a link while the tab is hidden.
  useEffect(() => {
    // Persisted paths make homeDir truthy
    // immediately on reload, well before the first shell snapshot arrives.
    if (!threadsHydrated || !homeDir) {
      return;
    }
    prewarmHomeChatProject({ homeDir, chatWorkspaceRoot });
  }, [chatWorkspaceRoot, homeDir, threadsHydrated]);
  // Opens a fresh home-chat draft directly on the draft thread route so the first send
  // does not need a second route swap from "/" to "/$threadId".
  const handleCreateHomeChat = useCallback(async () => {
    // Reuse the stored home-chat draft thread when one exists (matching the
    // project "New thread" button), so a draft typed in a new chat survives
    // switching to another thread and back. Only mint a fresh draft when there
    // is no stored draft to resume.
    await handleNewChat();
  }, [handleNewChat]);

  const addProjectFromPath = useCallback(
    async (
      rawCwd: string,
      options: {
        name?: string;
        createIfMissing?: boolean;
        spaceId?: SpaceId | null;
        additionalFolders?: ReadonlyArray<string>;
      } = {},
    ) => {
      const cwd = rawCwd.trim();
      if (!cwd) {
        throw new Error("Project folder path is empty.");
      }
      const api = readNativeApi();
      if (!api) {
        throw new Error("The app server is unavailable.");
      }

      // The flow lives in a nested function that the exclusive lock helper merely awaits: React
      // Compiler's BuildHIR cannot lower a `throw` or a value block (`?.`, `??`, ternary,
      // conditional spread) that sits directly inside a try block, and a single one of them
      // makes the entire Sidebar bail out of compilation — silently, since `panicThreshold`
      // is unset. Nested function bodies are lowered separately and are unaffected, and the
      // catch below still sees every rejection. See Sidebar.compiler.test.ts.
      const additionalFolders = options.additionalFolders ?? [];
      const runAddProject = async () => {
        const existing = findWorkspaceRootMatch(projects, cwd, (project) => project.cwd);
        // A multi-folder project never reopens an existing one: that would drop its extra
        // folders. The create below reports the conflict instead.
        const existingRecovery = await recoverExistingAddProjectTarget({
          existingProjectId: additionalFolders.length > 0 ? undefined : existing?.id,
          workspaceRoot: cwd,
          recoverByProjectId: (projectId) => recoverExistingProjectFromServer(api, projectId),
          recoverByWorkspaceRoot: (workspaceRoot) =>
            recoverExistingProjectByWorkspaceRootFromServer(api, workspaceRoot),
        });
        if (existingRecovery === "recovered") {
          return;
        }
        if (existing) {
          // Local project state can briefly outlive a server-side project.deleted event.
          // Continue to project.create so re-adding the folder revives it instead of opening a dead shell.
        }

        const creationResult = await createOrRecoverProjectFromPath({
          api,
          workspaceRoot: cwd,
          ...(options.name ? { name: options.name } : {}),
          ...(additionalFolders.length > 0 ? { additionalFolders } : {}),
          ...(options.createIfMissing === undefined
            ? {}
            : { createIfMissing: options.createIfMissing }),
          ...(options.spaceId === undefined ? {} : { spaceId: options.spaceId }),
          newChatDefault,
          loadSnapshot: () => api.orchestration.getShellSnapshot().catch(() => null),
          maxAttempts: ADD_PROJECT_SNAPSHOT_CATCH_UP_MAX_ATTEMPTS,
          delayMs: ADD_PROJECT_SNAPSHOT_CATCH_UP_DELAY_MS,
        });
        if (creationResult.snapshot) {
          syncServerShellSnapshot(creationResult.snapshot);
        }
        if (creationResult.project && creationResult.snapshot) {
          const recovered = creationResult.created
            ? await openOrCreateProjectThreadFromSnapshot(
                creationResult.project.id,
                creationResult.snapshot,
              )
            : await openExistingProjectFromSnapshot(
                creationResult.project.id,
                creationResult.snapshot,
              );
          if (recovered) {
            return;
          }
          if (creationResult.created) {
            // The opener's draft navigation was superseded; retrying here
            // would override the user's newer route.
            throw new Error("Project creation was superseded before its chat opened.");
          }
        }

        if (!creationResult.created) {
          const recovered = await recoverExistingProjectFromServer(api, creationResult.projectId);
          if (recovered) {
            return;
          }
          throw new Error(PROJECT_CREATE_EXISTING_SYNC_ERROR);
        }

        // The command already committed successfully at this point. If the projection
        // snapshot is just slow to catch up, continue with the local new-thread flow
        // instead of surfacing a false-negative sidebar sync error.
        setProjectExpanded(creationResult.projectId, true);
        const threadId = await handleNewThread(creationResult.projectId).catch(() => null);
        if (!threadId) {
          throw new Error("Project creation was superseded before its chat opened.");
        }
      };

      await runExclusiveProjectAddition(projectAdditionLockRef, runAddProject);
    },
    [
      handleNewThread,
      newChatDefault,
      projects,
      recoverExistingProjectFromServer,
      recoverExistingProjectByWorkspaceRootFromServer,
      openOrCreateProjectThreadFromSnapshot,
      openExistingProjectFromSnapshot,
      setProjectExpanded,
      syncServerShellSnapshot,
    ],
  );

  const handleStartAddProject = useCallback(() => {
    setCreateProjectDialogOpen(true);
  }, [setCreateProjectDialogOpen]);

  const activeSpaceProjects = useMemo(
    () =>
      allProjects
        ? ordinarySpaceProjects
        : ordinarySpaceProjects.filter((project) => (project.spaceId ?? null) === activeSpaceId),
    [activeSpaceId, allProjects, ordinarySpaceProjects],
  );
  const currentProjectShortcutTargetId = useMemo(
    () => resolveCurrentProjectTargetId(activeSpaceProjects, focusedProjectId),
    [activeSpaceProjects, focusedProjectId],
  );
  const latestUsableProjectId = useMemo(
    () =>
      resolveLatestProjectTargetIdWithFallback(
        activeSpaceProjects,
        latestProjectId,
        projectLastActivityAt,
      ),
    [activeSpaceProjects, latestProjectId, projectLastActivityAt],
  );
  const primaryNewThreadTarget = useMemo(
    () =>
      resolveNewThreadTarget({
        currentProjectId: currentProjectShortcutTargetId,
        latestUsableProjectId,
      }),
    [currentProjectShortcutTargetId, latestUsableProjectId],
  );

  // Warm model discovery before ChatView mounts so new-thread composers skip
  // the "Loading models" skeleton when React Query already has a fresh cache hit.
  const prefetchModelsForProjectNewThread = useCallback(
    (projectId: ProjectId, options?: { includeDroid?: boolean; passive?: boolean }) => {
      const project = projects.find((candidate) => candidate.id === projectId);
      if (!project) {
        return;
      }

      const draftStore = useComposerDraftStore.getState();
      const draftThread = draftStore.getDraftThreadByProjectId(projectId, "chat");
      const draftComposer = draftThread
        ? (draftStore.draftsByThreadId[draftThread.threadId] ?? null)
        : null;
      prefetchModelsForNewThread(queryClient, {
        settings: appSettings,
        newChatDefault,
        serverSettings: serverSettings ?? null,
        hiddenProviders: appSettings.hiddenProviders,
        draftActiveProvider: draftComposer?.activeProvider ?? null,
        stickyActiveProvider: draftStore.stickyActiveProvider,
        projectDefaultProvider: project.defaultModelSelection?.provider ?? null,
        projectCwd: project.cwd,
        draftWorktreePath: draftThread?.worktreePath ?? null,
        serverCwd,
        // Match new-thread bootstrap: preserve existing drafts and apply project
        // preferences only when creating a fresh one.
        envMode:
          draftThread?.envMode ??
          useProjectEnvironmentStore.getState().envModeByProjectId[projectId] ??
          appSettings.defaultThreadEnvMode,
        providerStatuses,
        statusesReconciled: hasReconciledServerProviderStatuses(queryClient),
        providerOrder: appSettings.providerOrder,
        includeDroid: options?.includeDroid === true,
        passive: options?.passive === true,
      });
    },
    [
      appSettings,
      newChatDefault,
      projects,
      providerStatuses,
      queryClient,
      serverCwd,
      serverSettings,
    ],
  );

  const prefetchModelsForPrimaryNewThread = useCallback(() => {
    if (!primaryNewThreadTarget) {
      return;
    }
    // Idle hover/focus must not spin Droid's expensive per-model ACP discovery;
    // only explicit new-thread intent (the click path below) warms Droid.
    prefetchModelsForProjectNewThread(primaryNewThreadTarget.projectId, {
      passive: true,
    });
  }, [prefetchModelsForProjectNewThread, primaryNewThreadTarget]);

  useEffect(() => {
    if (!primaryNewThreadTarget) {
      return;
    }
    // Opening a thread changes this target. Warming every provider here started
    // their CLIs and servers for a new thread nobody asked for.
    prefetchModelsForProjectNewThread(primaryNewThreadTarget.projectId, {
      passive: true,
    });
  }, [prefetchModelsForProjectNewThread, primaryNewThreadTarget]);

  const handlePrimaryNewThread = useCallback(() => {
    if (pathname === "/remote") {
      const environmentId = new URLSearchParams(activeWorkspaceSearch).get("environment");
      const session = workspaceSessions.find(
        (entry) => entry.host.executionScope.environmentId === environmentId,
      );
      const navigation = session && readAvailableWorkspaceNavigation(session);
      if (!session || !navigation) {
        toastManager.add({
          type: "error",
          title: "Could not create chat",
          description: "Reconnect this computer before creating a chat.",
        });
        return;
      }
      void navigation
        .newChat(session.summary?.activeProjectId)
        .then((path) => openWorkspacePath(session, path))
        .catch((error: unknown) =>
          toastManager.add({
            type: "error",
            title: "Could not create chat",
            description: error instanceof Error ? error.message : "Try again.",
          }),
        );
      return;
    }
    const liveState = useStore.getState();
    // Hydration can change between rendering this button and handling its click.
    // Wait before warming models or treating an empty snapshot as no projects.
    if (!liveState.threadsHydrated) {
      return;
    }
    const liveTarget =
      primaryNewThreadTarget &&
      liveState.projects.some((project) => project.id === primaryNewThreadTarget.projectId)
        ? primaryNewThreadTarget
        : null;
    if (liveTarget) {
      prefetchModelsForProjectNewThread(liveTarget.projectId, { includeDroid: true });
      void handleNewThread(liveTarget.projectId);
      return;
    }

    handleStartAddProject();
  }, [
    pathname,
    activeWorkspaceSearch,
    workspaceSessions,
    handleNewThread,
    handleStartAddProject,
    prefetchModelsForProjectNewThread,
    primaryNewThreadTarget,
  ]);

  const handleImportThread = useCallback(
    async (target: ThreadImportTarget, externalId: string) => {
      const api = readNativeApi();
      if (!api) {
        throw new Error("The app server is unavailable.");
      }

      const { provider, instanceId } = target;
      // Codex and Claude Code chats are imported through the palette's project-import
      // lookup (ImportChatPanel); this legacy route serves the other agents only.
      if (provider === "codex" || provider === "claudeAgent") {
        throw new Error("Codex and Claude Code chats are imported through project import.");
      }

      if (!currentProjectShortcutTargetId) {
        throw new Error("Add a project before importing a thread.");
      }

      const activeProject = projects.find(
        (project) => project.id === currentProjectShortcutTargetId,
      );
      if (!activeProject) {
        throw new Error("The target project could not be resolved.");
      }

      const providerDefaultModel = getDefaultModel(provider);
      let modelSelection =
        activeProject.defaultModelSelection?.provider === provider &&
        activeProject.defaultModelSelection.instanceId === instanceId
          ? activeProject.defaultModelSelection
          : providerDefaultModel
            ? {
                provider,
                instanceId,
                model: providerDefaultModel,
              }
            : null;
      if (!modelSelection && provider === "omp") {
        // OMP has no static default model; the imported session's own last-used
        // model wins server-side during import. The thread record still needs a
        // catalog-valid placeholder selection.
        const catalog = await queryClient
          .fetchQuery(
            providerModelsQueryOptions({
              provider: "omp",
              instanceId,
              cwd: activeProject.cwd,
            }),
          )
          .catch(() => null);
        const fallbackModel = catalog?.models[0]?.slug;
        modelSelection = fallbackModel
          ? {
              provider: "omp",
              instanceId,
              model: fallbackModel,
            }
          : null;
      }
      if (!modelSelection) {
        throw new Error(
          provider === "omp"
            ? "No Oh My Pi models are discovered yet; configure an OMP provider before importing."
            : `Select a ${PROVIDER_DISPLAY_NAMES[provider]} model before importing.`,
        );
      }
      const threadId = newThreadId();
      const createdAt = new Date().toISOString();
      const trimmedExternalId = externalId.trim();
      const suffix = trimmedExternalId.slice(-8);
      const title =
        provider === "cursor"
          ? t("workspace:importedCursorSession", { value0: suffix ? ` ${suffix}` : "" })
          : provider === "droid"
            ? t("workspace:importedDroidSession", { value0: suffix ? ` ${suffix}` : "" })
            : provider === "opencode"
              ? t("workspace:importedOpenCodeSession", { value0: suffix ? ` ${suffix}` : "" })
              : t("workspace:importedOhMyPiSession", { value0: suffix ? ` ${suffix}` : "" });
      let createdThread = false;

      try {
        await api.orchestration.dispatchCommand({
          type: "thread.create",
          commandId: newCommandId(),
          threadId,
          projectId: activeProject.id,
          title,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          envMode: resolveSidebarNewThreadEnvMode({
            defaultEnvMode: appSettings.defaultThreadEnvMode,
          }),
          branch: null,
          worktreePath: null,
          createdAt,
        });
        createdThread = true;

        await api.orchestration.importThread({
          threadId,
          externalId: trimmedExternalId,
        });

        await navigate({
          to: "/$threadId",
          params: { threadId },
        });
      } catch (error) {
        if (createdThread) {
          await api.orchestration
            .dispatchCommand({
              type: "thread.delete",
              commandId: newCommandId(),
              threadId,
            })
            .catch(() => undefined);
        }
        throw error;
      }
    },
    [
      appSettings.defaultThreadEnvMode,
      currentProjectShortcutTargetId,
      navigate,
      projects,
      queryClient,
      t,
    ],
  );

  const commitRename = useCallback(
    async (threadId: ThreadId, newTitle: string, originalTitle: string) => {
      const outcome = await dispatchThreadRename({
        threadId,
        newTitle,
        unchangedTitles: [originalTitle],
      }).catch((error) => {
        toastManager.add({
          type: "error",
          title: t("chat:toast_failedToRenameThread"),
          description:
            error instanceof Error ? error.message : t("common:proposedPlan_unknownError"),
        });
        return null;
      });

      if (outcome === "empty") {
        toastManager.add({
          type: "warning",
          title: t("chat:toast_threadTitleCannotBeEmpty"),
        });
      }
    },
    [t],
  );

  const openRenameThreadDialog = useCallback(
    (threadId: ThreadId) => {
      setRenameDialogThreadId(threadId);
    },
    [setRenameDialogThreadId],
  );

  const handleThreadRenamePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>, threadId: ThreadId) => {
      if (event.pointerType !== "touch" && event.pointerType !== "pen") {
        return;
      }

      const previousTap = lastThreadRenameTapRef.current;
      const currentTapTimestamp = event.timeStamp;
      if (
        previousTap &&
        previousTap.threadId === threadId &&
        currentTapTimestamp - previousTap.timestamp <= 320
      ) {
        event.preventDefault();
        event.stopPropagation();
        lastThreadRenameTapRef.current = null;
        openRenameThreadDialog(threadId);
        return;
      }

      lastThreadRenameTapRef.current = {
        threadId,
        timestamp: currentTapTimestamp,
      };
    },
    [openRenameThreadDialog],
  );

  const { prewarmThreadDetail: prewarmThreadDetailForIntent, prewarmThreadDetailForActivation } =
    useThreadDetailPrewarm();
  const hoverPrewarmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelHoverPrewarm = useCallback(() => {
    if (hoverPrewarmTimerRef.current !== null) {
      clearTimeout(hoverPrewarmTimerRef.current);
      hoverPrewarmTimerRef.current = null;
    }
  }, []);
  useEffect(() => cancelHoverPrewarm, [cancelHoverPrewarm]);

  const scheduleThreadHoverPrewarm = useCallback(
    (threadId: ThreadId) => {
      cancelHoverPrewarm();
      if (threadId === activeSidebarThreadId) {
        return;
      }
      if (hasThreadDetailResumeCursor(threadId)) {
        prewarmThreadDetailForIntent(threadId);
        return;
      }
      // Short dwell guard: rapid mouse sweeps across the sidebar fire zero
      // requests, while pausing briefly before clicking warms the cold thread
      // before pointerDown even happens.
      hoverPrewarmTimerRef.current = setTimeout(() => {
        hoverPrewarmTimerRef.current = null;
        prewarmThreadDetailForActivation(threadId);
      }, 120);
    },
    [
      activeSidebarThreadId,
      cancelHoverPrewarm,
      prewarmThreadDetailForActivation,
      prewarmThreadDetailForIntent,
    ],
  );

  const primeThreadActivation = useCallback(
    (event: ReactPointerEvent<HTMLElement>, threadId: ThreadId) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      cancelHoverPrewarm();
      prewarmThreadDetailForActivation(threadId);
      setOptimisticActiveThreadId(threadId);
    },
    [cancelHoverPrewarm, prewarmThreadDetailForActivation, setOptimisticActiveThreadId],
  );

  // Segment-switch counterpart of primeThreadActivation: hovering/clicking a
  // segment resolves the thread the switch will land on and opens its detail
  // subscription early, so the destination transcript is warm instead of popping
  // in after a subscribe round-trip once the route has already swapped.
  const prewarmSidebarViewTarget = useCallback(
    (view: SidebarView) => {
      if (view !== "groups" && view !== "threads") {
        return;
      }
      const target = view === "groups" ? resolveBackToGroupsTarget() : resolveBackToThreadsTarget();
      if (target.kind === "thread") {
        prewarmThreadDetailForActivation(ThreadId.makeUnsafe(target.threadId));
      }
    },
    [prewarmThreadDetailForActivation, resolveBackToGroupsTarget, resolveBackToThreadsTarget],
  );

  const copyThreadIdToClipboard = useCopyThreadIdToClipboard();
  const copyPathToClipboard = useCopyPathToClipboard();
  const handoffThread = useCallback(
    async (thread: Thread, target: ThreadHandoffTarget) => {
      try {
        await createThreadHandoff(thread, target.provider, target.instanceId);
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
    },
    [createThreadHandoff, t],
  );

  const continueHandoffInThread = useCallback(
    async (thread: Thread, target: ThreadHandoffTarget) => {
      try {
        await continueThreadHandoff(thread, target.provider, target.instanceId);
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
    },
    [continueThreadHandoff, t],
  );

  const forkThread = useCallback(
    async (thread: Thread, target: ForkThreadTarget) => {
      const api = readNativeApi();
      if (!api) return;
      const projectCwd = projectCwdById.get(thread.projectId) ?? null;
      // Only a thread without its own branch needs the root checkout's branch.
      const needsRootBranch = !thread.branch && projectCwd !== null;
      // Promise chains rather than try/catch: React Compiler bails out on value
      // blocks inside a try statement, and this file has a zero-bailout budget.
      await (
        needsRootBranch
          ? queryClient
              .fetchQuery(gitBranchesQueryOptions(projectCwd))
              .then((result) => result.branches)
              .catch(() => null)
          : Promise.resolve(null)
      )
        .then((branches) =>
          dispatchThreadFork({
            api,
            sourceThread: thread,
            target,
            rootBranch: resolveComposerSlashRootBranch({
              branches,
              activeProjectCwd: projectCwd,
              activeThreadBranch: thread.branch,
            }),
            modelSelection: thread.modelSelection,
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
          }),
        )
        .then(async (nextThreadId) => {
          syncServerShellSnapshot(await api.orchestration.getShellSnapshot());
          await navigate({ to: "/$threadId", params: { threadId: nextThreadId } });
        })
        .catch((error: unknown) => {
          toastManager.add({
            type: "error",
            title: t("workspace:couldNotForkThread"),
            description:
              error instanceof Error
                ? error.message
                : t("workspace:anErrorOccurredWhileCreatingTheForkedThread"),
          });
        });
    },
    [navigate, projectCwdById, queryClient, syncServerShellSnapshot, t],
  );

  // Posts the "pick this thread up" user message to a group's coordinator once
  // its coordinator thread exists (right after onboarding save, or immediately
  // when moving a thread into a configured group).
  const postGroupPickupMessage = useCallback(
    async (coordinatorThreadId: ThreadId, text: string): Promise<boolean> => {
      return postGroupPickup(
        coordinatorThreadId,
        text,
        t("workspace:hubVerifyPickup"),
        (error, retry) => {
          toastManager.add({
            type: "error",
            title: t("workspace:couldNotNotifyTheCoordinator"),
            description:
              error instanceof Error ? error.message : t("common:proposedPlan_unknownError"),
            actionProps: { children: t("workspace:hubCheckRetry"), onClick: () => void retry() },
          });
        },
      );
    },
    [t],
  );

  const continueThreadAsGroup = useCallback(
    async (thread: Thread) => {
      const api = readNativeApi();
      if (!api?.projectAgent) return;
      const repo = useStore.getState().projects.find((project) => project.id === thread.projectId);
      if (
        !repo ||
        !(await api.dialogs.confirm(
          t("workspace:confirmNewHubHandoff", {
            repo: repo.name,
            hub: thread.title ?? t("workspace:newHub"),
          }),
        )) ||
        api !== readNativeApi()
      )
        return;
      const requestedId = newProjectId();
      const groupId = await createGroupProject({
        projectId: requestedId,
        title: thread.title ?? t("workspace:newHub"),
      }).catch(() => null);
      if (groupId && groupId !== requestedId) {
        toastManager.add({ type: "error", title: t("workspace:hubDuplicate") });
        return;
      }
      if (!groupId) {
        toastManager.add({
          type: "error",
          title: t("workspace:unableToCreateHub"),
          description: t("workspace:theHubsWorkspaceIsNotReadyYetTryAgain"),
        });
        return;
      }
      if (api !== readNativeApi()) return;
      const overview = await api.projectAgent
        .linkProject({
          requestId: randomUUID(),
          projectId: groupId,
          linkedProjectId: thread.projectId,
        })
        .catch(() => null);
      if (!overview) {
        toastManager.add({
          type: "error",
          title: t("workspace:hubCreatedButTheProjectCouldNotBeLinked"),
          description: t("workspace:linkTheRepositoryFromTheHubSSettingsInstead"),
        });
      }
      setProjectAgentDialogState({
        projectId: groupId,
        mode: "onboarding",
        ...(overview ? { firstMessage: groupPickupMessageText(thread) } : {}),
        discardable: true,
      });
    },
    [t, setProjectAgentDialogState],
  );
  const moveThreadToGroup = useCallback(
    async (thread: Thread, targetGroupProjectId: ProjectId) => {
      const api = readNativeApi();
      if (!api?.projectAgent) return;
      const projects = useStore.getState().projects;
      const hub = projects.find((project) => project.id === targetGroupProjectId);
      const repo = projects.find((project) => project.id === thread.projectId);
      if (
        !hub ||
        !repo ||
        !(await api.dialogs.confirm(
          t("workspace:confirmHubHandoff", { hub: hub.name, repo: repo.name }),
        )) ||
        api !== readNativeApi()
      )
        return;
      const current = await api.projectAgent
        .getOverview({ projectId: targetGroupProjectId })
        .catch(() => null);
      if (api !== readNativeApi()) return;
      const overview = current?.linkedProjectIds.includes(thread.projectId)
        ? current
        : await api.projectAgent
            .linkProject({
              requestId: randomUUID(),
              projectId: targetGroupProjectId,
              linkedProjectId: thread.projectId,
            })
            .catch(() => null);
      if (!overview) {
        toastManager.add({
          type: "error",
          title: t("workspace:couldNotMoveTheThreadToTheHub"),
          description: t("workspace:theProjectMayAlreadyBeLinkedToThatHub"),
        });
        return;
      }
      if (api !== readNativeApi()) return;
      const coordinatorThreadId = overview.config?.coordinatorThreadId;
      if (coordinatorThreadId) {
        await postGroupPickupMessage(coordinatorThreadId, groupPickupMessageText(thread));
      } else {
        toastManager.add({
          type: "info",
          title: t("workspace:projectLinked"),
          description: t("workspace:setUpTheHubSCoordinatorToHandThe"),
        });
      }
    },
    [postGroupPickupMessage, t],
  );

  const readRemoteHandoffChoices = useRemoteThreadHandoffMenu();
  const handleThreadContextMenu = useCallback(
    async (
      threadId: ThreadId,
      position: { x: number; y: number },
      options?: ThreadContextMenuOptions,
    ) => {
      const api = readNativeApi();
      if (!api) return;
      const thread = getThreadFromState(useStore.getState(), threadId);
      if (!thread) return;
      const extraItems = options?.extraItems ?? [];
      // Only leaf rows resolve the menu; a parent row just opens its submenu.
      const extraItemIds = new Set(
        extraItems.flatMap((item) => item.children?.map((child) => child.id) ?? [item.id]),
      );
      const threadSummary = sidebarThreadSummaryById[threadId];
      const isPinned = pinnedThreadIdSet.has(threadId);
      // Child threads nested under this row, which Delete can take along.
      const nestedChildThreadIds = nestChildThreads
        ? collectNestedChildThreads(threadId, sidebarThreads, pinnedThreadIdSet).map(
            (child) => child.id,
          )
        : [];
      const hasPendingApprovals =
        threadSummary?.hasPendingApprovals ??
        derivePendingApprovals(thread.activities, thread.pendingInteractions, {
          authoritativeHasPending: thread.hasPendingApprovals,
          latestTurnId: thread.latestTurn?.turnId,
        }).length > 0;
      const hasPendingUserInput =
        threadSummary?.hasPendingUserInput ??
        derivePendingUserInputs(thread.activities, thread.pendingInteractions, {
          authoritativeHasPending: thread.hasPendingUserInput,
          latestTurnId: thread.latestTurn?.turnId,
        }).length > 0;
      const remoteHandoffChoices = readRemoteHandoffChoices({
        ...thread,
        hasPendingApprovals,
        hasPendingUserInput,
      });
      const remoteHandoffLabel = t("chat:remoteHandoff_title");
      const remoteHandoffItems = contextMenuGroup(
        {
          id: "remote-handoff",
          label: remoteHandoffLabel,
          icon: THREAD_CONTEXT_MENU_ICONS.handoff,
        },
        remoteHandoffChoices.map((choice, index) => ({
          id: `remote-handoff:${index}`,
          label: choice.label,
          standaloneLabel: remoteHandoffLabel,
          icon: THREAD_CONTEXT_MENU_ICONS.handoff,
        })),
      );
      const handoffAvailability = resolveThreadHandoffAvailability({
        isGroupContainer: groupProjectIdSet.has(thread.projectId),
        isCoordinatorThread: coordinatorThreadIds.has(threadId),
      });
      const canHandoff =
        handoffAvailability.providerHandoff &&
        canCreateThreadHandoff({
          thread,
          hasPendingApprovals,
          hasPendingUserInput,
        });
      const threadStatus = threadSummary ? resolveThreadStatusForSidebar(threadSummary) : null;
      const canSnooze = canSnoozeThread(thread);
      const handoffTargets = canHandoff
        ? resolveAvailableHandoffTargets({
            sourceProvider: thread.modelSelection.provider,
            sourceProviderInstanceId:
              thread.session?.providerInstanceId ?? thread.modelSelection.instanceId,
            providerInstances: getProviderInstanceOptions(appSettings),
            providerStatuses,
          })
        : [];
      const handoffTargetById = new Map(
        handoffTargets.map((target) => [`handoff:${target.instanceId}`, target]),
      );
      const continueHandoffTargetById = new Map(
        handoffTargets.map((target) => [`handoff-here:${target.instanceId}`, target]),
      );
      const handoffItems = contextMenuGroup(
        { id: "handoff", label: t("workspace:handoff"), icon: THREAD_CONTEXT_MENU_ICONS.handoff },
        [
          ...handoffTargets.map((target) => ({
            id: `handoff-here:${target.instanceId}`,
            label: t("workspace:inThisThread", { value0: target.label }),
            standaloneLabel: t("workspace:handoffToInThisThread", { value0: target.label }),
            icon: THREAD_CONTEXT_MENU_ICONS.handoff,
          })),
          ...handoffTargets.map((target, index) => ({
            id: `handoff:${target.instanceId}`,
            label: t("workspace:inANewThread", { value0: target.label }),
            standaloneLabel: t("workspace:handoffTo", { value0: target.label }),
            icon: THREAD_CONTEXT_MENU_ICONS.handoff,
            ...(index === 0 ? { separatorBefore: true } : {}),
          })),
        ],
      );
      // Same action as `/fork`.
      const canFork = canForkThread({ thread, handoffAvailability });
      const forkItems = canFork
        ? contextMenuGroup(
            { id: "fork", label: t("workspace:fork"), icon: THREAD_CONTEXT_MENU_ICONS.fork },
            [
              {
                id: "fork:local",
                label: FORK_THREAD_TARGET_LABELS.local,
                icon: THREAD_CONTEXT_MENU_ICONS.forkLocal,
              },
              {
                id: "fork:worktree",
                label: FORK_THREAD_TARGET_LABELS.worktree,
                icon: THREAD_CONTEXT_MENU_ICONS.forkWorktree,
              },
            ],
          )
        : [];
      if (forkItems[0] && handoffItems.length === 0) {
        forkItems[0] = { ...forkItems[0], separatorBefore: true };
      }
      if (handoffItems[0]) {
        handoffItems[0] = { ...handoffItems[0], separatorBefore: true };
      }
      const threadWorkspacePath = resolveThreadWorkspaceCwd({
        projectCwd: projectCwdById.get(thread.projectId) ?? null,
        envMode: thread.envMode,
        worktreePath: thread.worktreePath,
      });
      // Group actions only make sense for threads in ordinary (non-group)
      // projects; group threads, workers included, already belong to a group.
      const canUseHubActions =
        GROUPS_ON &&
        !mayBelongToGroup({
          threadId,
          projectId: thread.projectId,
          creationSource: thread.creationSource,
          sourceThreadId: thread.sourceThreadId,
          groupProjectIds: groupProjectIdSet,
          summariesByProjectId,
          coordinatorThreadIds,
          membersLoaded,
        }) &&
        !thread.parentThreadId;
      // Paused and archived groups can't run a coordinator turn, so they
      // aren't move targets — the server refuses the turn either way.
      const eligibleGroups = canUseHubActions
        ? withoutMateHubs(projects, mateProjectIds).filter((project) => {
            const summary = summaryFor(project.id);
            return (
              groupProjectIdSet.has(project.id) &&
              summary?.archivedAt == null &&
              summary?.pausedAt == null
            );
          })
        : [];
      const hubItems = canUseHubActions
        ? contextMenuGroup(
            {
              id: "hub",
              label: t("workspace:hub"),
              icon: THREAD_CONTEXT_MENU_ICONS.group,
              separatorBefore: true,
            },
            [
              {
                id: "continue-as-group",
                label: t("workspace:continueAsANewHub"),
                standaloneLabel: t("workspace:continueAsAHub"),
                icon: THREAD_CONTEXT_MENU_ICONS.group,
              },
              ...eligibleGroups.map((project, index) => ({
                id: `move-to-group:${project.id}`,
                label: t("workspace:continueInHubNamed", { name: project.name }),
                icon: THREAD_CONTEXT_MENU_ICONS.group,
                separatorBefore: index === 0,
              })),
            ],
          )
        : [];
      const clicked = await api.contextMenu.show(
        [
          {
            id: "rename",
            label: t("workspace:contextMenu_renameThread"),
            icon: THREAD_CONTEXT_MENU_ICONS.rename,
          },
          {
            id: "toggle-pin",
            label: pinActionLabel("thread", isPinned),
            icon: THREAD_CONTEXT_MENU_ICONS.pin,
          },
          ...(threadStatus?.dismissible
            ? [
                {
                  id: "clear-notification",
                  label: t("workspace:contextMenu_clearNotification"),
                  icon: THREAD_CONTEXT_MENU_ICONS.clearNotification,
                },
              ]
            : []),
          {
            id: "mark-unread",
            label: t("workspace:markUnread"),
            icon: THREAD_CONTEXT_MENU_ICONS.markUnread,
          },
          ...(canSnooze
            ? [
                ...(threadSummary?.snoozedUntil != null
                  ? [
                      {
                        id: "snooze-cancel",
                        label: t("workspace:returnNow"),
                        icon: THREAD_CONTEXT_MENU_ICONS.snooze,
                        separatorBefore: true,
                      },
                    ]
                  : []),
                ...contextMenuGroup(
                  {
                    id: "snooze",
                    label:
                      threadSummary?.snoozedUntil != null
                        ? t("workspace:reschedule")
                        : t("workspace:snooze"),
                    icon: THREAD_CONTEXT_MENU_ICONS.snooze,
                    separatorBefore: threadSummary?.snoozedUntil == null,
                  },
                  [
                    ...SNOOZE_PRESETS.map((preset) => ({
                      id: preset.id,
                      label: t(preset.labelKey),
                      icon: THREAD_CONTEXT_MENU_ICONS.snooze,
                    })),
                    {
                      id: "snooze-custom",
                      label: t("workspace:pickDateTime"),
                      icon: THREAD_CONTEXT_MENU_ICONS.snooze,
                    },
                  ],
                ),
              ]
            : []),
          ...handoffItems,
          ...remoteHandoffItems,
          ...forkItems,
          ...contextMenuGroup(
            {
              id: "copy",
              label: t("workspace:share_copy"),
              icon: THREAD_CONTEXT_MENU_ICONS.copy,
              separatorBefore: true,
            },
            [
              {
                id: "copy-path",
                label: t("workspace:path"),
                standaloneLabel: t("workspace:copyPath"),
                icon: THREAD_CONTEXT_MENU_ICONS.copy,
              },
              {
                id: "copy-thread-id",
                label: t("workspace:searchPalette_threadId"),
                standaloneLabel: t("workspace:copyThreadID"),
                icon: THREAD_CONTEXT_MENU_ICONS.copy,
              },
            ],
          ),
          ...(threadWorkspacePath
            ? [
                {
                  id: "open-path-in-terminal",
                  label: t("workspace:openPathInTerminal"),
                  icon: THREAD_CONTEXT_MENU_ICONS.openInTerminal,
                },
              ]
            : []),
          ...extraItems,
          ...hubItems,
          // Subagent threads are archived and restored through their parent
          // (thread.archive cascades); archiving one alone would strand it with
          // no sidebar or Archived-panel row to restore it from.
          ...(thread.parentThreadId
            ? []
            : [
                {
                  id: "archive",
                  label: t("workspace:detail_archive"),
                  icon: THREAD_CONTEXT_MENU_ICONS.archive,
                  separatorBefore: true,
                },
              ]),
          ...contextMenuGroup(
            {
              id: "delete-menu",
              label: t("computer:detail_delete"),
              icon: THREAD_CONTEXT_MENU_ICONS.delete,
              destructive: true,
              ...(thread.parentThreadId ? { separatorBefore: true } : {}),
            },
            [
              {
                id: "delete",
                label: t("workspace:deleteOnlyThisThread"),
                standaloneLabel: t("computer:detail_delete"),
                icon: THREAD_CONTEXT_MENU_ICONS.delete,
                destructive: true,
              },
              ...(nestedChildThreadIds.length > 0
                ? [
                    {
                      id: "delete-with-children",
                      label: t("workspace:deleteWithChildThreads", {
                        count: nestedChildThreadIds.length,
                      }),
                      icon: THREAD_CONTEXT_MENU_ICONS.delete,
                      destructive: true,
                    },
                  ]
                : []),
            ],
          ),
        ],
        position,
      );

      if (clicked !== null && extraItemIds.has(clicked)) {
        await options?.onExtraAction?.(clicked);
        return;
      }
      if (clicked === "rename") {
        openRenameThreadDialog(threadId);
        return;
      }
      if (clicked === "toggle-pin") {
        toggleThreadPinned(threadId);
        return;
      }

      if (clicked === "mark-unread") {
        handleMarkThreadUnread(threadId);
        return;
      }
      if (clicked === "clear-notification") {
        clearThreadNotification(threadId);
        return;
      }
      if (clicked === "snooze-cancel") {
        setThreadSnoozedUntil(threadId, null);
        return;
      }
      if (clicked === "snooze-custom") {
        setSnoozeDialogThreadId(threadId);
        return;
      }
      const snoozePreset = SNOOZE_PRESETS.find((preset) => preset.id === clicked);
      if (snoozePreset) {
        snoozeThread(threadId, snoozePreset.duration);
        return;
      }
      if (typeof clicked === "string" && clicked.startsWith("handoff-here:")) {
        const target = continueHandoffTargetById.get(clicked);
        if (target) {
          await continueHandoffInThread(thread, target);
        }
        return;
      }
      if (typeof clicked === "string" && clicked.startsWith("handoff:")) {
        const target = handoffTargetById.get(clicked);
        if (target) {
          await handoffThread(thread, target);
        }
        return;
      }
      if (typeof clicked === "string" && clicked.startsWith("remote-handoff:")) {
        remoteHandoffChoices[Number(clicked.slice("remote-handoff:".length))]?.select();
        return;
      }
      if (clicked === "copy-path") {
        if (!threadWorkspacePath) {
          toastManager.add({
            type: "error",
            title: t("workspace:toast_pathUnavailable"),
            description: t("workspace:thisThreadDoesNotHaveAWorkspacePathTo"),
          });
          return;
        }
        copyPathToClipboard(threadWorkspacePath);
        return;
      }
      if (clicked === "open-path-in-terminal") {
        if (!threadWorkspacePath) {
          toastManager.add({
            type: "error",
            title: t("workspace:toast_pathUnavailable"),
            description: t("workspace:thisThreadDoesNotHaveAWorkspacePathTo2"),
          });
          return;
        }
        await navigate({ to: "/$threadId", params: { threadId } });
        const terminalStore = useTerminalStateStore.getState();
        const currentTerminalState = selectThreadTerminalState(
          terminalStore.terminalStateByThreadId,
          threadId,
        );

        const targetTerminalId = currentTerminalState.activeTerminalId;
        if (currentTerminalState.runningTerminalIds.includes(targetTerminalId)) {
          toastManager.add({
            type: "error",
            title: t("workspace:terminalIsBusy"),
            description: t("workspace:stopItsCommandBeforeOpeningAnotherPath"),
          });
          return;
        }
        const shouldCreateNewTerminal = !currentTerminalState.terminalOpen;

        const previousTerminalOpen = currentTerminalState.terminalOpen;
        const previousPresentationMode = currentTerminalState.presentationMode;
        const previousActiveTerminalId = currentTerminalState.activeTerminalId;

        terminalStore.setTerminalPresentationMode(threadId, "workspace");
        terminalStore.setTerminalOpen(threadId, true);
        terminalStore.setActiveTerminal(threadId, targetTerminalId);

        const cdCommand = `cd ${quotePosixShellArgument(threadWorkspacePath)}\r`;
        try {
          if (shouldCreateNewTerminal) {
            // A brand new PTY needs an explicit cwd so that the shell's first
            // prompt already shows the workspace path. The follow-up `cd` write
            // makes the navigation visible in the scrollback (it's effectively
            // a no-op since the shell is already there, but it matches the
            // user-typed-it experience).
            await api.terminal.open({
              threadId,
              terminalId: targetTerminalId,
              cwd: threadWorkspacePath,
            });
          }
          // Existing PTYs keep their launch cwd/env on reattach; writing `cd`
          // navigates in place without replacing shell state.
          await api.terminal.write({
            threadId,
            terminalId: targetTerminalId,
            data: cdCommand,
            onlyIfIdle: true,
          });
        } catch (error) {
          // Open may already have created a PTY, even if navigation or its
          // acknowledgement failed. Keep its identity available for reattach.
          terminalStore.setTerminalPresentationMode(threadId, previousPresentationMode);
          terminalStore.setTerminalOpen(threadId, previousTerminalOpen);
          if (previousActiveTerminalId) {
            terminalStore.setActiveTerminal(threadId, previousActiveTerminalId);
          }
          toastManager.add({
            type: "error",
            title: t("workspace:toast_unableToOpenTerminal"),
            description:
              error instanceof Error ? error.message : t("workspace:theTerminalCouldNotBeOpened"),
          });
        }
        return;
      }
      if (clicked === "copy-thread-id") {
        copyThreadIdToClipboard(threadId);
        return;
      }
      if (clicked === "continue-as-group") {
        await continueThreadAsGroup(thread);
        return;
      }
      if (typeof clicked === "string" && clicked.startsWith("move-to-group:")) {
        const targetProjectId = clicked.slice("move-to-group:".length);
        const target = eligibleGroups.find((project) => project.id === targetProjectId);
        if (target) {
          await moveThreadToGroup(thread, target.id);
        }
        return;
      }
      if (clicked === "fork:local" || clicked === "fork:worktree") {
        await forkThread(thread, clicked === "fork:worktree" ? "worktree" : "local");
        return;
      }
      if (clicked === "archive") {
        await confirmAndArchiveThread(threadId);
        return;
      }
      if (clicked === "delete-with-children") {
        await confirmAndDeleteThread(threadId, { childThreadIds: nestedChildThreadIds });
        return;
      }
      if (clicked !== "delete") return;
      await confirmAndDeleteThread(threadId);
    },
    [
      appSettings,
      canSnoozeThread,
      confirmAndArchiveThread,
      confirmAndDeleteThread,
      coordinatorThreadIds,
      copyPathToClipboard,
      copyThreadIdToClipboard,
      clearThreadNotification,
      continueHandoffInThread,
      mateProjectIds,
      continueThreadAsGroup,
      forkThread,
      groupProjectIdSet,
      handoffThread,
      membersLoaded,
      moveThreadToGroup,
      handleMarkThreadUnread,
      navigate,
      nestChildThreads,
      openRenameThreadDialog,
      pinnedThreadIdSet,
      projectCwdById,
      projects,
      providerStatuses,
      readRemoteHandoffChoices,
      resolveThreadStatusForSidebar,
      sidebarThreads,
      sidebarThreadSummaryById,
      setThreadSnoozedUntil,
      snoozeThread,
      summariesByProjectId,
      summaryFor,
      toggleThreadPinned,
      t,
      setSnoozeDialogThreadId,
    ],
  );
  // The open-thread tabs open this same menu for their thread, with their close rows added.
  useEffect(() => registerThreadContextMenu(handleThreadContextMenu), [handleThreadContextMenu]);
  const handleMultiSelectContextMenu = useCallback(
    async (position: { x: number; y: number }) => {
      const api = readNativeApi();
      if (!api) return;
      const ids = [...selectedThreadIds];
      if (ids.length === 0) return;
      const count = ids.length;

      const clicked = await api.contextMenu.show(
        [
          {
            id: "mark-unread",
            label: t("workspace:markUnread2", { value0: count }),
            icon: THREAD_CONTEXT_MENU_ICONS.markUnread,
          },
          {
            id: "archive",
            label: t("workspace:archive", { value0: count }),
            icon: THREAD_CONTEXT_MENU_ICONS.archive,
          },
          {
            id: "delete",
            label: t("workspace:delete", { value0: count }),
            icon: THREAD_CONTEXT_MENU_ICONS.delete,
            destructive: true,
          },
        ],
        position,
      );

      if (clicked === "mark-unread") {
        for (const id of ids) {
          handleMarkThreadUnread(id);
        }
        clearSelection();
        return;
      }

      if (clicked === "archive") {
        // Subagent threads follow their parent's archive cascade. Archiving one
        // directly would strand it, and archiving it after its parent in this
        // loop would fail the not-archived invariant.
        const archiveIds = ids.filter(
          (id) => (getThreadFromState(useStore.getState(), id)?.parentThreadId ?? null) === null,
        );
        if (archiveIds.length === 0) {
          removeFromSelection(ids);
          return;
        }
        if (appSettings.confirmThreadArchive) {
          const confirmed = await api.dialogs.confirm(
            [
              `Archive ${archiveIds.length} ${pluralize(archiveIds.length, "thread")}?`,
              "Archived threads are hidden from the sidebar but can be restored later.",
            ].join("\n"),
          );
          if (!confirmed) return;
        }

        const excludedThreadIds = new Set<ThreadId>(ids);
        // Children first: a creator's archive takes its idle children along.
        for (const id of orderAgentCreatedChildrenFirst(archiveIds, sidebarThreads)) {
          await archiveThread(id, { excludedThreadIds });
        }
        removeFromSelection(ids);
        return;
      }

      if (clicked !== "delete") return;

      if (appSettings.confirmThreadDelete) {
        const confirmed = await api.dialogs.confirm(
          [
            `Delete ${count} ${pluralize(count, "thread")}?`,
            "This permanently clears conversation history for these threads.",
          ].join("\n"),
        );
        if (!confirmed) return;
      }

      const deletedIds = new Set<ThreadId>(ids);
      const successfullyDeletedIds: ThreadId[] = [];
      const runDeletes = async (): Promise<void> => {
        for (const id of ids) {
          await deleteThread(id, { deletedThreadIds: deletedIds, reconcileDeletedThread: false });
          successfullyDeletedIds.push(id);
        }
      };
      await runDeletes().finally(() => {
        if (successfullyDeletedIds.length > 0) {
          void reconcileDeletedThreadsFromClient({
            threadIds: successfullyDeletedIds,
            removeDeletedThreadFromClientState:
              useStore.getState().removeDeletedThreadFromClientState,
          });
        }
      });
      removeFromSelection(ids);
    },
    [
      appSettings.confirmThreadArchive,
      appSettings.confirmThreadDelete,
      archiveThread,
      clearSelection,
      deleteThread,
      handleMarkThreadUnread,
      removeFromSelection,
      selectedThreadIds,
      sidebarThreads,
      t,
    ],
  );

  const rememberLastThreadRouteNow = useCallback(
    (nextLastThreadRoute: LastThreadRoute) => {
      setLastThreadRoute(nextLastThreadRoute);
      persistSidebarUiState({
        chatSectionExpanded,
        chatThreadListExtraPages,
        projectThreadListExtraPagesByCwd: Object.fromEntries(threadListExtraPagesByProjectCwd),
        dismissedThreadStatusKeyByThreadId,
        lastThreadRoute: nextLastThreadRoute,
        activityViewEnabled,
        activityScope,
        activityGroupMode,
      });
    },
    [
      activityScope,
      activityGroupMode,
      activityViewEnabled,
      chatSectionExpanded,
      chatThreadListExtraPages,
      dismissedThreadStatusKeyByThreadId,
      threadListExtraPagesByProjectCwd,
    ],
  );
  const { activateThreadFromSidebarIntent } = useThreadActivationController({
    activeSplitView,
    clearSelection,
    navigate,
    openChatThreadPage,
    openSidechatDock: ({ sourceThreadId, sidechatThreadId }) =>
      openRightDockPane(sourceThreadId, {
        kind: "sidechat",
        threadId: sidechatThreadId,
      }),
    openTerminalThreadPage,
    prewarmThreadDetailForIntent: prewarmThreadDetailForActivation,
    rememberLastThreadRouteNow,
    routeSplitViewId: routeSearch.splitViewId,
    routeThreadId,
    selectedThreadCount: selectedThreadIds.size,
    setOptimisticActiveThreadId,
    setSelectionAnchor,
    setSplitFocusedPane,
    sidebarThreadSummaryById,
    splitViewsById,
    terminalStateByThreadId,
  });
  // Capture at activation, after selection modifiers and before the route changes layout.
  const activateThreadRow = useCallback(
    (threadId: ThreadId, row: HTMLElement) => {
      const viewport = row.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
      pendingThreadRowAnchorRef.current =
        viewport && threadId !== routeThreadId
          ? {
              threadId,
              row,
              viewport,
              top: row.getBoundingClientRect().top,
              scrollTop: viewport.scrollTop,
            }
          : null;
      activateThreadFromSidebarIntent(threadId);
    },
    [activateThreadFromSidebarIntent, routeThreadId],
  );
  // PR chip on a thread row behaves like a link: a plain click opens the PR in the thread's
  // right dock, while cmd/ctrl/middle-click (or a non-GitHub URL) opens it on GitHub.
  const openThreadPullRequest = useCallback(
    (
      event: MouseEvent<HTMLElement>,
      thread: SidebarThreadSummary,
      pr: OrchestrationThreadPullRequest,
    ) => {
      const repository = parseGitHubRepositoryNameWithOwnerFromPullRequestUrl(pr.url);
      if (event.metaKey || event.ctrlKey || event.button === 1 || !repository) {
        openPrLink(event, pr.url);
        return;
      }
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      activateThreadFromSidebarIntent(thread.id);
      openRightDockPane(thread.id, {
        kind: "pullRequest",
        pullRequestProjectId: thread.projectId,
        pullRequestRepository: repository,
        pullRequestNumber: pr.number,
        pullRequestInitialTab: "summary",
      });
    },
    [activateThreadFromSidebarIntent, openPrLink, openRightDockPane],
  );

  const handleCloseProjectContextMenu = useCallback(
    () => setProjectContextMenuState(null),
    [setProjectContextMenuState],
  );
  const {
    voidSpace,
    spaceEditorOpen,
    spaceEditorMode,
    spaceEditorInitialValue,
    spaceEditorExistingNames,
    spaceProjectPickerTarget,
    openSpaceCreator,
    openSpaceEditor,
    openVoidEditor,
    closeSpaceEditor,
    closeSpaceProjectPicker,
    handleSelectSpace,
    handleSelectSpaceForIncomingProject,
    handleReorderSpaces,
    handleSelectAllProjects,
    resetVoidSpace,
    handleDeleteSpace,
    handleMoveProjectToSpace,
    handleSpaceEditorSubmit,
    handleBulkMoveProjects,
  } = useSpacesController({
    ordinarySpaceProjects,
    projectById,
    sidebarThreads: displaySidebarThreads,
    sidebarThreadSortOrder: appSettings.sidebarThreadSortOrder,
    sidebarThreadAttentionFirst: appSettings.sidebarThreadAttentionFirst,
    routeThreadId,
    routeProjectId,
    isOnKanban: pathname.startsWith("/kanban"),
    activeRouteProject,
    activeRouteProjectId,
    activateThreadFromSidebarIntent,
    onCloseProjectContextMenu: handleCloseProjectContextMenu,
  });
  const handleCreateProjectSubmit = useCallback(
    async (value: CreateProjectSubmitValue, options: CreateProjectSubmitOptions) => {
      const previousSpaceId = activeSpaceId;
      const existingProject =
        value.source === "local"
          ? findWorkspaceRootMatch(projects, value.workspaceRoot, (project) => project.cwd)
          : null;
      // Reopening an existing project must follow the Space where that project
      // actually lives. New projects use the destination selected in the dialog.
      const destinationSpaceId = existingProject
        ? (existingProject.spaceId ?? null)
        : value.spaceId;
      const runCreateProject = async () => {
        if (value.source === "github") {
          const api = readNativeApi();
          if (!api) throw new Error("The app server is unavailable.");
          await runExclusiveProjectAddition(projectAdditionLockRef, async () => {
            const openProvisionedProject = async (
              projectId: ProjectId,
              workspaceRoot: string | undefined,
              waitForProject: typeof waitForProjectInSnapshot,
            ) => {
              const { project, snapshot } = await waitForProject(api, projectId, workspaceRoot);
              if (snapshot) {
                syncServerShellSnapshot(snapshot);
              }
              if (!project || !snapshot) return false;

              if (options.signal.aborted) return true;
              handleSelectSpaceForIncomingProject(project.spaceId ?? null);
              return openExistingProjectFromSnapshot(project.id, snapshot);
            };
            const request = buildGitHubProjectProvisionRequest(
              {
                operationId: value.operationId,
                repository: value.repository,
                destinationParent: value.destinationParent,
                directoryName: value.directoryName,
              },
              value.spaceId,
            );
            const provision = await runProjectProvisionWithCancellationRecovery({
              signal: options.signal,
              provision: () =>
                api.projects.provisionFromGitHub(request, { signal: options.signal }),
              // Cancellation can race the server's project.create commit. If that
              // commit won, recover the durable project and report success instead
              // of telling the user a registered project was cancelled.
              recoverCommittedProject: async () => {
                const { project, snapshot } = await recoverGitHubProjectRegistration(
                  request.projectId,
                  () => api.orchestration.getShellSnapshot().catch(() => null),
                );
                if (snapshot) syncServerShellSnapshot(snapshot);
                return Boolean(project);
              },
            });
            if (provision.status === "recovered") return;
            if (
              !(await openProvisionedProject(
                provision.result.projectId,
                undefined,
                waitForProjectInSnapshot,
              ))
            ) {
              throw new Error(
                "The GitHub project was added, but it has not synced into the sidebar yet. Try again in a moment.",
              );
            }
          });
        } else {
          handleSelectSpaceForIncomingProject(destinationSpaceId);
          await addProjectFromPath(value.workspaceRoot, {
            name: value.name,
            createIfMissing: value.createIfMissing,
            spaceId: value.spaceId,
            additionalFolders: value.additionalFolders,
          });
        }
      };

      // Keep the compiler-sensitive try block free of value/throw statements.
      // Land on the destination space before creating so the sidebar follows the
      // new project's thread instead of bouncing back to the previous space.
      try {
        await runCreateProject();
      } catch (error) {
        // Project creation is one UI transaction: a failed command must not
        // strand the sidebar in a Space unrelated to the current route.
        handleSelectSpaceForIncomingProject(previousSpaceId);
        throw error;
      }
    },
    [
      activeSpaceId,
      addProjectFromPath,
      handleSelectSpaceForIncomingProject,
      openExistingProjectFromSnapshot,
      projects,
      syncServerShellSnapshot,
      waitForProjectInSnapshot,
    ],
  );

  // Keep numbered shortcuts in dropdown order.
  const jumpShortcutLabelForSpaceTab = useCallback(
    (tabIndex: number) => {
      const command = spaceJumpCommandForIndex(tabIndex);
      if (!command) return null;
      return shortcutLabelForCommand(keybindings, command, { platform: navigator.platform });
    },
    [keybindings],
  );
  const handleProjectContextMenuAction = useCallback(
    async (projectId: ProjectId, clicked: ProjectContextMenuId) => {
      setProjectContextMenuState(null);
      const api = readNativeApi();
      if (!api) return;
      const project = projectById.get(projectId);
      if (!project) return;

      if (clicked === "open-in-finder") {
        try {
          await api.shell.showInFolder(project.cwd);
        } catch (error) {
          toastManager.add({
            type: "error",
            title: t("workspace:toast_unableToOpenInFinder"),
            description:
              error instanceof Error
                ? error.message
                : t("workspace:anUnknownErrorOccurredOpeningTheFolder"),
          });
        }
        return;
      }
      if (clicked === "open-in-kanban") {
        void navigate({ to: "/kanban/$projectId", params: { projectId } });
        return;
      }
      if (clicked === "copy-path") {
        copyPathToClipboard(project.cwd);
        return;
      }
      if (clicked === "start-dev") {
        openProjectRunDialog(projectId);
        return;
      }
      if (clicked === "stop-dev") {
        await handleStopProjectRun(projectId);
        return;
      }
      if (clicked === "open-dev-server") {
        await handleOpenProjectRunServer(projectId);
        return;
      }
      if (clicked === "relocate") {
        setRelocateProjectDialogId(projectId);
        return;
      }
      if (clicked === "rename") {
        setEditProjectDialog({ projectId, open: true });
        return;
      }
      if (clicked === "edit-project-agent") {
        setProjectAgentDialogState({
          projectId,
          mode: summaryFor(projectId)?.configured ? "edit" : "onboarding",
        });
        return;
      }
      if (clicked === "toggle-pin") {
        toggleProjectPinned(projectId);
        return;
      }
      if (clicked === "toggle-pin-project-agent") {
        toggleProjectAgentPinned(projectId);
        return;
      }
      if (clicked === "archive-threads") {
        await archiveAllThreadsInProject(projectId);
        return;
      }
      if (clicked === "delete-threads") {
        await deleteProjectThreads(projectId);
        return;
      }
      if (clicked !== "delete") return;

      const projectThreads = excludeHiddenProjectAgentCoordinatorThreads(
        sidebarThreads.filter((thread) => thread.projectId === projectId),
        coordinatorThreadIds,
      );
      const confirmed = await api.dialogs.confirm(
        projectThreads.length > 0
          ? [
              `Remove project "${project.name}"?`,
              `This will delete ${projectThreads.length} ${pluralize(projectThreads.length, "thread")} in this folder and remove the project.`,
            ].join("\n")
          : t("workspace:removeProject", { value0: project.name }),
      );
      if (!confirmed) return;

      // Nested function so the `try` body stays free of value blocks — see the comment on
      // `runAddProject` above for why React Compiler requires this shape.
      const runRemoveProject = async () => {
        // `project.delete` refuses non-empty folders, so `Remove` clears threads first.
        const deletionResult = await deleteProjectThreads(projectId, {
          confirmMessage: null,
          showEmptyToast: false,
          showResultToast: false,
          worktreeCleanupMode: "skip",
        });
        if (deletionResult === null) {
          return;
        }
        if (deletionResult.failureCount > 0) {
          toastManager.add({
            type: "error",
            title: t("workspace:failedToRemove", { value0: project.name }),
            description: t("workspace:couldNotDeleteIn", {
              value0: deletionResult.failureCount,
              value1: pluralize(deletionResult.failureCount, "thread"),
              value2: project.name,
            }),
          });
          return;
        }

        await deleteProjectFromClient({
          api: api.orchestration,
          projectId,
          removeDeletedProjectFromClientState,
        });
        clearProjectDraftThreads(projectId);
        toastManager.add({
          type: "success",
          title: t("workspace:removed", { value0: project.name }),
          description:
            deletionResult.deletedCount > 0
              ? t("workspace:deletedAndRemovedTheProject", {
                  value0: deletionResult.deletedCount,
                  value1: pluralize(deletionResult.deletedCount, "thread"),
                })
              : t("workspace:projectRemoved"),
        });
      };

      try {
        await runRemoveProject();
      } catch (error) {
        const message =
          error instanceof Error ? error.message : t("workspace:unknownErrorRemovingProject");
        console.error("Failed to remove project", { projectId, error });
        toastManager.add({
          type: "error",
          title: t("workspace:failedToRemove", { value0: project.name }),
          description: message,
        });
      }
    },
    [
      archiveAllThreadsInProject,
      clearProjectDraftThreads,
      coordinatorThreadIds,
      copyPathToClipboard,
      deleteProjectThreads,
      handleOpenProjectRunServer,
      handleStopProjectRun,
      navigate,
      openProjectRunDialog,
      projectById,
      removeDeletedProjectFromClientState,
      sidebarThreads,
      summaryFor,
      toggleProjectAgentPinned,
      toggleProjectPinned,
      t,
      setRelocateProjectDialogId,
      setEditProjectDialog,
      setProjectAgentDialogState,
      setProjectContextMenuState,
    ],
  );

  const handleProjectContextMenu = useCallback(
    (projectId: ProjectId, position: { x: number; y: number }) => {
      if (!readNativeApi()) return;
      if (!projectById.has(projectId)) return;
      setProjectContextMenuState({ projectId, position });
    },
    [projectById, setProjectContextMenuState],
  );

  const handleProjectDragStart = useCallback(
    (_event: DragStartEvent) => {
      if (appSettings.sidebarProjectSortOrder !== "manual") {
        return;
      }
      dragInProgressRef.current = true;
      suppressProjectClickAfterDragRef.current = true;
    },
    [appSettings.sidebarProjectSortOrder],
  );

  const handleProjectDragCancel = useCallback((_event: DragCancelEvent) => {
    dragInProgressRef.current = false;
  }, []);

  const animatedProjectListsRef = useRef(new WeakSet<HTMLElement>());
  const attachProjectListAutoAnimateRef = useCallback((node: HTMLElement | null) => {
    if (!node || animatedProjectListsRef.current.has(node)) {
      return;
    }
    autoAnimate(node, SIDEBAR_LIST_ANIMATION_OPTIONS);
    animatedProjectListsRef.current.add(node);
  }, []);

  // --- Rail customization: the editor opens as a popover beside the rail. ---
  const [isCustomizingNav, setIsCustomizingNav] = useState(false);
  const railSlot = useAppRailSlot();
  // Phones have no shell slot: the rail rides inside the sidebar sheet, so its own wrapper
  // anchors the editor there.
  const [mobileRailElement, setMobileRailElement] = useState<HTMLDivElement | null>(null);
  const railCustomizeAnchor = railSlot ?? mobileRailElement;
  const [navCustomizeMenuPosition, setNavCustomizeMenuPosition] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const navCustomizeMenuAnchor = useMemo(
    () => (navCustomizeMenuPosition ? createClientPointMenuAnchor(navCustomizeMenuPosition) : null),
    [navCustomizeMenuPosition],
  );
  const sidebarNavDescriptors = useMemo<Record<SidebarNavItemId, SidebarNavItemDescriptor>>(
    () => ({
      newThread: {
        icon: NewThreadIcon,
        iconClassName: "size-3.5",
        label: t("chat:sections_newThread"),
        active: false,
        badge: null,
        onClick: handlePrimaryNewThread,
        onMouseEnter: prefetchModelsForPrimaryNewThread,
        onFocus: prefetchModelsForPrimaryNewThread,
      },
      canvas: {
        icon: CanvasIcon,
        label: t("workspace:canvasTitle"),
        active: isOnCanvas,
        badge: null,
        onClick: () => {
          void navigate({ to: "/canvas" });
        },
      },
      inbox: {
        icon: InboxIcon,
        label: t("workspace:inbox"),
        active: isOnInbox,
        badge: inboxBadge,
        onClick: () => {
          // With chat recaps Inbox opens on its chat; the Inbox page is one click from it.
          void navigate({ to: inboxChatOpens() ? "/inbox/chat" : "/inbox" });
        },
      },
      kanban: {
        icon: KanbanIcon,
        label: t("workspace:view_kanban"),
        active: isOnKanban,
        badge: null,
        onClick: () => {
          void navigate({ to: "/kanban" });
        },
      },
      tasks: {
        icon: TasksIcon,
        label: t("chat:tasks"),
        // The Tasks entry stands for both views: the list and the Kanban board.
        active: isOnTasks || isOnKanban,
        badge: tasksAttentionBadge,
        onClick: () => {
          void navigate({ to: appSettings.tasksViewMode === "kanban" ? "/kanban" : "/tasks" });
        },
      },
      pullRequests: {
        icon: CodeReviewIcon,
        label: t("workspace:codeReview"),
        active: isOnPullRequests,
        badge: pullRequestsReviewBadge,
        onClick: () => {
          // No search: the inbox reopens with the filters the user last chose.
          void navigate({ to: "/pull-requests" });
        },
      },
      automations: {
        icon: ClockIcon,
        label: t("automation:detail_breadcrumb"),
        active: isOnAutomations,
        badge: automationCountBadge,
        onClick: () => {
          void navigate({ to: "/automations" });
        },
      },
    }),
    [
      automationCountBadge,
      handlePrimaryNewThread,
      inboxBadge,
      isOnAutomations,
      isOnCanvas,
      isOnInbox,
      isOnKanban,
      isOnPullRequests,
      isOnTasks,
      appSettings.tasksViewMode,
      navigate,
      prefetchModelsForPrimaryNewThread,
      pullRequestsReviewBadge,
      tasksAttentionBadge,
      t,
    ],
  );
  const handleNavContextMenu = useCallback(
    (event: MouseEvent) => {
      if (!readNativeApi()) return;
      event.preventDefault();
      setNavCustomizeMenuPosition({ x: event.clientX, y: event.clientY });
    },
    [setNavCustomizeMenuPosition],
  );
  useEffect(() => {
    if (!isCustomizingNav) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setIsCustomizingNav(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isCustomizingNav]);

  const sidebarThreadsByProjectId = useMemo(
    () => groupSidebarThreadsByProjectId(displaySidebarTreeThreads),
    [displaySidebarTreeThreads],
  );
  // Rows hold still while the pointer is over the list, so opening an unread
  // chat or a chat starting work never moves the row the user is about to click.
  const [sidebarContentElement, setSidebarContentElement] = useState<HTMLDivElement | null>(null);
  const isPointerOverSidebarContent = useIsPointerWithin(sidebarContentElement);
  const sidebarThreadAttentionFirst = appSettings.sidebarThreadAttentionFirst;
  const heldSidebarThreadSortKeys = useHeldSidebarThreadSortKeys({
    threads: displaySidebarTreeThreads,
    sortOrder: appSettings.sidebarThreadSortOrder,
    attentionFirst: sidebarThreadAttentionFirst,
    hold: isPointerOverSidebarContent,
  });
  const threadSortMenuProps = useMemo<ThreadSortMenuProps>(
    () => ({
      threadSortOrder: appSettings.sidebarThreadSortOrder,
      onThreadSortOrderChange: (sortOrder) => {
        updateSettings({ sidebarThreadSortOrder: sortOrder });
      },
      threadAttentionFirst: sidebarThreadAttentionFirst,
      onThreadAttentionFirstChange: (attentionFirst) => {
        updateSettings({ sidebarThreadAttentionFirst: attentionFirst });
      },
    }),
    [appSettings.sidebarThreadSortOrder, sidebarThreadAttentionFirst, updateSettings],
  );
  const sortedSidebarThreadsByProjectId = useMemo(() => {
    const byProjectId = new Map<ProjectId, SidebarThreadSummary[]>();
    for (const [projectId, projectThreads] of sidebarThreadsByProjectId) {
      byProjectId.set(
        projectId,
        sortThreadsForSidebar(projectThreads, appSettings.sidebarThreadSortOrder, {
          attentionFirst: sidebarThreadAttentionFirst,
          heldKeys: heldSidebarThreadSortKeys,
        }),
      );
    }
    return byProjectId;
  }, [
    appSettings.sidebarThreadSortOrder,
    heldSidebarThreadSortKeys,
    sidebarThreadAttentionFirst,
    sidebarThreadsByProjectId,
  ]);
  const handleProjectTitlePointerDownCapture = useCallback(() => {
    suppressProjectClickAfterDragRef.current = false;
  }, []);

  const handleEditProjectSave = useCallback(
    async (
      projectId: ProjectId,
      next: EditProjectValue,
      previous: {
        readonly localName: string | null;
        readonly additionalFolders: ReadonlyArray<string>;
      },
    ) => {
      // Folders are server state: save them first so a refused edit keeps the dialog open
      // with nothing applied.
      const nextFolders = next.additionalFolders;
      if (nextFolders !== undefined && !deepEqualJson(nextFolders, previous.additionalFolders)) {
        const api = readNativeApi();
        if (!api) throw new Error(t("workspace:theAppServerIsUnavailable"));
        await api.orchestration.dispatchCommand({
          type: "project.meta.update",
          commandId: newCommandId(),
          projectId,
          additionalFolders: [...nextFolders],
        });
      }
      const previousLocalName = previous.localName;
      setProjectAppearanceLocally(projectId, next.appearance);
      const trimmed = next.name.trim();
      const normalizedPrevious = previousLocalName?.trim() ?? "";
      if (trimmed === normalizedPrevious) {
        return;
      }
      renameProjectLocally(projectId, trimmed.length > 0 ? trimmed : null);
    },
    [renameProjectLocally, setProjectAppearanceLocally, t],
  );

  const savedRemoteProjectSpaces = useRemoteProjectSpacesStore((state) => state.spaceByCheckout);
  useEffect(() => {
    if (threadsHydrated) {
      useRemoteProjectSpacesStore
        .getState()
        .reconcileSpaces(new Set(spaces.map((space) => space.id)));
    }
  }, [spaces, threadsHydrated]);
  const remoteProjectSpaces = useMemo(() => {
    const spaceIds = new Set(spaces.map((space) => space.id));
    // A workspace deleted on the controller sends its projects back to Void.
    return new Map(
      Object.entries(savedRemoteProjectSpaces).map(
        ([key, spaceId]) =>
          [key, spaceId !== null && spaceIds.has(spaceId) ? spaceId : null] as const,
      ),
    );
  }, [spaces, savedRemoteProjectSpaces]);
  const remotePinnedThreads = useMemo<WorkspaceThreadEntry[]>(() => {
    return workspaceSessions.flatMap((session) => {
      const environmentId = session.host.executionScope.environmentId;
      const sectionByProjectId = new Map(
        session.summary?.projects.map((project) => [project.id, project.section] as const),
      );
      return (session.summary?.threads ?? []).flatMap((thread) => {
        const section = sectionByProjectId.get(thread.projectId);
        if (
          thread.archivedAt ||
          thread.parentThreadId ||
          !thread.isPinned ||
          (isOnGroups
            ? section !== "studio"
            : section === undefined ||
              section === "studio" ||
              (!allProjects &&
                section === "projects" &&
                (remoteProjectSpaces.get(
                  checkoutKey({ environmentId, projectId: thread.projectId }),
                ) ?? null) !== activeSpaceId))
        )
          return [];
        return [
          {
            key: workspaceThreadKey(session.host.executionScope.environmentId, thread.id),
            thread,
            session,
          },
        ];
      });
    });
  }, [activeSpaceId, allProjects, isOnGroups, remoteProjectSpaces, workspaceSessions]);
  const localEnvironmentId = readExecutionContext()?.controller.environmentId ?? "local";
  const [globalProjectOrder, setGlobalProjectOrder] = useLocalStorage(
    executionKey("sidebar-project-order:v1"),
    [] as readonly string[],
    Schema.Array(Schema.String),
  );
  const [spaceProjectOrders, setSpaceProjectOrders] = useLocalStorage(
    executionKey("sidebar-space-project-orders:v1"),
    {} as Readonly<Record<string, readonly string[]>>,
    Schema.Record(Schema.String, Schema.Array(Schema.String)),
  );
  const workspaceProjectOrder = allProjects
    ? globalProjectOrder
    : (spaceProjectOrders[spaceKey(activeSpaceId)] ?? globalProjectOrder);
  const [collapsedWorkspaceProjects, setCollapsedWorkspaceProjects] = useLocalStorage(
    executionKey("sidebar-collapsed-projects:v1"),
    [] as readonly string[],
    Schema.Array(Schema.String),
  );
  const collapsedWorkspaceProjectKeys = useMemo(
    () => new Set(collapsedWorkspaceProjects),
    [collapsedWorkspaceProjects],
  );
  const [workspaceProjectExtraPages, setWorkspaceProjectExtraPages] = useState<
    ReadonlyMap<string, number>
  >(() => new Map());
  const remoteSpacePins = useRemoteProjectSpacesStore((state) => state.pinnedSpaceByCheckout);
  const remoteProjects = useMemo(
    () =>
      remoteSidebarProjects(workspaceSessions, "projects", remoteProjectSpaces, remoteSpacePins),
    [remoteProjectSpaces, workspaceSessions, remoteSpacePins],
  );
  const remoteProjectsBySpace = useMemo(() => {
    const projectsBySpace = new Map<SpaceId | null, WorkspaceProjectEntry[]>();
    for (const entry of remoteProjects) {
      const spaceId = remoteProjectSpaces.get(entry.key) ?? null;
      const scoped = {
        ...entry,
        project: { ...entry.project, isPinned: remoteSpacePins[entry.key] === spaceId },
      };
      const entries = projectsBySpace.get(spaceId);
      if (entries) entries.push(scoped);
      else projectsBySpace.set(spaceId, [scoped]);
    }
    return projectsBySpace;
  }, [remoteProjects, remoteProjectSpaces, remoteSpacePins]);
  const remoteGroupProjects = useMemo(
    () => remoteSidebarProjects(workspaceSessions, "studio"),
    [workspaceSessions],
  );
  const sortedProjects = useMemo(
    () =>
      sortProjectsForSidebar(projects, displaySidebarThreads, appSettings.sidebarProjectSortOrder),
    [appSettings.sidebarProjectSortOrder, displaySidebarThreads, projects],
  );
  const chatProjects = useMemo(
    () =>
      sortedProjects.filter((project) =>
        isHomeChatContainerProject(project, { homeDir, chatWorkspaceRoot }),
      ),
    [chatWorkspaceRoot, homeDir, sortedProjects],
  );
  const groupProjects = useMemo(
    () =>
      withoutMateHubs(
        sortedProjects.filter((project) =>
          isGroupContainerProject(project, {
            homeDir,
            chatWorkspaceRoot,
            studioWorkspaceRoot,
            groupsWorkspaceRoot,
          }),
        ),
        mateProjectIds,
      ),
    [
      mateProjectIds,
      chatWorkspaceRoot,
      groupsWorkspaceRoot,
      homeDir,
      sortedProjects,
      studioWorkspaceRoot,
    ],
  );
  const railSpacesProject =
    railSpacesProjectId !== null ? (projectById.get(railSpacesProjectId) ?? null) : null;
  const showRailAutomationsPanel = isOnAutomations;
  // SynMate owns the panel on its page: the mate list replaces the threads.
  const showRailMatesPanel = isOnMates;
  const showRailSpacesPanel =
    railPanelView === "spaces" &&
    !!railSpacesProject &&
    !isOnGroups &&
    !isOnSettings &&
    !activityViewEnabled;
  const showProjectTree =
    !isOnSettings &&
    !showRailAutomationsPanel &&
    !showRailMatesPanel &&
    !isOnGroups &&
    !activityViewEnabled &&
    !showRailSpacesPanel;
  const visibleChatThreads = useMemo(() => {
    if (!showProjectTree || !chatsSectionVisible || !chatSectionExpanded) {
      return [];
    }
    if (chatProjects.length === 1) {
      return sortedSidebarThreadsByProjectId.get(chatProjects[0]!.id) ?? [];
    }
    return sortThreadsForSidebar(
      chatProjects.flatMap((project) => sortedSidebarThreadsByProjectId.get(project.id) ?? []),
      appSettings.sidebarThreadSortOrder,
      { attentionFirst: sidebarThreadAttentionFirst, heldKeys: heldSidebarThreadSortKeys },
    );
  }, [
    appSettings.sidebarThreadSortOrder,
    chatSectionExpanded,
    showProjectTree,
    chatsSectionVisible,
    chatProjects,
    heldSidebarThreadSortKeys,
    sidebarThreadAttentionFirst,
    sortedSidebarThreadsByProjectId,
  ]);
  const visibleChatThreadIds = useMemo(
    () => visibleChatThreads.map((thread) => thread.id),
    [visibleChatThreads],
  );
  const selectedByEnvironment = useMemo(() => {
    const selected = new Map<string, ThreadId>();
    const params = new URLSearchParams(activeWorkspaceSearch);
    const environmentId = params.get("environment");
    const remotePath = params.get("path")?.split("?")[0];
    if (
      pathname === "/remote" &&
      environmentId &&
      remotePath?.startsWith("/") &&
      remotePath.length > 1
    ) {
      const hostThreads =
        workspaceSessions.find(
          (session) => session.host.executionScope.environmentId === environmentId,
        )?.summary?.threads ?? [];
      const rootId = resolveSidebarRootThreadId(
        ThreadId.makeUnsafe(remotePath.slice(1)),
        Object.fromEntries(hostThreads.map((thread) => [thread.id, thread])),
      );
      if (rootId) selected.set(environmentId, rootId);
    } else if (routeActiveSidebarThreadId) {
      // Row layout follows the route, not the pointer-down optimistic id (see above).
      selected.set(localEnvironmentId, routeActiveSidebarThreadId);
    }
    return selected;
  }, [
    activeWorkspaceSearch,
    pathname,
    routeActiveSidebarThreadId,
    localEnvironmentId,
    workspaceSessions,
  ]);
  const mergedChatRows = useMemo(
    () =>
      mergeSidebarChats({
        localEnvironmentId,
        threads: visibleChatThreads,
        sessions: workspaceSessions,
        section: "chats",
        sortOrder: appSettings.sidebarThreadSortOrder,
        sortOptions: {
          attentionFirst: sidebarThreadAttentionFirst,
          heldKeys: heldSidebarThreadSortKeys,
        },
      }),
    [
      localEnvironmentId,
      visibleChatThreads,
      workspaceSessions,
      appSettings.sidebarThreadSortOrder,
      sidebarThreadAttentionFirst,
      heldSidebarThreadSortKeys,
    ],
  );
  const visibleChatPreviewEntries = useMemo(
    () =>
      mergedChatRows.map((entry) => ({
        rowId: entry.key,
        row: {
          thread: entry.thread,
          workspaceEntry: entry,
        },
      })),
    [mergedChatRows],
  );
  const remoteActiveThreadKey = useMemo(() => {
    if (pathname !== "/remote") return undefined;
    const environmentId = new URLSearchParams(activeWorkspaceSearch).get("environment");
    const threadId = environmentId ? selectedByEnvironment.get(environmentId) : undefined;
    return environmentId && threadId ? workspaceThreadKey(environmentId, threadId) : undefined;
  }, [pathname, activeWorkspaceSearch, selectedByEnvironment]);
  const activeChatPreviewEntryId =
    pathname === "/remote"
      ? remoteActiveThreadKey
      : routeActiveSidebarThreadId
        ? workspaceThreadKey(localEnvironmentId, routeActiveSidebarThreadId)
        : undefined;
  const chatPaging = resolveSidebarThreadListPaging({
    totalCount: visibleChatPreviewEntries.length,
    baseLimit: THREAD_PREVIEW_LIMIT,
    pageSize: THREAD_PREVIEW_PAGE_SIZE,
    requestedExtraPages: chatThreadListExtraPages,
  });
  const { visibleEntries: renderedChatEntries } = useMemo(
    () =>
      getVisibleSidebarEntriesForPreview({
        entries: visibleChatPreviewEntries,
        activeEntryId: activeChatPreviewEntryId,
        previewLimit: chatPaging.previewLimit,
      }),
    [visibleChatPreviewEntries, activeChatPreviewEntryId, chatPaging.previewLimit],
  );
  // Active-family reveal can exceed the page cap; only offer more for genuinely hidden rows.
  const canShowMoreChatThreads =
    chatPaging.canShowMore && renderedChatEntries.length < visibleChatPreviewEntries.length;
  const canShowLessChatThreads = chatPaging.canShowLess;
  const chatThreadListEffectiveExtraPages = chatPaging.effectiveExtraPages;
  const workspaceActivity = useMemo(
    () =>
      workspaceActivityRows(
        workspaceSessions,
        allProjects ? undefined : { spaceId: activeSpaceId, assignments: remoteProjectSpaces },
      ),
    [workspaceSessions, allProjects, activeSpaceId, remoteProjectSpaces],
  );
  const activitySettledOverrideByThreadId = useMemo(
    () =>
      workspaceActivity.settledOverrideByThreadId.size === 0
        ? settledOverrideByThreadId
        : new Map([...settledOverrideByThreadId, ...workspaceActivity.settledOverrideByThreadId]),
    [settledOverrideByThreadId, workspaceActivity],
  );
  const activityPinnedThreadIdSet = useMemo(
    () =>
      new Set([
        ...pinnedThreadIdSet,
        ...[...workspaceActivity.remoteById]
          .filter(([, entry]) => entry.thread.isPinned)
          .map(([id]) => id),
      ]),
    [pinnedThreadIdSet, workspaceActivity],
  );
  const activityThreads = useMemo(
    () => [
      ...activityNonGroupSidebarThreads,
      ...workspaceActivity.threads.filter((thread) =>
        isSidebarThreadVisible(thread, { hideAutomationRunThreads, includeSnoozed: true }),
      ),
    ],
    [activityNonGroupSidebarThreads, workspaceActivity, hideAutomationRunThreads],
  );
  const activityProjectById = useMemo(
    () => new Map([...projectById, ...workspaceActivity.projectById]),
    [projectById, workspaceActivity],
  );
  const workspaceActivityThreadById = useMemo(
    () =>
      Object.fromEntries(workspaceActivity.threads.map((thread) => [thread.id, thread] as const)),
    [workspaceActivity],
  );
  // Remote tree rows share the Activity summary of the same chat for their hover card.
  const renderRemoteThreadHoverCard = (entry: WorkspaceThreadEntry) => {
    if (!entry.session) return undefined;
    const summary =
      workspaceActivityThreadById[
        `workspace:${workspaceThreadKey(entry.session.host.executionScope.environmentId, entry.thread.id)}`
      ];
    return summary
      ? (anchorId: string) => renderThreadHoverCardPopup(summary, anchorId, false)
      : undefined;
  };
  const externalActivityRows = useMemo(
    () =>
      new Map(
        [...workspaceActivity.remoteById].map(([id, entry]) => [
          id,
          {
            entry,
            hostName: entry.session!.host.hostName,
            status: entry.thread.status,
            onOpen: () => openWorkspacePath(entry.session!, `/${entry.thread.id}`),
          },
        ]),
      ),
    [workspaceActivity],
  );
  const handleWorkspaceActivityVisibleThreadIdsChange = useCallback(
    (ids: readonly ThreadId[]) => handleActivityVisibleThreadIdsChange(ids),
    [handleActivityVisibleThreadIdsChange],
  );
  const activityActiveThreadId = useMemo(() => {
    if (pathname !== "/remote") return activeSidebarThreadId;
    const params = new URLSearchParams(activeWorkspaceSearch);
    const environment = params.get("environment");
    const path = params.get("path")?.split("?")[0];
    if (!environment || !path?.startsWith("/")) return null;
    const id = ThreadId.makeUnsafe(`workspace:${workspaceThreadKey(environment, path.slice(1))}`);
    return workspaceActivity.remoteById.has(id) ? id : null;
  }, [pathname, activeSidebarThreadId, activeWorkspaceSearch, workspaceActivity]);
  // Activity folds agent-created threads under their creator with the project list's state.
  const activityChildThreadNesting = useMemo(
    () =>
      nestChildThreads
        ? {
            collapsedParentIds: collapsedChildParentIds,
            onToggleCollapsed: toggleChildParentCollapsed,
          }
        : null,
    [collapsedChildParentIds, nestChildThreads, toggleChildParentCollapsed],
  );
  // Parent ids stay within their workspace. Reuse the two indexes on every route change.
  const activityVisualActiveThreadId = resolveSidebarRootThreadId(
    activityActiveThreadId,
    pathname === "/remote" ? workspaceActivityThreadById : sidebarThreadSummaryById,
  );
  const allStandardProjectsBase = useMemo(
    () =>
      sortedProjects.filter((project) =>
        isOrdinarySpaceProject(project, {
          homeDir,
          chatWorkspaceRoot,
          studioWorkspaceRoot,
          groupsWorkspaceRoot,
        }),
      ),
    [chatWorkspaceRoot, groupsWorkspaceRoot, homeDir, sortedProjects, studioWorkspaceRoot],
  );
  // Hidden subagents still contribute approval/running status to their project and Space.
  const statusThreadsByProjectId = useMemo(() => {
    const snoozedIds = collectSnoozedThreadIds(displaySidebarThreads);
    return groupSidebarThreadsByProjectId(
      displaySidebarThreads.filter(
        (thread) =>
          thread.archivedAt == null &&
          !snoozedIds.has(thread.id) &&
          isSidebarThreadVisible(thread, { hideAutomationRunThreads, includeSubagents: true }),
      ),
    );
  }, [displaySidebarThreads, hideAutomationRunThreads]);
  const spaceActivityById = useMemo(() => {
    if (!showProjectTree) return new Map<SpaceId | null, SpaceActivityTone>();
    const priority: Record<SpaceActivityTone, number> = {
      attention: 3,
      running: 2,
      completed: 1,
    };
    const activity = new Map<SpaceId | null, SpaceActivityTone>();
    if (!spacesEnabled) return activity;
    for (const project of allStandardProjectsBase) {
      const status = resolveProjectStatusIndicator(
        (statusThreadsByProjectId.get(project.id) ?? []).map(resolveThreadStatusForSidebar),
      );
      if (!status) continue;
      const tone: SpaceActivityTone =
        status.label === "Working" ||
        status.label === "Connecting" ||
        status.label === "In Background" ||
        status.label === "Preparing worktree"
          ? "running"
          : status.label === "Completed"
            ? "completed"
            : "attention";
      const projectSpaceId = project.spaceId ?? null;
      const current = activity.get(projectSpaceId);
      if (!current || priority[tone] > priority[current]) {
        activity.set(projectSpaceId, tone);
      }
    }
    return activity;
  }, [
    showProjectTree,
    spacesEnabled,
    allStandardProjectsBase,
    resolveThreadStatusForSidebar,
    statusThreadsByProjectId,
  ]);
  const standardProjectsBase = useMemo(
    () =>
      allProjects
        ? allStandardProjectsBase
        : allStandardProjectsBase.filter((project) => (project.spaceId ?? null) === activeSpaceId),
    [activeSpaceId, allProjects, allStandardProjectsBase],
  );
  const pinnedProjectIds = useMemo(() => {
    if (!allProjects) return persistedPinnedProjectIds ?? [];
    return derivePinnedProjectIdsForSidebar({
      projects: standardProjectsBase,
      persistedPinnedProjectIds: persistedPinnedProjectIds ?? [],
      optimisticPinnedStateByProjectId,
    });
  }, [
    allProjects,
    optimisticPinnedStateByProjectId,
    persistedPinnedProjectIds,
    standardProjectsBase,
  ]);
  const pinnedProjectIdSet = useMemo(() => new Set(pinnedProjectIds), [pinnedProjectIds]);
  const pinnedProjectAgentIdSet = useMemo(
    () => new Set(pinnedProjectAgentIds),
    [pinnedProjectAgentIds],
  );
  const standardProjects = useMemo(
    () => orderPinnedProjectsForSidebar(standardProjectsBase, pinnedProjectIds),
    [pinnedProjectIds, standardProjectsBase],
  );
  // Local rows get their threads from standardProjectSidebarDataById. Only recency sorting
  // needs history during the merge, so manual order stays stable through thread updates.
  const projectSortThreads =
    appSettings.sidebarProjectSortOrder === "manual" ? null : sidebarThreads;
  const orderedProjects = useMemo(
    () =>
      mergeSidebarProjects({
        localEnvironmentId,
        projects: standardProjects.map((project) => ({
          ...project,
          isPinned: pinnedProjectIdSet.has(project.id),
        })),
        threads: projectSortThreads ?? [],
        remote: allProjects ? remoteProjects : (remoteProjectsBySpace.get(activeSpaceId) ?? []),
        sortOrder: appSettings.sidebarProjectSortOrder,
        preferredOrder: workspaceProjectOrder,
      }),
    [
      localEnvironmentId,
      standardProjects,
      pinnedProjectIdSet,
      projectSortThreads,
      activeSpaceId,
      allProjects,
      remoteProjects,
      remoteProjectsBySpace,
      appSettings.sidebarProjectSortOrder,
      workspaceProjectOrder,
    ],
  );
  const [collapsedSpaces, setCollapsedSpaces] = useLocalStorage(
    executionKey("sidebar-collapsed-spaces:v1"),
    [] as readonly string[],
    Schema.Array(Schema.String),
  );
  const setSpaceExpanded = (key: string, expanded: boolean) => {
    setCollapsedSpaces((previous) =>
      expanded ? previous.filter((id) => id !== key) : [...previous, key],
    );
  };
  const projectSpaceId = useCallback(
    (entry: WorkspaceProjectEntry) =>
      entry.session
        ? (remoteProjectSpaces.get(entry.key) ?? null)
        : (projectById.get(entry.project.id)?.spaceId ?? null),
    [projectById, remoteProjectSpaces],
  );
  const spaceGroups = useMemo(() => {
    if (!hasSpaces || !showProjectTree) return null;
    return groupItemsBySpace(
      {
        items: orderedProjects,
        spaces,
        activeSpaceId,
        allProjects,
        voidSpace,
        spaceIdOf: projectSpaceId,
        sidebar: true,
      },
      t,
    ).map((group) => ({
      group,
      expanded: (allProjects || group.isActive) && !collapsedSpaces.includes(group.key),
    }));
  }, [
    hasSpaces,
    showProjectTree,
    orderedProjects,
    spaces,
    activeSpaceId,
    allProjects,
    voidSpace,
    projectSpaceId,
    collapsedSpaces,
    t,
  ]);
  // Keyboard jumps and bulk actions follow the visible tree in display order.
  const workspaceProjects = useMemo(
    () =>
      spaceGroups
        ? spaceGroups.flatMap(({ group, expanded }) => (expanded ? group.items : []))
        : orderedProjects,
    [spaceGroups, orderedProjects],
  );
  const moveRemoteProject = useCallback(
    (key: string, spaceId: SpaceId | null) => {
      const entry = remoteProjects.find((item) => item.key === key);
      if (!entry?.session || entry.project.section !== "projects") return;
      useRemoteProjectSpacesStore.getState().assignSpace(
        {
          environmentId: entry.session.host.executionScope.environmentId,
          projectId: entry.project.id,
        },
        spaceId,
      );
    },
    [remoteProjects],
  );
  const handleProjectDragEnd = useCallback(
    (event: DragEndEvent) => {
      dragInProgressRef.current = false;
      if (
        appSettings.sidebarProjectSortOrder !== "manual" ||
        !event.over ||
        event.active.id === event.over.id
      )
        return;
      const destination = event.over.data.current?.spaceId;
      if (spacesEnabled && destination !== undefined) {
        const entry = orderedProjects.find((item) => item.key === event.active.id);
        if (!entry) return;
        if (entry.session) moveRemoteProject(entry.key, destination);
        else void handleMoveProjectToSpace(entry.project.id, destination);
        return;
      }
      // Sorting preserves hidden rows. Only a drop on a Space header changes membership.
      const keys = orderedProjects.map((entry) => entry.key);
      const from = keys.indexOf(String(event.active.id));
      const to = keys.indexOf(String(event.over.id));
      if (from < 0 || to < 0) return;
      const source = orderedProjects[from]!;
      const target = orderedProjects[to]!;
      if (spacesEnabled && projectSpaceId(source) !== projectSpaceId(target)) return;
      const [key] = keys.splice(from, 1);
      keys.splice(to, 0, key!);
      if (!allProjects) {
        setSpaceProjectOrders((orders) => {
          const key = spaceKey(activeSpaceId);
          return { ...orders, [key]: keys };
        });
        return;
      }
      setGlobalProjectOrder(keys);
      if (!source.session && !target.session) reorderProjects(source.project.id, target.project.id);
    },
    [
      appSettings.sidebarProjectSortOrder,
      orderedProjects,
      projectSpaceId,
      allProjects,
      activeSpaceId,
      setSpaceProjectOrders,
      setGlobalProjectOrder,
      reorderProjects,
      spacesEnabled,
      moveRemoteProject,
      handleMoveProjectToSpace,
    ],
  );
  const toggleWorkspaceProject = (key: string) =>
    setCollapsedWorkspaceProjects((previous) =>
      previous.includes(key) ? previous.filter((item) => item !== key) : [...previous, key],
    );
  const projectEmptyState = resolveProjectEmptyState({
    projectCount: orderedProjects.length,
    shouldShowProjectPathEntry: createProjectDialogOpen,
    threadsHydrated,
  });
  const standardProjectSidebarDataById = useMemo<
    ReadonlyMap<ProjectId, SidebarDerivedProjectData>
  >(() => {
    if (!showProjectTree) return new Map<ProjectId, SidebarDerivedProjectData>();
    return deriveSidebarProjectData({
      projects: standardProjects,
      sortedSidebarThreadsByProjectId,
      pinnedThreadIds,
      threadListExtraPagesByProjectCwd,
      normalizeProjectCwd: normalizeSidebarProjectThreadListCwd,
      activeSidebarThreadId: routeActiveSidebarThreadId ?? undefined,
      previewLimit: THREAD_PREVIEW_LIMIT,
      previewPageSize: THREAD_PREVIEW_PAGE_SIZE,
      statusThreadsByProjectId,
      resolveThreadStatus: resolveThreadStatusForSidebar,
      nestChildThreads,
      collapsedChildParentIds,
    });
  }, [
    showProjectTree,
    nestChildThreads,
    collapsedChildParentIds,
    routeActiveSidebarThreadId,
    threadListExtraPagesByProjectCwd,
    pinnedThreadIds,
    sortedSidebarThreadsByProjectId,
    standardProjects,
    resolveThreadStatusForSidebar,
    statusThreadsByProjectId,
  ]);
  const handleCreateGroupChat = useCallback(
    async (groupProjectId?: ProjectId) => {
      const targetProjectId =
        groupProjectId ??
        resolveGroupChatTargetProjectId({
          activeProject: activeRouteProject,
          groupProjects,
        });
      if (!targetProjectId) {
        void navigate({ to: "/hubs" });
        return;
      }
      await handleNewGroupChat(targetProjectId, { fresh: true });
    },
    [activeRouteProject, groupProjects, handleNewGroupChat, navigate],
  );

  const handleCreatePaletteChat = useCallback(async () => {
    try {
      if (
        await dispatchSelectedWorkspaceChatCreation(
          "chat.newChat",
          `${pathname}${activeWorkspaceSearch}`,
        )
      )
        return;
      if (isOnGroups) await handleCreateGroupChat();
      else await handleCreateHomeChat();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Could not create chat",
        description: error instanceof Error ? error.message : "Try again.",
      });
    }
  }, [pathname, activeWorkspaceSearch, isOnGroups, handleCreateGroupChat, handleCreateHomeChat]);

  const sidebarThreadSortOrder = appSettings.sidebarThreadSortOrder;
  const groupMemberThreadIdsByProjectId = useMemo(() => {
    const memberThreadIdsByProjectId = new Map<ProjectId, ReadonlySet<ThreadId>>();
    for (const project of groupProjects) {
      const memberIds = summariesByProjectId.get(project.id)?.memberThreadIds;
      if (memberIds && memberIds.length > 0) {
        memberThreadIdsByProjectId.set(project.id, new Set(memberIds));
      }
    }
    return memberThreadIdsByProjectId;
  }, [groupProjects, summariesByProjectId]);
  const groupScopedStatusThreadsByProjectId = useMemo(() => {
    if (!isOnGroups) return statusThreadsByProjectId;
    const statusThreads = [...statusThreadsByProjectId.values()].flat();
    return mergeGroupMemberThreadsIntoProjectBuckets({
      sortedSidebarThreadsByProjectId: statusThreadsByProjectId,
      threads: statusThreads,
      memberThreadIdsByProjectId: groupMemberThreadIdsByProjectId,
      includeSubagentDescendants: true,
      sortThreads: (threads) => threads,
    });
  }, [groupMemberThreadIdsByProjectId, isOnGroups, statusThreadsByProjectId]);
  const groupScopedSortedSidebarThreadsByProjectId = useMemo(() => {
    if (!isOnGroups) return sortedSidebarThreadsByProjectId;
    return mergeGroupMemberThreadsIntoProjectBuckets({
      sortedSidebarThreadsByProjectId,
      threads: displaySidebarTreeThreads,
      memberThreadIdsByProjectId: groupMemberThreadIdsByProjectId,
      sortThreads: (threads) =>
        sortThreadsForSidebar(threads, sidebarThreadSortOrder, {
          attentionFirst: sidebarThreadAttentionFirst,
          heldKeys: heldSidebarThreadSortKeys,
        }),
    });
  }, [
    displaySidebarTreeThreads,
    groupMemberThreadIdsByProjectId,
    heldSidebarThreadSortKeys,
    isOnGroups,
    sidebarThreadAttentionFirst,
    sidebarThreadSortOrder,
    sortedSidebarThreadsByProjectId,
  ]);
  const groupProjectSidebarDataById = useMemo<
    ReadonlyMap<ProjectId, SidebarDerivedProjectData>
  >(() => {
    // Off-Groups this map is unused (surfaceProjectSidebarDataById picks the
    // standard one), so skip the derivation instead of recomputing it on every
    // Projects-side store change.
    if (!isOnGroups) {
      return EMPTY_PROJECT_SIDEBAR_DATA;
    }
    return deriveSidebarProjectData({
      projects: groupProjects,
      sortedSidebarThreadsByProjectId: groupScopedSortedSidebarThreadsByProjectId,
      pinnedThreadIds,
      threadListExtraPagesByProjectCwd,
      normalizeProjectCwd: normalizeSidebarProjectThreadListCwd,
      activeSidebarThreadId: routeActiveSidebarThreadId ?? undefined,
      previewLimit: THREAD_PREVIEW_LIMIT,
      previewPageSize: THREAD_PREVIEW_PAGE_SIZE,
      statusThreadsByProjectId: groupScopedStatusThreadsByProjectId,
      resolveThreadStatus: resolveThreadStatusForSidebar,
      nestChildThreads,
      collapsedChildParentIds,
    });
  }, [
    nestChildThreads,
    collapsedChildParentIds,
    routeActiveSidebarThreadId,
    isOnGroups,
    threadListExtraPagesByProjectCwd,
    pinnedThreadIds,
    groupScopedSortedSidebarThreadsByProjectId,
    groupProjects,
    resolveThreadStatusForSidebar,
    groupScopedStatusThreadsByProjectId,
  ]);
  const surfaceProjectSidebarDataById = isOnGroups
    ? groupProjectSidebarDataById
    : standardProjectSidebarDataById;
  const allProjectsExpanded = useMemo(
    () =>
      workspaceProjects.length > 0 &&
      workspaceProjects.every((entry) =>
        entry.session
          ? !collapsedWorkspaceProjectKeys.has(entry.key)
          : projectById.get(entry.project.id)?.expanded,
      ),
    [workspaceProjects, collapsedWorkspaceProjectKeys, projectById],
  );
  // Rail layout: Spaces and single projects the user added to the rail from its "…" menu.
  const railShortcuts = useMemo(
    () =>
      resolveRailShortcuts({
        keys: appSettings.railShortcuts,
        spaceIds: new Set(spaces.map((space) => space.id)),
        projectIds: new Set(allStandardProjectsBase.map((project) => project.id)),
      }).filter((shortcut) => spacesEnabled || shortcut.kind !== "space"),
    [allStandardProjectsBase, appSettings.railShortcuts, spaces, spacesEnabled],
  );
  const railSpacesProjectSidebarData = useMemo(() => {
    if (!railSpacesProject) {
      return null;
    }
    return (
      deriveSidebarProjectData({
        projects: [{ id: railSpacesProject.id, cwd: railSpacesProject.cwd, expanded: true }],
        sortedSidebarThreadsByProjectId,
        pinnedThreadIds,
        threadListExtraPagesByProjectCwd,
        normalizeProjectCwd: normalizeSidebarProjectThreadListCwd,
        activeSidebarThreadId: routeActiveSidebarThreadId ?? undefined,
        previewLimit: THREAD_PREVIEW_LIMIT,
        previewPageSize: THREAD_PREVIEW_PAGE_SIZE,
        statusThreadsByProjectId,
        resolveThreadStatus: resolveThreadStatusForSidebar,
      }).get(railSpacesProject.id) ?? null
    );
  }, [
    pinnedThreadIds,
    railSpacesProject,
    routeActiveSidebarThreadId,
    resolveThreadStatusForSidebar,
    statusThreadsByProjectId,
    sortedSidebarThreadsByProjectId,
    threadListExtraPagesByProjectCwd,
  ]);
  const railSpacesPagedProjectId = railSpacesProject?.id ?? null;

  // Reset per-project preview paging when a folder closes so reopening starts at five rows again.
  // The Spaces drill-in shows its project as open whatever the tree says, so its paging stays.
  useEffect(() => {
    const settle = window.setTimeout(() => {
      setThreadListExtraPagesByProjectCwd((current) =>
        pruneProjectThreadListPagingForCollapsedProjects({
          threadListExtraPagesByProjectCwd: current,
          projects:
            railSpacesPagedProjectId === null
              ? standardProjects
              : standardProjects.filter((project) => project.id !== railSpacesPagedProjectId),
          normalizeProjectCwd: normalizeSidebarProjectThreadListCwd,
        }),
      );
    }, 0);
    return () => window.clearTimeout(settle);
  }, [railSpacesPagedProjectId, standardProjects]);

  useEffect(() => {
    if (!shouldPrunePinnedThreads({ threadsHydrated })) {
      return;
    }
    prunePinnedProjects(
      allStandardProjectsBase.map((project) => project.id),
      projectById,
    );
    prunePinnedProjectAgents(projects.map((project) => project.id));
  }, [
    allStandardProjectsBase,
    projectById,
    projects,
    prunePinnedProjectAgents,
    prunePinnedProjects,
    threadsHydrated,
  ]);

  useEffect(() => {
    const settle = window.setTimeout(() => {
      setDismissedThreadStatusKeyByThreadId((current) => {
        const nextEntries = Object.entries(current).filter(([threadId]) =>
          Object.hasOwn(sidebarThreadSummaryById, threadId),
        );
        if (nextEntries.length === Object.keys(current).length) {
          return current;
        }
        return Object.fromEntries(nextEntries);
      });
    }, 0);
    return () => window.clearTimeout(settle);
  }, [sidebarThreadSummaryById]);

  useEffect(() => {
    persistSidebarUiState({
      chatSectionExpanded,
      chatThreadListExtraPages,
      projectThreadListExtraPagesByCwd: Object.fromEntries(threadListExtraPagesByProjectCwd),
      dismissedThreadStatusKeyByThreadId,
      lastThreadRoute,
      activityViewEnabled,
      activityScope,
      activityGroupMode,
    });
  }, [
    activityScope,
    activityGroupMode,
    activityViewEnabled,
    chatSectionExpanded,
    chatThreadListExtraPages,
    dismissedThreadStatusKeyByThreadId,
    threadListExtraPagesByProjectCwd,
    lastThreadRoute,
  ]);

  useEffect(() => {
    if (isOnSettings || routeThreadId === null) {
      return;
    }

    const nextLastThreadRoute = {
      threadId: routeThreadId,
      ...(routeSearch.splitViewId ? { splitViewId: routeSearch.splitViewId } : {}),
    };
    const settle = window.setTimeout(() => {
      setLastThreadRoute((current) => {
        if (
          current?.threadId === nextLastThreadRoute.threadId &&
          current?.splitViewId === nextLastThreadRoute.splitViewId
        ) {
          return current;
        }
        return nextLastThreadRoute;
      });
    }, 0);
    return () => window.clearTimeout(settle);
  }, [isOnSettings, routeSearch.splitViewId, routeThreadId]);

  const handleThreadClick = useCallback(
    (
      event: MouseEvent<HTMLElement>,
      threadId: ThreadId,
      orderedProjectThreadIds: readonly ThreadId[],
    ) => {
      const isMac = isMacNavigatorPlatform();
      const isModClick = isMac ? event.metaKey : event.ctrlKey;
      const isShiftClick = event.shiftKey;

      if (isModClick) {
        event.preventDefault();
        toggleThreadSelection(threadId);
        return;
      }

      if (isShiftClick) {
        event.preventDefault();
        rangeSelectTo(threadId, orderedProjectThreadIds);
        return;
      }

      activateThreadRow(threadId, event.currentTarget);
    },
    [activateThreadRow, rangeSelectTo, toggleThreadSelection],
  );

  const workspaceProjectThreadData = useMemo(
    () =>
      new Map(
        (showRailSpacesPanel
          ? remoteProjects
          : [...workspaceProjects, ...remoteGroupProjects]
        ).flatMap((entry) =>
          entry.session
            ? [
                [
                  entry.key,
                  deriveWorkspaceProjectThreadRows({
                    entry,
                    sortOrder: appSettings.sidebarThreadSortOrder,
                    activeThreadId: selectedByEnvironment.get(
                      entry.session.host.executionScope.environmentId,
                    ),
                    extraPages: workspaceProjectExtraPages.get(entry.key) ?? 0,
                    // The Spaces panel has no separate Pinned section.
                    includePinned: showRailSpacesPanel,
                  }),
                ] as const,
              ]
            : [],
        ),
      ),
    [
      showRailSpacesPanel,
      remoteProjects,
      workspaceProjects,
      remoteGroupProjects,
      appSettings.sidebarThreadSortOrder,
      selectedByEnvironment,
      workspaceProjectExtraPages,
    ],
  );
  const visibleWorkspaceThreads = useMemo(() => {
    const rows = new Map<
      string,
      { threadId: ThreadId; session: WorkspaceThreadEntry["session"] }
    >();
    const add = (threadId: ThreadId, session: WorkspaceThreadEntry["session"]) => {
      // Cached disconnected rows stay visible, but shortcuts must never activate them.
      if (session && (session.error || session.summary?.state !== "open" || !session.navigation))
        return;
      rows.set(
        workspaceThreadKey(
          session?.host.executionScope.environmentId ?? localEnvironmentId,
          threadId,
        ),
        { threadId, session },
      );
    };
    if (isOnSettings || showRailAutomationsPanel || showRailMatesPanel) return rows;
    if (activityViewEnabled && !isOnGroups) {
      const localActivityThreadIds = new Set(
        activityNonGroupSidebarThreads.map((thread) => thread.id),
      );
      for (const id of activityVisibleThreadIds) {
        const remote = workspaceActivity.remoteById.get(id);
        if (remote) add(remote.thread.id, remote.session);
        else if (localActivityThreadIds.has(id)) add(id, null);
      }
      return rows;
    }
    if (showRailSpacesPanel && railSpacesProjectSidebarData) {
      for (const entry of railSpacesProjectSidebarData.visibleEntries) add(entry.rowId, null);
      return rows;
    }
    for (const entry of visiblePinnedEntries) add(entry.rowId, null);
    for (const entry of remotePinnedThreads) add(entry.thread.id, entry.session);
    if (isOnGroups) {
      for (const entry of remoteGroupProjects) {
        if (collapsedWorkspaceProjectKeys.has(entry.key)) continue;
        for (const child of workspaceProjectThreadData.get(entry.key)?.visibleEntries ?? [])
          add(child.row.thread.id, entry.session);
      }
      for (const project of groupProjects) {
        const data = groupProjectSidebarDataById.get(project.id);
        if (!data) continue;
        if (!project.expanded) {
          if (data.activeEntryId) add(data.activeEntryId, null);
        } else {
          for (const entry of data.visibleEntries) add(entry.rowId, null);
        }
      }
      return rows;
    }
    for (const entry of workspaceProjects) {
      if (entry.session) {
        if (collapsedWorkspaceProjectKeys.has(entry.key)) continue;
        for (const child of workspaceProjectThreadData.get(entry.key)?.visibleEntries ?? [])
          add(child.row.thread.id, entry.session);
      } else {
        const data = standardProjectSidebarDataById.get(entry.project.id);
        if (!data) continue;
        if (!projectById.get(entry.project.id)?.expanded) {
          if (data.activeEntryId) add(data.activeEntryId, null);
        } else {
          for (const child of data.visibleEntries) add(child.rowId, null);
        }
      }
    }
    for (const threadId of classicSnoozedVisibleThreadIds) add(threadId, null);
    if (chatsSectionVisible && chatSectionExpanded) {
      for (const entry of renderedChatEntries)
        add(entry.row.thread.id, entry.row.workspaceEntry.session);
    }
    return rows;
  }, [
    localEnvironmentId,
    classicSnoozedVisibleThreadIds,
    isOnSettings,
    showRailAutomationsPanel,
    showRailMatesPanel,
    activityViewEnabled,
    isOnGroups,
    activityVisibleThreadIds,
    activityNonGroupSidebarThreads,
    workspaceActivity,
    showRailSpacesPanel,
    railSpacesProjectSidebarData,
    visiblePinnedEntries,
    remotePinnedThreads,
    groupProjectSidebarDataById,
    groupProjects,
    remoteGroupProjects,
    workspaceProjects,
    collapsedWorkspaceProjectKeys,
    workspaceProjectThreadData,
    standardProjectSidebarDataById,
    projectById,
    chatsSectionVisible,
    chatSectionExpanded,
    renderedChatEntries,
  ]);
  const visibleWorkspaceThreadKeys = useMemo(
    () => [...visibleWorkspaceThreads.keys()],
    [visibleWorkspaceThreads],
  );
  const activeWorkspaceThreadKey =
    pathname === "/remote"
      ? remoteActiveThreadKey
      : visualActiveSidebarThreadId
        ? workspaceThreadKey(localEnvironmentId, visualActiveSidebarThreadId)
        : undefined;
  const activateWorkspaceThread = useCallback(
    (key: string) => {
      const target = visibleWorkspaceThreads.get(key);
      if (!target) return;
      if (target.session) openWorkspacePath(target.session, `/${target.threadId}`);
      else activateThreadFromSidebarIntent(target.threadId);
    },
    [visibleWorkspaceThreads, activateThreadFromSidebarIntent],
  );
  // Only local IDs enter local detail subscriptions and git/PR queries.
  const visibleSidebarThreadIds = useMemo(
    () =>
      [...visibleWorkspaceThreads.values()]
        .filter((entry) => !entry.session)
        .map((entry) => entry.threadId),
    [visibleWorkspaceThreads],
  );
  // The workspace list already includes the current chat page and any revealed active row.
  // Range selection keeps the full history, but hidden chats must not start git polling.
  const visibleSidebarThreads = useMemo(
    () => visibleSidebarThreadIds.flatMap((id) => sidebarThreadSummaryById[id] ?? []),
    [sidebarThreadSummaryById, visibleSidebarThreadIds],
  );
  // PR badges only render on visible rows, so keep git/PR query setup off hidden project history.
  const prByThreadId = useThreadPullRequests({
    threads: visibleSidebarThreads,
    projectCwdById,
  });
  const isManualProjectSorting = appSettings.sidebarProjectSortOrder === "manual";
  const threadJumpCommandByThreadId = useMemo(() => {
    const mapping = new Map<string, NonNullable<ReturnType<typeof threadJumpCommandForIndex>>>();
    for (const [visibleThreadIndex, threadId] of visibleWorkspaceThreadKeys.entries()) {
      const jumpCommand = threadJumpCommandForIndex(visibleThreadIndex);
      if (!jumpCommand) {
        break;
      }
      mapping.set(threadId, jumpCommand);
    }

    return mapping;
  }, [visibleWorkspaceThreadKeys]);
  const threadJumpThreadIds = useMemo(
    () => [...threadJumpCommandByThreadId.keys()],
    [threadJumpCommandByThreadId],
  );
  const getCurrentSidebarShortcutContext = useCallback(
    () => ({
      terminalFocus: isTerminalFocused(),
      terminalOpen,
      terminalWorkspaceOpen,
    }),
    [terminalOpen, terminalWorkspaceOpen],
  );
  const [threadJumpLabelByThreadId, setThreadJumpLabelByThreadId] =
    useState<ReadonlyMap<string, string>>(EMPTY_THREAD_JUMP_LABELS);
  const threadJumpLabelsRef = useRef<ReadonlyMap<string, string>>(EMPTY_THREAD_JUMP_LABELS);
  useEffect(() => {
    threadJumpLabelsRef.current = threadJumpLabelByThreadId;
  }, [threadJumpLabelByThreadId]);
  const [showThreadJumpHints, setShowThreadJumpHints] = useState(false);
  const showThreadJumpHintsRef = useRef(false);
  useEffect(() => {
    showThreadJumpHintsRef.current = showThreadJumpHints;
  }, [showThreadJumpHints]);
  const visibleThreadJumpLabelByKey = showThreadJumpHints
    ? threadJumpLabelByThreadId
    : EMPTY_THREAD_JUMP_LABELS;
  // Only the numbered shortcuts have labels. Resolve those keys instead of walking
  // the full activity history, including on every update with hints hidden.
  const visibleThreadJumpLabelByThreadId = useMemo(() => {
    const labels = new Map<ThreadId, string>();
    for (const [key, label] of visibleThreadJumpLabelByKey) {
      const target = visibleWorkspaceThreads.get(key);
      if (target && !target.session) labels.set(target.threadId, label);
    }
    return labels;
  }, [visibleWorkspaceThreads, visibleThreadJumpLabelByKey]);
  const activityThreadJumpLabelByThreadId = useMemo(() => {
    if (!activityViewEnabled || !visibleThreadJumpLabelByKey.size)
      return visibleThreadJumpLabelByThreadId;
    const labels = new Map(visibleThreadJumpLabelByThreadId);
    for (const [key, label] of visibleThreadJumpLabelByKey) {
      if (visibleWorkspaceThreads.get(key)?.session) {
        labels.set(ThreadId.makeUnsafe(`workspace:${key}`), label);
      }
    }
    return labels;
  }, [
    activityViewEnabled,
    visibleWorkspaceThreads,
    visibleThreadJumpLabelByKey,
    visibleThreadJumpLabelByThreadId,
  ]);

  useEffect(() => {
    const threadIdsToPrewarm = getSidebarThreadIdsToPrewarm({
      visibleThreadIds: visibleSidebarThreadIds,
      activeThreadId: activeSidebarThreadId,
    });
    // Retaining a thread without cached detail would open a full-history
    // snapshot stream speculatively; only cursor-resumable threads are cheap
    // enough to keep warm from scroll position alone.
    const releaseCallbacks = threadIdsToPrewarm
      .filter((threadId) => hasThreadDetailResumeCursor(threadId))
      .map((threadId) => retainThreadDetailSubscription(threadId));

    return () => {
      for (const release of releaseCallbacks) {
        release();
      }
    };
  }, [activeSidebarThreadId, visibleSidebarThreadIds]);

  // Pinned rows share the thread-container label rule (project name, or
  // "Synara" for project-less chats) with the hover cards and Activity rows.
  function resolvePinnedThreadProjectLabel(projectId: ProjectId): string {
    return resolveThreadProjectLabel(projectById.get(projectId));
  }

  // Keep hover actions in the same trailing slot used by the timestamp they replace.
  function renderThreadArchiveAction(threadId: ThreadId, toneClassName: string) {
    return (
      <ThreadArchiveActionButton
        threadId={threadId}
        toneClassName={toneClassName}
        onArchive={() => void archiveThreadWithUndo(threadId)}
      />
    );
  }

  function renderThreadHoverActions(input: {
    threadId: ThreadId;
    toneClassName: string;
    isPinned: boolean;
    includePinToggle?: boolean;
  }) {
    const includePinToggle = input.includePinToggle !== false;

    return (
      <SidebarRowHoverActions threadId={input.threadId}>
        <div className="pointer-events-auto inline-flex items-center gap-2">
          {includePinToggle ? (
            <ThreadPinToggleButton
              pinned={input.isPinned}
              presentation="inline"
              toneClassName={input.toneClassName}
              onToggle={(event) => {
                event.preventDefault();
                event.stopPropagation();
                toggleThreadPinned(input.threadId);
              }}
            />
          ) : null}
          {renderThreadArchiveAction(input.threadId, input.toneClassName)}
        </div>
      </SidebarRowHoverActions>
    );
  }

  function renderThreadRowTrailingCluster(input: {
    threadJumpLabel: string | null;
    rightMetaChips: ThreadMetaChip[];
    prChip: ThreadMetaChip | null;
    threadStatus: ReturnType<typeof resolveThreadStatusForSidebar>;
    timestampToneClassName?: string;
    hoverActions: ReactNode;
  }) {
    // The jump shortcut owns the slot while it is visible; otherwise the shared
    // rule decides which status glyph shows here.
    const trailingStatus = resolveThreadStatusTrailingIndicator({
      status: input.threadStatus,
      slotOccupied: Boolean(input.threadJumpLabel),
    });
    return (
      <div className="relative flex min-w-0 items-center justify-end gap-2 group-hover/thread-row:min-w-12 group-focus-within/thread-row:min-w-12">
        {input.rightMetaChips.length > 0 ? (
          <div className={cn("shrink-0", THREAD_ROW_META_CHIP_HOVER_FADE_CLASS_NAME)}>
            <SidebarMetaChipStack chips={input.rightMetaChips} />
          </div>
        ) : null}
        {input.threadJumpLabel ? (
          <ShortcutKbd
            shortcutLabel={input.threadJumpLabel}
            title={input.threadJumpLabel}
            groupClassName={cn(THREAD_ROW_META_CHIP_HOVER_FADE_CLASS_NAME, "shrink")}
          />
        ) : null}
        {trailingStatus ? (
          // The relative time now lives in the row hover card, so the trailing
          // slot only carries the live status/loader glyph; when idle it
          // collapses and the hover action icons sit flush at the end.
          <span
            title={trailingStatus.label}
            className={threadRowStatusSlotClassName(input.timestampToneClassName)}
          >
            <SidebarStatusTrailingGlyph status={trailingStatus} />
          </span>
        ) : null}
        {input.prChip ? (
          <div className={cn("shrink-0", THREAD_ROW_META_CHIP_HOVER_FADE_CLASS_NAME)}>
            <SidebarMetaChipStack chips={[input.prChip]} />
          </div>
        ) : null}
        {input.hoverActions}
      </div>
    );
  }

  // Section header (label + hover-revealed toolbar) shared by the Threads and Groups surfaces,
  // so spacing/typography stay in lockstep; only the label and toolbar contents vary.
  // Identical "Pinned" header + rows block shared by the Threads and Groups surfaces.
  function renderPinnedThreadsSection() {
    if (visiblePinnedEntries.length === 0 && remotePinnedThreads.length === 0) {
      return null;
    }
    return (
      <div className="mb-3">
        <div className="my-1 flex min-h-8 items-center px-2">
          <span className={SIDEBAR_SECTION_LABEL_CLASS_NAME}>{t("common:app_pinned")}</span>
        </div>
        <div className="flex flex-col gap-0">
          {visiblePinnedEntries.map((entry) => renderPinnedThreadRow(entry.thread, entry))}
          {remotePinnedThreads.map((entry) => (
            <WorkspaceThreadRow
              key={entry.key}
              entry={entry}
              topLevel
              threadJumpLabel={visibleThreadJumpLabelByKey.get(entry.key) ?? null}
              renderHoverCard={renderRemoteThreadHoverCard(entry)}
            />
          ))}
        </div>
      </div>
    );
  }

  function renderSnoozedThreadRow(thread: SidebarThreadSummary) {
    return (
      <ActivityThreadRow
        key={thread.id}
        thread={thread}
        project={projectById.get(thread.projectId)}
        isActive={visualActiveSidebarThreadId === thread.id}
        isOpen={activeSidebarThreadId === thread.id}
        isSettled={false}
        isPinned={pinnedThreadIdSet.has(thread.id)}
        threadJumpLabel={visibleThreadJumpLabelByThreadId.get(thread.id) ?? null}
        hasPendingDraft={draftThreadIdSet.has(thread.id)}
        pr={
          prByThreadId.has(thread.id)
            ? (prByThreadId.get(thread.id) ?? null)
            : resolveThreadPullRequestFallback({
                branch: thread.branch,
                hasDedicatedWorktree: thread.worktreePath !== null,
                lastKnownPr: thread.lastKnownPr ?? null,
                pullRequests: thread.pullRequests,
              })
        }
        status={resolveThreadStatusForSidebar(thread)}
        onOpen={() => activateThreadFromSidebarIntent(thread.id)}
        onOpenPullRequest={(event, pr) => openThreadPullRequest(event, thread, pr)}
        onSetSettled={(settled) => setThreadSettledWithToast(thread.id, settled)}
        onReturnSnoozed={() => setThreadSnoozedUntil(thread.id, null)}
        onTogglePinned={() => toggleThreadPinned(thread.id)}
        onArchive={() => void archiveThreadWithUndo(thread.id)}
        onRename={openRenameThreadDialog}
        onRenamePointerUp={handleThreadRenamePointerUp}
        onContextMenu={(threadId, position) => {
          void handleThreadContextMenu(threadId, position);
        }}
        renderHoverCard={(anchorId) =>
          renderThreadHoverCardPopup(thread, anchorId, activeSidebarThreadId === thread.id)
        }
      />
    );
  }

  // Shared rich hover card for thread/chat rows. Worktree metadata is resolved
  // once here so pinned and nested rows stay visually and semantically identical.
  function renderThreadHoverCardPopup(
    thread: SidebarThreadSummary,
    hoverAnchorId: string,
    isActive: boolean,
  ) {
    // Activity lists chats from connected computers too; they carry the host's
    // project, status and name instead of this computer's.
    const remote = externalActivityRows.get(thread.id);
    const hoverProject = activityProjectById.get(thread.projectId) ?? null;
    const hoverMetadata = resolveThreadHoverCardMetadata({
      thread,
      project: hoverProject,
    });
    const hoverStatus = resolveThreadStatusTrailingIndicator({
      status: remote ? remote.status : resolveThreadStatusForSidebar(thread),
      isActive,
    });
    return (
      <TooltipPopup
        {...SIDEBAR_HOVER_CARD_POPUP_PROPS}
        // Zero the viewport's px-2 py-1 inset so the card's own padding matches
        // the project PreviewCard (which has no viewport). The var also drives
        // the viewport width calc, so setting it to 0 keeps the content full-width.
        viewportClassName="[--viewport-inline-padding:0px] py-0"
        anchor={createThreadHoverCardAnchor(hoverAnchorId)}
        className={cn(SIDEBAR_HOVER_CARD_SURFACE_CLASS_NAME, "whitespace-normal leading-tight")}
      >
        <ThreadHoverCardContent
          threadId={thread.id}
          title={thread.title}
          timeLabel={formatRelativeTime(
            thread.updatedAt ?? thread.createdAt,
            undefined,
            formatLocale,
          )}
          projectName={hoverMetadata.projectName}
          // A remote path means nothing here: keep the plain folder glyph.
          projectCwd={remote ? null : hoverMetadata.projectCwd}
          projectAppearance={hoverProject?.appearance ?? null}
          sourceProjectName={hoverMetadata.sourceProjectName}
          branch={hoverMetadata.branch}
          worktreeName={hoverMetadata.worktreeName}
          pullRequest={prByThreadId.get(thread.id) ?? null}
          onOpenPullRequest={openPrLink}
          model={thread.modelSelection}
          modelCatalogQueryOptions={modelQueryOptionsForProviderInstance({
            provider: thread.modelSelection.provider,
            instanceId: thread.modelSelection.instanceId ?? thread.modelSelection.provider,
            settings: appSettings,
            enabled: false,
            cwd: resolveProviderDiscoveryCwd({
              activeThreadWorktreePath: thread.worktreePath,
              activeProjectCwd: hoverProject?.cwd ?? null,
              serverCwd,
            }),
          })}
          status={hoverStatus}
          hostName={remote?.hostName ?? null}
          childThreadCount={agentChildrenByThreadId?.get(thread.id)?.length ?? 0}
        />
      </TooltipPopup>
    );
  }

  // Interactive hover card for project/folder rows: name + pin toggle, chat
  // count, path, and an "Edit project" action. Rendered inside a PreviewCard so
  // its controls stay reachable when the pointer moves into the card.
  function renderProjectHoverCardPopup(
    project: (typeof sortedProjects)[number],
    chatCount: number,
  ) {
    return (
      <PreviewCardPopup
        {...SIDEBAR_HOVER_CARD_POPUP_PROPS}
        anchor={createProjectHoverCardAnchor(project.id)}
        className={SIDEBAR_HOVER_CARD_SURFACE_CLASS_NAME}
      >
        <ProjectHoverCardContent
          name={project.name}
          cwd={project.cwd}
          appearance={project.appearance ?? null}
          isPinned={pinnedProjectIdSet.has(project.id)}
          chatCount={chatCount}
          path={abbreviateHomePath(project.cwd, homeDir)}
          onTogglePin={() => toggleProjectPinned(project.id)}
          onEditProject={() => void handleProjectContextMenuAction(project.id, "rename")}
        />
      </PreviewCardPopup>
    );
  }

  function renderPinnedThreadRow(
    thread: SidebarThreadSummary,
    nesting?: Pick<
      SidebarProjectEntry,
      "depth" | "childCount" | "childrenCollapsed" | "isLastChild" | "guideContinues"
    >,
  ) {
    const nestDepth = nesting?.depth ?? 0;
    const childCount = nesting?.childCount ?? 0;
    const childrenCollapsed = nesting?.childrenCollapsed === true;
    const threadTerminalState = selectThreadTerminalState(terminalStateByThreadId, thread.id);
    const threadEntryPoint = threadTerminalState.entryPoint;
    const terminalStatus = terminalStatusFromThreadState({
      runningTerminalIds: threadTerminalState.runningTerminalIds,
      terminalAttentionStatesById: threadTerminalState.terminalAttentionStatesById,
    });
    const terminalCount = threadTerminalState.terminalIds.length;
    const isActive = visualActiveSidebarThreadId === thread.id;
    const projectLabel = resolvePinnedThreadProjectLabel(thread.projectId);
    const rightMetaChips = resolveThreadRowMetaChips({
      thread,
      includeHandoffBadge: true,
      handoffShownInAvatar:
        threadEntryPoint !== "terminal" &&
        !isGenericChatThreadTitle(thread.title) &&
        Boolean(thread.handoff?.sourceProvider),
      threadAutomations: automationsByThreadId.get(thread.id),
    });
    const threadStatus = resolveThreadStatusForSidebar(thread);
    const pr = prByThreadId.get(thread.id) ?? null;
    const prChip = !thread.forkSourceThreadId && pr ? resolveThreadRowPrChip(pr) : null;
    const threadJumpLabel = visibleThreadJumpLabelByThreadId.get(thread.id) ?? null;
    const hoverAnchorId = createSidebarThreadHoverAnchorId({
      scope: "pinned",
      threadId: thread.id,
    });
    return (
      <Tooltip key={thread.id}>
        <TooltipTrigger
          {...SIDEBAR_HOVER_CARD_TRIGGER_PROPS}
          render={
            <div
              data-thread-hover-anchor={hoverAnchorId}
              className="group/thread-row relative w-full"
            />
          }
        >
          {renderChildThreadStems(nesting, PINNED_ROW_PADDING_PX)}
          {childCount > 0
            ? renderChildThreadsChip({
                threadId: thread.id,
                count: childCount,
                collapsed: childrenCollapsed,
                glyphLeftPx: PINNED_ROW_PADDING_PX + nestDepth * SIDEBAR_CHILD_INDENT_PX,
                overlaysGlyph: true,
              })
            : null}
          <div
            role="button"
            tabIndex={0}
            data-thread-item
            aria-label={resolveThreadRowAriaLabel(thread)}
            aria-description={prChip?.tooltip}
            className={cn(
              SIDEBAR_HEADER_ROW_CLASS_NAME,
              // Metadata and shortcut hints occupy their actual width in the flex row.
              "relative pr-2 transition-colors",
              isActive
                ? SIDEBAR_ROW_ACTIVE_CLASS_NAME
                : cn(
                    SIDEBAR_ROW_IDLE_TEXT_CLASS_NAME,
                    SIDEBAR_ROW_HOVER_CLASS_NAME,
                    threadStatus?.label === "Reminder" && SIDEBAR_ROW_SNOOZE_REMINDER_CLASS_NAME,
                  ),
            )}
            style={
              nestDepth > 0
                ? { paddingLeft: PINNED_ROW_PADDING_PX + nestDepth * SIDEBAR_CHILD_INDENT_PX }
                : undefined
            }
            onMouseEnter={() => scheduleThreadHoverPrewarm(thread.id)}
            onMouseLeave={cancelHoverPrewarm}
            onPointerDown={(event) => primeThreadActivation(event, thread.id)}
            onClick={(event) => activateThreadRow(thread.id, event.currentTarget)}
            onDoubleClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              openRenameThreadDialog(thread.id);
            }}
            onPointerUp={(event) => handleThreadRenamePointerUp(event, thread.id)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                activateThreadRow(thread.id, event.currentTarget);
              }
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              void handleThreadContextMenu(thread.id, {
                x: event.clientX,
                y: event.clientY,
              });
            }}
          >
            <SidebarThreadRowContent
              thread={thread}
              terminalEntryPoint={threadEntryPoint === "terminal"}
              terminalStatus={terminalStatus}
              terminalCount={terminalCount}
              isActive={isActive}
              variant="pinned"
              // Pinned rows have no slot before the glyph; the child-count chip takes its place.
              hideLeadingGlyph={childCount > 0}
              pendingStatusColorClass={
                threadStatus?.label === "Pending Approval" ? threadStatus.colorClass : null
              }
              suffix={
                projectLabel ? (
                  // While shortcut hints show, the project name yields width before the title.
                  <span
                    className={cn(
                      "min-w-0 max-w-[40%] truncate text-right text-ui-meta text-[var(--color-text-foreground-tertiary)]",
                      threadJumpLabel ? "shrink-[2]" : "shrink-0",
                    )}
                  >
                    {projectLabel}
                  </span>
                ) : null
              }
            />
            <div className="flex min-w-0 items-center">
              {renderThreadRowTrailingCluster({
                threadJumpLabel,
                rightMetaChips,
                prChip,
                threadStatus,
                timestampToneClassName: "text-[var(--color-text-foreground-tertiary)]",
                hoverActions: renderThreadHoverActions({
                  threadId: thread.id,
                  toneClassName: "text-[var(--color-text-foreground-tertiary)]",
                  isPinned: true,
                }),
              })}
            </div>
          </div>
        </TooltipTrigger>
        {renderThreadHoverCardPopup(thread, hoverAnchorId, activeSidebarThreadId === thread.id)}
      </Tooltip>
    );
  }

  // One parent's stem, drawn in pieces on the rows it passes: it starts under the parent's
  // glyph, runs past every descendant, and hooks into the last child's glyph. Ancestors'
  // stems continue past this row while their path still has later siblings.

  // Fold/unfold chip for a parent's agent-created children, in the empty slot before the
  // glyph. Folded, it takes the tint of the most urgent descendant it hides.
  function renderChildThreadsChip(input: {
    threadId: ThreadId;
    count: number;
    collapsed: boolean;
    /** Left edge of the row's provider glyph. */
    glyphLeftPx: number;
    /** Pinned rows have no slot before the glyph, so the chip is centred over it instead. */
    overlaysGlyph: boolean;
  }) {
    const tone = input.collapsed
      ? resolveChildThreadsTone(
          resolveChildThreadsTier(
            collectAgentCreatedDescendants(input.threadId, agentChildrenByThreadId),
            (thread) => resolveActivityPriorityTier(resolveThreadStatusForSidebar(thread)),
          ),
        )
      : "quiet";
    const left = input.overlaysGlyph
      ? input.glyphLeftPx + SIDEBAR_THREAD_GLYPH_CENTER_PX - SIDEBAR_CHILD_CHIP_WIDTH_PX / 2
      : input.glyphLeftPx - SIDEBAR_CHILD_CHIP_GAP_PX - SIDEBAR_CHILD_CHIP_WIDTH_PX;
    return (
      <SidebarChildThreadsChip
        count={input.count}
        collapsed={input.collapsed}
        tone={tone}
        onToggle={() => toggleChildParentCollapsed(input.threadId)}
        className={cn("absolute -translate-y-1/2", SIDEBAR_THREAD_ROW_FIRST_LINE_CENTER_CLASS_NAME)}
        style={{ left }}
      />
    );
  }

  function renderThreadRow(
    thread: SidebarThreadSummary,
    orderedProjectThreadIds: readonly ThreadId[],
    // Chat rows sit directly under the "Chats" header (no project nesting), so
    // their top-level rows align flush like pinned rows instead of the indented
    // column used for project-nested threads.
    topLevel = false,
    // A group member thread dispatched into a linked repo shows where it runs —
    // same small-label treatment as pinned rows' project name.
    projectContextLabel?: string,
    // Agent-created child nesting (project tree only).
    nesting?: Pick<
      SidebarProjectEntry,
      "depth" | "childCount" | "childrenCollapsed" | "isLastChild" | "guideContinues"
    >,
  ) {
    const nestDepth = nesting?.depth ?? 0;
    const threadTerminalState = selectThreadTerminalState(terminalStateByThreadId, thread.id);
    const threadEntryPoint = threadTerminalState.entryPoint;
    const isActive = visualActiveSidebarThreadId === thread.id;
    const isPinned = pinnedThreadIdSet.has(thread.id);
    const isSelected = selectedThreadIds.has(thread.id);
    const isHighlighted = isActive || isSelected;
    const threadStatus = resolveThreadStatusForSidebar(thread);
    const pr = prByThreadId.get(thread.id) ?? null;
    const terminalStatus = terminalStatusFromThreadState({
      runningTerminalIds: threadTerminalState.runningTerminalIds,
      terminalAttentionStatesById: threadTerminalState.terminalAttentionStatesById,
    });
    const terminalCount = threadTerminalState.terminalIds.length;
    const isTemporaryThread =
      temporaryThreadIds[thread.id] === true ||
      draftThreadsByThreadId[thread.id]?.isTemporary === true;
    const secondaryMetaClass = isHighlighted
      ? "text-muted-foreground dark:text-muted-foreground"
      : "text-[var(--color-text-foreground-tertiary)]";
    const rightMetaChips = resolveThreadRowMetaChips({
      thread,
      includeHandoffBadge: !isTemporaryThread,
      handoffShownInAvatar:
        threadEntryPoint !== "terminal" &&
        !isGenericChatThreadTitle(thread.title) &&
        Boolean(thread.handoff?.sourceProvider),
      threadAutomations: automationsByThreadId.get(thread.id),
    });
    const prChip = !thread.forkSourceThreadId && pr ? resolveThreadRowPrChip(pr) : null;
    const threadJumpLabel = visibleThreadJumpLabelByThreadId.get(thread.id) ?? null;
    const hoverAnchorId = createSidebarThreadHoverAnchorId({
      scope: topLevel ? "chat" : "project",
      threadId: thread.id,
    });

    const childCount = nesting?.childCount ?? 0;
    const childrenCollapsed = nesting?.childrenCollapsed === true;
    return (
      <SidebarMenuSubItem
        key={thread.id}
        data-thread-hover-anchor={hoverAnchorId}
        className={cn("group/thread-row w-full", SIDEBAR_SESSION_HEIGHT_CLASS_NAME)}
        data-thread-item
      >
        {renderChildThreadStems(nesting, SIDEBAR_THREAD_ROW_PADDING_PX)}
        {childCount > 0
          ? renderChildThreadsChip({
              threadId: thread.id,
              count: childCount,
              collapsed: childrenCollapsed,
              glyphLeftPx: SIDEBAR_THREAD_ROW_PADDING_PX + nestDepth * SIDEBAR_CHILD_INDENT_PX,
              overlaysGlyph: false,
            })
          : null}
        <Tooltip>
          <TooltipTrigger
            {...SIDEBAR_HOVER_CARD_TRIGGER_PROPS}
            render={
              <SidebarMenuSubButton
                render={<div role="button" tabIndex={0} />}
                data-thread-entry-point={threadEntryPoint}
                size="sm"
                isActive={isActive}
                aria-label={resolveThreadRowAriaLabel(thread)}
                aria-description={prChip?.tooltip}
                className={cn(
                  resolveThreadRowClassName({
                    isActive,
                    isSelected,
                    isSnoozeReminder: threadStatus?.label === "Reminder",
                  }),
                  "pr-2 rounded-lg data-[active=true]:bg-foreground/8",
                )}
                style={
                  nestDepth > 0
                    ? {
                        paddingLeft:
                          SIDEBAR_THREAD_ROW_PADDING_PX + nestDepth * SIDEBAR_CHILD_INDENT_PX,
                      }
                    : undefined
                }
                draggable
                onDragStart={(event) => beginThreadDrag(event, thread.id)}
                onDragEnd={endThreadDrag}
                onClick={(event) => {
                  handleThreadClick(event, thread.id, orderedProjectThreadIds);
                }}
                onMouseEnter={() => scheduleThreadHoverPrewarm(thread.id)}
                onMouseLeave={cancelHoverPrewarm}
                onPointerDown={(event) => primeThreadActivation(event, thread.id)}
                onDoubleClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  openRenameThreadDialog(thread.id);
                }}
                onPointerUp={(event) => handleThreadRenamePointerUp(event, thread.id)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  activateThreadRow(thread.id, event.currentTarget);
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  // A right-click inside an active multi-selection acts on the whole
                  // selection; anywhere else it drops the selection and targets the row.
                  if (selectedThreadIds.size > 0 && selectedThreadIds.has(thread.id)) {
                    void handleMultiSelectContextMenu({
                      x: event.clientX,
                      y: event.clientY,
                    });
                    return;
                  }
                  if (selectedThreadIds.size > 0) {
                    clearSelection();
                  }
                  void handleThreadContextMenu(thread.id, {
                    x: event.clientX,
                    y: event.clientY,
                  });
                }}
              />
            }
          >
            <SidebarThreadRowContent
              thread={thread}
              terminalEntryPoint={threadEntryPoint === "terminal"}
              terminalStatus={terminalStatus}
              terminalCount={terminalCount}
              isActive={isActive}
              variant="standard"
              statusLabel={
                threadStatus ? t(THREAD_STATUS_LABEL_KEYS[threadStatus.label]) : undefined
              }
              pendingStatusColorClass={
                threadStatus?.label === "Pending Approval" ? threadStatus.colorClass : null
              }
              suffix={
                isTemporaryThread ? (
                  <div className="ml-auto flex shrink-0 items-center gap-1.5 pr-1">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span className="inline-flex shrink-0 items-center text-[var(--color-text-foreground-tertiary)]">
                            <TemporaryThreadIcon />
                          </span>
                        }
                      />
                      <TooltipPopup side="top">{t("chat:temporaryChat_ariaLabel")}</TooltipPopup>
                    </Tooltip>
                  </div>
                ) : projectContextLabel ? (
                  <span className="min-w-0 max-w-[40%] shrink truncate pl-1 pr-1 text-ui-meta text-[var(--color-text-foreground-tertiary)]">
                    {projectContextLabel}
                  </span>
                ) : undefined
              }
            />
            <div className="flex min-w-0 items-center">
              {renderThreadRowTrailingCluster({
                threadJumpLabel,
                rightMetaChips,
                prChip,
                threadStatus,
                timestampToneClassName: secondaryMetaClass,
                hoverActions: renderThreadHoverActions({
                  threadId: thread.id,
                  toneClassName: secondaryMetaClass,
                  isPinned,
                }),
              })}
            </div>
          </TooltipTrigger>
          {renderThreadHoverCardPopup(thread, hoverAnchorId, activeSidebarThreadId === thread.id)}
        </Tooltip>
      </SidebarMenuSubItem>
    );
  }

  // Inbox / new terminal thread / new thread for one project. Shared by the tree's
  // hover toolbar and the rail layout's Spaces drill-in header.
  function renderProjectThreadActions(project: (typeof sortedProjects)[number]) {
    return (
      <>
        <SidebarIconButton
          icon={CodeReviewIcon}
          label={t("workspace:openCodeReviewFor", { value0: project.name })}
          tooltip={t("workspace:codeReview")}
          tooltipSide="top"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            // Opens the in-app inbox scoped to this project for this visit (the URL
            // override leaves the saved project filter alone) instead of leaving for GitHub.
            void navigate({ to: "/pull-requests", search: { projectId: project.id } });
          }}
        />
        <SidebarIconButton
          icon={TerminalIcon}
          label={t("workspace:createNewTerminalThreadIn", { value0: project.name })}
          tooltip={
            newTerminalThreadShortcutLabel
              ? t("workspace:newTerminalThread", { value0: newTerminalThreadShortcutLabel })
              : t("workspace:sections_newTerminalThread")
          }
          tooltipSide="top"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            void handleNewThread(project.id, { entryPoint: "terminal" });
          }}
        />
        <SidebarIconButton
          icon={NewThreadIcon}
          label={t("workspace:createNewThreadIn", { value0: project.name })}
          tooltip={
            newThreadShortcutLabel
              ? t("workspace:newThread", { value0: String(newThreadShortcutLabel) })
              : t("chat:sections_newThread")
          }
          tooltipSide="top"
          data-testid="new-thread-button"
          onMouseEnter={() => {
            prefetchModelsForProjectNewThread(project.id, { passive: true });
          }}
          onFocus={() => {
            prefetchModelsForProjectNewThread(project.id, { passive: true });
          }}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            prefetchModelsForProjectNewThread(project.id, { includeDroid: true });
            void handleNewThread(project.id);
          }}
        />
      </>
    );
  }

  // A project's thread rows plus its show more/less paging. Shared by the tree's folder
  // disclosure and the rail layout's Spaces drill-in.
  function renderProjectThreadList(
    project: (typeof sortedProjects)[number],
    projectSidebarData: SidebarDerivedProjectData,
  ) {
    const {
      orderedProjectThreadIds,
      visibleEntries,
      threadListExtraPages,
      canShowMoreThreads,
      canShowLessThreads,
    } = projectSidebarData;
    return (
      <>
        {visibleEntries.map((entry) =>
          renderThreadRow(entry.thread, orderedProjectThreadIds, false, undefined, entry),
        )}

        {(canShowMoreThreads || canShowLessThreads) && (
          <SidebarMenuSubItem className="w-full">
            <div className="flex w-full items-center gap-1">
              {canShowMoreThreads && (
                <SidebarMenuSubButton
                  render={<button type="button" />}
                  data-thread-selection-safe
                  size="sm"
                  className="h-7 flex-1 translate-x-0 justify-start rounded-lg pr-2 pl-8 text-left text-ui text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent active:text-foreground"
                  onMouseDown={preventFocusOnMouseDown}
                  onClick={() => {
                    showMoreThreadsForProject(project.cwd, threadListExtraPages);
                  }}
                >
                  <span>{t("workspace:timeline_showMore")}</span>
                </SidebarMenuSubButton>
              )}
              {canShowLessThreads && (
                <SidebarMenuSubButton
                  render={<button type="button" />}
                  data-thread-selection-safe
                  size="sm"
                  className={cn(
                    "h-7 translate-x-0 justify-start rounded-lg text-left text-ui text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent active:text-foreground",
                    // Keep the left indent when "Show less" is the only affordance left.
                    canShowMoreThreads ? "w-auto flex-none px-2" : "flex-1 pr-2 pl-8",
                  )}
                  onMouseDown={preventFocusOnMouseDown}
                  onClick={() => {
                    showLessThreadsForProject(project.cwd, threadListExtraPages);
                  }}
                >
                  <span>{t("workspace:timeline_showLess")}</span>
                </SidebarMenuSubButton>
              )}
            </div>
          </SidebarMenuSubItem>
        )}
      </>
    );
  }

  // A project reads as "running" when Synara tracks a run for it or when a local server
  // (possibly started outside Synara) is attributed by cwd. Shared by the tree's project
  // header and the rail layout's Spaces rows.
  function isSidebarProjectRunning(projectId: ProjectId): boolean {
    return (
      (projectRunsByProjectId[projectId] ?? null) !== null ||
      (projectRunServerByProjectId.get(projectId) ?? null) !== null
    );
  }

  function renderProjectItem(
    project: (typeof sortedProjects)[number],
    dragHandleProps: SortableProjectHandleProps | null,
  ) {
    const isProjectPinned = pinnedProjectIdSet.has(project.id);
    const projectSidebarData = surfaceProjectSidebarDataById.get(project.id);
    if (!projectSidebarData) {
      return null;
    }
    const { allProjectThreadCount, projectStatus } = projectSidebarData;
    const projectFolderIconClassName = isProjectPinned
      ? "opacity-0"
      : sidebarHoverRevealHideClassName("project-header");
    const isProjectRunning = isSidebarProjectRunning(project.id);
    const collapsedProjectStatus = project.expanded ? null : projectStatus;
    // The "open dev server" affordance now lives in the project context menu, so
    // the hover toolbar always reserves space for the three thread actions. The
    // reserve lives on the *name* container (not the button) so only the truncating
    // name yields to the overlay toolbar; the trailing run dot stays put and fades
    // in place instead of sliding left. Focus is read from the group because the
    // name container itself is not focusable — the row's button is.
    const projectToolbarReserveClassName =
      "group-hover/project-header:pr-[4.75rem] project-header-focus:pr-[4.75rem]";
    // Configured display name only — folder identity lives in the hover card (#1000).
    const projectRowLabel = resolveSidebarProjectRowLabel(project);

    return (
      <div className={SIDEBAR_PROJECT_GROUP_CLASS_NAME}>
        <PreviewCard>
          <PreviewCardTrigger
            {...SIDEBAR_HOVER_CARD_TRIGGER_PROPS}
            render={
              <div
                className="group/project-header relative"
                data-project-hover-anchor={project.id}
              />
            }
          >
            <SidebarMenuButton
              aria-expanded={project.expanded}
              ref={isManualProjectSorting ? dragHandleProps?.setActivatorNodeRef : undefined}
              size="sm"
              className={cn(
                SIDEBAR_HEADER_ROW_CLASS_NAME,
                "hover:bg-[var(--sidebar-accent)] group-hover/project-header:bg-[var(--sidebar-accent)] group-hover/project-header:text-[var(--sidebar-accent-foreground)]",
                isManualProjectSorting ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
              )}
              {...(isManualProjectSorting && dragHandleProps ? dragHandleProps.attributes : {})}
              {...(isManualProjectSorting && dragHandleProps ? dragHandleProps.listeners : {})}
              {...(spacesEnabled && !isManualProjectSorting && spaces.length > 0
                ? {
                    // Native drag-to-file: drop the row on a space tab to move the
                    // project. Manual sort mode is excluded because dnd-kit owns the
                    // drag gesture there for reordering.
                    draggable: true,
                    onDragStart: (event: ReactDragEvent<HTMLButtonElement>) => {
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData(
                        PROJECT_SPACE_DRAG_MIME,
                        JSON.stringify({ projectId: project.id }),
                      );
                    },
                  }
                : {})}
              onPointerDownCapture={handleProjectTitlePointerDownCapture}
              onClick={(event) => handleProjectTitleClick(event, project.id)}
              onKeyDown={(event) => handleProjectTitleKeyDown(event, project.id)}
              onContextMenu={(event) => {
                event.preventDefault();
                void handleProjectContextMenu(project.id, {
                  x: event.clientX,
                  y: event.clientY,
                });
              }}
            >
              <SidebarProjectRowContent
                icon={
                  <ProjectSidebarIcon
                    cwd={project.cwd}
                    expanded={project.expanded}
                    appearance={project.appearance}
                  />
                }
                label={projectRowLabel}
                labelAccessory={
                  <DisclosureChevron
                    open={project.expanded}
                    className={PROJECT_ROW_CHEVRON_CLASS_NAME}
                  />
                }
                iconClassName={projectFolderIconClassName}
                reserveClassName={projectToolbarReserveClassName}
                trailing={
                  isProjectRunning || collapsedProjectStatus ? (
                    <span
                      aria-label={
                        collapsedProjectStatus
                          ? t("workspace:projectStatus", {
                              value0: t(THREAD_STATUS_LABEL_KEYS[collapsedProjectStatus.label]),
                            })
                          : undefined
                      }
                      title={
                        collapsedProjectStatus
                          ? t(THREAD_STATUS_LABEL_KEYS[collapsedProjectStatus.label])
                          : undefined
                      }
                      className={cn(
                        "ml-auto flex min-w-[1.625rem] shrink-0 items-center justify-end gap-2 self-center",
                        sidebarHoverRevealHideClassName("project-header"),
                      )}
                    >
                      {isProjectRunning ? <ProjectRunIndicatorDot /> : null}
                      {collapsedProjectStatus ? (
                        <SidebarStatusTrailingGlyph status={collapsedProjectStatus} />
                      ) : null}
                    </span>
                  ) : null
                }
              />
            </SidebarMenuButton>
            <button
              type="button"
              aria-label={pinActionLabel(project.name, isProjectPinned)}
              aria-pressed={isProjectPinned}
              title={pinActionLabel(project.name, isProjectPinned)}
              className={cn(
                SIDEBAR_HEADER_LEADING_ACTION_CLASS_NAME,
                SIDEBAR_ROW_LABEL_TEXT_CLASS_NAME,
                isProjectPinned
                  ? "pointer-events-auto opacity-100"
                  : SIDEBAR_HEADER_LEADING_ACTION_REVEAL_CLASS_NAME,
              )}
              onMouseDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                toggleProjectPinned(project.id);
              }}
            >
              <PinStatusIcon pinned={isProjectPinned} className="size-3.5" />
            </button>
            <SidebarSectionToolbar placement="overlay" revealOnHover>
              {renderProjectThreadActions(project)}
            </SidebarSectionToolbar>
          </PreviewCardTrigger>
          {renderProjectHoverCardPopup(project, allProjectThreadCount)}
        </PreviewCard>

        <div
          className={cn(
            disclosureShellClassName(project.expanded),
            SIDEBAR_NESTED_LIST_OFFSET_CLASS_NAME,
          )}
        >
          <div className={DISCLOSURE_INNER_CLASS}>
            <SidebarMenuSub
              className={cn(
                "mx-0 my-0 w-full translate-x-0 border-l-0 px-0 py-0",
                SIDEBAR_NESTED_LIST_GAP_CLASS_NAME,
                disclosureContentClassName(project.expanded),
              )}
            >
              {renderProjectThreadList(project, projectSidebarData)}
            </SidebarMenuSub>
          </div>
        </div>
      </div>
    );
  }

  function renderProjectList(entries: readonly WorkspaceProjectEntry[]) {
    return (
      <SidebarMenu
        ref={isManualProjectSorting ? undefined : attachProjectListAutoAnimateRef}
        className="gap-1.5"
      >
        {isManualProjectSorting ? (
          <SortableContext
            items={entries.map((entry) => entry.key)}
            strategy={verticalListSortingStrategy}
          >
            {entries.map((entry) => (
              <SortableProjectItem key={entry.key} projectId={entry.key}>
                {(dragHandleProps) => renderWorkspaceProject(entry, dragHandleProps)}
              </SortableProjectItem>
            ))}
          </SortableContext>
        ) : (
          entries.map((entry) => (
            <SidebarMenuItem key={entry.key} className="rounded-md">
              {renderWorkspaceProject(entry, null)}
            </SidebarMenuItem>
          ))
        )}
      </SidebarMenu>
    );
  }

  function renderWorkspaceProject(
    entry: WorkspaceProjectEntry,
    dragHandleProps: SortableProjectHandleProps | null,
  ) {
    if (!entry.session) {
      const project = projectById.get(entry.project.id);
      return project ? renderProjectItem(project, dragHandleProps) : null;
    }
    const threadRows = workspaceProjectThreadData.get(entry.key);
    if (!threadRows) return null;
    const environmentId = entry.session.host.executionScope.environmentId;
    return (
      <WorkspaceProjectItem
        entry={entry}
        threadRows={threadRows}
        {...(!allProjects && entry.project.section === "projects"
          ? {
              onToggleSpacePin: () => toggleScopedProjectPin({ checkout: entry.key }),
            }
          : {})}
        spaceMenu={
          spacesEnabled && entry.project.section === "projects" ? (
            <MoveProjectToSpaceMenu
              spaceId={remoteProjectSpaces.get(entry.key) ?? null}
              spaces={spaces}
              voidSpace={voidSpace}
              onMove={(spaceId) => {
                useRemoteProjectSpacesStore
                  .getState()
                  .assignSpace({ environmentId, projectId: entry.project.id }, spaceId);
              }}
            />
          ) : null
        }
        renderThreadHoverCard={renderRemoteThreadHoverCard}
        expanded={!collapsedWorkspaceProjectKeys.has(entry.key)}
        onToggle={() => {
          if (dragInProgressRef.current) return;
          if (suppressProjectClickAfterDragRef.current) {
            suppressProjectClickAfterDragRef.current = false;
            return;
          }
          clearSelection();
          toggleWorkspaceProject(entry.key);
        }}
        onExtraPagesChange={(extraPages) =>
          setWorkspaceProjectExtraPages((current) => new Map(current).set(entry.key, extraPages))
        }
        threadJumpLabels={visibleThreadJumpLabelByKey}
        dragHandleProps={dragHandleProps}
        manualSorting={isManualProjectSorting}
      />
    );
  }

  // Pinned project shortcuts still open their thread list directly.
  function renderRailSpacesPanel() {
    if (railSpacesProject && railSpacesProjectSidebarData) {
      return (
        <SidebarGroup className="px-2 py-1">
          <div className="my-1 flex min-h-8 min-w-0 items-center gap-2 ps-1 pe-2">
            <SidebarIconButton
              icon={BackArrowIcon}
              label={t("workspace:backToProjects")}
              tooltip={t("workspace:backToProjects")}
              tooltipSide="bottom"
              onClick={() => {
                closeRailSpacesProject();
                selectRailPanelItem("home");
              }}
            />
            <span className={SIDEBAR_PROJECT_NAME_CLASS_NAME}>
              {resolveSidebarProjectRowLabel(railSpacesProject)}
            </span>
            <SidebarSectionToolbar>
              {renderProjectThreadActions(railSpacesProject)}
            </SidebarSectionToolbar>
          </div>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuSub
                className={cn(
                  "mx-0 my-0 w-full translate-x-0 border-l-0 px-0 py-0",
                  SIDEBAR_NESTED_LIST_GAP_CLASS_NAME,
                )}
              >
                {renderProjectThreadList(railSpacesProject, railSpacesProjectSidebarData)}
              </SidebarMenuSub>
            </SidebarMenuItem>
          </SidebarMenu>
          {railSpacesProjectSidebarData.visibleEntries.length === 0 ? (
            <div className={SIDEBAR_EMPTY_STATE_CLASS_NAME}>{t("workspace:noThreadsYet")}</div>
          ) : null}
        </SidebarGroup>
      );
    }
    return null;
  }

  const handleProjectTitleClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>, projectId: ProjectId) => {
      if (dragInProgressRef.current) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (suppressProjectClickAfterDragRef.current) {
        // Consume the synthetic click emitted after a drag release.
        suppressProjectClickAfterDragRef.current = false;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (selectedThreadIds.size > 0) {
        clearSelection();
      }
      toggleProject(projectId);
    },
    [clearSelection, selectedThreadIds.size, toggleProject],
  );

  const handleProjectTitleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>, projectId: ProjectId) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      if (dragInProgressRef.current) {
        return;
      }
      toggleProject(projectId);
    },
    [toggleProject],
  );

  useEffect(() => {
    const onMouseDown = (event: globalThis.MouseEvent) => {
      if (selectedThreadIds.size === 0) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!shouldClearThreadSelectionOnMouseDown(target)) return;
      clearSelection();
    };

    window.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [clearSelection, selectedThreadIds.size]);

  // Reads the latest threads at key time without re-subscribing the shortcut listener on
  // every thread update. Same threads and tiers as the bell's dot, so the chord goes where
  // the dot points.
  const openNextThreadNeedingAttention = useEffectEvent(() => {
    const nextThreadId = findNextThreadNeedingAttention(
      visibleNonGroupSidebarThreads,
      activeSidebarThreadId,
      resolveActivityPriorityTierForSidebar,
    );
    if (nextThreadId) activateThreadFromSidebarIntent(nextThreadId);
  });

  useEffect(() => {
    const clearThreadJumpHints = () => {
      setThreadJumpLabelByThreadId((current) =>
        current === EMPTY_THREAD_JUMP_LABELS ? current : EMPTY_THREAD_JUMP_LABELS,
      );
      setShowThreadJumpHints(false);
    };
    const shouldIgnoreThreadJumpHintUpdate = (event: KeyboardEvent) =>
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key !== "Meta" &&
      event.key !== "Control" &&
      event.key !== "Alt" &&
      event.key !== "Shift" &&
      !showThreadJumpHintsRef.current &&
      threadJumpLabelsRef.current === EMPTY_THREAD_JUMP_LABELS;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;

      const shortcutContext =
        (event as WorkspaceSidebarKeyboardEvent).workspaceShortcutContext ??
        getCurrentSidebarShortcutContext();
      if (!shouldIgnoreThreadJumpHintUpdate(event)) {
        const shouldShowHints = shouldShowThreadJumpHints(event, keybindings, {
          platform: navigator.platform,
          context: shortcutContext,
        });
        if (!shouldShowHints) {
          if (
            showThreadJumpHintsRef.current ||
            threadJumpLabelsRef.current !== EMPTY_THREAD_JUMP_LABELS
          ) {
            clearThreadJumpHints();
          }
        } else {
          setThreadJumpLabelByThreadId((current) => {
            const nextLabelMap = buildThreadJumpLabelMap({
              keybindings,
              platform: navigator.platform,
              terminalOpen: shortcutContext.terminalOpen,
              threadJumpCommandByThreadId,
            });
            return threadJumpLabelMapsEqual(current, nextLabelMap) ? current : nextLabelMap;
          });
          setShowThreadJumpHints(true);
        }
      }

      const command = resolveShortcutCommand(event, keybindings, {
        context: shortcutContext,
      });
      if (command === "sidebar.search") {
        event.preventDefault();
        event.stopPropagation();
        setSearchPaletteMode("search");
        setSearchPaletteOpen((prev) => !prev || searchPaletteMode !== "search");
        return;
      }
      if (command === "sidebar.activity") {
        event.preventDefault();
        event.stopPropagation();
        const shouldOpenActivity = isOnSettings || isOnGroups || !activityViewEnabled;
        setActivityViewEnabledSmoothly(shouldOpenActivity);
        if (shouldOpenActivity && (isOnSettings || isOnGroups)) {
          handleSidebarViewChange("threads");
        }
        return;
      }
      if (command === "sidebar.addProject") {
        event.preventDefault();
        event.stopPropagation();
        setCreateProjectDialogOpen(true);
        return;
      }
      if (command === "sidebar.importThread") {
        event.preventDefault();
        event.stopPropagation();
        setSearchPaletteMode("import");
        setSearchPaletteOpen((prev) => !prev || searchPaletteMode !== "import");
        return;
      }
      if (command === "settings.usage") {
        event.preventDefault();
        event.stopPropagation();
        void navigate({
          to: "/settings",
          search: { section: "usage", computer: "local" },
        });
        return;
      }
      const spaceJumpIndex = spaceJumpIndexFromCommand(command ?? "");
      if (command === "space.previous" || command === "space.next" || spaceJumpIndex !== null) {
        if (!spacesEnabled || !isProjectsSidebarSurface({ isOnSettings, isOnGroups })) return;
        const count = spaces.length + 2;
        const index = allProjects ? 0 : spaces.findIndex((space) => space.id === activeSpaceId) + 2;
        const next =
          spaceJumpIndex ?? (index + (command === "space.previous" ? -1 : 1) + count) % count;
        if (next >= count) return;
        event.preventDefault();
        event.stopPropagation();
        selectRailPanelItem("home");
        setActivityViewEnabledSmoothly(false);
        if (next === 0) handleSelectAllProjects();
        else handleSelectSpace(spaces[next - 2]?.id ?? null);
        return;
      }
      const jumpIndex = threadJumpIndexFromCommand(command ?? "");
      if (jumpIndex !== null) {
        // The open model picker addresses its rows with the same mod+digit chord.
        if (isModelPickerShortcutScopeActive()) return;
        event.preventDefault();
        event.stopPropagation();
        // On SynMate the digits pick mates in the sidebar's order: SynMate, pinned, then the rest.
        if (isOnMates) {
          const { tiles, rows } = sidebarMateOrder(matesMates, readWorkspaceSessions());
          const target = [...tiles, ...rows][jumpIndex];
          if (target) openSidebarMate(target, openMate);
          return;
        }
        const threadJumpTargetId = threadJumpThreadIds[jumpIndex];
        if (threadJumpTargetId) {
          activateWorkspaceThread(threadJumpTargetId);
        }
        return;
      }
      if (command === "chat.attention.next") {
        event.preventDefault();
        event.stopPropagation();
        openNextThreadNeedingAttention();
        return;
      }
      if (command !== "chat.visible.next" && command !== "chat.visible.previous") {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      const nextThreadId = getNextVisibleSidebarThreadId({
        visibleThreadIds: visibleWorkspaceThreadKeys,
        activeThreadId: activeWorkspaceThreadKey,
        direction: command === "chat.visible.previous" ? "backward" : "forward",
      });
      if (nextThreadId && nextThreadId !== activeWorkspaceThreadKey) {
        activateWorkspaceThread(nextThreadId);
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (shouldIgnoreThreadJumpHintUpdate(event)) {
        return;
      }
      const shortcutContext =
        (event as WorkspaceSidebarKeyboardEvent).workspaceShortcutContext ??
        getCurrentSidebarShortcutContext();
      const shouldShowHints = shouldShowThreadJumpHints(event, keybindings, {
        platform: navigator.platform,
        context: shortcutContext,
      });
      if (!shouldShowHints) {
        clearThreadJumpHints();
        return;
      }
      setThreadJumpLabelByThreadId((current) => {
        const nextLabelMap = buildThreadJumpLabelMap({
          keybindings,
          platform: navigator.platform,
          terminalOpen: shortcutContext.terminalOpen,
          threadJumpCommandByThreadId,
        });
        return threadJumpLabelMapsEqual(current, nextLabelMap) ? current : nextLabelMap;
      });
      setShowThreadJumpHints(true);
    };
    const onWindowBlur = () => {
      clearThreadJumpHints();
    };

    window.addEventListener("keydown", onKeyDown, { capture: true });
    window.addEventListener("keyup", onKeyUp, { capture: true });
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      window.removeEventListener("keyup", onKeyUp, { capture: true });
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [
    activateThreadFromSidebarIntent,
    activeSidebarThreadId,
    visualActiveSidebarThreadId,
    activeSpaceId,
    allProjects,
    spacesEnabled,
    handleSelectAllProjects,
    selectRailPanelItem,
    activityViewEnabled,
    handleSelectSpace,
    handleSidebarViewChange,
    keybindings,
    getCurrentSidebarShortcutContext,
    homeDir,
    isOnSettings,
    isOnGroups,
    navigate,
    searchPaletteMode,
    setActivityViewEnabledSmoothly,
    setCreateProjectDialogOpen,
    spaces,
    threadJumpCommandByThreadId,
    threadJumpThreadIds,
    visibleWorkspaceThreadKeys,
    activeWorkspaceThreadKey,
    activateWorkspaceThread,
    isOnMates,
    matesMates,
    openMate,
  ]);

  useEffect(() => {
    if (!isElectron) return;
    const bridge = window.desktopBridge;
    if (
      !bridge ||
      typeof bridge.getUpdateState !== "function" ||
      typeof bridge.onUpdateState !== "function"
    ) {
      return;
    }

    let disposed = false;
    let receivedSubscriptionUpdate = false;
    const unsubscribe = bridge.onUpdateState((nextState) => {
      if (disposed) return;
      receivedSubscriptionUpdate = true;
      setDesktopUpdateState(nextState);
    });

    void bridge
      .getUpdateState()
      .then((nextState) => {
        if (disposed || receivedSubscriptionUpdate) return;
        setDesktopUpdateState(nextState);
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);

  // Single entry point for update error toasts. Attaches the manual-download
  // fallback (copy link + "Download manually") whenever a release URL is known,
  // and dedupes by error signature so the same failure is not toasted twice.
  const surfaceDesktopUpdateError = useCallback(
    (input: { title: string; description: string; state: DesktopUpdateState | null }) => {
      const signature = getDesktopUpdateErrorSignature(input.state) ?? `adhoc:${input.description}`;
      if (lastDesktopUpdateErrorToastSignatureRef.current === signature) {
        return;
      }
      lastDesktopUpdateErrorToastSignatureRef.current = signature;
      const releaseUrl = input.state?.releaseUrl ?? null;
      const recommendManualDownload = shouldRecommendManualDesktopDownload(input.state);
      const fallbackProps = releaseUrl
        ? {
            data: { copyText: releaseUrl },
            actionProps: {
              children: "Download manually",
              onClick: () => {
                void window.desktopBridge?.openExternal(releaseUrl);
              },
            },
          }
        : {};
      toastManager.add({
        type: "error",
        title: recommendManualDownload ? t("workspace:downloadTheUpdateManually") : input.title,
        description: recommendManualDownload
          ? t("workspace:automaticInstallationHasFailedTimesDownloadManuallyToFinish", {
              value0: input.state?.installFailureCount ?? 0,
              value1: input.state?.availableVersion ?? t("workspace:theUpdate"),
            })
          : input.description,
        ...fallbackProps,
      });
    },
    [t],
  );

  // The install watchdog (and any background-pushed failure) flips the update
  // state to a download/install error without going through a click handler, so
  // the fallback must also be surfaced reactively here. Dedup keeps it from
  // doubling up with the click-handler toast for user-initiated failures.
  useEffect(() => {
    if (!getDesktopUpdateErrorSignature(desktopUpdateState)) {
      // Returning to any non-error state (new download, success, up-to-date)
      // clears the dedup key so the next distinct failure notifies again.
      lastDesktopUpdateErrorToastSignatureRef.current = null;
      return;
    }
    if (!desktopUpdateState?.releaseUrl) {
      return;
    }
    surfaceDesktopUpdateError({
      title:
        desktopUpdateState.errorContext === "install"
          ? t("workspace:couldnTFinishUpdating")
          : t("workspace:couldnTDownloadTheUpdate"),
      description:
        desktopUpdateState.message ?? t("workspace:theInAppUpdateCouldNotCompleteYouCan"),
      state: desktopUpdateState,
    });
  }, [desktopUpdateState, surfaceDesktopUpdateError, t]);

  // Install failures deliberately preserve "downloaded" so the same artifact
  // can be retried. Watch the error as well as the status to release the latch.
  useEffect(() => {
    if (
      desktopUpdateState?.status !== "downloaded" ||
      desktopUpdateState.errorContext === "install"
    ) {
      setInstallingDesktopUpdate(false);
    }
  }, [desktopUpdateState?.status, desktopUpdateState?.errorContext]);

  const showDesktopUpdateButton = isElectron && shouldShowDesktopUpdateButton(desktopUpdateState);

  const desktopUpdateButtonDisabled =
    isDesktopUpdateButtonDisabled(desktopUpdateState) || installingDesktopUpdate;
  const desktopUpdateButtonAction = desktopUpdateState
    ? resolveDesktopUpdateButtonAction(desktopUpdateState)
    : "none";
  const showArm64IntelBuildWarning =
    isElectron && shouldShowArm64IntelBuildWarning(desktopUpdateState);
  const arm64IntelBuildWarningDescription =
    desktopUpdateState && showArm64IntelBuildWarning
      ? getArm64IntelBuildWarningDescription(desktopUpdateState)
      : null;
  const remoteSpaceName = useCallback(
    (ref: CheckoutRef) =>
      spacesEnabled
        ? spaceDisplayName(remoteProjectSpaces.get(checkoutKey(ref)), spaces, voidSpace, t)
        : "",
    [remoteProjectSpaces, spaces, spacesEnabled, voidSpace, t],
  );
  const searchPaletteProjects = useMemo<SidebarSearchProject[]>(
    () =>
      projects.map((project) => ({
        id: project.id,
        name: project.name,
        remoteName: project.remoteName,
        folderName: project.folderName,
        localName: project.localName,
        appearance: project.appearance ?? null,
        cwd: project.cwd,
        // Containers (Chats, Groups) are reachable from every Space, so they search as "Global".
        spaceName: !spacesEnabled
          ? ""
          : isOrdinarySpaceProject(project, {
                homeDir,
                chatWorkspaceRoot,
                studioWorkspaceRoot,
              })
            ? spaceDisplayName(project.spaceId, spaces, voidSpace, t)
            : "Global",
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      })),
    [
      chatWorkspaceRoot,
      homeDir,
      projects,
      spaces,
      spacesEnabled,
      studioWorkspaceRoot,
      voidSpace,
      t,
    ],
  );
  const searchPaletteActions = useMemo<SidebarSearchAction[]>(
    () => [
      {
        id: "new-chat",
        label: t("workspace:sections_newChat"),
        description: t("workspace:openTheNewChatLandingScreen"),
        keywords: ["chat", "new", "home"],
        shortcutLabel: newChatShortcutLabel,
      },
      {
        id: "new-thread",
        label: t("chat:sections_newThread"),
        description: t("workspace:startAFreshThreadInTheCurrentOrMost"),
        keywords: ["thread", "new", "project"],
        shortcutLabel: newThreadShortcutLabel,
      },
      {
        id: "add-project",
        label: t("workspace:sections_addProject"),
        description: t("workspace:searchPalette_addProjectDescription"),
        keywords: ["folder", "repo", "repository", "open"],
        shortcutLabel: addProjectShortcutLabel,
        run: handleStartAddProject,
      },
      {
        id: "import-projects",
        label: t("workspace:importProjectsFrom"),
        description: t("workspace:bringCodexAndClaudeCodeProjectsAndConversationsInto"),
        keywords: ["import", "projects", "codex", "claude", "conversations", "folders"],
      },
      {
        id: "import-thread",
        label: t("workspace:importThreadFrom"),
        description: t("workspace:searchPalette_importThreadDescription"),
        keywords: [
          "import",
          "resume",
          "thread",
          "session",
          "codex",
          "claude",
          "cursor",
          "opencode",
        ],
        shortcutLabel: importThreadShortcutLabel,
      },
      {
        id: "report-bug",
        label: t("workspace:reportABug"),
        description: t("common:bugReportDisclosure"),
        keywords: ["bug", "issue", "problem", "report"],
        requiresQuery: true,
        run: openBugReport,
        icon: BugReportIcon,
      },
      {
        id: "feedback",
        label: t("workspace:feedbackSynara"),
        description: t("workspace:sendFeedback"),
        keywords: ["feedback", "support", "synara"],
      },
      {
        id: "settings",
        label: t("workspace:toast_settings"),
        description: t("workspace:searchPalette_settingsDescription"),
        keywords: ["preferences", "config"],
      },
      {
        id: "usage-settings",
        label: t("workspace:searchPalette_usageSettings"),
        description: t("workspace:searchPalette_usageSettingsDescription"),
        keywords: ["usage", "limits", "credits", "quota", "providers"],
        shortcutLabel: usageSettingsShortcutLabel,
      },
      // Space jumps ride the palette so keyboard users can reach any space by name
      // without learning the previous/next-space chords.
      ...(spacesEnabled
        ? [
            {
              id: "switch-all-projects",
              label: t("workspace:allProjects"),
              description: t("workspace:showAllProjects"),
              keywords: ["space", "switch", "all"],
              requiresQuery: true,
              run: () => handleSelectAllProjects(),
              icon: FolderOpenIcon,
            } satisfies SidebarSearchAction,
            {
              id: "switch-space-void",
              label: t("workspace:switchTo", { value0: voidSpace.name }),
              description: t("workspace:jumpToUnassignedProjects"),
              // "void" stays a keyword after a rename: it is what the palette answered to
              // before, and it is still the only word for this group in the docs.
              keywords: ["space", "switch", "void", "unassigned", voidSpace.name],
              requiresQuery: true,
              run: () => handleSelectSpace(null),
              icon: ({ className }: { className?: string }) => (
                <SpaceIcon icon={voidSpace.icon} className={className} />
              ),
            } satisfies SidebarSearchAction,
            ...spaces.map(
              (space) =>
                ({
                  id: `switch-space-${space.id}`,
                  label: t("workspace:switchTo", { value0: space.name }),
                  description: t("workspace:jumpToThisSpaceAndRestoreItsLastContext"),
                  keywords: ["space", "switch", space.name],
                  requiresQuery: true,
                  run: () => handleSelectSpace(space.id),
                  icon: ({ className }: { className?: string }) => (
                    <SpaceIcon icon={space.icon} className={className} />
                  ),
                }) satisfies SidebarSearchAction,
            ),
            {
              id: "new-space",
              label: t("workspace:newSpace"),
              description: t("workspace:groupProjectsIntoAFocusedWorkContext"),
              keywords: ["space", "create", "new", "group", "workspace"],
              run: () => openSpaceCreator(),
              icon: AddPlusIcon,
            } satisfies SidebarSearchAction,
          ]
        : []),
    ],
    [
      spacesEnabled,
      handleSelectAllProjects,
      addProjectShortcutLabel,
      handleSelectSpace,
      handleStartAddProject,
      importThreadShortcutLabel,
      newChatShortcutLabel,
      newThreadShortcutLabel,
      openBugReport,
      openSpaceCreator,
      spaces,
      usageSettingsShortcutLabel,
      voidSpace,
      t,
    ],
  );

  const handleDesktopUpdateButtonClick = useCallback(() => {
    const bridge = window.desktopBridge;
    if (!bridge || !desktopUpdateState) return;
    if (desktopUpdateButtonDisabled || desktopUpdateButtonAction === "none") return;

    // Keep the sidebar action as the single visible entry point for manual checks.
    if (desktopUpdateButtonAction === "check") {
      void bridge
        .checkForUpdates()
        .then((nextState) => {
          setInstallingDesktopUpdate(false);
          setDesktopUpdateState(nextState);
          if (nextState.status === "available") {
            toastManager.add({
              type: "info",
              title: t("workspace:desktopUpdate_preparingUpdate"),
              description: t("workspace:synaraIsPreparingVersionInTheBackground", {
                value0: nextState.availableVersion ?? t("chat:available2"),
              }),
            });
            return;
          }

          if (nextState.status === "downloading") {
            toastManager.add({
              type: "info",
              title: t("workspace:desktopUpdate_preparingUpdate"),
              description: t("workspace:desktopUpdate_downloadingUpdateDescription"),
            });
            return;
          }

          if (nextState.status === "downloaded") {
            toastManager.add({
              type: "success",
              title: t("workspace:desktopUpdate_updateReady"),
              description: t("workspace:clickUpdateWhenYouReReadyToRestartAnd"),
            });
            return;
          }

          if (nextState.status === "up-to-date") {
            toastManager.add({
              type: "info",
              title: t("workspace:youReUpToDate"),
              description: t("workspace:synaraIsAlreadyTheNewestVersion", {
                value0: nextState.currentVersion,
              }),
            });
            return;
          }

          if (nextState.status === "error") {
            surfaceDesktopUpdateError({
              title: t("workspace:desktopUpdate_couldNotCheckForUpdates"),
              description: nextState.message ?? t("workspace:desktopUpdate_unexpectedError"),
              state: nextState,
            });
          }
        })
        .catch((error) => {
          surfaceDesktopUpdateError({
            title: t("workspace:desktopUpdate_couldNotCheckForUpdates"),
            description:
              error instanceof Error ? error.message : t("workspace:desktopUpdate_unexpectedError"),
            state: desktopUpdateState,
          });
        });
      return;
    }

    if (desktopUpdateButtonAction === "download") {
      void bridge
        .downloadUpdate()
        .then((result) => {
          setInstallingDesktopUpdate(false);
          setDesktopUpdateState(result.state);
          if (result.completed) {
            toastManager.add({
              type: "success",
              title: t("workspace:desktopUpdate_updateReady"),
              description: t("workspace:clickUpdateWhenYouReReadyToRestartAnd"),
            });
          }
          const alreadyCurrentNotice = getDesktopUpdateAlreadyCurrentNotice(result);
          if (alreadyCurrentNotice) {
            toastManager.add({
              type: "info",
              title: t("git:providerUpdates_unchanged"),
              description: alreadyCurrentNotice,
            });
            return;
          }
          if (!shouldToastDesktopUpdateActionResult(result)) return;
          const actionError = getDesktopUpdateActionError(result);
          if (!actionError) return;
          surfaceDesktopUpdateError({
            title: t("workspace:desktopUpdate_couldNotDownloadUpdate"),
            description: actionError,
            state: result.state,
          });
        })
        .catch((error) => {
          surfaceDesktopUpdateError({
            title: t("workspace:couldNotStartUpdateDownload"),
            description:
              error instanceof Error ? error.message : t("workspace:desktopUpdate_unexpectedError"),
            state: desktopUpdateState,
          });
        });
      return;
    }

    if (desktopUpdateButtonAction === "install") {
      setInstallingDesktopUpdate(true);
      persistAppStateNow();
      const preparationToastId = isMacNavigatorPlatform()
        ? toastManager.add({
            type: "loading",
            title: `${t("workspace:desktopUpdate_preparingUpdate")}…`,
            timeout: 0,
          })
        : null;
      void bridge
        .installUpdate()
        .then((result) => {
          setDesktopUpdateState(result.state);
          if (!isDesktopUpdateInstallInFlight(result)) {
            setInstallingDesktopUpdate(false);
          }
          const alreadyCurrentNotice = getDesktopUpdateAlreadyCurrentNotice(result);
          if (alreadyCurrentNotice) {
            toastManager.add({
              type: "info",
              title: t("git:providerUpdates_unchanged"),
              description: alreadyCurrentNotice,
            });
            return;
          }
          if (!shouldToastDesktopUpdateActionResult(result)) return;
          const actionError = getDesktopUpdateActionError(result);
          if (!actionError) return;
          surfaceDesktopUpdateError({
            title: t("workspace:desktopUpdate_couldNotInstallUpdate"),
            description: actionError,
            state: result.state,
          });
        })
        .catch((error) => {
          setInstallingDesktopUpdate(false);
          surfaceDesktopUpdateError({
            title: t("workspace:desktopUpdate_couldNotInstallUpdate"),
            description:
              error instanceof Error ? error.message : t("workspace:desktopUpdate_unexpectedError"),
            state: desktopUpdateState,
          });
        })
        .finally(() => {
          if (preparationToastId !== null) toastManager.close(preparationToastId);
        });
    }
  }, [
    desktopUpdateButtonAction,
    desktopUpdateButtonDisabled,
    desktopUpdateState,
    surfaceDesktopUpdateError,
    t,
  ]);

  // Both handlers step from the *effective* (clamped) page count reported by the derived
  // project data, so stale/oversized stored paging self-heals on the very next click.
  const setThreadListExtraPagesForProject = useCallback(
    (projectCwd: string, nextExtraPages: number) => {
      const cwdKey = normalizeSidebarProjectThreadListCwd(projectCwd);
      if (cwdKey.length === 0) return;
      setThreadListExtraPagesByProjectCwd((current) => {
        const clampedExtraPages = Math.max(0, nextExtraPages);
        if ((current.get(cwdKey) ?? 0) === clampedExtraPages) return current;
        const next = new Map(current);
        if (clampedExtraPages === 0) {
          next.delete(cwdKey);
        } else {
          next.set(cwdKey, clampedExtraPages);
        }
        return next;
      });
    },
    [],
  );

  const showMoreThreadsForProject = useCallback(
    (projectCwd: string, currentExtraPages: number) => {
      setThreadListExtraPagesForProject(projectCwd, currentExtraPages + 1);
    },
    [setThreadListExtraPagesForProject],
  );

  const showLessThreadsForProject = useCallback(
    (projectCwd: string, currentExtraPages: number) => {
      setThreadListExtraPagesForProject(projectCwd, currentExtraPages - 1);
    },
    [setThreadListExtraPagesForProject],
  );

  const handleToggleProjects = useCallback(() => {
    const local = new Set<ProjectId>();
    const remote = new Set<string>();
    for (const entry of workspaceProjects) {
      if (entry.session) remote.add(entry.key);
      else local.add(entry.project.id);
    }
    if (allProjectsExpanded) collapseProjectsExcept(focusedProjectId, local);
    else setAllProjectsExpanded(true, local);
    if (remote.size)
      setCollapsedWorkspaceProjects((previous) => {
        const hidden = previous.filter((key) => !remote.has(key));
        return allProjectsExpanded ? [...hidden, ...remote] : hidden;
      });
  }, [
    allProjectsExpanded,
    collapseProjectsExcept,
    focusedProjectId,
    setAllProjectsExpanded,
    workspaceProjects,
    setCollapsedWorkspaceProjects,
  ]);

  // Home and Spaces switch the panel; route items navigate (prewarm included). The store's
  // active item keeps one item selected.
  const isOnThreadsSection =
    !isOnSettings &&
    !isOnGroups &&
    !isOnKanban &&
    !isOnTasks &&
    !isOnPullRequests &&
    !isOnAutomations &&
    !isOnInbox &&
    !isOnMates &&
    !isOnCanvas;
  const sidebarHelpMenuProps = {
    onOpenShortcuts: () => void navigate({ to: "/settings", search: { section: "shortcuts" } }),
    onOpenFeedback: () => openFeedbackDialog(),
    // The rail customizes from its "…" menu.
    onCustomizeSidebar: null,
  };
  // A pinned Space or project stands for what the panel shows, so Home/Spaces step back.
  const activeRailShortcutKey = resolveActiveRailShortcutKey({
    activeItem: railActiveItem,
    activeSpaceId,
    spacesProjectId: railSpacesProjectId,
    shortcuts: allProjects
      ? railShortcuts.filter((shortcut) => shortcut.kind === "project")
      : railShortcuts,
  });
  // Groups sits in the "…" menu and, when the user adds it from Customize, in the rail too.
  // The rail item keeps its stored id "studio" so saved rail orders stay valid.
  const openRailStudio = groupsSectionVisible
    ? () => {
        selectRailRouteItem("studio");
        handleSidebarViewChange("groups");
      }
    : null;
  // Where Tasks takes Kanban's slot it also stands for the board it switches to, so the
  // Kanban route selects (and keeps visible, even if hidden) the Tasks item.
  const railSlotActiveItem =
    tasksSurfaceEnabled && railActiveItem === "kanban" ? "tasks" : railActiveItem;
  // The rail's top items, in the user's Customize order (hidden ones drop out unless active).
  const railItemOrder = resolveTasksSurfaceSlot(
    normalizeRailItemOrder(appSettings.railItemOrder),
    tasksSurfaceEnabled,
  );
  const hiddenRailItems = new Set(
    resolveTasksSurfaceSlot(
      normalizeHiddenRailItems(appSettings.hiddenRailItems),
      tasksSurfaceEnabled,
    ),
  );
  const railItemLabel = (id: RailOrderableItemId): string => t(APP_RAIL_LABEL_KEYS[id]);
  const railPreviews: Partial<Record<RailOrderableItemId, AppRailItem["preview"]>> = {
    home: () =>
      standardProjects
        .slice(0, 3)
        .map((project) => ({ id: project.id, content: resolveSidebarProjectRowLabel(project) })),
    spaces: () => spaces.slice(0, 3).map((space) => ({ id: space.id, content: space.name })),
    studio: () =>
      groupProjects
        .slice(0, 3)
        .map((project) => ({ id: project.id, content: resolveSidebarProjectRowLabel(project) })),
    mates: () => matesMates.slice(0, 3).map((mate) => ({ id: mate.id, content: mate.name })),
    automations: () =>
      scopedAutomations?.slice(0, 3).map((entry) => ({ id: entry.id, content: entry.name })) ?? [],
    tasks: () =>
      tasksNeedingAttention.slice(0, 3).map(({ todo }) => ({ id: todo.id, content: todo.title })),
    pullRequests: () => {
      const { queryKey } = githubInboxListQueryOptions("open", appSettings.githubInboxSort);
      const items = queryClient.getQueryData(queryKey)?.items ?? [];
      if (spaceProjectIds?.size === 0) return [];
      const visible = spaceProjectIds
        ? scopeInboxItemsToProjects(items, [...spaceProjectIds])
        : items;
      return visible
        .slice(0, 3)
        .map((item) => ({ id: item.url, content: `#${item.number} ${item.title}` }));
    },
    inbox: () => {
      const groups = groupInboxThreads(
        visibleNonGroupSidebarThreads.filter((thread) => thread.id !== activeSidebarThreadId),
        dismissedThreadStatusKeyByThreadId,
      );
      const rows: RailPreviewRow[] = [];
      for (const [status, threads] of [
        [t("workspace:needsYou"), groups.needsYou.map(({ thread }) => thread)],
        [t("chat:runStatus_failed"), groups.failed],
        [t("git:readyForReview"), groups.finished],
        [t("common:inProgress"), groups.working],
      ] as const) {
        for (const thread of threads) {
          rows.push({
            id: thread.id,
            content: (
              <div className="flex items-center gap-2">
                <ProviderIcon
                  provider={resolveThreadDisplayProvider(thread)}
                  className="size-4 shrink-0"
                />
                <div className="min-w-0">
                  <div className="truncate" dir="auto">
                    {thread.title || t("chat:sections_newThread")}
                  </div>
                  <div className="text-ui-sm text-muted-foreground">{status}</div>
                </div>
              </div>
            ),
          });
          if (rows.length === 3) return rows;
        }
      }
      return rows;
    },
  };
  const railItemFor = (id: RailOrderableItemId): AppRailItem => {
    const base = {
      id,
      glyphs: railItemGlyphs(id),
      label: railItemLabel(id),
      preview: railPreviews[id],
    };
    if (id === "home" || id === "spaces") {
      return {
        ...base,
        badge: null,
        active:
          (railActiveItem === id || (railActiveItem === "spaces" && id === "home")) &&
          activeRailShortcutKey === null,
        onSelect: () => {
          // Home is the threads panel, so it keeps the Activity view the user chose;
          // only the Spaces drill-in replaces it.
          if (id === "spaces") setActivityViewEnabledSmoothly(false);
          selectRailPanelItem(id);
          // Projects live next to the threads only: from another section, Home and
          // Spaces go back to the thread view instead of opening over that section.
          if (!isOnThreadsSection) handleSidebarViewChange("threads");
        },
      };
    }
    if (id === "studio") {
      return {
        ...base,
        badge: null,
        active: railActiveItem === "studio",
        onSelect: () => openRailStudio?.(),
      };
    }
    if (id === "mates") {
      return {
        ...base,
        badge:
          matesNeedsYou > 0
            ? {
                text: String(matesNeedsYou),
                accessibleLabel: t("mates:railBadge", { count: matesNeedsYou }),
              }
            : null,
        active: railActiveItem === "mates",
        onSelect: () => {
          selectRailRouteItem("mates");
          void navigate({ to: "/mates" });
        },
      };
    }
    const item = sidebarNavDescriptors[id];
    return {
      ...base,
      badge: item.badge,
      active: railSlotActiveItem === id,
      onSelect: () => {
        selectRailRouteItem(id);
        item.onClick();
      },
      onMouseEnter: item.onMouseEnter,
      onFocus: item.onFocus,
    };
  };
  const railAvailability = {
    studioAvailable: openRailStudio !== null,
    inboxAvailable,
    matesAvailable: MATES_ON,
  };
  const railVisibleItemIds = buildRailItemOrder({
    order: railItemOrder,
    hidden: hiddenRailItems,
    activeItem: railSlotActiveItem,
    ...railAvailability,
  }).filter((id) => id !== "spaces");
  const railItems: AppRailItem[] = railVisibleItemIds.map(railItemFor);
  const searchPaletteNavigationActions: SidebarSearchAction[] = (
    ["inbox", "mates", "kanban", "studio", "automations"] as const
  )
    .filter((id) => isRailItemAvailable(id, railAvailability))
    .map((id) => {
      const item = railItemFor(id);
      return {
        id: `go-${id}`,
        label: t("workspace:goTo", { value0: item.label }),
        description: t("workspace:open2", { value0: item.label }),
        keywords: [item.label, "go", "navigate"],
        run: item.onSelect,
        icon: item.glyphs.idle,
      };
    });
  if (isRailItemAvailable("mates", railAvailability)) {
    const matesItem = railItemFor("mates");
    const { tiles: mateTiles, rows: mateRows } = sidebarMateOrder(matesMates, workspaceSessions);
    for (const entry of [...mateTiles, ...mateRows]) {
      const { mate } = entry;
      const host = entry.where === "remote" ? entry.host : null;
      searchPaletteNavigationActions.push({
        id:
          entry.where === "remote"
            ? `mate-${entry.session.host.hostId}-${mate.id}`
            : `mate-${mate.id}`,
        label: mate.name,
        description: [host, mate.role || t("mates:mateSearchHint")].filter(Boolean).join(" · "),
        keywords: [mate.name, mate.role, ...(host ? [host] : []), "mate", "mates"],
        icon: matesItem.glyphs.idle,
        run: () => openSidebarMate(entry, openMate),
        requiresQuery: true,
      });
    }
    searchPaletteNavigationActions.push({
      id: "new-mate",
      label: t("mates:newMate"),
      description: t("mates:newMateSearchHint"),
      keywords: ["mate", "mates", "create", "new"],
      icon: AddPlusIcon,
      run: () => {
        matesItem.onSelect();
        openMateCreate();
      },
    });
  }
  if (projects.length > 0) {
    searchPaletteNavigationActions.push({
      id: "new-automation",
      label: t("automation:list_newAutomation"),
      description: t("workspace:scheduleARecurringTask"),
      keywords: ["automation", "create", "new", "schedule"],
      icon: AddPlusIcon,
      run: () => {
        railItemFor("automations").onSelect();
        setAutomationCreateOpen(true);
      },
    });
  }
  const railShortcutItems: AppRailItem[] = railShortcuts.flatMap((shortcut): AppRailItem[] => {
    if (shortcut.kind === "space") {
      return [
        {
          id: shortcut.key,
          glyphs: railCentralGlyphs(spaceDisplayIcon(shortcut.spaceId, spaces, voidSpace)),
          label: spaceDisplayName(shortcut.spaceId, spaces, voidSpace, t),
          badge: null,
          active: activeRailShortcutKey === shortcut.key,
          onSelect: () => {
            setActivityViewEnabledSmoothly(false);
            selectRailPanelItem("home");
            // Switching Space already lands on its last thread; the same Space only needs
            // the thread view back when another section is open.
            if (allProjects || shortcut.spaceId !== activeSpaceId)
              handleSelectSpace(shortcut.spaceId);
            else if (!isOnThreadsSection) handleSidebarViewChange("threads");
          },
        },
      ];
    }
    const project = projectById.get(shortcut.projectId);
    if (!project) return [];
    return [
      {
        id: shortcut.key,
        glyphs: railProjectGlyphs(project.cwd, project.appearance ?? null),
        label: resolveSidebarProjectRowLabel(project),
        badge: null,
        active: activeRailShortcutKey === shortcut.key,
        onSelect: () => {
          setActivityViewEnabledSmoothly(false);
          selectRailPanelItem("spaces");
          openRailSpacesProject(project.id);
          if (!isOnThreadsSection) handleSidebarViewChange("threads");
        },
      },
    ];
  });
  const railMoreMenu = (
    <AppRailMoreMenu
      spaces={
        spacesEnabled
          ? [null, ...spaces.map((space) => space.id)].map((spaceId) => ({
              key: railSpaceShortcutKey(spaceId),
              label: spaceDisplayName(spaceId, spaces, voidSpace, t),
            }))
          : []
      }
      projects={allStandardProjectsBase.map((project) => ({
        key: railProjectShortcutKey(project.id),
        label: resolveSidebarProjectRowLabel(project),
      }))}
      pinnedKeys={new Set(railShortcuts.map((shortcut) => shortcut.key))}
      onToggleShortcut={(key) =>
        updateSettings({
          railShortcuts: toggleRailShortcutKey(appSettings.railShortcuts, key),
        })
      }
      onOpenStudio={openRailStudio}
      onCustomize={() => setIsCustomizingNav(true)}
      // "…" stands for Groups while it is open, unless Groups has its own rail button.
      active={railActiveItem === "studio" && !railVisibleItemIds.includes("studio")}
    />
  );
  // Customize rows: the rail popover lists the rail's own items (Groups only while its
  // section is enabled, Inbox only where it ships), then its Space/project shortcuts.
  const railCustomizeItems: SidebarCustomizeItem[] = railItemOrder
    .filter((id) => id !== "spaces" && isRailItemAvailable(id, railAvailability))
    .map((id) => ({
      id,
      icon: railItemGlyphs(id).idle,
      label: railItemLabel(id),
      visible: !hiddenRailItems.has(id),
      locked: !railItemCanHide(id),
    }));
  const handleRailItemReorder = (activeId: string, overId: string) => {
    // Same rule as the nav: an unshipped item (Inbox on Stable) stays out of the saved order.
    // Groups keeps its slot, since it is only switched off, not missing from the build.
    const order = railItemOrder.filter((id) => id !== "inbox" || inboxAvailable);
    const fromIndex = order.indexOf(activeId as RailOrderableItemId);
    const toIndex = order.indexOf(overId as RailOrderableItemId);
    if (fromIndex < 0 || toIndex < 0) return;
    updateSettings({ railItemOrder: arrayMove(order, fromIndex, toIndex) });
  };
  const handleRailItemVisibleChange = (id: string, visible: boolean) => {
    // Ids come from the rail customize rows, which list RailOrderableItemIds only.
    const railId = id as RailOrderableItemId;
    const hidden = [...hiddenRailItems].filter((entry) => entry !== railId);
    updateSettings({ hiddenRailItems: visible ? hidden : [...hidden, railId] });
  };
  const railShortcutCustomizeItems: SidebarCustomizeItem[] = railShortcutItems.map((item) => ({
    id: item.id,
    icon: item.glyphs.idle,
    label: item.label,
    visible: true,
  }));
  const handleRailShortcutReorder = (activeKey: string, overKey: string) => {
    const keys = [...appSettings.railShortcuts];
    const fromIndex = keys.indexOf(activeKey);
    const toIndex = keys.indexOf(overKey);
    if (fromIndex < 0 || toIndex < 0) return;
    updateSettings({ railShortcuts: arrayMove(keys, fromIndex, toIndex) });
  };
  // Unchecking a shortcut removes it from the rail; the "…" menu adds it back.
  const handleRailShortcutVisibleChange = (key: string, visible: boolean) => {
    if (visible) return;
    updateSettings({ railShortcuts: toggleRailShortcutKey(appSettings.railShortcuts, key) });
  };
  const projectControls = (
    <>
      {workspaceProjects.length > 0 ? (
        <SidebarIconButton
          icon={allProjectsExpanded ? CollapseAllIcon : ExpandAllIcon}
          label={
            allProjectsExpanded
              ? focusedProjectId
                ? t("workspace:collapseAllProjectsExceptTheActiveProject")
                : t("workspace:collapse_collapseAllProjects")
              : t("workspace:collapse_expandAllProjects")
          }
          className="disabled:cursor-default disabled:opacity-45"
          onClick={handleToggleProjects}
          tooltip={
            allProjectsExpanded
              ? focusedProjectId
                ? t("workspace:collapseAllProjectsExceptTheActiveChatSProject")
                : t("workspace:collapse_collapseAllProjects")
              : t("workspace:collapse_expandAllProjects")
          }
          tooltipSide="bottom"
        />
      ) : null}
      <ProjectSortMenu
        projectSortOrder={appSettings.sidebarProjectSortOrder}
        onProjectSortOrderChange={(sortOrder) => {
          updateSettings({ sidebarProjectSortOrder: sortOrder });
        }}
        {...threadSortMenuProps}
      />
    </>
  );
  const addLabel = hasSpaces ? t("workspace:newSpace") : t("workspace:sections_addProject");
  const spaceSwitcher = hasSpaces && !isOnSettings && !isOnGroups && !showRailMatesPanel && (
    <SpaceSwitcher
      allProjects={allProjects}
      onSelectAllProjects={handleSelectAllProjects}
      spaces={spaces}
      activeSpaceId={activeSpaceId}
      activityBySpaceId={spaceActivityById}
      voidSpace={voidSpace}
      onSelect={(id) => {
        setSpaceExpanded(spaceKey(id), true);
        handleSelectSpace(id);
      }}
      onCreate={() => openSpaceCreator()}
      onEdit={(space) => openSpaceEditor(space.id)}
      onDelete={(space) => void handleDeleteSpace(space.id)}
      onReorder={handleReorderSpaces}
      onEditVoid={openVoidEditor}
      onResetVoid={resetVoidSpace}
      sectionHeader={showProjectTree}
      jumpShortcutLabelForTab={jumpShortcutLabelForSpaceTab}
    />
  );
  const sectionHeader = renderListSectionHeader(
    spaceSwitcher || t("workspace:sections_projects"),
    <>
      {!hasSpaces && projectControls}
      <SidebarIconButton
        icon={AddPlusIcon}
        label={addLabel}
        onClick={hasSpaces ? () => openSpaceCreator() : handleStartAddProject}
        tooltip={addLabel}
        tooltipSide="right"
      />
    </>,
    { revealOnHover: false },
  );
  // The rail owns the route destinations, so the panel keeps only "New thread".
  const panelSidebarNavIds: readonly SidebarNavItemId[] = ["newThread"];
  // Switching Home/Spaces or the Spaces level replays the surface enter animation.
  const sidebarSurfaceKey = showRailSpacesPanel
    ? `spaces:${railSpacesProject?.id ?? ""}`
    : isOnGroups
      ? "groups"
      : activityViewEnabled
        ? "activity"
        : "threads";
  const relocateProjectDialogProject = relocateProjectDialogId
    ? (projectById.get(relocateProjectDialogId) ?? null)
    : null;
  const editProjectDialogProject = editProjectDialog
    ? (projectById.get(editProjectDialog.projectId) ?? null)
    : null;
  const openNewCoordinator = (coordinatorThreadId: ThreadId) => {
    pendingCoordinatorActivationRef.current?.cancel();
    pendingCoordinatorActivationRef.current = {
      pathname,
      cancel: activateThreadWhenHydrated({
        hasThread: () =>
          useStore.getState().sidebarThreadSummaryById[coordinatorThreadId] !== undefined,
        subscribe: (listener) => useStore.subscribe(listener),
        // The sidebar intent path resolves against the summary map captured at
        // render time; a thread created by this dialog hydrates later, so wait
        // for its row and then open it directly.
        activate: () => {
          prewarmThreadDetailForIntent(coordinatorThreadId);
          setOptimisticActiveThreadId(coordinatorThreadId);
          setSelectionAnchor(coordinatorThreadId);
          openChatThreadPage(coordinatorThreadId);
          rememberLastThreadRouteNow({ threadId: coordinatorThreadId });
          void navigate({
            to: "/$threadId",
            params: { threadId: coordinatorThreadId },
            search: (previous) => ({ ...previous, splitViewId: undefined }),
          });
        },
      }),
    };
  };
  const projectAgentDialogProject = projectAgentDialogState
    ? (projectById.get(projectAgentDialogState.projectId) ?? null)
    : null;
  const projectContextMenuProject = projectContextMenuState
    ? (projectById.get(projectContextMenuState.projectId) ?? null)
    : null;
  const projectContextMenuThreads = useMemo(
    () =>
      projectContextMenuState
        ? displaySidebarThreads.filter(
            (thread) => thread.projectId === projectContextMenuState.projectId,
          )
        : [],
    [displaySidebarThreads, projectContextMenuState],
  );
  const projectContextMenuAnchor = useMemo(
    () =>
      projectContextMenuState
        ? createClientPointMenuAnchor(projectContextMenuState.position)
        : null,
    [projectContextMenuState],
  );
  const projectContextMenuHasAnyThreads = projectContextMenuThreads.length > 0;
  const projectContextMenuHasArchivableThreads = projectContextMenuThreads.some(
    (thread) => thread.archivedAt == null,
  );
  const projectContextMenuIsPinned = projectContextMenuProject
    ? pinnedProjectIdSet.has(projectContextMenuProject.id)
    : false;
  const projectContextMenuIsRunning = projectContextMenuProject
    ? Boolean(projectRunsByProjectId[projectContextMenuProject.id])
    : false;
  const projectContextMenuServer = projectContextMenuProject
    ? (projectRunServerByProjectId.get(projectContextMenuProject.id) ?? null)
    : null;
  const projectContextMenuHasOpenServer =
    projectContextMenuServer !== null && firstLocalServerUrl(projectContextMenuServer) !== null;

  const appRailProps = {
    items: railItems,
    shortcuts: railShortcutItems,
    moreSlot: railMoreMenu,
    bottomItems: [],
    bottomSlot: (
      <>
        <AppRailUsage
          deferUsage={!projectRunDiscoveryReady}
          onOpenUsageSettings={() => {
            void navigate({ to: "/settings", search: { section: "usage", computer: "local" } });
          }}
        />
        <SidebarIconButton
          icon={BugReportIcon}
          iconClassName={APP_RAIL_GLYPH_CLASS_NAME}
          className={appRailButtonClassName(false)}
          label={t("workspace:reportABug")}
          tooltip={t("workspace:reportABug")}
          tooltipSide="right"
          onClick={openBugReport}
        />
        <SidebarHelpMenu inRail {...sidebarHelpMenuProps} />
        {showDesktopUpdateButton && desktopUpdateState ? (
          <DesktopUpdateRailButton
            state={desktopUpdateState}
            installing={installingDesktopUpdate}
            onClick={handleDesktopUpdateButtonClick}
          />
        ) : null}
        {!showAccountRow ? <AccountFooterControl /> : null}
      </>
    ),
    onContextMenu: handleNavContextMenu,
  };

  return (
    <>
      {isMobile ? null : <AppRailPortal {...appRailProps} />}
      {railCustomizeAnchor ? (
        <Popover
          open={isCustomizingNav}
          onOpenChange={(open) => {
            if (!open) setIsCustomizingNav(false);
          }}
        >
          <PopoverPopup
            anchor={railCustomizeAnchor}
            side="right"
            align="start"
            sideOffset={8}
            alignOffset={8}
            className="w-64 [&_[data-slot=popover-viewport]]:p-1.5"
          >
            <SidebarCustomizeHeader onDone={() => setIsCustomizingNav(false)} />
            <SidebarCustomizeList
              items={railCustomizeItems}
              onReorder={handleRailItemReorder}
              onVisibleChange={handleRailItemVisibleChange}
            />
            {railShortcutCustomizeItems.length > 0 ? (
              <>
                <div className={cn(SIDEBAR_SECTION_LABEL_CLASS_NAME, "ps-2 pt-2.5 pb-1")}>
                  {t("workspace:shortcuts")}
                </div>
                <SidebarCustomizeList
                  items={railShortcutCustomizeItems}
                  onReorder={handleRailShortcutReorder}
                  onVisibleChange={handleRailShortcutVisibleChange}
                />
              </>
            ) : null}
          </PopoverPopup>
        </Popover>
      ) : null}
      {/* Phones show the sidebar as a sheet over the shell, so the rail rides inside it,
          beside the panel. On desktop both wrappers vanish (`contents`) and the rail is
          portaled into the shell instead. */}
      <div className={isMobile ? "flex min-h-0 flex-1" : "contents"}>
        {isMobile ? (
          <div ref={setMobileRailElement} className="flex shrink-0">
            <AppRail {...appRailProps} />
          </div>
        ) : null}
        <ProjectDragArea
          isMobile={isMobile}
          onDragStart={handleProjectDragStart}
          onDragEnd={handleProjectDragEnd}
          onDragCancel={handleProjectDragCancel}
        >
          {!showProjectTree && spaceSwitcher && (
            <div className="shrink-0 px-3 pt-2 pb-1">{spaceSwitcher}</div>
          )}
          <SidebarContent
            ref={setSidebarContentElement}
            // SynMate's panel scrolls its own mate list and keeps its Connectors row at its foot,
            // so it needs the panel's full height rather than growing inside the outer scroll.
            className={cn(
              "gap-0 font-system-ui",
              !isOnSettings &&
                !showRailMatesPanel &&
                !showRailAutomationsPanel &&
                "[--app-density-row-height:calc(2rem*var(--density-scale,1))] pointer-coarse:[--app-density-row-height:calc(2.75rem*var(--density-scale,1))]",
              showRailMatesPanel && "h-full",
            )}
          >
            {showArm64IntelBuildWarning && arm64IntelBuildWarningDescription ? (
              <SidebarGroup className="px-2 pt-2 pb-0">
                <Alert variant="warning" className="rounded-2xl border-warning/40 bg-warning/8">
                  <TriangleAlertIcon />
                  <AlertTitle>{t("workspace:arm_intelBuildTitle")}</AlertTitle>
                  <AlertDescription>{arm64IntelBuildWarningDescription}</AlertDescription>
                  {desktopUpdateButtonAction !== "none" ? (
                    <AlertAction>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={desktopUpdateButtonDisabled}
                        onClick={handleDesktopUpdateButtonClick}
                      >
                        {desktopUpdateButtonAction === "download"
                          ? t("workspace:arm_preparingBuild")
                          : desktopUpdateButtonAction === "install"
                            ? t("workspace:arm_updateBuild")
                            : t("workspace:arm_checkForUpdate")}
                      </Button>
                    </AlertAction>
                  ) : null}
                </Alert>
              </SidebarGroup>
            ) : null}
            {isOnSettings ? (
              <SidebarGroup className="p-0">
                {/* The rail is the way back, so the panel opens on its title like every section. */}
                <SidebarPanelTitle title={t("workspace:toast_settings")} />
                <SettingsSidebarNav
                  activeSection={activeSettingsSection}
                  accountsNeedingSignIn={settingsAccountSummary?.needingSignIn}
                  searchContext={{ accounts: settingsAccountSummary?.searchAccounts }}
                  onSelectSection={(section, options) => {
                    void navigate({
                      to: "/settings",
                      search: (previous) => ({
                        ...(workspaceSurfaceHref === null
                          ? previous
                          : { computer: settingsSectionSearch.environment }),
                        ...settingsPageSearch(section, options?.target),
                      }),
                    });
                  }}
                />
              </SidebarGroup>
            ) : showRailAutomationsPanel ? (
              <Suspense fallback={null}>
                <LazyRailAutomationsPanel
                  spaceId={allProjects ? undefined : activeSpaceId}
                  projectIds={spaceProjectIds}
                  remoteProjectSpaces={remoteProjectSpaces}
                  createOpen={automationCreateOpen}
                  onCreateOpenChange={setAutomationCreateOpen}
                />
              </Suspense>
            ) : showRailMatesPanel ? (
              <MatesSidebar />
            ) : (
              <>
                <div
                  // The panel has no header above it, so the title row gets breathing room from
                  // the panel's top edge. pt-1.5 puts the title's cap height as far from the top
                  // edge as its first letter is from the side.
                  className="flex items-center gap-1 pt-1.5 pb-1 pr-2.5 pl-1.5"
                >
                  <SidebarSurfacePicker
                    views={["threads", ...(groupsSectionVisible ? (["groups"] as const) : [])]}
                    activeView={isOnGroups ? "groups" : "threads"}
                    onSelectView={handleSidebarViewChange}
                    onPrewarmView={prewarmSidebarViewTarget}
                  />
                  <div className="ml-auto flex items-center gap-2">
                    <SidebarIconButton
                      icon={SearchIcon}
                      label={t("workspace:primaryActions_search")}
                      glyph="leading"
                      size="header"
                      tooltip={
                        searchShortcutLabel
                          ? t("workspace:search", { value0: searchShortcutLabel })
                          : t("workspace:primaryActions_search")
                      }
                      tooltipSide="bottom"
                      onClick={() => {
                        setSearchPaletteOpen(true);
                      }}
                    />
                    {!isOnGroups ? (
                      <SidebarActivityBellButton
                        active={activityViewEnabled}
                        showUnreadDot={hasUnreadActivity}
                        shortcutLabel={activityShortcutLabel}
                        onClick={() => setActivityViewEnabledSmoothly(!activityViewEnabled)}
                      />
                    ) : null}
                  </div>
                </div>
                {/* The keyed content remounts with a short enter animation while the picker
                stays mounted so its thumb can glide between Projects and Groups. */}
                <div key={sidebarSurfaceKey} className="sidebar-surface-enter">
                  {/* Primary sidebar actions stay limited to features we currently ship. */}
                  {!isOnGroups ? (
                    <SidebarGroup className="px-2 pt-1 pb-2" onContextMenu={handleNavContextMenu}>
                      <SidebarMenu className="gap-0">
                        {panelSidebarNavIds.map((id) => {
                          const item = sidebarNavDescriptors[id];
                          return (
                            <SidebarPrimaryAction
                              key={id}
                              tourAnchor={id}
                              icon={item.icon}
                              {...(item.iconClassName ? { iconClassName: item.iconClassName } : {})}
                              label={item.label}
                              active={item.active}
                              badge={item.badge}
                              onClick={item.onClick}
                              {...(item.onMouseEnter ? { onMouseEnter: item.onMouseEnter } : {})}
                              {...(item.onFocus ? { onFocus: item.onFocus } : {})}
                            />
                          );
                        })}
                      </SidebarMenu>
                    </SidebarGroup>
                  ) : null}

                  {isOnGroups ? (
                    <SidebarGroupsSurface
                      defaultModelSelection={resolveDraftFallbackModelSelection({
                        projectDefault: null,
                        newChatDefault,
                      })}
                      onCreated={openNewCoordinator}
                      groupProjects={groupProjects}
                      remoteProjects={remoteGroupProjects.map((entry) => (
                        <SidebarMenuItem key={entry.key}>
                          {renderWorkspaceProject(entry, null)}
                        </SidebarMenuItem>
                      ))}
                      projectSidebarDataById={groupProjectSidebarDataById}
                      threadsHydrated={threadsHydrated}
                      visualActiveThreadId={visualActiveSidebarThreadId}
                      threadSortMenuProps={threadSortMenuProps}
                      renderThreadRow={renderThreadRow}
                      renderListSectionHeader={renderListSectionHeader}
                      renderPinnedThreadsSection={renderPinnedThreadsSection}
                      onOpenThread={activateThreadFromSidebarIntent}
                      onOpenGroupSettings={(projectId, mode, options) => {
                        setProjectAgentDialogState({ projectId, mode, ...options });
                      }}
                      onProjectContextMenu={handleProjectContextMenu}
                    />
                  ) : activityViewEnabled ? (
                    <SidebarGroup className="px-2 py-1">
                      <SidebarActivityView
                        threads={activityThreads}
                        projectById={activityProjectById}
                        externalRows={externalActivityRows}
                        activeThreadId={activityActiveThreadId}
                        pinnedThreadIdSet={activityPinnedThreadIdSet}
                        visualActiveThreadId={activityVisualActiveThreadId}
                        settledOverrideByThreadId={activitySettledOverrideByThreadId}
                        childThreadNesting={activityChildThreadNesting}
                        threadsHydrated={threadsHydrated}
                        scopeSelection={activityScope}
                        onScopeSelectionChange={setActivityScope}
                        groupMode={activityGroupMode}
                        onChangeGroupMode={setActivityGroupMode}
                        resolveThreadStatus={resolveThreadStatusForSidebar}
                        onOpenThread={activateThreadFromSidebarIntent}
                        onOpenThreadPullRequest={openThreadPullRequest}
                        onSetThreadSettled={setThreadSettledWithToast}
                        onReturnSnoozedThread={(threadId) => setThreadSnoozedUntil(threadId, null)}
                        onToggleThreadPinned={toggleThreadPinned}
                        onArchiveThread={(threadId) => void archiveThreadWithUndo(threadId)}
                        onMarkThreadRead={markThreadVisited}
                        onRenameThread={openRenameThreadDialog}
                        onThreadRenamePointerUp={handleThreadRenamePointerUp}
                        onThreadContextMenu={(threadId, position) => {
                          void handleThreadContextMenu(threadId, position);
                        }}
                        onProjectContextMenu={handleProjectContextMenu}
                        prByThreadId={prByThreadId}
                        threadJumpLabelByThreadId={activityThreadJumpLabelByThreadId}
                        onVisibleThreadIdsChange={handleWorkspaceActivityVisibleThreadIdsChange}
                        renderThreadHoverCard={(thread, anchorId) =>
                          renderThreadHoverCardPopup(
                            thread,
                            anchorId,
                            activityActiveThreadId === thread.id,
                          )
                        }
                        onCreateChat={handlePrimaryNewThread}
                        onAddProject={handleStartAddProject}
                      />
                    </SidebarGroup>
                  ) : showRailSpacesPanel ? (
                    renderRailSpacesPanel()
                  ) : (
                    <SidebarGroup className="px-1.5 py-1.5">
                      {renderPinnedThreadsSection()}
                      {spaces.length === 0 && appSettings.spacesEnabled !== false && (
                        <SidebarMenu>
                          <SidebarPrimaryAction
                            icon={AddPlusIcon}
                            label={t("workspace:newSpace")}
                            onClick={() => openSpaceCreator()}
                          />
                        </SidebarMenu>
                      )}

                      <div
                        data-testid="workspace-project-list"
                        className="flex min-w-0 flex-col gap-1"
                      >
                        {spaceGroups ? (
                          spaceGroups.map(({ group, expanded }) => (
                            <Fragment key={group.key}>
                              <div
                                role="group"
                                aria-label={
                                  group.spaceId ? group.name : t("workspace:sections_projects")
                                }
                                className="min-w-0"
                              >
                                <SpaceProjectHeader
                                  group={group}
                                  projectControls={projectControls}
                                  expanded={expanded}
                                  onToggle={() => {
                                    if (!allProjects && !group.isActive)
                                      handleSelectSpace(group.spaceId);
                                    setSpaceExpanded(group.key, !expanded);
                                  }}
                                  onAddProject={() => {
                                    setSpaceExpanded(group.key, true);
                                    setCreateProjectDialogOpen(true, group.spaceId);
                                  }}
                                  onDropRemoteProject={moveRemoteProject}
                                  onDropProject={handleMoveProjectToSpace}
                                />
                                {expanded && (
                                  <div
                                    className={
                                      group.spaceId
                                        ? "ms-4 border-s border-sidebar-border ps-2"
                                        : undefined
                                    }
                                  >
                                    {group.items.length
                                      ? renderProjectList(group.items)
                                      : threadsHydrated && (
                                          <p className="px-2 py-1 text-ui-sm text-muted-foreground">
                                            {group.spaceId
                                              ? t("common:emptyStates_noProjects")
                                              : t("common:voidIsEmpty")}
                                          </p>
                                        )}
                                  </div>
                                )}
                              </div>
                              {group.spaceId === null && sectionHeader}
                            </Fragment>
                          ))
                        ) : (
                          <>
                            {sectionHeader}
                            {renderProjectList(workspaceProjects)}
                          </>
                        )}
                      </div>

                      {projectEmptyState === "loading" && (
                        <div
                          className="space-y-2 px-2 pt-4"
                          aria-live="polite"
                          aria-label={t("workspace:emptyStates_loadingProjectsAriaLabel")}
                        >
                          <div className="text-center text-ui text-muted-foreground">
                            {t("workspace:emptyStates_loadingProjects")}
                          </div>
                          <div className="mx-auto grid w-full max-w-42 gap-1.5 opacity-70">
                            <div className="h-2 rounded-full bg-muted/55 animate-pulse" />
                            <div className="mx-auto h-2 w-4/5 rounded-full bg-muted/40 animate-pulse" />
                            <div className="mx-auto h-2 w-3/5 rounded-full bg-muted/30 animate-pulse" />
                          </div>
                        </div>
                      )}

                      {!hasSpaces && projectEmptyState === "empty" && (
                        <p className={SIDEBAR_EMPTY_STATE_CLASS_NAME}>
                          {t("common:emptyStates_noProjects")}
                        </p>
                      )}
                    </SidebarGroup>
                  )}
                </div>
              </>
            )}
            {showProjectTree && snoozedSidebarThreads.length > 0 ? (
              <SidebarGroup className="px-1.5 pt-1 pb-2">
                <SidebarSnoozedThreadsSection
                  threads={snoozedSidebarThreads}
                  renderThreadRow={renderSnoozedThreadRow}
                  onVisibleThreadIdsChange={setClassicSnoozedVisibleThreadIds}
                />
              </SidebarGroup>
            ) : null}
            {showProjectTree && chatsSectionVisible ? (
              // sidebar-surface-enter: mounts on the Groups -> Projects switch, so it
              // animates in step with the keyed surface wrapper above.
              <SidebarGroup className="sidebar-surface-enter px-2 pt-1 pb-2">
                <div className="group/collapsible">
                  <div className="group/project-header relative">
                    <SidebarMenuButton
                      size="sm"
                      aria-expanded={chatSectionExpanded}
                      className={cn(
                        SIDEBAR_HEADER_ROW_CLASS_NAME,
                        SIDEBAR_ROW_IDLE_TEXT_CLASS_NAME,
                        SIDEBAR_ROW_HOVER_CLASS_NAME,
                        "cursor-pointer",
                      )}
                      onClick={() => setChatSectionExpanded((current) => !current)}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" && event.key !== " ") return;
                        event.preventDefault();
                        setChatSectionExpanded((current) => !current);
                      }}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
                        <span className={cn("truncate", SIDEBAR_SECTION_LABEL_CLASS_NAME)}>
                          {t("workspace:recentChats")}
                        </span>
                        <DisclosureChevron
                          open={chatSectionExpanded}
                          className="text-[var(--color-text-foreground-tertiary)]"
                        />
                      </div>
                    </SidebarMenuButton>
                    <SidebarSectionToolbar placement="overlay" revealOnHover>
                      <ChatSortMenu {...threadSortMenuProps} />
                      <SidebarIconButton
                        icon={NewThreadIcon}
                        label={t("workspace:newChatHome_openNewChatHome")}
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          void handleCreateHomeChat();
                        }}
                        tooltip={
                          newChatShortcutLabel
                            ? t("workspace:newChat", { value0: newChatShortcutLabel })
                            : t("workspace:sections_newChat")
                        }
                        tooltipSide="top"
                      />
                    </SidebarSectionToolbar>
                  </div>

                  <div
                    className={cn(
                      disclosureShellClassName(chatSectionExpanded),
                      SIDEBAR_NESTED_LIST_OFFSET_CLASS_NAME,
                    )}
                  >
                    <div className={DISCLOSURE_INNER_CLASS}>
                      <SidebarMenu
                        className={cn(
                          SIDEBAR_NESTED_LIST_GAP_CLASS_NAME,
                          disclosureContentClassName(chatSectionExpanded),
                        )}
                      >
                        {mergedChatRows.length > 0 ? (
                          renderedChatEntries.map((entry) =>
                            entry.row.workspaceEntry.session ? (
                              <SidebarMenuItem key={entry.rowId}>
                                <WorkspaceThreadRow
                                  entry={entry.row.workspaceEntry}
                                  threadJumpLabel={
                                    visibleThreadJumpLabelByKey.get(entry.rowId) ?? null
                                  }
                                  topLevel
                                  renderHoverCard={renderRemoteThreadHoverCard(
                                    entry.row.workspaceEntry,
                                  )}
                                />
                              </SidebarMenuItem>
                            ) : (
                              renderThreadRow(entry.row.thread, visibleChatThreadIds, true)
                            ),
                          )
                        ) : (
                          <div className="p-2 text-ui text-muted-foreground">
                            {t("workspace:emptyStates_noChats")}
                          </div>
                        )}
                        {canShowMoreChatThreads || canShowLessChatThreads ? (
                          <SidebarMenuItem className="w-full">
                            <div className="flex w-full items-center gap-1">
                              {canShowMoreChatThreads ? (
                                <SidebarMenuButton
                                  size="sm"
                                  className="h-7 flex-1 justify-start rounded-lg pr-2 pl-8 text-left text-ui font-normal text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent active:text-foreground"
                                  onMouseDown={preventFocusOnMouseDown}
                                  onClick={() =>
                                    setChatThreadListExtraPages(
                                      chatThreadListEffectiveExtraPages + 1,
                                    )
                                  }
                                >
                                  <span>{t("workspace:timeline_showMore")}</span>
                                </SidebarMenuButton>
                              ) : null}
                              {canShowLessChatThreads ? (
                                <SidebarMenuButton
                                  size="sm"
                                  className={cn(
                                    "h-7 justify-start rounded-lg text-left text-ui font-normal text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent active:text-foreground",
                                    // Keep the left indent when "Show less" is the only affordance left.
                                    canShowMoreChatThreads
                                      ? "w-auto flex-none px-2"
                                      : "flex-1 pr-2 pl-8",
                                  )}
                                  onMouseDown={preventFocusOnMouseDown}
                                  onClick={() =>
                                    setChatThreadListExtraPages(
                                      Math.max(0, chatThreadListEffectiveExtraPages - 1),
                                    )
                                  }
                                >
                                  <span>{t("workspace:timeline_showLess")}</span>
                                </SidebarMenuButton>
                              ) : null}
                            </div>
                          </SidebarMenuItem>
                        ) : null}
                      </SidebarMenu>
                    </div>
                  </div>
                </div>
              </SidebarGroup>
            ) : null}
          </SidebarContent>

          <SidebarFooter className="gap-2 border-sidebar-border border-t-0 p-2 pt-0 font-system-ui">
            {showAccountRow ? <AccountFooterControl expanded /> : null}
            <SidebarMenu>
              <SidebarMenuItem>
                <div className="flex flex-col gap-1">
                  {DebugFeatureFlagsMenu && showDebugFeatureFlagsMenu && !isOnSettings ? (
                    <Suspense fallback={null}>
                      <DebugFeatureFlagsMenu />
                    </Suspense>
                  ) : null}
                </div>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarFooter>
        </ProjectDragArea>
      </div>

      <CreateProjectDialog
        open={createProjectDialogOpen}
        githubProvisioningAvailable={githubProvisioningAvailable}
        spaces={spaces}
        activeSpaceId={projectDestination === undefined ? activeSpaceId : projectDestination}
        spacesEnabled={spacesEnabled}
        defaultCloneParent={homeDir ?? "~"}
        onOpenChange={setCreateProjectDialogOpen}
        onOpenRemoteProject={(href) => navigate({ href })}
        onSubmit={handleCreateProjectSubmit}
      />

      <SpaceEditorDialog
        open={appSettings.spacesEnabled !== false && spaceEditorOpen}
        mode={spaceEditorMode}
        {...(spaceEditorInitialValue ? { initialValue: spaceEditorInitialValue } : {})}
        existingNames={spaceEditorExistingNames}
        onOpenChange={(open) => {
          if (!open) closeSpaceEditor();
        }}
        onSubmit={handleSpaceEditorSubmit}
      />

      <SpaceProjectPickerDialog
        open={spacesEnabled && spaceProjectPickerTarget !== null}
        targetSpace={spaceProjectPickerTarget}
        projects={allStandardProjectsBase}
        spaces={spaces}
        onOpenChange={(open) => {
          if (!open) closeSpaceProjectPicker();
        }}
        onSubmit={(projectIds) => {
          if (!spaceProjectPickerTarget) return;
          return handleBulkMoveProjects(projectIds, spaceProjectPickerTarget.id);
        }}
      />

      {projectContextMenuState && projectContextMenuProject && projectContextMenuAnchor ? (
        <Menu
          keepOpenOnSubmenuInteraction
          open
          onOpenChange={(open) => {
            if (!open) {
              setProjectContextMenuState(null);
            }
          }}
        >
          <ComposerPickerMenuPopup
            anchor={projectContextMenuAnchor}
            align="start"
            side="bottom"
            sideOffset={0}
            className={PROJECT_CONTEXT_MENU_PANEL_CLASS_NAME}
          >
            <MenuGroup>
              <MenuItem
                className={PROJECT_CONTEXT_MENU_ITEM_CLASS_NAME}
                onClick={() =>
                  void handleProjectContextMenuAction(
                    projectContextMenuState.projectId,
                    "open-in-finder",
                  )
                }
              >
                <ProjectContextMenuIcon icon={FolderOpenIcon} />
                <span>{t("workspace:project_openInFinder")}</span>
              </MenuItem>
              <MenuItem
                className={PROJECT_CONTEXT_MENU_ITEM_CLASS_NAME}
                onClick={() =>
                  void handleProjectContextMenuAction(
                    projectContextMenuState.projectId,
                    "open-in-kanban",
                  )
                }
              >
                <ProjectContextMenuIcon icon={KanbanIcon} />
                <span>{t("workspace:project_openInKanban")}</span>
              </MenuItem>
              <MenuItem
                className={PROJECT_CONTEXT_MENU_ITEM_CLASS_NAME}
                onClick={() =>
                  void handleProjectContextMenuAction(
                    projectContextMenuState.projectId,
                    "copy-path",
                  )
                }
              >
                <ProjectContextMenuIcon icon={CopyIcon} />
                <span>{t("workspace:copyPath")}</span>
              </MenuItem>
              <MenuSeparator />
              {projectContextMenuIsRunning ? (
                <MenuItem
                  className={PROJECT_CONTEXT_MENU_ITEM_CLASS_NAME}
                  onClick={() =>
                    void handleProjectContextMenuAction(
                      projectContextMenuState.projectId,
                      "stop-dev",
                    )
                  }
                >
                  <ProjectContextMenuIcon icon={StopFilledIcon} />
                  <span>{t("workspace:project_stopDev")}</span>
                </MenuItem>
              ) : (
                <MenuItem
                  className={PROJECT_CONTEXT_MENU_ITEM_CLASS_NAME}
                  onClick={() =>
                    void handleProjectContextMenuAction(
                      projectContextMenuState.projectId,
                      "start-dev",
                    )
                  }
                >
                  <ProjectContextMenuIcon icon={PlayIcon} />
                  <span>{t("workspace:runDialog_startDev")}</span>
                </MenuItem>
              )}
              {projectContextMenuHasOpenServer ? (
                <MenuItem
                  className={PROJECT_CONTEXT_MENU_ITEM_CLASS_NAME}
                  onClick={() =>
                    void handleProjectContextMenuAction(
                      projectContextMenuState.projectId,
                      "open-dev-server",
                    )
                  }
                >
                  <ProjectContextMenuIcon icon={ExternalLinkIcon} />
                  <span>{t("workspace:project_openDevServer")}</span>
                </MenuItem>
              ) : null}
              {spacesEnabled && (
                <MoveProjectToSpaceMenu
                  spaceId={projectContextMenuProject.spaceId ?? null}
                  spaces={spaces}
                  voidSpace={voidSpace}
                  onMove={(spaceId) =>
                    void handleMoveProjectToSpace(projectContextMenuProject.id, spaceId)
                  }
                >
                  <MenuSeparator />
                  <MenuItem
                    className={PROJECT_CONTEXT_MENU_ITEM_CLASS_NAME}
                    onClick={() => {
                      const projectId = projectContextMenuProject.id;
                      handleCloseProjectContextMenu();
                      openSpaceCreator(projectId);
                    }}
                  >
                    <span className={PROJECT_CONTEXT_MENU_ICON_CLASS_NAME}>
                      <AddPlusIcon />
                    </span>
                    <span>{t("workspace:newSpace2")}</span>
                  </MenuItem>
                </MoveProjectToSpaceMenu>
              )}
              <MenuSeparator />
              <MenuItem
                className={PROJECT_CONTEXT_MENU_ITEM_CLASS_NAME}
                onClick={() =>
                  void handleProjectContextMenuAction(projectContextMenuState.projectId, "rename")
                }
              >
                <ProjectContextMenuIcon icon={PencilIcon} />
                <span>{t("workspace:editProject")}</span>
              </MenuItem>
              {isGroupContainerProject(projectContextMenuProject, {
                homeDir,
                chatWorkspaceRoot,
                studioWorkspaceRoot,
                groupsWorkspaceRoot,
              }) && summaryFor(projectContextMenuState.projectId)?.configured ? (
                <>
                  <MenuItem
                    className={PROJECT_CONTEXT_MENU_ITEM_CLASS_NAME}
                    onClick={() =>
                      void handleProjectContextMenuAction(
                        projectContextMenuState.projectId,
                        "edit-project-agent",
                      )
                    }
                  >
                    <ProjectContextMenuIcon icon={BotIcon} />
                    <span>{t("workspace:editCoordinator")}</span>
                  </MenuItem>
                  <MenuItem
                    className={PROJECT_CONTEXT_MENU_ITEM_CLASS_NAME}
                    onClick={() =>
                      void handleProjectContextMenuAction(
                        projectContextMenuState.projectId,
                        "toggle-pin-project-agent",
                      )
                    }
                  >
                    <ProjectContextMenuIcon icon={PinIcon} />
                    <span>
                      {pinActionLabel(
                        "coordinator",
                        pinnedProjectAgentIdSet.has(projectContextMenuState.projectId),
                      )}
                    </span>
                  </MenuItem>
                </>
              ) : null}
              <MenuItem
                className={PROJECT_CONTEXT_MENU_ITEM_CLASS_NAME}
                onClick={() =>
                  void handleProjectContextMenuAction(projectContextMenuState.projectId, "relocate")
                }
              >
                <ProjectContextMenuIcon icon={FolderOpenIcon} />
                <span>{t("workspace:changeProjectPath2")}</span>
              </MenuItem>
              <MenuItem
                className={PROJECT_CONTEXT_MENU_ITEM_CLASS_NAME}
                onClick={() =>
                  void handleProjectContextMenuAction(
                    projectContextMenuState.projectId,
                    "toggle-pin",
                  )
                }
              >
                <ProjectContextMenuIcon icon={PinIcon} />
                <span>{pinActionLabel("project", projectContextMenuIsPinned)}</span>
              </MenuItem>
              {projectContextMenuHasArchivableThreads || projectContextMenuHasAnyThreads ? (
                <MenuSeparator />
              ) : null}
              {projectContextMenuHasArchivableThreads ? (
                <MenuItem
                  className={PROJECT_CONTEXT_MENU_ITEM_CLASS_NAME}
                  onClick={() =>
                    void handleProjectContextMenuAction(
                      projectContextMenuState.projectId,
                      "archive-threads",
                    )
                  }
                >
                  <ProjectContextMenuIcon icon={ArchiveIcon} />
                  <span>{t("workspace:project_archiveThreads")}</span>
                </MenuItem>
              ) : null}
              {projectContextMenuHasAnyThreads ? (
                <MenuItem
                  className={PROJECT_CONTEXT_MENU_ITEM_CLASS_NAME}
                  onClick={() =>
                    void handleProjectContextMenuAction(
                      projectContextMenuState.projectId,
                      "delete-threads",
                    )
                  }
                >
                  <ProjectContextMenuIcon icon={Trash2} />
                  <span>{t("workspace:project_deleteThreads")}</span>
                </MenuItem>
              ) : null}
              <MenuSeparator />
              <MenuItem
                className={PROJECT_CONTEXT_MENU_ITEM_CLASS_NAME}
                onClick={() =>
                  void handleProjectContextMenuAction(projectContextMenuState.projectId, "delete")
                }
              >
                <ProjectContextMenuIcon icon={XIcon} />
                <span>{t("workspace:edit_remove")}</span>
              </MenuItem>
            </MenuGroup>
          </ComposerPickerMenuPopup>
        </Menu>
      ) : null}

      {navCustomizeMenuPosition && navCustomizeMenuAnchor ? (
        <Menu
          open
          onOpenChange={(open) => {
            if (!open) {
              setNavCustomizeMenuPosition(null);
            }
          }}
        >
          <ComposerPickerMenuPopup
            anchor={navCustomizeMenuAnchor}
            align="start"
            side="bottom"
            sideOffset={0}
            className={SIDEBAR_CONTEXT_MENU_PANEL_CLASS_NAME}
          >
            <MenuGroup>
              <MenuItem
                className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}
                onClick={() => {
                  setNavCustomizeMenuPosition(null);
                  setIsCustomizingNav(true);
                }}
              >
                <SidebarContextMenuIcon icon={CustomizeIcon} />
                <span>{t("workspace:customize")}</span>
              </MenuItem>
            </MenuGroup>
          </ComposerPickerMenuPopup>
        </Menu>
      ) : null}

      <Dialog
        open={projectRunDialogProjectId !== null}
        onOpenChange={(open) => {
          if (!open) {
            closeProjectRunDialog();
          }
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <PlayIcon className="size-4 text-emerald-500" />
              {t("workspace:runDialog_startDev")}
            </DialogTitle>
            <DialogDescription>
              {projectRunDialogProject ? projectRunDialogProject.name : t("chat:detail_project")}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-2">
            <label
              htmlFor="project-run-command-input"
              className="block text-ui-xs font-medium text-muted-foreground"
            >
              {t("workspace:scripts_command")}
            </label>
            <Input
              id="project-run-command-input"
              autoFocus
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              placeholder={t("workspace:runDialog_commandPlaceholder")}
              value={projectRunDialogCommandDraft}
              aria-invalid={projectRunDialogCommandIsValid ? undefined : true}
              onChange={(event) => setProjectRunDialogCommandDraft(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.nativeEvent.isComposing &&
                  event.keyCode !== 229
                ) {
                  event.preventDefault();
                  handleConfirmProjectRun();
                }
              }}
            />
            {projectRunDialogCommandIsValid ? null : (
              <p className="text-ui-sm text-destructive">{t("workspace:runDialog_enterCommand")}</p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={closeProjectRunDialog}>
              {t("common:form_cancel")}
            </Button>
            <Button
              onClick={handleConfirmProjectRun}
              disabled={!projectRunDialogCommandIsValid || Boolean(projectRunDialogExistingRun)}
            >
              <PlayIcon className="size-4" />
              {t("workspace:runDialog_run")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      {/* Mounted from the first open on, so closing keeps the dialog's exit transition. */}
      {snoozeDialogThreadId !== null || snoozeDialogMounted ? (
        <Suspense fallback={null}>
          <LazySnoozeUntilDialog
            open={snoozeDialogThreadId !== null}
            currentSnoozedUntil={
              snoozeDialogThreadId
                ? (sidebarThreadSummaryById[snoozeDialogThreadId]?.snoozedUntil ?? null)
                : null
            }
            onOpenChange={(nextOpen) => {
              if (!nextOpen) setSnoozeDialogThreadId(null);
            }}
            onSnooze={(deadline) => {
              if (snoozeDialogThreadId !== null) snoozeThread(snoozeDialogThreadId, deadline);
            }}
          />
        </Suspense>
      ) : null}
      <RenameThreadDialog
        open={renameDialogThreadId !== null}
        currentTitle={
          renameDialogThreadId ? (sidebarThreadSummaryById[renameDialogThreadId]?.title ?? "") : ""
        }
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setRenameDialogThreadId(null);
        }}
        onSave={(newTitle) => {
          if (renameDialogThreadId === null) return;
          const target = sidebarThreadSummaryById[renameDialogThreadId];
          if (!target) return;
          void commitRename(target.id, newTitle, target.title);
        }}
      />

      {relocateProjectDialogProject ? (
        <Suspense fallback={null}>
          <LazyRelocateProjectDialog
            projectId={relocateProjectDialogProject.id}
            workspaceRoot={relocateProjectDialogProject.cwd}
            onOpenChange={(open) => {
              if (!open) setRelocateProjectDialogId(null);
            }}
          />
        </Suspense>
      ) : null}

      {editProjectDialogProject ? (
        <Suspense fallback={null}>
          <LazyEditProjectDialog
            open={editProjectDialog?.open ?? false}
            cwd={editProjectDialogProject.cwd}
            folderName={editProjectDialogProject.folderName}
            initialValue={{
              name: editProjectDialogProject.localName ?? "",
              appearance: editProjectDialogProject.appearance ?? null,
              additionalFolders: editProjectDialogProject.additionalFolders ?? [],
            }}
            editFolders={editProjectDialogProject.kind === "project"}
            onOpenChange={(nextOpen) => {
              if (!nextOpen)
                setEditProjectDialog((current) => current && { ...current, open: false });
            }}
            onSave={(next) =>
              handleEditProjectSave(editProjectDialogProject.id, next, {
                localName: editProjectDialogProject.localName,
                additionalFolders: editProjectDialogProject.additionalFolders ?? [],
              })
            }
          />
        </Suspense>
      ) : null}

      {projectAgentDialogProject ? (
        <Suspense fallback={null}>
          <LazyGroupSettingsDialog
            key={projectAgentDialogProject.id}
            open={projectAgentDialogState !== null}
            mode={projectAgentDialogState?.mode ?? "onboarding"}
            projectId={projectAgentDialogProject.id}
            projectName={projectAgentDialogProject.name}
            workspacePath={projectAgentDialogProject.cwd}
            defaultModelSelection={projectAgentDialogProject.defaultModelSelection ?? null}
            allowDiscard={projectAgentDialogState?.discardable === true}
            onOpenChange={(open) => {
              if (!open) {
                setProjectAgentDialogState(null);
              }
            }}
            onSaved={(overview) => {
              if (projectAgentDialogState?.mode !== "onboarding") return;
              const coordinatorThreadId = overview.config?.coordinatorThreadId;
              const firstMessage = projectAgentDialogState.firstMessage;
              if (coordinatorThreadId && firstMessage) {
                void postGroupPickupMessage(coordinatorThreadId, firstMessage);
              }
              if (coordinatorThreadId) {
                openNewCoordinator(coordinatorThreadId);
              }
            }}
          />
        </Suspense>
      ) : null}

      {searchPaletteOpen ? (
        <SidebarSearchPaletteController
          open={searchPaletteOpen}
          mode={searchPaletteMode}
          onModeChange={setSearchPaletteMode}
          onOpenChange={(open) => {
            setSearchPaletteOpen(open);
            if (!open) {
              setSearchPaletteMode("search");
            }
          }}
          actions={[...searchPaletteActions, ...searchPaletteNavigationActions]}
          projects={searchPaletteProjects}
          remoteSpaceName={remoteSpaceName}
          projectById={projectById}
          onCreateChat={() => void handleCreatePaletteChat()}
          onCreateThread={handlePrimaryNewThread}
          onAddProjectPath={addProjectFromPath}
          homeDir={homeDir}
          onOpenSettings={(section, options) => {
            void navigate({
              to: "/settings",
              search: (previous) => ({
                ...previous,
                ...(section === "usage" ? { computer: "local" } : {}),
                ...settingsPageSearch(section, options?.target),
              }),
            });
          }}
          onOpenFeedback={() => openFeedbackDialog()}
          onOpenUsageSettings={() => {
            void navigate({
              to: "/settings",
              search: { section: "usage", computer: "local" },
            });
          }}
          onOpenProject={(projectId, host, session) => {
            if (!host) {
              handleOpenProjectFromSearch(projectId);
              return;
            }
            const navigation = session && readAvailableWorkspaceNavigation(session);
            if (
              !session ||
              !navigation ||
              !session.summary?.projects.some((project) => project.id === projectId)
            )
              return;
            void navigation
              .openProject(projectId)
              .then((path) => openWorkspacePath(session, path))
              .catch((error: unknown) => {
                toastManager.add({
                  type: "error",
                  title: "Could not open project",
                  description:
                    error instanceof Error ? error.message : "Try again after reconnecting.",
                });
              });
          }}
          providerInstances={sidebarProviderInstances}
          onImportThread={handleImportThread}
          onOpenImportedThread={(threadId) => {
            void navigate({ to: "/$threadId", params: { threadId } });
          }}
          onOpenThread={(threadId, host, session) => {
            if (!host) {
              activateThreadFromSidebarIntent(ThreadId.makeUnsafe(threadId));
              return;
            }
            if (
              session?.summary?.threads.some(
                (thread) => thread.id === threadId && !thread.archivedAt,
              )
            )
              openWorkspacePath(session, `/${threadId}`);
          }}
        />
      ) : null}
    </>
  );
}

// Message text projections keyed by the thread's message array, which the
// store keeps reference-stable while that thread's messages are unchanged.
const searchPaletteMessagesByThreadMessages = new WeakMap<
  Thread["messages"],
  SidebarSearchThread["messages"]
>();

function searchPaletteMessagesFor(thread: Thread): SidebarSearchThread["messages"] {
  const cached = searchPaletteMessagesByThreadMessages.get(thread.messages);
  if (cached) {
    return cached;
  }
  const projected = thread.messages.map((message) => ({ text: message.text }));
  searchPaletteMessagesByThreadMessages.set(thread.messages, projected);
  return projected;
}

function SidebarSearchPaletteController(props: {
  open: boolean;
  mode: SidebarSearchPaletteMode;
  onModeChange: (mode: SidebarSearchPaletteMode) => void;
  onOpenChange: (open: boolean) => void;
  actions: readonly SidebarSearchAction[];
  projects: readonly SidebarSearchProject[];
  remoteSpaceName: (ref: CheckoutRef) => string;
  projectById: ReadonlyMap<ProjectId, { name: string; remoteName: string }>;
  onCreateChat: () => void;
  onCreateThread: () => void;
  onAddProjectPath: (path: string, options?: { createIfMissing?: boolean }) => Promise<void>;
  homeDir: string | null;
  onOpenSettings: (section?: SettingsSectionId, options?: { target?: string }) => void;
  onOpenFeedback: () => void;
  onOpenUsageSettings: () => void;
  onOpenProject: (projectId: string, host?: SidebarSearchHost, session?: WorkspaceSession) => void;
  providerInstances: readonly ProviderInstanceOption[];
  onImportThread: (target: ThreadImportTarget, externalId: string) => Promise<void>;
  onOpenImportedThread: (threadId: ThreadId) => void;
  onOpenThread: (threadId: string, host?: SidebarSearchHost, session?: WorkspaceSession) => void;
}) {
  const sessions = useWorkspaceSessions();
  const remoteSearch = useMemo(() => {
    const search = workspaceSidebarSearch(sessions, props.remoteSpaceName);
    const sessionBySearchHost = new Map<SidebarSearchHost, WorkspaceSession>();
    const sessionByEnvironmentId = new Map<string, WorkspaceSession>();
    for (const entry of sessions) {
      const environmentId = entry.host.executionScope.environmentId;
      // Keep the first match, as `Array#find` did.
      if (!sessionByEnvironmentId.has(environmentId))
        sessionByEnvironmentId.set(environmentId, entry);
    }
    for (const result of [...search.projects, ...search.threads]) {
      if (!result.host) continue;
      const session = sessionByEnvironmentId.get(result.host.environmentId);
      if (session) sessionBySearchHost.set(result.host, session);
    }
    return { ...search, sessionBySearchHost };
  }, [sessions, props.remoteSpaceName]);
  const searchProjects = useMemo(
    () => [...props.projects, ...remoteSearch.projects],
    [props.projects, remoteSearch.projects],
  );
  const selectAllThreads = useMemo(() => createAllThreadsSelector(), []);
  // Search keeps automation-run threads as an intent-driven escape hatch, while
  // structurally nested side chats stay out of standalone thread results.
  const selectSidebarDisplayThreads = useMemo(
    () => createSidebarDisplayThreadsSelector({ includeSnoozed: true }),
    [],
  );
  const importCandidates = useMemo(
    () => buildThreadImportCandidates(props.providerInstances),
    [props.providerInstances],
  );
  const importProviderCapabilityQueries = useQueries({
    queries: importCandidates.map((target) =>
      providerComposerCapabilitiesQueryOptions(target.provider, target.instanceId),
    ),
  });
  const threads = useStore(selectAllThreads);
  const sidebarDisplayThreads = useStore(selectSidebarDisplayThreads);
  const importTargets = filterThreadImportTargetsByCapabilities(
    importCandidates,
    importProviderCapabilityQueries.map((query) => query.data),
  ).filter((target) => isBetaFeatureOn(target.provider));
  // `threads` is rebuilt on every streamed store flush, so this projection is
  // cheap by construction (message text is cached per thread-messages array
  // below) and its result keeps the previous identity while nothing the
  // palette shows has changed, sparing the palette a full rescore per token.
  const rebuiltSearchPaletteThreads = useMemo<SidebarSearchThread[]>(() => {
    const threadById = new Map(threads.map((thread) => [thread.id, thread] as const));
    const searchProjectById = new Map(
      props.projects.map((project) => [project.id, project] as const),
    );
    return sidebarDisplayThreads.flatMap((threadSummary) => {
      const thread = threadById.get(threadSummary.id);
      if (!thread) {
        return [];
      }

      return [
        {
          id: thread.id,
          title: thread.title,
          projectId: thread.projectId,
          projectName: props.projectById.get(thread.projectId)?.name ?? "Unknown project",
          projectRemoteName:
            props.projectById.get(thread.projectId)?.remoteName ?? "Unknown project",
          spaceName: searchProjectById.get(thread.projectId)?.spaceName ?? "Global",
          provider: thread.modelSelection.provider,
          createdAt: thread.createdAt,
          updatedAt: thread.updatedAt,
          messages: searchPaletteMessagesFor(thread),
        },
      ];
    });
  }, [props.projectById, props.projects, sidebarDisplayThreads, threads]);
  const searchPaletteThreadData = useStableValue(
    {
      threads: [...rebuiltSearchPaletteThreads, ...remoteSearch.threads],
      sessionBySearchHost: remoteSearch.sessionBySearchHost,
    },
    (previous, next) =>
      areSidebarSearchThreadListsEqual(previous.threads, next.threads) &&
      previous.threads.every((thread, index) => {
        const previousSession = thread.host
          ? previous.sessionBySearchHost.get(thread.host)
          : undefined;
        const nextHost = next.threads[index]?.host;
        const nextSession = nextHost ? next.sessionBySearchHost.get(nextHost) : undefined;
        if (!previousSession || !nextSession) return previousSession === nextSession;
        return (
          previousSession.host === nextSession.host &&
          previousSession.navigation === nextSession.navigation
        );
      }),
  );

  return (
    <SidebarSearchPalette
      open={props.open}
      mode={props.mode}
      onModeChange={props.onModeChange}
      onOpenChange={props.onOpenChange}
      actions={props.actions}
      projects={searchProjects}
      threads={searchPaletteThreadData.threads}
      onCreateChat={props.onCreateChat}
      onCreateThread={props.onCreateThread}
      onAddProjectPath={props.onAddProjectPath}
      homeDir={props.homeDir}
      onOpenSettings={props.onOpenSettings}
      onOpenFeedback={props.onOpenFeedback}
      onOpenUsageSettings={props.onOpenUsageSettings}
      onOpenProject={(id, host) => {
        if (!host) {
          props.onOpenProject(id);
          return;
        }
        const session = remoteSearch.sessionBySearchHost.get(host);
        if (session && readAvailableWorkspaceNavigation(session))
          props.onOpenProject(id, host, session);
      }}
      importTargets={importTargets}
      onImportThread={props.onImportThread}
      onOpenImportedThread={props.onOpenImportedThread}
      onImportProjects={(providers) => useProjectImportDialogStore.getState().openDialog(providers)}
      onOpenThread={(id, host) => {
        if (!host) {
          props.onOpenThread(id);
          return;
        }
        const session = searchPaletteThreadData.sessionBySearchHost.get(host);
        if (session && readAvailableWorkspaceNavigation(session))
          props.onOpenThread(id, host, session);
      }}
    />
  );
}
