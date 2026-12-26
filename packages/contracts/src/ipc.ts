import type {
  CanvasStreamEvent,
  CanvasBindChatInput,
  CanvasCreateInput,
  CanvasDuplicateInput,
  CanvasFolder,
  CanvasListInput,
  CanvasLibraryItemsInput,
  CanvasLibraryItemsResult,
  CanvasListResult,
  CanvasPageChangeInput,
  CanvasPageLayoutInput,
  CanvasResource,
  CanvasResourceUpdateInput,
  CanvasWork,
  CanvasWorkInput,
  CanvasAddFontInput,
  CanvasAssetData,
  CanvasAssetInput,
  CanvasCopyAssetsInput,
  CanvasCopyAssetsResult,
  CanvasCommentChangeInput,
  CanvasEditLayersInput,
  CanvasEditResult,
  CanvasFontCatalog,
  CanvasImportImageInput,
  CanvasRestoreFramesInput,
  CanvasRestoreTurnInput,
  CanvasSubmitRenderInput,
  CanvasSubmitRenderResult,
  CanvasChatSelectionInput,
  CanvasTurnActivityInput,
  CanvasTurnActivityResult,
} from "./canvasLibrary";
import type {
  AccountSaveInboxRecapInput,
  SavedInboxRecap,
  ListSavedInboxRecapsInput,
  ListSavedInboxRecapsResponse,
  SavedInboxRecapIdInput,
} from "./inboxRecaps";
import type { RemoteResourceReference } from "./remoteResources";
import { UiLanguagePreference } from "./uiLocale";
import type { DesktopProductAnalyticsBridge } from "./productAnalytics";
import type {
  EditorDebugStartInput,
  EditorDebugActionInput,
  EditorDebugActionResult,
  EditorDebugPollInput,
  EditorDebugSnapshot,
} from "./editorDebug";
import type { EditorIntelligenceInput, EditorIntelligenceResult } from "./editorIntelligence";
import { Schema } from "effect";
import type {
  FindProjectImportSessionsInput,
  FindProjectImportSessionsResult,
  LoadProjectImportHistoryInput,
  LoadProjectImportHistoryResult,
  ImportProjectInput,
  ImportProjectResult,
  ListProjectImportsInput,
  ListProjectImportsResult,
  ListProjectImportThreadsInput,
  ListProjectImportThreadsResult,
} from "./projectImport";

import type {
  AccountDeleteInput,
  AccountAuthenticateOtpInput,
  AccountBeginSsoInput,
  AccountBeginSsoResult,
  AccountCompleteSsoInput,
  AccountMe,
  AccountOpenVerificationUrlInput,
  AccountSendOtpInput,
  AccountSendOtpResult,
  AccountStatus,
  AccountUpdateProfileInput,
  AccountUploadAvatarInput,
} from "./account";
import type { AccountUsageSummaryInput, UsageSummary } from "./accountUsage";
import type {
  AccountBillingCheckoutRequest,
  AccountBillingRedirect,
  AccountBillingStatus,
} from "./accountBilling";
import type {
  AuthBearerBootstrapResult,
  AuthBootstrapInput,
  AuthBootstrapResult,
  AuthClientSession,
  AuthCreatePairingCredentialInput,
  AuthLogoutResult,
  AuthPairingCredentialResult,
  AuthPairingLink,
  AuthRevokeClientSessionInput,
  AuthRevokePairingLinkInput,
  AuthSessionState,
  AuthWebSocketTokenResult,
} from "./auth";
import type {
  ExternalMcpCreateIntegrationInput,
  ExternalMcpCreateIntegrationResult,
  ExternalMcpIntegration,
  ExternalMcpRefreshPairingInput,
  ExternalMcpRevokeIntegrationInput,
} from "./externalMcp";
import type {
  McpConnector,
  McpConnectorConnectInput,
  McpConnectorConnectResult,
  McpConnectorDisconnectInput,
  McpConnectorDisconnectResult,
  McpConnectorSetup,
  McpConnectorProposal,
  McpConnectorResolveProposalInput,
  McpConnectorResolveProposalResult,
} from "./mcpConnectors";
import type {
  AutomationCancelRunInput,
  AutomationCancelRunResult,
  AutomationArchiveRunInput,
  AutomationCreateInput,
  AutomationDefinition,
  AutomationDeleteInput,
  AutomationGetMemoryInput,
  AutomationListInput,
  AutomationListResult,
  AutomationMarkRunReadInput,
  AutomationMemory,
  AutomationResolveProposalInput,
  AutomationResolveProposalResult,
  AutomationRunActionResult,
  AutomationRunNowInput,
  AutomationRunNowResult,
  AutomationStreamEvent,
  AutomationUpdateInput,
} from "./automation";
import type {
  Todo,
  TodoCreateInput,
  TodoDeleteInput,
  TodoListResult,
  TodoStreamEvent,
  TodoUpdateInput,
} from "./todo";
import type { SecretRequestAnswerInput } from "./secretRequest";
import type {
  ProjectAgentConfigureInput,
  ProjectAgentLinkProjectInput,
  ProjectAgentUnlinkProjectInput,
  ProjectAgentExportDocumentsInput,
  ProjectAgentExportDocumentsResult,
  ProjectAgentGetOverviewInput,
  ProjectAgentDeleteGroupInput,
  ProjectAgentGroupControlInput,
  ProjectAgentDeleteGroupResult,
  ProjectAgentListSummariesInput,
  ProjectAgentListSummariesResult,
  ProjectAgentGoalControlInput,
  ProjectAgentListActivityInput,
  ProjectAgentListActivityResult,
  ProjectAgentListDocumentsInput,
  ProjectAgentListDocumentsResult,
  ProjectAgentListTasksInput,
  ProjectAgentListTasksResult,
  ProjectAgentOverview,
  ProjectAgentReadDocumentInput,
  ProjectAgentReadDocumentResult,
  ProjectAgentRefreshDigestInput,
  ProjectAgentStartGoalInput,
  ProjectAgentStreamEvent,
  ProjectAgentUpdateGoalInput,
  ProjectAgentUpdateTaskInput,
  ProjectAgentWriteDocumentInput,
  ProjectAgentCreateTaskInput,
  ProjectAgentExcludeThreadInput,
  ProjectAgentBackfillInput,
  ProjectAgentListThreadIndexInput,
  ProjectAgentListThreadIndexResult,
  ProjectAgentListEvidenceInput,
  ProjectAgentListEvidenceResult,
  ProjectAgentLibraryDeleteInput,
  ProjectAgentLibraryHistoryInput,
  ProjectAgentLibraryHistoryResult,
  ProjectAgentLibraryListInput,
  ProjectAgentLibraryListResult,
  ProjectAgentLibraryMkdirInput,
  ProjectAgentLibraryMutationResult,
  ProjectAgentLibraryRenameInput,
  ProjectAgentLibraryRestoreInput,
  ProjectAgentLibraryStatusInput,
  ProjectAgentLibraryStatusResult,
  ProjectAgentResolveWorkerInput,
  ProjectAgentResolveWorkerResult,
  ProjectDocumentRevision,
  ProjectGoal,
  ProjectTask,
  ProjectThreadIndexEntry,
} from "./projectAgent";
import type {
  Mate,
  MateDelegation,
  MateMergeProof,
  MateSettings,
  MateStreamEvent,
  MatesCancelDelegationInput,
  MatesCardActionInput,
  MatesCardActionResult,
  MatesCreateInput,
  MatesEnsureMainInput,
  MatesMergeInput,
  MatesMergeProofInput,
  MatesMergeResult,
  MatesRemoveInput,
  MatesSnapshot,
  MatesStopAllInput,
  MatesStopAllResult,
  MatesReactInput,
  MatesMarkReadInput,
  MatesAddRuleInput,
  MatesRemoveRuleInput,
  MateMessageReactions,
  MatesSuggestInput,
  MatesSuggestResult,
  MatesApplyLocalInput,
  MatesApplyLocalResult,
  MatesUpdateBranchInput,
  MatesUpdateInput,
  MatesUpdateSettingsInput,
} from "./mates";
import type {
  Swarm,
  SwarmGetInput,
  SwarmGetResult,
  SwarmResolveInput,
  SwarmStopInput,
} from "./swarm";
import type {
  ChatRecapStreamEvent,
  ChatRecapsListInput,
  ChatRecapsListResult,
  ChatRecapsMarkReadInput,
  ChatRecapsMarkReadResult,
} from "./chatRecaps";
import type {
  GitCheckoutInput,
  GitActionProgressEvent,
  GitWorktreeSetupProgressEvent,
  GitCreateBranchInput,
  GitCreateDetachedWorktreeInput,
  GitCreateDetachedWorktreeResult,
  GitHubRepositoryInput,
  GitHubRepositoryResult,
  GitHandoffThreadInput,
  GitHandoffThreadResult,
  GitPreparePullRequestThreadInput,
  GitPreparePullRequestThreadResult,
  GitPullRequestRefInput,
  GitPullRequestSnapshotInput,
  GitPullRequestSnapshotResult,
  GitCreateWorktreeInput,
  GitCreateWorktreeResult,
  GitInitInput,
  GitListBranchesInput,
  GitListBranchesResult,
  GitListRecentCommitsInput,
  GitListRecentCommitsResult,
  GitPullInput,
  GitPullResult,
  GitBlameLineInput,
  GitBlameLineResult,
  GitReadFileAtRevInput,
  GitReadFileAtRevResult,
  GitReadWorkingTreeDiffInput,
  GitReadWorkingTreeDiffResult,
  GitWorkingTreeDiffStatsResult,
  GitRemoveIndexLockInput,
  GitRemoveWorktreeInput,
  GitResolvePullRequestResult,
  GitRunStackedActionInput,
  GitRunStackedActionResult,
  GitStageFilesInput,
  GitStageFilesResult,
  GitStashAndCheckoutInput,
  GitStashDropInput,
  GitStashInfoInput,
  GitStashInfoResult,
  GitStatusInput,
  GitStatusResult,
  GitSummarizeDiffInput,
  GitSummarizeDiffResult,
  GitUnstageFilesInput,
  GitUnstageFilesResult,
} from "./git";
import type {
  GitHubProjectProvisionInput,
  GitHubProjectProvisionProgressEvent,
  GitHubProjectProvisionResult,
} from "./githubProjectProvisioning";
import type {
  PullRequestActionInput,
  PullRequestActionResult,
  PullRequestCommentInput,
  PullRequestEditTitleInput,
  PullRequestDetail,
  PullRequestDetailInput,
  PullRequestDiffResult,
  PullRequestSetPinnedInput,
  PullRequestSetPinnedResult,
} from "./pullRequests";
import type {
  PullRequestAutoFixGetInput,
  PullRequestAutoFixListResult,
  PullRequestAutoFixResult,
  PullRequestAutoFixSetInput,
} from "./pullRequestAutoFix";
import type {
  GitHubInboxListInput,
  GitHubInboxListResult,
  GitHubIssueCommentInput,
  GitHubIssueCommentResult,
  GitHubIssueDetail,
  GitHubIssueDetailInput,
} from "./githubInbox";
import type {
  ProjectCreateLocalFilePreviewGrantInput,
  ProjectCreateLocalFilePreviewGrantResult,
  ProjectDevServerEvent,
  ProjectDiscoverScriptsInput,
  ProjectDiscoverScriptsResult,
  ProjectListDevServersResult,
  ProjectListDirectoriesInput,
  ProjectListDirectoriesResult,
  ProjectReadFileInput,
  ProjectReadFileResult,
  ProjectFileChangeEvent,
  ProjectWatchFileInput,
  ProjectPrewarmSearchIndexInput,
  ProjectPrewarmSearchIndexResult,
  ProjectResolveWorkspaceFileReferencesInput,
  ProjectResolveWorkspaceFileReferencesResult,
  ProjectResolveOutOfRootFileReferenceInput,
  ProjectResolveOutOfRootFileReferenceResult,
  ProjectResolveEntryInput,
  ProjectResolveEntryResult,
  ProjectRunDevServerInput,
  ProjectRunDevServerResult,
  ProjectSearchEntriesInput,
  ProjectSearchEntriesResult,
  ProjectSearchContentInput,
  ProjectSearchContentResult,
  ProjectSearchLocalEntriesInput,
  ProjectSearchLocalEntriesResult,
  ProjectStopDevServerInput,
  ProjectStopDevServerResult,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "./project";
import type {
  FilesystemBrowseInput,
  FilesystemBrowseResult,
  FilesystemCreateFolderInput,
} from "./filesystem";
import type {
  DeviceAttachInput,
  DeviceBootInput,
  DeviceBootResult,
  DeviceDescribeUiInput,
  DeviceScrollToElementInput,
  DeviceScrollToElementResult,
  DeviceDescribeUiResult,
  DeviceDetachInput,
  DeviceEvent,
  DeviceInstallAppInput,
  DeviceInstallAppResult,
  DeviceKeyEventInput,
  DeviceLaunchAppInput,
  DeviceLaunchAppResult,
  DeviceListInput,
  DeviceListResult,
  DeviceOpenUrlInput,
  DevicePressButtonInput,
  DeviceScreenshotInput,
  DeviceScreenshotResult,
  DeviceStartRecordingInput,
  DeviceStartRecordingResult,
  DeviceStopRecordingInput,
  DeviceStopRecordingResult,
  DeviceShutdownInput,
  DeviceSwipeInput,
  DeviceTapInput,
  DeviceThreadInput,
  DeviceTypeTextInput,
  ThreadDeviceState,
} from "./device";
import type {
  ComputerActionResult,
  ComputerControlEnabledResult,
  ComputerEvent,
  ComputerGetStateInput,
  ComputerGetStatusInput,
  ComputerInputClickInput,
  ComputerInputKeyInput,
  ComputerInputScrollInput,
  ComputerProvisionInput,
  ComputerProvisionResult,
  ComputerSetControlEnabledInput,
  ComputerState,
  ComputerStatusResult,
  ComputerThreadInput,
  ThreadComputerState,
} from "./computer";
import type { ComputerGetAuditHistoryInput, ComputerGetAuditHistoryResult } from "./computerAudit";
import type { ArtifactRequest, ArtifactResult } from "./artifact";
import type { StudioListThreadOutputsInput, StudioListThreadOutputsResult } from "./studio";
import type {
  OrchestrationGetInlineVisualInput,
  OrchestrationGetInlineVisualResult,
} from "./inlineVisual";
import type {
  ServerConfig,
  ServerDiagnosticsResult,
  ServerReadThreadDiagnosticsInput,
  ServerReadThreadDiagnosticsResult,
  ServerGenerateAutomationIntentInput,
  ServerGenerateAutomationIntentResult,
  ServerGenerateComposerPredictionInput,
  ServerGenerateComposerPredictionResult,
  ServerGenerateThreadRecapInput,
  ServerGenerateThreadRecapResult,
  ServerGetEnvironmentResult,
  ServerConsumeCodexResetCreditInput,
  ServerConsumeCodexResetCreditResult,
  ServerGetProviderUsageSnapshotInput,
  ServerGetProviderUsageSnapshotResult,
  ServerListProviderUsageInput,
  ServerListProviderUsageResult,
  ServerGetSettingsResult,
  ServerListLocalServersResult,
  ServerListWorktreesResult,
  ServerProviderUpdateInput,
  ServerProviderUpdateResult,
  ServerRefreshProvidersResult,
  ServerStopLocalServerInput,
  ServerStopLocalServerResult,
  ServerUpdateSettingsInput,
  ServerUpdateSettingsResult,
  ServerEditKeybindingsInput,
  ServerEditKeybindingsResult,
  ServerUpsertKeybindingInput,
  ServerUpsertKeybindingResult,
  ServerVoicePrewarmInput,
  ServerVoicePrewarmResult,
  ServerVoiceTranscriptionInput,
  ServerVoiceTranscriptionResult,
} from "./server";
import type {
  TerminalAckOutputInput,
  TerminalClearInput,
  TerminalCloseInput,
  TerminalEvent,
  TerminalOpenInput,
  TerminalResizeInput,
  TerminalRestartInput,
  TerminalSessionSnapshot,
  TerminalWriteInput,
} from "./terminal";
import type {
  ClientOrchestrationCommand,
  OrchestrationSettleTurnDispatchInput,
  OrchestrationSettleTurnDispatchResult,
  OrchestrationGetFullThreadDiffInput,
  OrchestrationGetFullThreadDiffResult,
  OrchestrationGetThreadDetailSnapshotInput,
  OrchestrationSearchThreadsInput,
  OrchestrationSearchThreadsResult,
  OrchestrationGetThreadDetailSnapshotResult,
  OrchestrationImportThreadInput,
  OrchestrationImportThreadResult,
  OrchestrationRegenerateThreadTitleInput,
  OrchestrationRegenerateThreadTitleResult,
  OrchestrationListProviderDeliveryBlockersInput,
  OrchestrationListProviderDeliveryBlockersResult,
  OrchestrationReconcileProviderDeliveryInput,
  OrchestrationReconcileProviderDeliveryResult,
  OrchestrationPrepareQuitResumeInput,
  OrchestrationPrepareQuitResumeResult,
  OrchestrationGetTurnDiffInput,
  OrchestrationGetTurnDiffResult,
  OrchestrationEvent,
  OrchestrationReadModel,
  OrchestrationShellSnapshot,
  OrchestrationShellStreamItem,
  OrchestrationSubscribeThreadInput,
  OrchestrationThreadStreamItem,
  OrchestrationUnsubscribeThreadInput,
} from "./orchestration";
import type { EditorId } from "./editor";
import type { ThreadId } from "./baseSchemas";
import type {
  ProviderComposerCapabilities,
  ProviderGetComposerCapabilitiesInput,
  ProviderListAgentsInput,
  ProviderListAgentsResult,
  ProviderListCommandsInput,
  ProviderListCommandsResult,
  ProviderListModelsInput,
  ProviderListModelsResult,
  ProviderListPluginsInput,
  ProviderListPluginsResult,
  ProviderListSkillsInput,
  ProviderListSkillsResult,
  ProviderSkillsCatalogInput,
  ProviderSkillsCatalogResult,
  ProviderReadPluginInput,
  ProviderReadPluginResult,
} from "./providerDiscovery";
import type {
  ProviderCompactThreadInput,
  ProviderPrewarmThreadInput,
  ProviderPrewarmThreadResult,
} from "./provider";
import type {
  StatsGetProfileStatsInput,
  StatsGetProfileStatsResult,
  StatsGetProfileTokenStatsInput,
  StatsGetProfileTokenStatsResult,
  StatsGetRecapInput,
  StatsGetRecapResult,
  StatsGetUsageAnalyticsInput,
  StatsGetUsageAnalyticsResult,
} from "./stats";
import type {
  ServerCleanStorageInput,
  ServerGetStorageUsageInput,
  ServerGetWorktreeFoldersInput,
  ServerStorageUsage,
  ServerWorktreeFolders,
} from "./storage";
import type { BrowserAnnotationMethods } from "./browserAnnotations";
import {
  type KeybindingCommand,
  type KeybindingShortcut,
  MAX_KEYBINDING_VALUE_LENGTH,
} from "./keybindings";

export interface ContextMenuItem<T extends string = string> {
  id: T;
  label: string;
  separatorBefore?: boolean;
  destructive?: boolean;
  icon?: string;
  /** Display only: the menu never registers or handles the shortcut; ignored on a row with children. */
  shortcut?: KeybindingShortcut;
  children?: readonly ContextMenuItem<T>[];
}

export interface DesktopContextMenuItem<T extends string = string> extends ContextMenuItem<T> {
  /** `data:image/png;base64,` template image rendered at 2x for a 16pt menu icon. */
  iconDataUrl?: string;
  children?: readonly DesktopContextMenuItem<T>[];
}

export type DesktopUpdateStatus =
  | "disabled"
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "downloaded"
  | "error";

export type DesktopRuntimeArch = "arm64" | "x64" | "other";
export type DesktopTheme = "light" | "dark" | "system";
export const DesktopLanguagePreference = UiLanguagePreference;
export type DesktopLanguagePreference = typeof DesktopLanguagePreference.Type;

export const DESKTOP_WINDOW_BLUR_RADIUS_MAX = 64;
export const DESKTOP_WINDOW_BLUR_RADIUS_MIN = 1;

export interface DesktopWindowMaterial {
  material: "opaque" | "translucent";
  blurRadius: number;
}

/** compositor: a transparent window that the Linux compositor (Hyprland) blurs with its own settings, so the radius is not ours to set. */
export type DesktopWindowTranslucency = "native" | "compositor";

export interface DesktopRuntimeInfo {
  hostArch: DesktopRuntimeArch;
  appArch: DesktopRuntimeArch;
  runningUnderArm64Translation: boolean;
}

export interface DesktopUpdateState {
  enabled: boolean;
  status: DesktopUpdateStatus;
  currentVersion: string;
  hostArch: DesktopRuntimeArch;
  appArch: DesktopRuntimeArch;
  runningUnderArm64Translation: boolean;
  availableVersion: string | null;
  downloadedVersion: string | null;
  downloadPercent: number | null;
  checkedAt: string | null;
  message: string | null;
  errorContext: "check" | "download" | "install" | null;
  canRetry: boolean;
  installFailureCount: number;
  flavor: "production" | "canary" | "cua" | "remote";
  releaseUrl: string | null;
}

export interface DesktopUpdateActionResult {
  accepted: boolean;
  completed: boolean;
  state: DesktopUpdateState;
}

export interface BrowserTabState {
  openerTabId?: string;
  id: string;
  url: string;
  title: string;
  /**
   * Agent-owned tabs use a main-process WebContentsView so the page stays alive while its chat route is unmounted;
   * older snapshots omit this field.
   */
  runtimeSurface?: "native" | "renderer";
  status: "live" | "suspended";
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  faviconUrl: string | null;
  lastCommittedUrl: string | null;
  lastError: string | null;
}

export interface ThreadBrowserState {
  threadId: ThreadId;
  version: number;
  open: boolean;
  activeTabId: string | null;
  tabs: BrowserTabState[];
  lastError: string | null;
}

export interface BrowserOpenInput {
  threadId: ThreadId;
  initialUrl?: string;
}

export interface BrowserThreadInput {
  threadId: ThreadId;
}

export interface BrowserTabInput {
  threadId: ThreadId;
  tabId: string;
}

export interface BrowserNavigateInput {
  threadId: ThreadId;
  tabId?: string;
  url: string;
}

export interface BrowserNewTabInput {
  threadId: ThreadId;
  url?: string;
  activate?: boolean;
}

export interface BrowserPanelBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserSetPanelBoundsInput {
  threadId: ThreadId;
  bounds: BrowserPanelBounds | null;
  surface?: "native" | "renderer";
  occluded?: boolean;
  preview?: boolean;
  pageZoomFactor?: number;
}

export interface BrowserAttachWebviewInput extends BrowserTabInput {
  webContentsId: number;
}

export interface BrowserDetachWebviewInput extends BrowserTabInput {
  webContentsId: number;
}

export interface BrowserCaptureScreenshotResult {
  name: string;
  mimeType: "image/png";
  sizeBytes: number;
  bytes: Uint8Array;
}

export type DesktopAppSnapPlatform = "macos" | "windows" | "linux" | "other";
export type DesktopAppSnapPermission =
  | "granted"
  | "denied"
  | "not-determined"
  | "restricted"
  | "unknown";
export type DesktopAppSnapStatus =
  | "unsupported"
  | "disabled"
  | "permission-required"
  | "starting"
  | "ready"
  | "error";

export type DesktopAppSnapShortcutModifier = "command" | "control" | "option" | "shift";

export interface DesktopAppSnapKeyChord {
  kind: "key-chord";
  modifier: DesktopAppSnapShortcutModifier;
  key: string;
}

export type DesktopAppSnapShortcut = { kind: "both-option-keys" } | DesktopAppSnapKeyChord;

export interface DesktopAppSnapShortcutAvailability {
  available: boolean;
  reason: string | null;
}

export interface DesktopAppSnapShortcutUpdateResult {
  state: DesktopAppSnapState;
  availability: DesktopAppSnapShortcutAvailability;
}

export type DesktopAppSnapSettingsPane = "accessibility" | "input-monitoring" | "screen-recording";

export type DesktopAppSnapPermissionKind = "accessibility" | "inputMonitoring" | "screenRecording";

export type DesktopAppSnapPermissionGuideState = "closed" | "granted";

export interface DesktopAppSnapState {
  platform: DesktopAppSnapPlatform;
  supported: boolean;
  enabled: boolean;
  status: DesktopAppSnapStatus;
  shortcut: DesktopAppSnapShortcut | null;
  /** The helper reports only the grants it was queried for, so an absent field means not asked. */
  accessibilityPermission?: DesktopAppSnapPermission;
  inputMonitoringPermission: DesktopAppSnapPermission;
  screenRecordingPermission: DesktopAppSnapPermission;
  message: string | null;
  permissionSetupErrorCode?:
    | "permission_setup_bundle_unavailable"
    | "permission_setup_registration_unresolved"
    | "permission_setup_identity_mismatch";
  appDisplayName: string;
}

export interface DesktopAppSnapCapture {
  id: string;
  capturedAt: string;
  name: string;
  mimeType: "image/png";
  sizeBytes: number;
  bytes: Uint8Array;
  sourceAppName: string | null;
  sourceBundleIdentifier: string | null;
  sourceAppIconDataUrl: string | null;
  sourceWindowTitle: string | null;
}

export interface DesktopPointedThing {
  id: string;
  capturedAt: string;
  /** ⌘ was held: it joins the earlier picks instead of replacing them. */
  adds: boolean;
  /** Its window with the pick outlined, or the drawn area; null when macOS did not allow one. */
  image: { name: string; bytes: Uint8Array } | null;
  imageFailure: string | null;
  appName: string | null;
  bundleIdentifier: string | null;
  appIconDataUrl: string | null;
  windowTitle: string | null;
  text: string | null;
  pageUrl: string | null;
  /** The address of the thing itself, such as one message or one pull request. */
  linkUrl: string | null;
}

export interface DesktopPointingLook {
  readonly name: string;
  /** #rrggbb */
  readonly color: string;
  /** Shown instead of the name over an app on the private list. */
  readonly privateLabel: string;
}

/** `take` hands over what is outlined now; the others change how much of it is outlined. */
export type DesktopPointingCommand = "take" | "grow" | "shrink";

export interface QuickChatPrivateApp {
  bundleId: string;
  name: string;
}

export type DesktopScreenEdge = "left" | "right";

export interface DesktopAppSnapErrorEvent {
  code: string;
  message: string;
  capturedAt: string;
}

export interface DesktopAppSnapWindowEntry {
  windowId: number;
  appName: string | null;
  bundleIdentifier: string | null;
  windowTitle: string | null;
  appIconDataUrl: string | null;
}

// Pushed when the copy-link chord fires while the native page, not the React chrome, holds keyboard focus.
export interface BrowserCopyLinkEvent {
  threadId: ThreadId;
  url: string;
}

// Carries the thread so whichever chat is visible cannot steal the browser session.
export interface BrowserUseOpenPanelRequest {
  threadId: ThreadId;
}

interface BrowserControlMethods {
  vault?: import("./browserVault").BrowserVaultMethods;
  open: (input: BrowserOpenInput) => Promise<ThreadBrowserState>;
  close: (input: BrowserThreadInput) => Promise<ThreadBrowserState>;
  hide: (input: BrowserThreadInput) => Promise<void>;
  getState: (input: BrowserThreadInput) => Promise<ThreadBrowserState>;
  setPanelBounds: (input: BrowserSetPanelBoundsInput) => Promise<void>;
  attachWebview: (input: BrowserAttachWebviewInput) => Promise<ThreadBrowserState>;
  detachWebview: (input: BrowserDetachWebviewInput) => Promise<void>;
  copyLink: (input: BrowserTabInput) => Promise<void>;
  copyScreenshotToClipboard: (input: BrowserTabInput) => Promise<void>;
  captureScreenshot: (input: BrowserTabInput) => Promise<BrowserCaptureScreenshotResult>;
  capturePreview: (input: BrowserTabInput) => Promise<string | null>;
  navigate: (input: BrowserNavigateInput) => Promise<ThreadBrowserState>;
  reload: (input: BrowserTabInput) => Promise<ThreadBrowserState>;
  goBack: (input: BrowserTabInput) => Promise<ThreadBrowserState>;
  goForward: (input: BrowserTabInput) => Promise<ThreadBrowserState>;
  newTab: (input: BrowserNewTabInput) => Promise<ThreadBrowserState>;
  closeTab: (input: BrowserTabInput) => Promise<ThreadBrowserState>;
  selectTab: (input: BrowserTabInput) => Promise<ThreadBrowserState>;
  openDevTools: (input: BrowserTabInput) => Promise<void>;
  onState: (listener: (state: ThreadBrowserState) => void) => () => void;
}

export interface DesktopNotificationInput {
  title: string;
  body?: string;
  silent?: boolean;
  suppressWhenForeground?: boolean;
  threadId?: ThreadId;
  /** Replaces the app's notification icon on Windows and Linux; macOS shows it as the image attachment next to the app icon. */
  icon?: string;
}

/** A sideways three-finger swipe on the desktop window (macOS). */
export type DesktopWindowSwipeDirection = "left" | "right";

export interface DesktopWindowState {
  isMaximized: boolean;
  isFullscreen: boolean;
}

export interface DesktopQuitConfirmationReference {
  readonly requestId: string;
}

export type DesktopQuitConfirmationResponse =
  | {
      readonly requestId: string;
      readonly phase: "ready";
    }
  | {
      readonly requestId: string;
      readonly phase: "decision";
      readonly allow: boolean;
    };

export interface DesktopCustomTitleBarState {
  supported: boolean;
  preference: boolean;
  active: boolean;
  /** Electron `roundedCorners` for the frameless window; also fixed at creation. */
  roundedCornersPreference: boolean;
  roundedCornersActive: boolean;
  restartRequired: boolean;
  windowButtonLayout?: DesktopWindowButtonLayout | null;
}

export type DesktopWindowButton = "minimize" | "maximize" | "close";

export interface DesktopWindowButtonLayout {
  readonly left: ReadonlyArray<DesktopWindowButton>;
  readonly right: ReadonlyArray<DesktopWindowButton>;
}

export interface DesktopKeepAwakeState {
  enabled: boolean;
  active: boolean;
  onBattery: boolean;
}

/**
 * Notch island (macOS, Synara Beta): agent status at the notch. `supported`
 * is false on Stable and other platforms; `enabled` is the saved choice.
 */
export interface DesktopNotchIslandState {
  supported: boolean;
  enabled: boolean;
  /**
   * Whether this account may use the island (Synara Alto, or a build without
   * billing). False until the app reports it, so the island stays off meanwhile.
   */
  entitled: boolean;
}

/** The status a chat shows on the notch island, matching the sidebar's status pills. */
export type DesktopNotchIslandRowState =
  | "approval"
  | "input"
  | "plan"
  | "working"
  | "done"
  | "failed";

export interface DesktopNotchIslandRow {
  readonly threadId: string;
  readonly title: string;
  readonly project: string | null;
  /** Provider key, matching a key of `icons` when its glyph is known. */
  readonly provider: string | null;
  readonly state: DesktopNotchIslandRowState;
}

/**
 * Renderer → main: what the notch island should show, built from the same grouping
 * the Inbox uses. Counts cover every chat; `rows` is the short list shown on hover.
 * `icons` maps provider keys to SVG markup of the glyphs the app already draws.
 */
export interface DesktopNotchIslandSnapshot {
  readonly needsYou: number;
  readonly working: number;
  readonly done: number;
  readonly failed: number;
  readonly rows: ReadonlyArray<DesktopNotchIslandRow>;
  readonly icons: Readonly<Record<string, string>>;
}

/** One line of the chat the island has open: a message, or a line of work. */
export type DesktopNotchIslandChatItemKind =
  | "user"
  | "assistant"
  | "narration"
  | "tool"
  | "group"
  | "turn"
  | "more"
  | "note"
  | "working"
  | "detail";

/** How to draw a `detail` line, whose `text` is the content of one block of an opened tool call. */
export interface DesktopNotchIslandChatDetail {
  /** `fields` holds one `label<tab>value` per line; `files` one path per line. */
  readonly format: "code" | "diff" | "fields" | "files" | "text";
  readonly title?: string;
  readonly header?: string;
  readonly tone?: "error" | "added" | "removed";
  readonly badge?: string;
  readonly warning?: string;
}

export interface DesktopNotchIslandChatItem {
  readonly id: string;
  readonly kind: DesktopNotchIslandChatItemKind;
  readonly text: string;
  /** A line of work's leading glyph, as a key into the chat's `icons`. */
  readonly icon?: string;
  readonly failure?: string;
  readonly running?: string;
  readonly added?: number;
  readonly removed?: number;
  /** Present on lines the user can open or close; the page holds the state. */
  readonly open?: boolean;
  readonly nested?: true;
  /** Epoch milliseconds; the island ticks the elapsed time itself. */
  readonly startedAt?: number;
  readonly rule?: true;
  readonly shimmer?: true;
  readonly detail?: DesktopNotchIslandChatDetail;
}

/**
 * What one transcript may carry. The page trims to it because it knows which fold headers to
 * keep; main enforces it. The total keeps one line well under the helper's 256 KB stdin limit.
 */
export const NOTCH_ISLAND_CHAT_LIMITS = {
  items: 120,
  messageLength: 4_000,
  detailLength: 8_000,
  totalLength: 48_000,
} as const;

/** What the agent is waiting on in that chat, answered from the island with Allow or Deny. */
export interface DesktopNotchIslandChatApproval {
  readonly requestId: string;
  readonly summary: string;
  readonly detail: string | null;
}

/**
 * Renderer → main: the live transcript of the one chat the island has open (a
 * right-click on the island opens it). Main validates and caps it like the snapshot.
 */
export interface DesktopNotchIslandChat {
  readonly threadId: string;
  readonly title: string;
  readonly project: string | null;
  readonly provider: string | null;
  readonly state: DesktopNotchIslandRowState | null;
  /** A turn is running: the island shows it working and offers Stop. */
  readonly working: boolean;
  readonly items: ReadonlyArray<DesktopNotchIslandChatItem>;
  /** The glyphs its lines of work use, as SVG markup by key: the ones the chat itself draws. */
  readonly icons: Readonly<Record<string, string>>;
  readonly approval: DesktopNotchIslandChatApproval | null;
}

/** Main → renderer: what the user did in the island's chat. The app carries it out. */
export type DesktopNotchIslandChatCommand =
  | { readonly type: "open"; readonly threadId: string }
  | { readonly type: "close" }
  | { readonly type: "send"; readonly threadId: string; readonly text: string }
  | {
      readonly type: "approval";
      readonly threadId: string;
      readonly requestId: string;
      readonly decision: "accept" | "decline";
    }
  | { readonly type: "stop"; readonly threadId: string }
  | {
      readonly type: "toggle";
      readonly threadId: string;
      readonly itemId: string;
      readonly open: boolean;
    }
  /** Pop out: the island's chat moves into the mini chat window the page opens. */
  | { readonly type: "popout"; readonly threadId: string };

/**
 * `window.open` name of the mini chat window. Desktop main allows only this blank
 * window, and gives it a native title bar; the page renders its own chat into it.
 */
export const DESKTOP_MINI_CHAT_WINDOW_NAME = "synara-mini-chat";
export const DESKTOP_MINI_CHAT_HANDLE_WINDOW_NAME = "synara-mini-chat-handle";

/** What desktop main asks the page to draw in the mini chat window. */
export type DesktopMiniChatOpenRequest =
  /** An existing chat (the notch island's "Pop out"). */
  | { readonly kind: "thread"; readonly threadId: string }
  /** A new chat (the quick chat shortcut): the app's own new-chat composer. */
  | { readonly kind: "new" };

/**
 * "beta" is retired: no build offers it, and readers fall back to the default
 * icon. It stays decodable so saved settings that still hold it keep loading.
 */
export const DesktopAppIcon = Schema.Literals(["default", "icon", "dark", "beta"]);
export type DesktopAppIcon = typeof DesktopAppIcon.Type;

export const DESKTOP_MENU_SHORTCUT_COMMANDS = [
  "terminal.new",
  "sidebar.toggle",
  "browser.toggle",
] as const satisfies ReadonlyArray<KeybindingCommand>;
export type DesktopMenuShortcutCommand = (typeof DESKTOP_MENU_SHORTCUT_COMMANDS)[number];

// Same fields as KeybindingShortcut, but `key` is not trimmed: the space key is " ".
const DesktopMenuShortcut = Schema.Struct({
  key: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_KEYBINDING_VALUE_LENGTH)),
  metaKey: Schema.Boolean,
  ctrlKey: Schema.Boolean,
  shiftKey: Schema.Boolean,
  altKey: Schema.Boolean,
  modKey: Schema.Boolean,
});

export const DesktopMenuShortcuts = Schema.Struct({
  "terminal.new": Schema.NullOr(DesktopMenuShortcut),
  "sidebar.toggle": Schema.NullOr(DesktopMenuShortcut),
  "browser.toggle": Schema.NullOr(DesktopMenuShortcut),
});
export type DesktopMenuShortcuts = typeof DesktopMenuShortcuts.Type;

/** Every shortcut of the `quickChat.toggle` command; the desktop registers them system-wide. */
export const DesktopQuickChatShortcuts = Schema.Array(DesktopMenuShortcut).check(
  Schema.isMaxLength(16),
);
export type DesktopQuickChatShortcuts = typeof DesktopQuickChatShortcuts.Type;

/**
 * How the desktop took one quick chat shortcut: `taken` means another app already holds
 * it; `refused` means it would break typing or a universal action in other apps.
 */
export interface DesktopQuickChatShortcutStatus {
  readonly shortcut: DesktopQuickChatShortcuts[number];
  readonly status: "registered" | "taken" | "refused";
  readonly reason?: string;
}

export interface DesktopQuickChatState {
  /** False where the quick chat shortcut cannot run (off macOS). */
  readonly available: boolean;
  readonly shortcuts: readonly DesktopQuickChatShortcutStatus[];
}

export interface SynaraStorageSnapshot {
  readonly version: 1;
  readonly exportedAt: string;
  readonly entries: Readonly<Record<string, string>>;
}

/** Full Disk Access as seen by the main process; unknown means there was no Safari data to prove it either way. */
export type DesktopSafariFullDiskAccess = "granted" | "denied" | "unknown";

export type DesktopSafariAccessInfo =
  | { supported: false }
  | {
      supported: true;
      appName: string;
      appPath: string | null;
      fullDiskAccess?: DesktopSafariFullDiskAccess;
    };

/**
 * seq is monotonic per host process and frames stop when the tap ends or dies;
 * sent over the desktop bridge only, never the computer WebSocket.
 */
export interface DesktopComputerPreviewFrame {
  readonly windowId: number;
  readonly seq: number;
  readonly jpeg: Uint8Array;
}

export type DesktopAudioLevelSource = "system" | "microphone" | "both";

export interface DesktopAudioInputDevice {
  readonly id: string;
  readonly name: string;
  readonly bluetooth: boolean;
  readonly default: boolean;
}

/**
 * unsupported means this host can never provide levels (not macOS);
 * unavailable means the reader failed, e.g. macOS before 14.2 or no microphone access.
 */
export type DesktopAudioLevelStatus = "active" | "off" | "unsupported" | "unavailable";

export interface DesktopAgentCursorStyle {
  readonly fill?: string;
  readonly rim?: string;
  readonly shadow?: string;
}

export const DESKTOP_RENDERER_ERROR_MESSAGE_MAX_LENGTH = 1024;
export const DESKTOP_RENDERER_ERROR_STACK_MAX_LENGTH = 8 * 1024;

export interface DesktopRendererError {
  readonly message: string;
  readonly stack?: string | undefined;
}

/** Fixed categories only: never carry RPC arguments, DOM text, paths, or IDs. */
export const DesktopDiagnosticActivity = Schema.Literals([
  "chat.send",
  "chat.stop",
  "chat.open",
  "chat.unblock",
  "workspace.change",
  "project.create",
  "project.import",
  "project.import.preview",
  "project.import.catalog",
  "workspace.search",
  "workspace.read",
  "browser.open",
  "browser.navigate",
  "browser.resize",
  "window.resize",
  "transport.reconnect",
  "renderer.ready",
]);
export type DesktopDiagnosticActivity = typeof DesktopDiagnosticActivity.Type;
export const DesktopDiagnosticBreadcrumb = Schema.Struct({
  activity: DesktopDiagnosticActivity,
  phase: Schema.Literals(["started", "succeeded", "failed"]),
});
export type DesktopDiagnosticBreadcrumb = typeof DesktopDiagnosticBreadcrumb.Type;

export const DesktopUpdateFailureReason = Schema.Literals([
  "timeout",
  "network",
  "http-client",
  "http-server",
  "manifest",
  "release-feed",
  "verification",
  "cancelled",
  "unknown",
]);
export type DesktopUpdateFailureReason = typeof DesktopUpdateFailureReason.Type;

export const DesktopDiagnosticIssue = Schema.Struct({
  code: Schema.Literals([
    "server.event-loop.stall",
    "git.request.failed",
    "git.branch.failed",
    "git.commit.failed",
    "git.push.failed",
    "git.pr.failed",
    "voice.record.failed",
    "voice.transcribe.failed",
    "claude.compaction.request-failed",
    "claude.compaction.uncertain",
    "claude.cache.request-failed",
    "claude.cache.failed",
    "claude.cache.uncertain",
    "startup.database-locked",
    "startup.migration-recovery-required",
    "startup.migration-divergence-consent-required",
    "startup.migration-runtime-identity-mismatch",
    "startup.migration-schema-too-new",
    "startup.migration-startup-block-invalid",
    "startup.migration-backup-space",
  ]),
  reason: Schema.optional(
    Schema.Literals([
      "unknown",
      "auth",
      "invalid-response",
      "timeout",
      "output-limit",
      "live-owner",
      "unknown-owner",
    ]),
  ),
  durationMs: Schema.optional(Schema.Finite),
});
export type DesktopDiagnosticIssue = typeof DesktopDiagnosticIssue.Type;
export type DesktopDiagnosticReportStatus = "queued" | "sent" | "unavailable";

export interface DesktopBridge {
  productAnalytics?: DesktopProductAnalyticsBridge;
  /** Mirrors the renderer language onto native menus and startup dialogs; absent on older builds. */
  setLanguagePreference?: (preference: DesktopLanguagePreference) => Promise<void>;
  /** Current OS preference order; synchronous so bootstrap copy and native menus agree. */
  getSystemLanguages?: () => readonly string[];
  /** Present only when the main process enables Remote's baked-in diagnostics; the historical name is kept for the IPC surface. */
  betaDiagnostics?: {
    rendererReady: () => void;
    reportError: (error: DesktopRendererError) => void;
    recordActivity?: (breadcrumb: DesktopDiagnosticBreadcrumb) => void;
    reportIssue?: (issue: DesktopDiagnosticIssue) => Promise<string | null>;
    getReportStatus?: (id: string) => Promise<DesktopDiagnosticReportStatus>;
  };
  memoryReclamation?: {
    notifyCandidate: () => void;
    setBusy: (busy: boolean) => void;
  };
  safariAccess?: {
    getInfo: () => Promise<DesktopSafariAccessInfo>;
    openSettings: () => Promise<boolean>;
    revealApp: () => Promise<boolean>;
  };
  getWsUrl: () => string | null;
  whenBackendReady?: () => Promise<void>;
  remoteResourceUrl?: (hostId: string, reference: RemoteResourceReference) => string | null;
  /** Absolute path of a dropped or picked File; Electron only (webUtils.getPathForFile), null when unavailable. */
  getPathForFile?: (file: File) => string | null;
  pickFolder: () => Promise<string | null>;
  saveFile?: (input: {
    defaultFilename: string;
    contents: string;
    filters?: ReadonlyArray<{ name: string; extensions: ReadonlyArray<string> }>;
  }) => Promise<string | null>;
  confirm: (message: string) => Promise<boolean>;
  setTheme: (theme: DesktopTheme) => Promise<void>;
  setWindowMaterial?: (input: DesktopWindowMaterial) => Promise<boolean>;
  windowTranslucency?: DesktopWindowTranslucency;
  getAppIcon?: () => Promise<DesktopAppIcon>;
  setAppIcon: (icon: DesktopAppIcon) => Promise<void>;
  showContextMenu: <T extends string>(
    items: readonly DesktopContextMenuItem<T>[],
    position?: { x: number; y: number },
  ) => Promise<T | null>;
  openExternal: (url: string) => Promise<boolean>;
  showInFolder: (path: string) => Promise<void>;
  shell?: {
    showInFolder: (path: string) => Promise<void>;
  };
  clipboard?: {
    writeImagePngDataUrl: (dataUrl: string) => Promise<boolean>;
  };
  windowControls?: {
    minimize: () => Promise<void>;
    toggleMaximize: () => Promise<DesktopWindowState>;
    close: () => Promise<void>;
    getState: () => Promise<DesktopWindowState>;
    onState: (listener: (state: DesktopWindowState) => void) => () => void;
  };
  /** frame is fixed at BrowserWindow creation, so changing the preference needs a relaunch before active catches up. */
  customTitleBar?: {
    getState: () => Promise<DesktopCustomTitleBarState>;
    setPreference: (enabled: boolean) => Promise<DesktopCustomTitleBarState>;
    setRoundedCorners: (enabled: boolean) => Promise<DesktopCustomTitleBarState>;
    relaunch: () => Promise<void>;
  };
  keepAwake?: {
    getState: () => Promise<DesktopKeepAwakeState>;
    setEnabled: (enabled: boolean) => Promise<DesktopKeepAwakeState>;
    setRemoteAccessAllowed: (allowed: boolean) => Promise<DesktopKeepAwakeState>;
  };
  /**
   * Notch island (macOS, Synara Beta). The main process is the gate: it
   * reports `supported: false` and ignores changes everywhere else.
   */
  notchIsland?: {
    getState: () => Promise<DesktopNotchIslandState>;
    setEnabled: (enabled: boolean) => Promise<DesktopNotchIslandState>;
    /** Reports the account's Synara Alto access; the island only runs while it is true. */
    setEntitled: (entitled: boolean) => Promise<DesktopNotchIslandState>;
    /** Fire-and-forget; main validates, caps and forwards it to the island. */
    publishSnapshot: (snapshot: DesktopNotchIslandSnapshot) => void;
    /** Fire-and-forget; the transcript of the chat the island has open. */
    publishChat: (chat: DesktopNotchIslandChat) => void;
    /** Opening, closing, replying, answering and stopping from the island's chat. */
    onChatCommand: (listener: (command: DesktopNotchIslandChatCommand) => void) => () => void;
  };
  /**
   * The mini chat window (macOS): one chat in a small native window that floats above
   * other apps. The quick chat shortcut opens a new chat in it, and the notch island pops
   * a chat out into it. Older desktops lack it.
   */
  miniChat?: {
    /**
     * Main → renderer: draw a chat in the mini chat window, opening it if needed: an
     * existing chat, or (the quick chat shortcut) a new one.
     */
    onOpen: (listener: (request: DesktopMiniChatOpenRequest) => void) => () => void;
    /**
     * Fire-and-forget; tells main whether the window shows a new chat that has no
     * message yet. It stays the size of the composer until the chat starts. `lineTop`: how
     * far down the open window the line it shrinks to sits.
     */
    setCompact: (compact: boolean, lineTop?: number) => void;
    /** Fire-and-forget; the page moves the window's outline for this long, so its shadow must follow. */
    outlineMoves?: (durationMs: number) => void;
    /**
     * Fire-and-forget; while the window is compact, the height its composer needs, in
     * CSS pixels. The window follows it, so a composer that grows (more lines, an
     * attachment) is never cut off.
     */
    setCompactHeight: (height: number) => void;
    setPointing?: (pointing: boolean, privateBundleIds: readonly string[]) => void;
    pointingCommand?: (command: DesktopPointingCommand) => void;
    /** Whose color the outline takes, and the name shown at the pointer. */
    setPointingLook?: (look: DesktopPointingLook) => void;
    /** Asks the user for an app to keep private; null when cancelled or unreadable. */
    choosePrivateApp?: () => Promise<QuickChatPrivateApp | null>;
    /** The icons of those that are on this Mac, by bundle identifier; the others are left out. */
    privateAppIcons?: (bundleIds: readonly string[]) => Promise<Readonly<Record<string, string>>>;
    /** Resolves with the edge it went to; null once the window is back or when there is none. */
    setTucked?: (state: "open" | "tucked" | "peek") => Promise<DesktopScreenEdge | null>;
    /** Main → renderer: the user clicked something while pointing was on. */
    onPointed?: (listener: (thing: DesktopPointedThing) => void) => () => void;
    /** Fire-and-forget; opens this chat inside the notch island ("Dock in notch"). */
    dockChat: (threadId: string) => void;
    /** Fire-and-forget; brings the app forward on this chat ("Open in app"). */
    openThreadInApp: (threadId: string) => void;
  };
  /**
   * Live desktop frames from the native computer frame tap, desktop app only.
   * Plain browser clients never see this member; their preview keeps drawing
   * the WebSocket stills stream.
   */
  computerPreview?: {
    onFrame: (listener: (frame: DesktopComputerPreviewFrame) => void) => () => void;
  };
  computer?: {
    setCursorStyle: (style: DesktopAgentCursorStyle | null) => Promise<void>;
  };
  audioLevel?: {
    setSource: (
      source: DesktopAudioLevelSource | null,
      microphoneId?: string | null,
    ) => Promise<DesktopAudioLevelStatus>;
    listMicrophones: () => Promise<readonly DesktopAudioInputDevice[]>;
    onLevel: (listener: (level: number) => void) => () => void;
  };
  onMenuAction: (listener: (action: string) => void) => () => void;
  /**
   * A three-finger swipe sideways on the window: macOS desktop app only (Electron's `swipe`),
   * and only when Trackpad › "Swipe between pages" uses two or three fingers and full-screen
   * apps use four. Absent on Windows, Linux, the browser and builds that predate it.
   */
  onWindowSwipe?: (listener: (direction: DesktopWindowSwipeDirection) => void) => () => void;
  /**
   * Mirrors the user's keybindings onto the native menu accelerators. Absent on
   * builds that predate it; until a window reports, the menu keeps its defaults.
   */
  setMenuShortcuts?: (shortcuts: DesktopMenuShortcuts) => Promise<void>;
  setAttentionBadgeCount?: (count: number) => void;
  /**
   * The quick chat shortcut (macOS): a system-wide chord that opens a new chat in the
   * mini chat window. Older desktops lack it.
   */
  quickChat?: {
    /** Main window: reports the `quickChat.toggle` shortcuts to register system-wide. */
    setShortcuts: (shortcuts: DesktopQuickChatShortcuts) => Promise<DesktopQuickChatState>;
  };
  /** Main → renderer: ask whether quit should proceed while chats are running. */
  onQuitConfirmationRequest: (
    listener: (request: DesktopQuitConfirmationReference) => void,
  ) => () => void;
  replyQuitConfirmation: (response: DesktopQuitConfirmationResponse) => void;
  beginQuitConfirmation: (reference: DesktopQuitConfirmationReference) => Promise<boolean>;
  onQuitConfirmationRepeat: (
    listener: (reference: DesktopQuitConfirmationReference) => void,
  ) => () => void;
  onQuitConfirmationWithdrawn: (
    listener: (reference: DesktopQuitConfirmationReference) => void,
  ) => () => void;
  getZoomFactor: () => number;
  onZoomFactorChange: (listener: (zoomFactor: number) => void) => () => void;
  getUpdateState: () => Promise<DesktopUpdateState>;
  checkForUpdates: () => Promise<DesktopUpdateState>;
  downloadUpdate: () => Promise<DesktopUpdateActionResult>;
  installUpdate: () => Promise<DesktopUpdateActionResult>;
  onUpdateState: (listener: (state: DesktopUpdateState) => void) => () => void;
  notifications: {
    isSupported: () => Promise<boolean>;
    show: (input: DesktopNotificationInput) => Promise<boolean>;
  };
  appSnap: {
    captureCurrentApp: (requestId: string) => Promise<DesktopAppSnapCapture>;
    cancelCapture: (requestId: string) => Promise<void>;
    getState: (
      permissions?: readonly DesktopAppSnapPermissionKind[],
    ) => Promise<DesktopAppSnapState>;
    setEnabled: (enabled: boolean) => Promise<DesktopAppSnapState>;
    checkShortcut: (
      shortcut: DesktopAppSnapShortcut,
    ) => Promise<DesktopAppSnapShortcutAvailability>;
    setShortcut: (shortcut: DesktopAppSnapShortcut) => Promise<DesktopAppSnapShortcutUpdateResult>;
    requestPermissions: (
      permissions?: readonly DesktopAppSnapPermissionKind[],
    ) => Promise<DesktopAppSnapState>;
    /** Walks the permission coach one pane at a time so macOS never shows several permission dialogs at once. */
    startPermissionSetup: (
      permissions: readonly DesktopAppSnapPermissionKind[],
    ) => Promise<DesktopAppSnapState>;
    listPendingCaptures: () => Promise<DesktopAppSnapCapture[]>;
    acknowledgeCapture: (captureId: string) => Promise<void>;
    listWindows: () => Promise<DesktopAppSnapWindowEntry[]>;
    captureWindow: (input: { windowId: number }) => Promise<DesktopAppSnapCapture>;
    openPermissionSettings: (pane: DesktopAppSnapSettingsPane) => Promise<boolean>;
    restartApp: () => Promise<void>;
    showPermissionGuide: (pane: DesktopAppSnapSettingsPane) => Promise<void>;
    hidePermissionGuide: () => Promise<void>;
    onPermissionGuideState: (
      listener: (state: DesktopAppSnapPermissionGuideState) => void,
    ) => () => void;
    onCaptured: (listener: (capture: DesktopAppSnapCapture) => void) => () => void;
    onError: (listener: (error: DesktopAppSnapErrorEvent) => void) => () => void;
    onState: (listener: (state: DesktopAppSnapState) => void) => () => void;
  };
  storageMigration: {
    readSnapshot: () => SynaraStorageSnapshot | null;
    acknowledgeSnapshot: () => Promise<void>;
  };
  server?: {
    transcribeVoice: (
      input: ServerVoiceTranscriptionInput,
    ) => Promise<ServerVoiceTranscriptionResult>;
  };
  browser: BrowserControlMethods & {
    annotations: BrowserAnnotationMethods;
    onBrowserUseOpenPanelRequest: (
      listener: (request: BrowserUseOpenPanelRequest) => void,
    ) => () => void;
    onBrowserCopyLink: (listener: (event: BrowserCopyLinkEvent) => void) => () => void;
  };
}

export interface NativeApi {
  dialogs: {
    pickFolder: () => Promise<string | null>;
    saveFile?: (input: {
      defaultFilename: string;
      contents: string;
      filters?: ReadonlyArray<{ name: string; extensions: ReadonlyArray<string> }>;
    }) => Promise<string | null>;
    confirm: (message: string) => Promise<boolean>;
  };
  terminal: {
    open: (input: TerminalOpenInput) => Promise<TerminalSessionSnapshot>;
    write: (input: TerminalWriteInput) => Promise<void>;
    ackOutput: (input: TerminalAckOutputInput) => Promise<void>;
    resize: (input: TerminalResizeInput) => Promise<void>;
    clear: (input: TerminalClearInput) => Promise<void>;
    restart: (input: TerminalRestartInput) => Promise<TerminalSessionSnapshot>;
    close: (input: TerminalCloseInput) => Promise<void>;
    onEvent: (callback: (event: TerminalEvent) => void) => () => void;
  };
  editor?: {
    debugStart?: (
      input: EditorDebugStartInput,
      options?: { signal?: AbortSignal },
    ) => Promise<{ sessionId: string }>;
    debugAction?: (input: EditorDebugActionInput) => Promise<EditorDebugActionResult>;
    debugPoll?: (input: EditorDebugPollInput) => Promise<EditorDebugSnapshot>;
    intelligence: (
      input: EditorIntelligenceInput,
      options?: { signal?: AbortSignal },
    ) => Promise<EditorIntelligenceResult>;
  };
  projects: {
    discoverScripts: (input: ProjectDiscoverScriptsInput) => Promise<ProjectDiscoverScriptsResult>;
    listDirectories: (input: ProjectListDirectoriesInput) => Promise<ProjectListDirectoriesResult>;
    searchEntries: (input: ProjectSearchEntriesInput) => Promise<ProjectSearchEntriesResult>;
    searchLocalEntries: (
      input: ProjectSearchLocalEntriesInput,
      options?: { readonly signal?: AbortSignal },
    ) => Promise<ProjectSearchLocalEntriesResult>;
    searchContent: (
      input: ProjectSearchContentInput,
      options?: { readonly signal?: AbortSignal },
    ) => Promise<ProjectSearchContentResult>;
    prewarmSearchIndex: (
      input: ProjectPrewarmSearchIndexInput,
    ) => Promise<ProjectPrewarmSearchIndexResult>;
    readFile: (
      input: ProjectReadFileInput,
      options?: { readonly signal?: AbortSignal },
    ) => Promise<ProjectReadFileResult>;
    onFileChange?: (
      input: ProjectWatchFileInput,
      callback: (event: ProjectFileChangeEvent) => void,
    ) => () => void;
    resolveWorkspaceFileReferences: (
      input: ProjectResolveWorkspaceFileReferencesInput,
    ) => Promise<ProjectResolveWorkspaceFileReferencesResult>;
    resolveOutOfRootFileReference: (
      input: ProjectResolveOutOfRootFileReferenceInput,
    ) => Promise<ProjectResolveOutOfRootFileReferenceResult>;
    resolveEntry: (input: ProjectResolveEntryInput) => Promise<ProjectResolveEntryResult>;
    createLocalFilePreviewGrant: (
      input: ProjectCreateLocalFilePreviewGrantInput,
    ) => Promise<ProjectCreateLocalFilePreviewGrantResult>;
    writeFile: (input: ProjectWriteFileInput) => Promise<ProjectWriteFileResult>;
    runDevServer: (input: ProjectRunDevServerInput) => Promise<ProjectRunDevServerResult>;
    stopDevServer: (input: ProjectStopDevServerInput) => Promise<ProjectStopDevServerResult>;
    listDevServers: () => Promise<ProjectListDevServersResult>;
    onDevServerEvent: (callback: (event: ProjectDevServerEvent) => void) => () => void;
    provisionFromGitHub: (
      input: GitHubProjectProvisionInput,
      options?: { readonly signal?: AbortSignal },
    ) => Promise<GitHubProjectProvisionResult>;
    onProvisionProgress: (
      callback: (event: GitHubProjectProvisionProgressEvent) => void,
    ) => () => void;
  };
  filesystem: {
    browse: (input: FilesystemBrowseInput) => Promise<FilesystemBrowseResult>;
    createFolder: (input: FilesystemCreateFolderInput) => Promise<string>;
  };
  studio: {
    listThreadOutputs: (
      input: StudioListThreadOutputsInput,
    ) => Promise<StudioListThreadOutputsResult>;
  };
  shell: {
    openInEditor: (cwd: string, editor: EditorId) => Promise<void>;
    openExternal: (url: string) => Promise<void>;
    showInFolder: (path: string) => Promise<void>;
  };
  git: {
    githubRepository: (input: GitHubRepositoryInput) => Promise<GitHubRepositoryResult>;
    listBranches: (input: GitListBranchesInput) => Promise<GitListBranchesResult>;
    listRecentCommits: (input: GitListRecentCommitsInput) => Promise<GitListRecentCommitsResult>;
    createWorktree: (input: GitCreateWorktreeInput) => Promise<GitCreateWorktreeResult>;
    createDetachedWorktree: (
      input: GitCreateDetachedWorktreeInput,
    ) => Promise<GitCreateDetachedWorktreeResult>;
    removeWorktree: (input: GitRemoveWorktreeInput) => Promise<void>;
    createBranch: (input: GitCreateBranchInput) => Promise<void>;
    checkout: (input: GitCheckoutInput) => Promise<void>;
    stashAndCheckout: (input: GitStashAndCheckoutInput) => Promise<void>;
    stashDrop: (input: GitStashDropInput) => Promise<void>;
    stashInfo: (input: GitStashInfoInput) => Promise<GitStashInfoResult>;
    removeIndexLock: (input: GitRemoveIndexLockInput) => Promise<void>;
    init: (input: GitInitInput) => Promise<void>;
    stageFiles: (input: GitStageFilesInput) => Promise<GitStageFilesResult>;
    unstageFiles: (input: GitUnstageFilesInput) => Promise<GitUnstageFilesResult>;
    handoffThread: (input: GitHandoffThreadInput) => Promise<GitHandoffThreadResult>;
    resolvePullRequest: (input: GitPullRequestRefInput) => Promise<GitResolvePullRequestResult>;
    pullRequestSnapshot: (
      input: GitPullRequestSnapshotInput,
    ) => Promise<GitPullRequestSnapshotResult>;
    preparePullRequestThread: (
      input: GitPreparePullRequestThreadInput,
    ) => Promise<GitPreparePullRequestThreadResult>;
    pull: (input: GitPullInput) => Promise<GitPullResult>;
    status: (input: GitStatusInput) => Promise<GitStatusResult>;
    readWorkingTreeDiff: (
      input: GitReadWorkingTreeDiffInput,
    ) => Promise<GitReadWorkingTreeDiffResult>;
    readFileAtRev: (input: GitReadFileAtRevInput) => Promise<GitReadFileAtRevResult>;
    workingTreeDiffStats: (
      input: GitReadWorkingTreeDiffInput,
    ) => Promise<GitWorkingTreeDiffStatsResult>;
    blameLine: (input: GitBlameLineInput) => Promise<GitBlameLineResult>;
    summarizeDiff: (input: GitSummarizeDiffInput) => Promise<GitSummarizeDiffResult>;
    runStackedAction: (input: GitRunStackedActionInput) => Promise<GitRunStackedActionResult>;
    onActionProgress: (callback: (event: GitActionProgressEvent) => void) => () => void;
    onWorktreeSetupProgress: (
      callback: (event: GitWorktreeSetupProgressEvent) => void,
    ) => () => void;
  };
  githubInbox: {
    list: (input: GitHubInboxListInput) => Promise<GitHubInboxListResult>;
    issueDetail: (input: GitHubIssueDetailInput) => Promise<GitHubIssueDetail>;
    issueComment: (input: GitHubIssueCommentInput) => Promise<GitHubIssueCommentResult>;
  };
  pullRequests: {
    detail: (input: PullRequestDetailInput) => Promise<PullRequestDetail>;
    diff: (input: PullRequestDetailInput) => Promise<PullRequestDiffResult>;
    action: (input: PullRequestActionInput) => Promise<PullRequestActionResult>;
    comment: (input: PullRequestCommentInput) => Promise<PullRequestActionResult>;
    editTitle: (input: PullRequestEditTitleInput) => Promise<PullRequestActionResult>;
    setPinned: (input: PullRequestSetPinnedInput) => Promise<PullRequestSetPinnedResult>;
    getAutoFix: (input: PullRequestAutoFixGetInput) => Promise<PullRequestAutoFixListResult>;
    setAutoFix: (input: PullRequestAutoFixSetInput) => Promise<PullRequestAutoFixResult>;
  };
  contextMenu: {
    show: <T extends string>(
      items: readonly ContextMenuItem<T>[],
      position?: { x: number; y: number },
    ) => Promise<T | null>;
  };
  server: {
    getConfig: () => Promise<ServerConfig>;
    getEnvironment: () => Promise<ServerGetEnvironmentResult>;
    getSettings: () => Promise<ServerGetSettingsResult>;
    updateSettings: (input: ServerUpdateSettingsInput) => Promise<ServerUpdateSettingsResult>;
    getAuthSession: () => Promise<AuthSessionState>;
    bootstrapAuth: (input: AuthBootstrapInput) => Promise<AuthBootstrapResult>;
    bootstrapBearerAuth: (input: AuthBootstrapInput) => Promise<AuthBearerBootstrapResult>;
    issueAuthWebSocketToken: () => Promise<AuthWebSocketTokenResult>;
    createAuthPairingToken: (
      input?: AuthCreatePairingCredentialInput,
    ) => Promise<AuthPairingCredentialResult>;
    listAuthPairingLinks: () => Promise<ReadonlyArray<AuthPairingLink>>;
    revokeAuthPairingLink: (input: AuthRevokePairingLinkInput) => Promise<{ revoked: boolean }>;
    listAuthClients: () => Promise<ReadonlyArray<AuthClientSession>>;
    revokeAuthClient: (input: AuthRevokeClientSessionInput) => Promise<{ revoked: boolean }>;
    revokeOtherAuthClients: () => Promise<{ revokedCount: number }>;
    logoutAuthSession: () => Promise<AuthLogoutResult>;
    listExternalMcpIntegrations: () => Promise<ReadonlyArray<ExternalMcpIntegration>>;
    createExternalMcpIntegration: (
      input: ExternalMcpCreateIntegrationInput,
    ) => Promise<ExternalMcpCreateIntegrationResult>;
    revokeExternalMcpIntegration: (
      input: ExternalMcpRevokeIntegrationInput,
    ) => Promise<{ revoked: boolean }>;
    refreshExternalMcpPairing: (
      input: ExternalMcpRefreshPairingInput,
    ) => Promise<ExternalMcpCreateIntegrationResult>;
    listMcpConnectors: () => Promise<ReadonlyArray<McpConnector>>;
    listMcpConnectorProposals: () => Promise<ReadonlyArray<McpConnectorProposal>>;
    resolveMcpConnectorProposal: (
      input: McpConnectorResolveProposalInput,
    ) => Promise<McpConnectorResolveProposalResult>;
    connectMcpConnector: (input: McpConnectorConnectInput) => Promise<McpConnectorConnectResult>;
    disconnectMcpConnector: (
      input: McpConnectorDisconnectInput,
    ) => Promise<McpConnectorDisconnectResult>;
    getMcpConnectorSetup: () => Promise<McpConnectorSetup>;
    refreshProviders: () => Promise<ServerRefreshProvidersResult>;
    updateProvider: (input: ServerProviderUpdateInput) => Promise<ServerProviderUpdateResult>;
    listWorktrees: () => Promise<ServerListWorktreesResult>;
    getStorageUsage: (input: ServerGetStorageUsageInput) => Promise<ServerStorageUsage>;
    getWorktreeFolders: (input: ServerGetWorktreeFoldersInput) => Promise<ServerWorktreeFolders>;
    cleanStorage: (input: ServerCleanStorageInput) => Promise<ServerStorageUsage>;
    listLocalServers: () => Promise<ServerListLocalServersResult>;
    stopLocalServer: (input: ServerStopLocalServerInput) => Promise<ServerStopLocalServerResult>;
    getProviderUsageSnapshot: (
      input: ServerGetProviderUsageSnapshotInput,
    ) => Promise<ServerGetProviderUsageSnapshotResult>;
    listProviderUsage: (
      input: ServerListProviderUsageInput,
    ) => Promise<ServerListProviderUsageResult>;
    consumeCodexResetCredit: (
      input: ServerConsumeCodexResetCreditInput,
    ) => Promise<ServerConsumeCodexResetCreditResult>;
    getDiagnostics: () => Promise<ServerDiagnosticsResult>;
    readThreadDiagnostics: (
      input: ServerReadThreadDiagnosticsInput,
    ) => Promise<ServerReadThreadDiagnosticsResult>;
    generateThreadRecap: (
      input: ServerGenerateThreadRecapInput,
    ) => Promise<ServerGenerateThreadRecapResult>;
    generateComposerPrediction: (
      input: ServerGenerateComposerPredictionInput,
      options?: { readonly signal?: AbortSignal },
    ) => Promise<ServerGenerateComposerPredictionResult>;
    generateAutomationIntent: (
      input: ServerGenerateAutomationIntentInput,
    ) => Promise<ServerGenerateAutomationIntentResult>;
    prewarmVoice?: (input: ServerVoicePrewarmInput) => Promise<ServerVoicePrewarmResult>;
    transcribeVoice: (
      input: ServerVoiceTranscriptionInput,
    ) => Promise<ServerVoiceTranscriptionResult>;
    upsertKeybinding: (input: ServerUpsertKeybindingInput) => Promise<ServerUpsertKeybindingResult>;
    editKeybindings: (input: ServerEditKeybindingsInput) => Promise<ServerEditKeybindingsResult>;
  };
  stats: {
    getProfileStats: (input: StatsGetProfileStatsInput) => Promise<StatsGetProfileStatsResult>;
    getProfileTokenStats: (
      input: StatsGetProfileTokenStatsInput,
    ) => Promise<StatsGetProfileTokenStatsResult>;
    getRecap: (input: StatsGetRecapInput) => Promise<StatsGetRecapResult>;
    getUsageAnalytics: (
      input: StatsGetUsageAnalyticsInput,
    ) => Promise<StatsGetUsageAnalyticsResult>;
  };
  provider: {
    getComposerCapabilities: (
      input: ProviderGetComposerCapabilitiesInput,
    ) => Promise<ProviderComposerCapabilities>;
    compactThread: (input: ProviderCompactThreadInput) => Promise<void>;
    prewarmThread?: (input: ProviderPrewarmThreadInput) => Promise<ProviderPrewarmThreadResult>;
    listCommands: (input: ProviderListCommandsInput) => Promise<ProviderListCommandsResult>;
    listSkills: (input: ProviderListSkillsInput) => Promise<ProviderListSkillsResult>;
    listSkillsCatalog: (input: ProviderSkillsCatalogInput) => Promise<ProviderSkillsCatalogResult>;
    listPlugins: (input: ProviderListPluginsInput) => Promise<ProviderListPluginsResult>;
    readPlugin: (input: ProviderReadPluginInput) => Promise<ProviderReadPluginResult>;
    listModels: (input: ProviderListModelsInput) => Promise<ProviderListModelsResult>;
    listAgents: (input: ProviderListAgentsInput) => Promise<ProviderListAgentsResult>;
  };
  orchestration: {
    supportsSidechatSourceTranscript?: () => boolean;
    getSnapshot: () => Promise<OrchestrationReadModel>;
    getShellSnapshot: () => Promise<OrchestrationShellSnapshot>;
    getThreadDetailSnapshot: (
      input: OrchestrationGetThreadDetailSnapshotInput,
    ) => Promise<OrchestrationGetThreadDetailSnapshotResult>;
    searchThreads: (
      input: OrchestrationSearchThreadsInput,
    ) => Promise<OrchestrationSearchThreadsResult>;
    dispatchCommand: (command: ClientOrchestrationCommand) => Promise<{ sequence: number }>;
    settleTurnDispatch?: (
      input: typeof OrchestrationSettleTurnDispatchInput.Type,
    ) => Promise<OrchestrationSettleTurnDispatchResult>;
    importThread: (
      input: OrchestrationImportThreadInput,
    ) => Promise<OrchestrationImportThreadResult>;
    listProjectImports: (input: ListProjectImportsInput) => Promise<ListProjectImportsResult>;
    listProjectImportThreads: (
      input: ListProjectImportThreadsInput,
    ) => Promise<ListProjectImportThreadsResult>;
    findProjectImportSessions: (
      input: FindProjectImportSessionsInput,
    ) => Promise<FindProjectImportSessionsResult>;
    importProject: (input: ImportProjectInput) => Promise<ImportProjectResult>;
    loadProjectImportHistory: (
      input: LoadProjectImportHistoryInput,
    ) => Promise<LoadProjectImportHistoryResult>;
    regenerateThreadTitle: (
      input: OrchestrationRegenerateThreadTitleInput,
    ) => Promise<OrchestrationRegenerateThreadTitleResult>;
    repairState: () => Promise<OrchestrationReadModel>;
    getTurnDiff: (input: OrchestrationGetTurnDiffInput) => Promise<OrchestrationGetTurnDiffResult>;
    getFullThreadDiff: (
      input: OrchestrationGetFullThreadDiffInput,
    ) => Promise<OrchestrationGetFullThreadDiffResult>;
    artifact: (input: ArtifactRequest) => Promise<ArtifactResult>;
    getInlineVisual: (
      input: OrchestrationGetInlineVisualInput,
    ) => Promise<OrchestrationGetInlineVisualResult>;
    replayEvents: (
      fromSequenceExclusive: number,
      threadId?: ThreadId,
    ) => Promise<OrchestrationEvent[]>;
    listProviderDeliveryBlockers: (
      input?: OrchestrationListProviderDeliveryBlockersInput,
    ) => Promise<OrchestrationListProviderDeliveryBlockersResult>;
    reconcileProviderDelivery: (
      input: OrchestrationReconcileProviderDeliveryInput,
    ) => Promise<OrchestrationReconcileProviderDeliveryResult>;
    prepareQuitResume: (
      input: OrchestrationPrepareQuitResumeInput,
    ) => Promise<OrchestrationPrepareQuitResumeResult>;
    subscribeShell: () => Promise<void>;
    unsubscribeShell: () => Promise<void>;
    subscribeThread: (input: OrchestrationSubscribeThreadInput) => Promise<void>;
    unsubscribeThread: (input: OrchestrationUnsubscribeThreadInput) => Promise<void>;
    onDomainEvent: (callback: (event: OrchestrationEvent) => void) => () => void;
    onShellEvent: (callback: (event: OrchestrationShellStreamItem) => void) => () => void;
    onThreadEvent: (callback: (event: OrchestrationThreadStreamItem) => void) => () => void;
  };
  account: {
    status: () => Promise<AccountStatus>;
    recordOpening: () => Promise<void>;
    billingStatus: () => Promise<AccountBillingStatus>;
    billingCheckout: (input: AccountBillingCheckoutRequest) => Promise<AccountBillingRedirect>;
    billingPortal: () => Promise<AccountBillingRedirect>;
    /** Answers the same shape whether or not the address has an account: sign-up and sign-in are one path. */
    sendOtp: (input: AccountSendOtpInput) => Promise<AccountSendOtpResult>;
    /** The emailed code is a credential: do not log the input or keep it in component state longer than the form lives. */
    authenticateOtp: (input: AccountAuthenticateOtpInput) => Promise<AccountStatus>;
    beginSso: (input: AccountBeginSsoInput) => Promise<AccountBeginSsoResult>;
    /** Issued without an RPC timeout; a dropped socket loses nothing. */
    completeSso: (
      input: AccountCompleteSsoInput,
      options?: { readonly signal?: AbortSignal },
    ) => Promise<AccountStatus>;
    cancelSso: (input: AccountCompleteSsoInput) => Promise<void>;
    usageSummary: (input: AccountUsageSummaryInput) => Promise<UsageSummary>;
    saveInboxRecap: (input: AccountSaveInboxRecapInput) => Promise<SavedInboxRecap>;
    listInboxRecaps: (input: ListSavedInboxRecapsInput) => Promise<ListSavedInboxRecapsResponse>;
    deleteInboxRecap: (input: SavedInboxRecapIdInput) => Promise<void>;
    updateProfile: (input: AccountUpdateProfileInput) => Promise<AccountMe>;
    uploadAvatar: (input: AccountUploadAvatarInput) => Promise<AccountMe>;
    deleteAvatar: () => Promise<AccountMe>;
    deleteAccount: (input: AccountDeleteInput) => Promise<void>;
    signOut: () => Promise<void>;
    openVerificationUrl: (input: AccountOpenVerificationUrlInput) => Promise<void>;
  };
  projectAgent: {
    getOverview: (input: ProjectAgentGetOverviewInput) => Promise<ProjectAgentOverview>;
    listSummaries: (
      input?: ProjectAgentListSummariesInput,
    ) => Promise<ProjectAgentListSummariesResult>;
    configure: (input: ProjectAgentConfigureInput) => Promise<ProjectAgentOverview>;
    linkProject: (input: ProjectAgentLinkProjectInput) => Promise<ProjectAgentOverview>;
    unlinkProject: (input: ProjectAgentUnlinkProjectInput) => Promise<ProjectAgentOverview>;
    startGoal: (input: ProjectAgentStartGoalInput) => Promise<ProjectGoal>;
    updateGoal: (input: ProjectAgentUpdateGoalInput) => Promise<ProjectGoal>;
    pauseGoal: (input: ProjectAgentGoalControlInput) => Promise<ProjectGoal>;
    resumeGoal: (input: ProjectAgentGoalControlInput) => Promise<ProjectGoal>;
    stopGoal: (input: ProjectAgentGoalControlInput) => Promise<ProjectGoal>;
    listTasks: (input: ProjectAgentListTasksInput) => Promise<ProjectAgentListTasksResult>;
    createTask: (input: ProjectAgentCreateTaskInput) => Promise<ProjectTask>;
    updateTask: (input: ProjectAgentUpdateTaskInput) => Promise<ProjectTask>;
    listEvidence: (input: ProjectAgentListEvidenceInput) => Promise<ProjectAgentListEvidenceResult>;
    listThreadIndex: (
      input: ProjectAgentListThreadIndexInput,
    ) => Promise<ProjectAgentListThreadIndexResult>;
    excludeThread: (input: ProjectAgentExcludeThreadInput) => Promise<ProjectThreadIndexEntry>;
    backfillSummaries: (input: ProjectAgentBackfillInput) => Promise<ProjectAgentOverview>;
    listActivity: (input: ProjectAgentListActivityInput) => Promise<ProjectAgentListActivityResult>;
    listDocuments: (
      input: ProjectAgentListDocumentsInput,
    ) => Promise<ProjectAgentListDocumentsResult>;
    readDocument: (input: ProjectAgentReadDocumentInput) => Promise<ProjectAgentReadDocumentResult>;
    writeDocument: (input: ProjectAgentWriteDocumentInput) => Promise<ProjectDocumentRevision>;
    exportDocuments: (
      input: ProjectAgentExportDocumentsInput,
    ) => Promise<ProjectAgentExportDocumentsResult>;
    refreshDigest: (input: ProjectAgentRefreshDigestInput) => Promise<ProjectAgentOverview>;
    pauseGroup: (input: ProjectAgentGroupControlInput) => Promise<ProjectAgentOverview>;
    resumeGroup: (input: ProjectAgentGroupControlInput) => Promise<ProjectAgentOverview>;
    archiveGroup: (input: ProjectAgentGroupControlInput) => Promise<ProjectAgentOverview>;
    unarchiveGroup: (input: ProjectAgentGroupControlInput) => Promise<ProjectAgentOverview>;
    restartCoordinator: (input: ProjectAgentGroupControlInput) => Promise<ProjectAgentOverview>;
    deleteGroup: (input: ProjectAgentDeleteGroupInput) => Promise<ProjectAgentDeleteGroupResult>;
    resolveWorker: (
      input: ProjectAgentResolveWorkerInput,
    ) => Promise<ProjectAgentResolveWorkerResult>;
    library: {
      list: (input: ProjectAgentLibraryListInput) => Promise<ProjectAgentLibraryListResult>;
      mkdir: (input: ProjectAgentLibraryMkdirInput) => Promise<ProjectAgentLibraryMutationResult>;
      rename: (input: ProjectAgentLibraryRenameInput) => Promise<ProjectAgentLibraryMutationResult>;
      delete: (input: ProjectAgentLibraryDeleteInput) => Promise<ProjectAgentLibraryMutationResult>;
      history: (
        input: ProjectAgentLibraryHistoryInput,
      ) => Promise<ProjectAgentLibraryHistoryResult>;
      restore: (
        input: ProjectAgentLibraryRestoreInput,
      ) => Promise<ProjectAgentLibraryMutationResult>;
      status: (input: ProjectAgentLibraryStatusInput) => Promise<ProjectAgentLibraryStatusResult>;
    };
    subscribe: (input: { projectId: string }) => Promise<void>;
    unsubscribe: (input: { projectId: string }) => Promise<void>;
    onEvent: (callback: (event: ProjectAgentStreamEvent) => void) => () => void;
  };
  mates: {
    list: () => Promise<MatesSnapshot>;
    ensureMain: (input: MatesEnsureMainInput) => Promise<Mate>;
    create: (input: MatesCreateInput) => Promise<Mate>;
    update: (input: MatesUpdateInput) => Promise<Mate>;
    remove: (input: MatesRemoveInput) => Promise<void>;
    updateSettings: (input: MatesUpdateSettingsInput) => Promise<MateSettings>;
    cardAction: (input: MatesCardActionInput) => Promise<MatesCardActionResult>;
    suggest: (input: MatesSuggestInput) => Promise<MatesSuggestResult>;
    cancelDelegation: (input: MatesCancelDelegationInput) => Promise<MateDelegation>;
    mergeProof: (input: MatesMergeProofInput) => Promise<MateMergeProof>;
    merge: (input: MatesMergeInput) => Promise<MatesMergeResult>;
    updateBranch: (input: MatesUpdateBranchInput) => Promise<MateMergeProof>;
    applyLocal: (input: MatesApplyLocalInput) => Promise<MatesApplyLocalResult>;
    stopAll: (input?: MatesStopAllInput) => Promise<MatesStopAllResult>;
    react: (input: MatesReactInput) => Promise<MateMessageReactions>;
    markRead: (input: MatesMarkReadInput) => Promise<Mate>;
    addRule: (input: MatesAddRuleInput) => Promise<Mate>;
    removeRule: (input: MatesRemoveRuleInput) => Promise<Mate>;
    onEvent: (
      callback: (event: MateStreamEvent) => void,
      onAccessError?: (error: unknown) => void,
    ) => () => void;
  };
  swarms: {
    get: (input: SwarmGetInput) => Promise<SwarmGetResult>;
    resolve: (input: SwarmResolveInput) => Promise<Swarm>;
    stop: (input: SwarmStopInput) => Promise<Swarm>;
  };
  inboxRecaps: {
    list: (input?: ChatRecapsListInput) => Promise<ChatRecapsListResult>;
    markRead: (input: ChatRecapsMarkReadInput) => Promise<ChatRecapsMarkReadResult>;
    markAllRead: () => Promise<ChatRecapsMarkReadResult>;
    onEvent: (
      callback: (event: ChatRecapStreamEvent) => void,
      onAccessError?: (error: unknown) => void,
    ) => () => void;
  };
  automation: {
    list: (input?: AutomationListInput) => Promise<AutomationListResult>;
    getMemory: (input: AutomationGetMemoryInput) => Promise<AutomationMemory | null>;
    create: (input: AutomationCreateInput) => Promise<AutomationDefinition>;
    update: (input: AutomationUpdateInput) => Promise<AutomationDefinition>;
    delete: (input: AutomationDeleteInput) => Promise<void>;
    runNow: (input: AutomationRunNowInput) => Promise<AutomationRunNowResult>;
    cancelRun: (input: AutomationCancelRunInput) => Promise<AutomationCancelRunResult>;
    markRunRead: (input: AutomationMarkRunReadInput) => Promise<AutomationRunActionResult>;
    archiveRun: (input: AutomationArchiveRunInput) => Promise<AutomationRunActionResult>;
    resolveProposal: (
      input: AutomationResolveProposalInput,
    ) => Promise<AutomationResolveProposalResult>;
    onEvent: (callback: (event: AutomationStreamEvent) => void) => () => void;
  };
  canvas: {
    onEvent: (listener: (event: CanvasStreamEvent) => void) => () => void;
    list: (input: CanvasListInput) => Promise<CanvasListResult>;
    libraryItems: (input: CanvasLibraryItemsInput) => Promise<CanvasLibraryItemsResult>;
    get: (input: CanvasWorkInput) => Promise<CanvasWork>;
    getAsset: (input: CanvasAssetInput) => Promise<CanvasAssetData>;
    copyAssets: (input: CanvasCopyAssetsInput) => Promise<CanvasCopyAssetsResult>;
    create: (input: CanvasCreateInput) => Promise<CanvasWork>;
    createFolder: (input: CanvasCreateInput) => Promise<CanvasFolder>;
    update: (input: CanvasResourceUpdateInput) => Promise<CanvasResource>;
    duplicate: (input: CanvasDuplicateInput) => Promise<CanvasWork>;
    changePages: (input: CanvasPageChangeInput) => Promise<CanvasWork>;
    bindChat: (input: CanvasBindChatInput) => Promise<CanvasWork>;
    layout: (input: CanvasPageLayoutInput) => Promise<CanvasWork>;
    editLayers: (input: CanvasEditLayersInput) => Promise<CanvasEditResult>;
    restoreFrames: (input: CanvasRestoreFramesInput) => Promise<CanvasWork>;
    changeComments: (input: CanvasCommentChangeInput) => Promise<CanvasWork>;
    importImage: (input: CanvasImportImageInput) => Promise<CanvasWork>;
    fontCatalog: () => Promise<CanvasFontCatalog>;
    addFont: (input: CanvasAddFontInput) => Promise<CanvasWork>;
    turnActivity: (input: CanvasTurnActivityInput) => Promise<CanvasTurnActivityResult>;
    restoreTurn: (input: CanvasRestoreTurnInput) => Promise<CanvasWork>;
    submitRender: (input: CanvasSubmitRenderInput) => Promise<CanvasSubmitRenderResult>;
    setChatSelection: (input: CanvasChatSelectionInput) => Promise<void>;
  };
  todo: {
    list: () => Promise<TodoListResult>;
    create: (input: TodoCreateInput) => Promise<Todo>;
    update: (input: TodoUpdateInput) => Promise<Todo>;
    delete: (input: TodoDeleteInput) => Promise<void>;
    onEvent: (callback: (event: TodoStreamEvent) => void) => () => void;
  };
  secretRequest: {
    answer: (input: SecretRequestAnswerInput) => Promise<void>;
  };
  browser: BrowserControlMethods & {
    annotations: BrowserAnnotationMethods;
    onCopyLink: (callback: (event: BrowserCopyLinkEvent) => void) => () => void;
  };
  // Off darwin the server answers list and getThreadState with unsupported-platform and refuses the rest, so the pane shows its blocked state.
  device: {
    list: (input: DeviceListInput) => Promise<DeviceListResult>;
    boot: (input: DeviceBootInput) => Promise<DeviceBootResult>;
    shutdown: (input: DeviceShutdownInput) => Promise<void>;
    attach: (input: DeviceAttachInput) => Promise<ThreadDeviceState>;
    detach: (input: DeviceDetachInput) => Promise<ThreadDeviceState>;
    getThreadState: (input: DeviceThreadInput) => Promise<ThreadDeviceState>;
    tap: (input: DeviceTapInput) => Promise<void>;
    swipe: (input: DeviceSwipeInput) => Promise<void>;
    typeText: (input: DeviceTypeTextInput) => Promise<void>;
    keyEvent: (input: DeviceKeyEventInput) => Promise<void>;
    pressButton: (input: DevicePressButtonInput) => Promise<void>;
    installApp: (input: DeviceInstallAppInput) => Promise<DeviceInstallAppResult>;
    launchApp: (input: DeviceLaunchAppInput) => Promise<DeviceLaunchAppResult>;
    openUrl: (input: DeviceOpenUrlInput) => Promise<void>;
    screenshot: (input: DeviceScreenshotInput) => Promise<DeviceScreenshotResult>;
    startRecording: (input: DeviceStartRecordingInput) => Promise<DeviceStartRecordingResult>;
    stopRecording: (input: DeviceStopRecordingInput) => Promise<DeviceStopRecordingResult>;
    describeUi: (input: DeviceDescribeUiInput) => Promise<DeviceDescribeUiResult>;
    scrollToElement: (input: DeviceScrollToElementInput) => Promise<DeviceScrollToElementResult>;
    onEvent: (callback: (event: DeviceEvent) => void) => () => void;
  };
  computer: {
    getStatus: (input: ComputerGetStatusInput) => Promise<ComputerStatusResult>;
    getAuditHistory: (
      input: ComputerGetAuditHistoryInput,
    ) => Promise<ComputerGetAuditHistoryResult>;
    provision: (input: ComputerProvisionInput) => Promise<ComputerProvisionResult>;
    setControlEnabled: (
      input: ComputerSetControlEnabledInput,
    ) => Promise<ComputerControlEnabledResult>;
    getThreadState: (input: ComputerThreadInput) => Promise<ThreadComputerState>;
    getState: (input: ComputerGetStateInput) => Promise<ComputerState>;
    inputClick: (input: ComputerInputClickInput) => Promise<ComputerActionResult>;
    inputScroll: (input: ComputerInputScrollInput) => Promise<ComputerActionResult>;
    inputKey: (input: ComputerInputKeyInput) => Promise<ComputerActionResult>;
    onEvent: (callback: (event: ComputerEvent) => void) => () => void;
  };
}
