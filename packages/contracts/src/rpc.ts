import {
  CanvasStreamEvent,
  CanvasBindChatInput,
  CanvasCreateInput,
  CanvasDuplicateInput,
  CanvasFolder,
  CanvasListInput,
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
import {
  ServerDesktopUpdateInput,
  ServerDesktopUpdateResult,
  ServerDesktopUpdateStatus,
} from "./desktopUpdate";
import {
  AccountSaveInboxRecapInput,
  SavedInboxRecap,
  ListSavedInboxRecapsInput,
  ListSavedInboxRecapsResponse,
  SavedInboxRecapIdInput,
} from "./inboxRecaps";
import { RemoteAgentCall, RemoteAgentResult } from "./remoteAgentGateway";
import {
  RemoteThreadHandoffInput,
  RemoteThreadHandoffReceiveInput,
  RemoteThreadHandoffResult,
  RemoteThreadHandoffSource,
  RemoteThreadHandoffTranscript,
  RemoteThreadHandoffWorkspaceInput,
  RemoteThreadHandoffWorkspaceResult,
} from "./remoteThreadHandoff";
import { RemoteAccessInput, RemoteAccessResult } from "./remotePairing";
import {
  EditorDebugStartInput,
  EditorDebugStartResult,
  EditorDebugActionInput,
  EditorDebugActionResult,
  EditorDebugPollInput,
  EditorDebugSnapshot,
} from "./editorDebug";
import { Schema } from "effect";
import { EditorIntelligenceInput, EditorIntelligenceResult } from "./editorIntelligence";
import * as Rpc from "effect/unstable/rpc/Rpc";
import * as RpcGroup from "effect/unstable/rpc/RpcGroup";

import {
  AccountHost,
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
import { GrantResponse, ListDevicesResponse } from "./hostAuth";
import { AccountUsageSummaryInput, UsageSummary } from "./accountUsage";
import {
  AccountBillingCheckoutRequest,
  AccountBillingRedirect,
  AccountBillingStatus,
} from "./accountBilling";
import {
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
import {
  Todo,
  TodoCreateInput,
  TodoDeleteInput,
  TodoListResult,
  TodoStreamEvent,
  TodoUpdateInput,
} from "./todo";
import { SecretRequestAnswerInput } from "./secretRequest";
import {
  Mate,
  MateMergeProof,
  MateStreamEvent,
  MatesCancelDelegationInput,
  MatesCardActionInput,
  MatesCardActionResult,
  MatesCreateInput,
  MatesEnsureMainInput,
  MatesListInput,
  MatesMergeInput,
  MatesApplyLocalInput,
  MatesApplyLocalResult,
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
  MatesSubscribeInput,
  MatesSuggestInput,
  MatesSuggestResult,
  MatesUpdateBranchInput,
  MatesUpdateInput,
  MatesUpdateSettingsInput,
  MateSettings,
  MateDelegation,
} from "./mates";
import {
  ChatRecapStreamEvent,
  ChatRecapsListInput,
  ChatRecapsListResult,
  ChatRecapsMarkAllReadInput,
  ChatRecapsMarkReadInput,
  ChatRecapsMarkReadResult,
  ChatRecapsSubscribeInput,
} from "./chatRecaps";
import {
  ProjectAgentConfigureInput,
  ProjectAgentLinkProjectInput,
  ProjectAgentUnlinkProjectInput,
  ProjectAgentExportDocumentsInput,
  ProjectAgentExportDocumentsResult,
  ProjectAgentGetOverviewInput,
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
  ProjectAgentSubscribeInput,
  ProjectAgentUpdateGoalInput,
  ProjectAgentUpdateTaskInput,
  ProjectAgentWriteDocumentInput,
  ProjectAgentCreateTaskInput,
  ProjectAgentExcludeThreadInput,
  ProjectAgentBackfillInput,
  ProjectAgentDeleteGroupInput,
  ProjectAgentDeleteGroupResult,
  ProjectAgentGroupControlInput,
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
import { OpenInEditorInput } from "./editor";
import {
  ExternalMcpCreateIntegrationInput,
  ExternalMcpCreateIntegrationResult,
  ExternalMcpIntegration,
  ExternalMcpRefreshPairingInput,
  ExternalMcpRevokeIntegrationInput,
} from "./externalMcp";
import {
  McpConnector,
  McpConnectorConnectRequest,
  McpConnectorConnectResult,
  McpConnectorDisconnectInput,
  McpConnectorDisconnectResult,
  McpConnectorSetup,
  McpConnectorProposal,
  McpConnectorResolveProposalInput,
  McpConnectorResolveProposalResult,
  McpConnectorGetProposalInput,
  McpConnectorPairedProposal,
  McpConnectorCompleteAuthorizationInput,
  McpConnectorCompleteAuthorizationResult,
} from "./mcpConnectors";
import {
  DEVICE_WS_METHODS,
  DeviceAttachInput,
  DeviceBootInput,
  DeviceBootResult,
  DeviceDescribeUiInput,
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
  DeviceScrollToElementInput,
  DeviceScrollToElementResult,
  DeviceTapInput,
  DeviceThreadInput,
  DeviceTypeTextInput,
  ThreadDeviceState,
} from "./device";
import {
  COMPUTER_WS_METHODS,
  ComputerActionResult,
  ComputerClickInput,
  ComputerDoubleClickInput,
  ComputerDragInput,
  ComputerEvent,
  ComputerGetScreenSizeInput,
  ComputerGetScreenSizeResult,
  ComputerGetStateInput,
  ComputerGetStatusInput,
  ComputerHotkeyInput,
  ComputerInputClickInput,
  ComputerInputKeyInput,
  ComputerInputScrollInput,
  ComputerLaunchAppInput,
  ComputerLaunchAppResult,
  ComputerListWindowsInput,
  ComputerListWindowsResult,
  ComputerMoveCursorInput,
  ComputerPerformActionInput,
  ComputerPressKeyInput,
  ComputerProvisionInput,
  ComputerProvisionResult,
  ComputerRightClickInput,
  ComputerScrollInput,
  ComputerSelectTextInput,
  ComputerSetValueInput,
  ComputerTypeTextInput,
  ComputerState,
  ComputerStatusResult,
  ComputerThreadInput,
  ComputerSetControlEnabledInput,
  ComputerControlEnabledResult,
  ThreadComputerState,
} from "./computer";
import { ComputerGetAuditHistoryInput, ComputerGetAuditHistoryResult } from "./computerAudit";
import {
  FilesystemBrowseInput,
  FilesystemBrowseResult,
  FilesystemCreateFolderInput,
} from "./filesystem";
import {
  GitHubProjectProvisionInput,
  GitHubProjectProvisionProgressEvent,
} from "./githubProjectProvisioning";
import { StudioListThreadOutputsInput, StudioListThreadOutputsResult } from "./studio";
import {
  GitCheckoutCommitInput,
  GitCheckoutRemoteBranchInput,
  GitCheckoutRemoteBranchResult,
  GitCherryPickCommitInput,
  GitCommitActionResult,
  GitCreateTagInput,
  GitCreateTagResult,
  GitDeleteBranchRefInput,
  GitDeleteRefResult,
  GitDeleteTagRefInput,
  GitBranchActionResult,
  GitMergeBranchInput,
  GitPullBranchInput,
  GitPushBranchInput,
  GitRebaseBranchInput,
  GitListCommitHistoryInput,
  GitListCommitHistoryResult,
  GitReadCommitDiffInput,
  GitReadCommitDiffResult,
  GitRevertCommitInput,
  GitCheckoutInput,
  GitActionProgressEvent,
  GitBlameLineInput,
  GitBlameLineResult,
  GitReadFileAtRevInput,
  GitReadFileAtRevResult,
  GitCreateBranchInput,
  GitCreateDetachedWorktreeInput,
  GitCreateWorktreeInput,
  GitCreateWorktreeResult,
  GitHubRepositoryInput,
  GitHubRepositoryResult,
  GitHandoffThreadInput,
  GitHandoffThreadResult,
  GitInitInput,
  GitListBranchesInput,
  GitListRecentCommitsInput,
  GitRefineBranchMergeStatesInput,
  GitRefineBranchMergeStatesResult,
  GitListBranchesResult,
  GitListRecentCommitsResult,
  GitPreparePullRequestThreadInput,
  GitPreparePullRequestThreadResult,
  GitPullInput,
  GitFetchInput,
  GitFetchResult,
  GitPullRequestRefInput,
  GitPullRequestSnapshotInput,
  GitPullRequestSnapshotResult,
  GitPullResult,
  GitReadWorkingTreeDiffInput,
  GitReadWorkingTreeDiffResult,
  GitWorkingTreeDiffStatsResult,
  GitRemoveIndexLockInput,
  GitRemoveWorktreeInput,
  GitRunWorktreeSetupInput,
  GitRunWorktreeSetupResult,
  GitResolvePullRequestResult,
  GitRunStackedActionInput,
  GitDiscardFilesInput,
  GitDiscardFilesResult,
  GitStageFilesInput,
  GitStageFilesResult,
  GitStashAndCheckoutInput,
  GitStashApplyInput,
  GitStashApplyResult,
  GitStashCreateInput,
  GitStashCreateResult,
  GitStashDropInput,
  GitStashInfoInput,
  GitStashInfoResult,
  GitStashListInput,
  GitStashListResult,
  GitStatusInput,
  GitStatusResult,
  GitSummarizeDiffInput,
  GitSummarizeDiffResult,
  GitUnstageFilesInput,
  GitWorktreeSetupProgressEvent,
  GitUnstageFilesResult,
} from "./git";
import {
  PullRequestActionInput,
  PullRequestCommentInput,
  PullRequestEditTitleInput,
  PullRequestActionResult,
  PullRequestDetail,
  PullRequestDetailInput,
  PullRequestDiffResult,
  PullRequestSetPinnedInput,
  PullRequestSetPinnedResult,
  PullRequestsUnavailableError,
} from "./pullRequests";
import {
  PullRequestAutoFixGetInput,
  PullRequestAutoFixListResult,
  PullRequestAutoFixResult,
  PullRequestAutoFixSetInput,
} from "./pullRequestAutoFix";
import {
  GitHubInboxListInput,
  GitHubInboxListResult,
  GitHubIssueCommentInput,
  GitHubIssueCommentResult,
  GitHubIssueDetail,
  GitHubIssueDetailInput,
} from "./githubInbox";
import {
  ClientOrchestrationCommand,
  ORCHESTRATION_WS_METHODS,
  OrchestrationEvent,
  OrchestrationImportThreadInput,
  OrchestrationImportThreadResult,
  OrchestrationRpcSchemas,
  OrchestrationShellSnapshot,
  OrchestrationShellWireStreamItem,
  OrchestrationThreadWireStreamItem,
} from "./orchestration";

import {
  ProviderCompactThreadInput,
  ProviderPrewarmThreadInput,
  ProviderPrewarmThreadResult,
} from "./provider";
import {
  ProviderGetComposerCapabilitiesInput,
  ProviderComposerCapabilities,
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
import {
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
import {
  ServerConfig,
  ServerRuntimeStatus,
  ServerConfigStreamEvent,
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
  ServerLifecycleStreamEvent,
  ServerGetSettingsResult,
  ServerKeepAwakeUpdatedPayload,
  ServerPreviewWebsiteInput,
  ServerPreviewWebsiteResult,
  ServerListLocalServersResult,
  ServerListWorktreesResult,
  ServerProviderUpdateError,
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
import {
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
import {
  StatsGetProfileStatsInput,
  StatsGetProfileStatsResult,
  StatsGetProfileTokenStatsInput,
  StatsGetProfileTokenStatsResult,
  StatsGetRecapInput,
  StatsGetRecapResult,
  StatsGetUsageAnalyticsInput,
  StatsGetUsageAnalyticsResult,
} from "./stats";
import {
  ServerCleanStorageInput,
  ServerGetStorageUsageInput,
  ServerGetWorktreeFoldersInput,
  ServerStorageUsage,
  ServerWorktreeFolders,
} from "./storage";
import {
  HostsEnrollmentResult,
  HostsHostInput,
  HostsRevokeDeviceInput,
  HostsUpdateInput,
  WS_METHODS,
} from "./ws";
import { LinkDeviceApproveRequest } from "./hostAuth";
import { EndHostSessionInput, ListHostSessionsResponse } from "./hostSessions";
import {
  HostConnection,
  HostsConnectInput,
  HostsDisconnectInput,
  ListHostConnectionsResponse,
} from "./hostConnection";
import {
  ConfirmSyncKeyPairingRequest,
  SyncKeyPairingCode,
  SyncKeyPairingRequest,
} from "./hostSecrets";
import { ListHostsResponse } from "./account";
import {
  WS_BOOTSTRAP_METHOD,
  WsBootstrapNegotiateInput,
  WsBootstrapNegotiateResult,
  WsCompatibilityError,
} from "./wsCompatibility";

export const ORCHESTRATION_STREAM_OVERFLOW_CODE = "ORCHESTRATION_STREAM_OVERFLOW";

export class WsRpcError extends Schema.TaggedErrorClass<WsRpcError>()("WsRpcError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect),
  code: Schema.optional(Schema.String),
  retryable: Schema.optional(Schema.Boolean),
  retryAfterMs: Schema.optional(Schema.Number),
  remainingAttempts: Schema.optional(Schema.Number),
}) {}

export const WsBootstrapNegotiateRpc = Rpc.make(WS_BOOTSTRAP_METHOD, {
  payload: WsBootstrapNegotiateInput,
  success: WsBootstrapNegotiateResult,
  error: WsCompatibilityError,
});

export const WsOrchestrationDispatchCommandRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.dispatchCommand,
  {
    payload: ClientOrchestrationCommand,
    success: OrchestrationRpcSchemas.dispatchCommand.output,
    error: WsRpcError,
  },
);

export const WsOrchestrationImportThreadRpc = Rpc.make(ORCHESTRATION_WS_METHODS.importThread, {
  payload: OrchestrationImportThreadInput,
  success: OrchestrationImportThreadResult,
  error: WsRpcError,
});

export const WsOrchestrationSettleTurnDispatchRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.settleTurnDispatch,
  {
    payload: OrchestrationRpcSchemas.settleTurnDispatch.input,
    success: OrchestrationRpcSchemas.settleTurnDispatch.output,
    error: WsRpcError,
  },
);

export const WsListProjectImportsRpc = Rpc.make(ORCHESTRATION_WS_METHODS.listProjectImports, {
  payload: OrchestrationRpcSchemas.listProjectImports.input,
  success: OrchestrationRpcSchemas.listProjectImports.output,
  error: WsRpcError,
});

export const WsListProjectImportThreadsRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.listProjectImportThreads,
  {
    payload: OrchestrationRpcSchemas.listProjectImportThreads.input,
    success: OrchestrationRpcSchemas.listProjectImportThreads.output,
    error: WsRpcError,
  },
);

export const WsFindProjectImportSessionsRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.findProjectImportSessions,
  {
    payload: OrchestrationRpcSchemas.findProjectImportSessions.input,
    success: OrchestrationRpcSchemas.findProjectImportSessions.output,
    error: WsRpcError,
  },
);

export const WsLoadProjectImportHistoryRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.loadProjectImportHistory,
  {
    payload: OrchestrationRpcSchemas.loadProjectImportHistory.input,
    success: OrchestrationRpcSchemas.loadProjectImportHistory.output,
    error: WsRpcError,
  },
);

export const WsImportProjectRpc = Rpc.make(ORCHESTRATION_WS_METHODS.importProject, {
  payload: OrchestrationRpcSchemas.importProject.input,
  success: OrchestrationRpcSchemas.importProject.output,
  error: WsRpcError,
});

export const WsOrchestrationRegenerateThreadTitleRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.regenerateThreadTitle,
  {
    payload: OrchestrationRpcSchemas.regenerateThreadTitle.input,
    success: OrchestrationRpcSchemas.regenerateThreadTitle.output,
    error: WsRpcError,
  },
);

export const WsOrchestrationGetSnapshotRpc = Rpc.make(ORCHESTRATION_WS_METHODS.getSnapshot, {
  payload: OrchestrationRpcSchemas.getSnapshot.input,
  success: OrchestrationRpcSchemas.getSnapshot.output,
  error: WsRpcError,
});

export const WsOrchestrationGetShellSnapshotRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getShellSnapshot,
  {
    payload: OrchestrationRpcSchemas.getShellSnapshot.input,
    success: OrchestrationShellSnapshot,
    error: WsRpcError,
  },
);

export const WsOrchestrationRepairStateRpc = Rpc.make(ORCHESTRATION_WS_METHODS.repairState, {
  payload: OrchestrationRpcSchemas.repairState.input,
  success: OrchestrationRpcSchemas.repairState.output,
  error: WsRpcError,
});

export const WsOrchestrationGetTurnDiffRpc = Rpc.make(ORCHESTRATION_WS_METHODS.getTurnDiff, {
  payload: OrchestrationRpcSchemas.getTurnDiff.input,
  success: OrchestrationRpcSchemas.getTurnDiff.output,
  error: WsRpcError,
});

export const WsOrchestrationArtifactRpc = Rpc.make(ORCHESTRATION_WS_METHODS.artifact, {
  payload: OrchestrationRpcSchemas.artifact.input,
  success: OrchestrationRpcSchemas.artifact.output,
  error: WsRpcError,
});

export const WsOrchestrationGetInlineVisualRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getInlineVisual,
  {
    payload: OrchestrationRpcSchemas.getInlineVisual.input,
    success: OrchestrationRpcSchemas.getInlineVisual.output,
    error: WsRpcError,
  },
);

export const WsOrchestrationGetFullThreadDiffRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getFullThreadDiff,
  {
    payload: OrchestrationRpcSchemas.getFullThreadDiff.input,
    success: OrchestrationRpcSchemas.getFullThreadDiff.output,
    error: WsRpcError,
  },
);

export const WsOrchestrationGetThreadDetailSnapshotRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getThreadDetailSnapshot,
  {
    payload: OrchestrationRpcSchemas.getThreadDetailSnapshot.input,
    success: OrchestrationRpcSchemas.getThreadDetailSnapshot.output,
    error: WsRpcError,
  },
);

export const WsOrchestrationSearchThreadsRpc = Rpc.make(ORCHESTRATION_WS_METHODS.searchThreads, {
  payload: OrchestrationRpcSchemas.searchThreads.input,
  success: OrchestrationRpcSchemas.searchThreads.output,
  error: WsRpcError,
});

export const WsOrchestrationReplayEventsRpc = Rpc.make(ORCHESTRATION_WS_METHODS.replayEvents, {
  payload: OrchestrationRpcSchemas.replayEvents.input,
  success: OrchestrationRpcSchemas.replayEvents.output,
  error: WsRpcError,
});

export const WsOrchestrationListProviderDeliveryBlockersRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.listProviderDeliveryBlockers,
  {
    payload: OrchestrationRpcSchemas.listProviderDeliveryBlockers.input,
    success: OrchestrationRpcSchemas.listProviderDeliveryBlockers.output,
    error: WsRpcError,
  },
);

export const WsOrchestrationReconcileProviderDeliveryRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.reconcileProviderDelivery,
  {
    payload: OrchestrationRpcSchemas.reconcileProviderDelivery.input,
    success: OrchestrationRpcSchemas.reconcileProviderDelivery.output,
    error: WsRpcError,
  },
);

export const WsOrchestrationPrepareQuitResumeRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.prepareQuitResume,
  {
    payload: OrchestrationRpcSchemas.prepareQuitResume.input,
    success: OrchestrationRpcSchemas.prepareQuitResume.output,
    error: WsRpcError,
  },
);

export const WsOrchestrationSubscribeShellRpc = Rpc.make(ORCHESTRATION_WS_METHODS.subscribeShell, {
  payload: OrchestrationRpcSchemas.subscribeShell.input,
  success: OrchestrationShellWireStreamItem,
  error: WsRpcError,
  stream: true,
});

export const WsOrchestrationUnsubscribeShellRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.unsubscribeShell,
  {
    payload: OrchestrationRpcSchemas.unsubscribeShell.input,
    success: Schema.Void,
    error: WsRpcError,
  },
);

export const WsOrchestrationSubscribeThreadRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.subscribeThread,
  {
    payload: OrchestrationRpcSchemas.subscribeThread.input,
    success: OrchestrationThreadWireStreamItem,
    error: WsRpcError,
    stream: true,
  },
);

export const WsOrchestrationSubscribeDomainEventsRpc = Rpc.make(
  WS_METHODS.subscribeOrchestrationDomainEvents,
  {
    payload: Schema.Struct({}),
    success: OrchestrationEvent,
    error: WsRpcError,
    stream: true,
  },
);

export const WsOrchestrationUnsubscribeThreadRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.unsubscribeThread,
  {
    payload: OrchestrationRpcSchemas.unsubscribeThread.input,
    success: Schema.Void,
    error: WsRpcError,
  },
);

export const WsProjectsListDirectoriesRpc = Rpc.make(WS_METHODS.projectsListDirectories, {
  payload: ProjectListDirectoriesInput,
  success: ProjectListDirectoriesResult,
  error: WsRpcError,
});

export const WsProjectsDiscoverScriptsRpc = Rpc.make(WS_METHODS.projectsDiscoverScripts, {
  payload: ProjectDiscoverScriptsInput,
  success: ProjectDiscoverScriptsResult,
  error: WsRpcError,
});

export const WsProjectsSearchEntriesRpc = Rpc.make(WS_METHODS.projectsSearchEntries, {
  payload: ProjectSearchEntriesInput,
  success: ProjectSearchEntriesResult,
  error: WsRpcError,
});

export const WsProjectsSearchLocalEntriesRpc = Rpc.make(WS_METHODS.projectsSearchLocalEntries, {
  payload: ProjectSearchLocalEntriesInput,
  success: ProjectSearchLocalEntriesResult,
  error: WsRpcError,
});

export const WsProjectsSearchContentRpc = Rpc.make(WS_METHODS.projectsSearchContent, {
  payload: ProjectSearchContentInput,
  success: ProjectSearchContentResult,
  error: WsRpcError,
});

export const WsProjectsPrewarmSearchIndexRpc = Rpc.make(WS_METHODS.projectsPrewarmSearchIndex, {
  payload: ProjectPrewarmSearchIndexInput,
  success: ProjectPrewarmSearchIndexResult,
  error: WsRpcError,
});

export const WsEditorDebugStartRpc = Rpc.make(WS_METHODS.editorDebugStart, {
  payload: EditorDebugStartInput,
  success: EditorDebugStartResult,
  error: WsRpcError,
});
export const WsEditorDebugActionRpc = Rpc.make(WS_METHODS.editorDebugAction, {
  payload: EditorDebugActionInput,
  success: EditorDebugActionResult,
  error: WsRpcError,
});
export const WsEditorDebugPollRpc = Rpc.make(WS_METHODS.editorDebugPoll, {
  payload: EditorDebugPollInput,
  success: EditorDebugSnapshot,
  error: WsRpcError,
});

export const WsEditorIntelligenceRpc = Rpc.make(WS_METHODS.editorIntelligence, {
  payload: EditorIntelligenceInput,
  success: EditorIntelligenceResult,
  error: WsRpcError,
});

export const WsProjectsReadFileRpc = Rpc.make(WS_METHODS.projectsReadFile, {
  payload: ProjectReadFileInput,
  success: ProjectReadFileResult,
  error: WsRpcError,
});

export const WsProjectsSubscribeFileChangeRpc = Rpc.make(WS_METHODS.projectsSubscribeFileChange, {
  payload: ProjectWatchFileInput,
  success: ProjectFileChangeEvent,
  error: WsRpcError,
  stream: true,
});

export const WsProjectsResolveWorkspaceFileReferencesRpc = Rpc.make(
  WS_METHODS.projectsResolveWorkspaceFileReferences,
  {
    payload: ProjectResolveWorkspaceFileReferencesInput,
    success: ProjectResolveWorkspaceFileReferencesResult,
    error: WsRpcError,
  },
);

export const WsProjectsResolveOutOfRootFileReferenceRpc = Rpc.make(
  WS_METHODS.projectsResolveOutOfRootFileReference,
  {
    payload: ProjectResolveOutOfRootFileReferenceInput,
    success: ProjectResolveOutOfRootFileReferenceResult,
    error: WsRpcError,
  },
);

export const WsProjectsResolveEntryRpc = Rpc.make(WS_METHODS.projectsResolveEntry, {
  payload: ProjectResolveEntryInput,
  success: ProjectResolveEntryResult,
  error: WsRpcError,
});

export const WsProjectsCreateLocalFilePreviewGrantRpc = Rpc.make(
  WS_METHODS.projectsCreateLocalFilePreviewGrant,
  {
    payload: ProjectCreateLocalFilePreviewGrantInput,
    success: ProjectCreateLocalFilePreviewGrantResult,
    error: WsRpcError,
  },
);

export const WsProjectsWriteFileRpc = Rpc.make(WS_METHODS.projectsWriteFile, {
  payload: ProjectWriteFileInput,
  success: ProjectWriteFileResult,
  error: WsRpcError,
});

export const WsProjectsRunDevServerRpc = Rpc.make(WS_METHODS.projectsRunDevServer, {
  payload: ProjectRunDevServerInput,
  success: ProjectRunDevServerResult,
  error: WsRpcError,
});

export const WsProjectsStopDevServerRpc = Rpc.make(WS_METHODS.projectsStopDevServer, {
  payload: ProjectStopDevServerInput,
  success: ProjectStopDevServerResult,
  error: WsRpcError,
});

export const WsProjectsListDevServersRpc = Rpc.make(WS_METHODS.projectsListDevServers, {
  payload: Schema.Struct({}),
  success: ProjectListDevServersResult,
  error: WsRpcError,
});

export const WsSubscribeProjectDevServerEventsRpc = Rpc.make(
  WS_METHODS.subscribeProjectDevServerEvents,
  {
    payload: Schema.Struct({}),
    success: ProjectDevServerEvent,
    error: WsRpcError,
    stream: true,
  },
);

export const WsProjectsProvisionFromGitHubRpc = Rpc.make(WS_METHODS.projectsProvisionFromGitHub, {
  payload: GitHubProjectProvisionInput,
  success: GitHubProjectProvisionProgressEvent,
  error: WsRpcError,
  stream: true,
});

export const WsStudioListThreadOutputsRpc = Rpc.make(WS_METHODS.studioListThreadOutputs, {
  payload: StudioListThreadOutputsInput,
  success: StudioListThreadOutputsResult,
  error: WsRpcError,
});

export const WsFilesystemBrowseRpc = Rpc.make(WS_METHODS.filesystemBrowse, {
  payload: FilesystemBrowseInput,
  success: FilesystemBrowseResult,
  error: WsRpcError,
});

export const WsFilesystemCreateFolderRpc = Rpc.make(WS_METHODS.filesystemCreateFolder, {
  payload: FilesystemCreateFolderInput,
  success: Schema.String,
  error: WsRpcError,
});

// The device engine is macOS-only, so the server merges this group in only where a backend can exist.

export const WsDeviceListRpc = Rpc.make(DEVICE_WS_METHODS.list, {
  payload: DeviceListInput,
  success: DeviceListResult,
  error: WsRpcError,
});

export const WsDeviceBootRpc = Rpc.make(DEVICE_WS_METHODS.boot, {
  payload: DeviceBootInput,
  success: DeviceBootResult,
  error: WsRpcError,
});

export const WsDeviceShutdownRpc = Rpc.make(DEVICE_WS_METHODS.shutdown, {
  payload: DeviceShutdownInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsDeviceAttachRpc = Rpc.make(DEVICE_WS_METHODS.attach, {
  payload: DeviceAttachInput,
  success: ThreadDeviceState,
  error: WsRpcError,
});

export const WsDeviceDetachRpc = Rpc.make(DEVICE_WS_METHODS.detach, {
  payload: DeviceDetachInput,
  success: ThreadDeviceState,
  error: WsRpcError,
});

export const WsDeviceGetThreadStateRpc = Rpc.make(DEVICE_WS_METHODS.getThreadState, {
  payload: DeviceThreadInput,
  success: ThreadDeviceState,
  error: WsRpcError,
});

export const WsDeviceTapRpc = Rpc.make(DEVICE_WS_METHODS.tap, {
  payload: DeviceTapInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsDeviceSwipeRpc = Rpc.make(DEVICE_WS_METHODS.swipe, {
  payload: DeviceSwipeInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsDeviceTypeTextRpc = Rpc.make(DEVICE_WS_METHODS.typeText, {
  payload: DeviceTypeTextInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsDeviceKeyEventRpc = Rpc.make(DEVICE_WS_METHODS.keyEvent, {
  payload: DeviceKeyEventInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsDevicePressButtonRpc = Rpc.make(DEVICE_WS_METHODS.pressButton, {
  payload: DevicePressButtonInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsDeviceInstallAppRpc = Rpc.make(DEVICE_WS_METHODS.installApp, {
  payload: DeviceInstallAppInput,
  success: DeviceInstallAppResult,
  error: WsRpcError,
});

export const WsDeviceLaunchAppRpc = Rpc.make(DEVICE_WS_METHODS.launchApp, {
  payload: DeviceLaunchAppInput,
  success: DeviceLaunchAppResult,
  error: WsRpcError,
});

export const WsDeviceOpenUrlRpc = Rpc.make(DEVICE_WS_METHODS.openUrl, {
  payload: DeviceOpenUrlInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsDeviceScreenshotRpc = Rpc.make(DEVICE_WS_METHODS.screenshot, {
  payload: DeviceScreenshotInput,
  success: DeviceScreenshotResult,
  error: WsRpcError,
});

export const WsDeviceStartRecordingRpc = Rpc.make(DEVICE_WS_METHODS.startRecording, {
  payload: DeviceStartRecordingInput,
  success: DeviceStartRecordingResult,
  error: WsRpcError,
});

export const WsDeviceStopRecordingRpc = Rpc.make(DEVICE_WS_METHODS.stopRecording, {
  payload: DeviceStopRecordingInput,
  success: DeviceStopRecordingResult,
  error: WsRpcError,
});

export const WsDeviceDescribeUiRpc = Rpc.make(DEVICE_WS_METHODS.describeUi, {
  payload: DeviceDescribeUiInput,
  success: DeviceDescribeUiResult,
  error: WsRpcError,
});

export const WsDeviceScrollToElementRpc = Rpc.make(DEVICE_WS_METHODS.scrollToElement, {
  payload: DeviceScrollToElementInput,
  success: DeviceScrollToElementResult,
  error: WsRpcError,
});

export const WsSubscribeDeviceEventsRpc = Rpc.make(DEVICE_WS_METHODS.subscribeEvents, {
  payload: Schema.Struct({}),
  success: DeviceEvent,
  error: WsRpcError,
  stream: true,
});

export const WsDeviceRpcGroup = RpcGroup.make(
  WsDeviceListRpc,
  WsDeviceBootRpc,
  WsDeviceShutdownRpc,
  WsDeviceAttachRpc,
  WsDeviceDetachRpc,
  WsDeviceGetThreadStateRpc,
  WsDeviceTapRpc,
  WsDeviceSwipeRpc,
  WsDeviceTypeTextRpc,
  WsDeviceKeyEventRpc,
  WsDevicePressButtonRpc,
  WsDeviceInstallAppRpc,
  WsDeviceLaunchAppRpc,
  WsDeviceOpenUrlRpc,
  WsDeviceScreenshotRpc,
  WsDeviceStartRecordingRpc,
  WsDeviceStopRecordingRpc,
  WsDeviceDescribeUiRpc,
  WsDeviceScrollToElementRpc,
  WsSubscribeDeviceEventsRpc,
);

export const WsComputerGetStatusRpc = Rpc.make(COMPUTER_WS_METHODS.getStatus, {
  payload: ComputerGetStatusInput,
  success: ComputerStatusResult,
  error: WsRpcError,
});

export const WsComputerGetAuditHistoryRpc = Rpc.make(COMPUTER_WS_METHODS.getAuditHistory, {
  payload: ComputerGetAuditHistoryInput,
  success: ComputerGetAuditHistoryResult,
  error: WsRpcError,
});

export const WsComputerProvisionRpc = Rpc.make(COMPUTER_WS_METHODS.provision, {
  payload: ComputerProvisionInput,
  success: ComputerProvisionResult,
  error: WsRpcError,
});

export const WsComputerListWindowsRpc = Rpc.make(COMPUTER_WS_METHODS.listWindows, {
  payload: ComputerListWindowsInput,
  success: ComputerListWindowsResult,
  error: WsRpcError,
});

export const WsComputerGetStateRpc = Rpc.make(COMPUTER_WS_METHODS.getState, {
  payload: ComputerGetStateInput,
  success: ComputerState,
  error: WsRpcError,
});

export const WsComputerGetScreenSizeRpc = Rpc.make(COMPUTER_WS_METHODS.getScreenSize, {
  payload: ComputerGetScreenSizeInput,
  success: ComputerGetScreenSizeResult,
  error: WsRpcError,
});

export const WsComputerLaunchAppRpc = Rpc.make(COMPUTER_WS_METHODS.launchApp, {
  payload: ComputerLaunchAppInput,
  success: ComputerLaunchAppResult,
  error: WsRpcError,
});

export const WsComputerClickRpc = Rpc.make(COMPUTER_WS_METHODS.click, {
  payload: ComputerClickInput,
  success: ComputerActionResult,
  error: WsRpcError,
});

export const WsComputerDoubleClickRpc = Rpc.make(COMPUTER_WS_METHODS.doubleClick, {
  payload: ComputerDoubleClickInput,
  success: ComputerActionResult,
  error: WsRpcError,
});

export const WsComputerRightClickRpc = Rpc.make(COMPUTER_WS_METHODS.rightClick, {
  payload: ComputerRightClickInput,
  success: ComputerActionResult,
  error: WsRpcError,
});

export const WsComputerMoveCursorRpc = Rpc.make(COMPUTER_WS_METHODS.moveCursor, {
  payload: ComputerMoveCursorInput,
  success: ComputerActionResult,
  error: WsRpcError,
});

export const WsComputerDragRpc = Rpc.make(COMPUTER_WS_METHODS.drag, {
  payload: ComputerDragInput,
  success: ComputerActionResult,
  error: WsRpcError,
});

export const WsComputerScrollRpc = Rpc.make(COMPUTER_WS_METHODS.scroll, {
  payload: ComputerScrollInput,
  success: ComputerActionResult,
  error: WsRpcError,
});

export const WsComputerTypeTextRpc = Rpc.make(COMPUTER_WS_METHODS.typeText, {
  payload: ComputerTypeTextInput,
  success: ComputerActionResult,
  error: WsRpcError,
});

export const WsComputerPressKeyRpc = Rpc.make(COMPUTER_WS_METHODS.pressKey, {
  payload: ComputerPressKeyInput,
  success: ComputerActionResult,
  error: WsRpcError,
});

export const WsComputerHotkeyRpc = Rpc.make(COMPUTER_WS_METHODS.hotkey, {
  payload: ComputerHotkeyInput,
  success: ComputerActionResult,
  error: WsRpcError,
});

export const WsComputerSetValueRpc = Rpc.make(COMPUTER_WS_METHODS.setValue, {
  payload: ComputerSetValueInput,
  success: ComputerActionResult,
  error: WsRpcError,
});

export const WsComputerPerformActionRpc = Rpc.make(COMPUTER_WS_METHODS.performAction, {
  payload: ComputerPerformActionInput,
  success: ComputerActionResult,
  error: WsRpcError,
});

export const WsComputerSelectTextRpc = Rpc.make(COMPUTER_WS_METHODS.selectText, {
  payload: ComputerSelectTextInput,
  success: ComputerActionResult,
  error: WsRpcError,
});

export const WsComputerSetControlEnabledRpc = Rpc.make(COMPUTER_WS_METHODS.setControlEnabled, {
  payload: ComputerSetControlEnabledInput,
  success: ComputerControlEnabledResult,
  error: WsRpcError,
});

export const WsComputerGetThreadStateRpc = Rpc.make(COMPUTER_WS_METHODS.getThreadState, {
  payload: ComputerThreadInput,
  success: ThreadComputerState,
  error: WsRpcError,
});

export const WsComputerInputClickRpc = Rpc.make(COMPUTER_WS_METHODS.inputClick, {
  payload: ComputerInputClickInput,
  success: ComputerActionResult,
  error: WsRpcError,
});

export const WsComputerInputScrollRpc = Rpc.make(COMPUTER_WS_METHODS.inputScroll, {
  payload: ComputerInputScrollInput,
  success: ComputerActionResult,
  error: WsRpcError,
});

export const WsComputerInputKeyRpc = Rpc.make(COMPUTER_WS_METHODS.inputKey, {
  payload: ComputerInputKeyInput,
  success: ComputerActionResult,
  error: WsRpcError,
});

export const WsSubscribeComputerEventsRpc = Rpc.make(COMPUTER_WS_METHODS.subscribeEvents, {
  payload: Schema.Struct({}),
  success: ComputerEvent,
  error: WsRpcError,
  stream: true,
});

export const WsComputerRpcGroup = RpcGroup.make(
  WsComputerGetStatusRpc,
  WsComputerGetAuditHistoryRpc,
  WsComputerProvisionRpc,
  WsComputerListWindowsRpc,
  WsComputerGetStateRpc,
  WsComputerGetScreenSizeRpc,
  WsComputerLaunchAppRpc,
  WsComputerClickRpc,
  WsComputerDoubleClickRpc,
  WsComputerRightClickRpc,
  WsComputerMoveCursorRpc,
  WsComputerDragRpc,
  WsComputerScrollRpc,
  WsComputerTypeTextRpc,
  WsComputerPressKeyRpc,
  WsComputerHotkeyRpc,
  WsComputerSetValueRpc,
  WsComputerPerformActionRpc,
  WsComputerSelectTextRpc,
  WsComputerGetThreadStateRpc,
  WsComputerSetControlEnabledRpc,
  WsComputerInputClickRpc,
  WsComputerInputScrollRpc,
  WsComputerInputKeyRpc,
  WsSubscribeComputerEventsRpc,
);

export const WsShellOpenInEditorRpc = Rpc.make(WS_METHODS.shellOpenInEditor, {
  payload: OpenInEditorInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsGitStatusRpc = Rpc.make(WS_METHODS.gitStatus, {
  payload: GitStatusInput,
  success: GitStatusResult,
  error: WsRpcError,
});

export const WsGitGithubRepositoryRpc = Rpc.make(WS_METHODS.gitGithubRepository, {
  payload: GitHubRepositoryInput,
  success: GitHubRepositoryResult,
  error: WsRpcError,
});

export const WsGitReadWorkingTreeDiffRpc = Rpc.make(WS_METHODS.gitReadWorkingTreeDiff, {
  payload: GitReadWorkingTreeDiffInput,
  success: GitReadWorkingTreeDiffResult,
  error: WsRpcError,
});

export const WsGitBlameLineRpc = Rpc.make(WS_METHODS.gitBlameLine, {
  payload: GitBlameLineInput,
  success: GitBlameLineResult,
  error: WsRpcError,
});

export const WsGitReadFileAtRevRpc = Rpc.make(WS_METHODS.gitReadFileAtRev, {
  payload: GitReadFileAtRevInput,
  success: GitReadFileAtRevResult,
  error: WsRpcError,
});

export const WsGitWorkingTreeDiffStatsRpc = Rpc.make(WS_METHODS.gitWorkingTreeDiffStats, {
  payload: GitReadWorkingTreeDiffInput,
  success: GitWorkingTreeDiffStatsResult,
  error: WsRpcError,
});

export const WsGitSummarizeDiffRpc = Rpc.make(WS_METHODS.gitSummarizeDiff, {
  payload: GitSummarizeDiffInput,
  success: GitSummarizeDiffResult,
  error: WsRpcError,
});

export const WsGitPullRpc = Rpc.make(WS_METHODS.gitPull, {
  payload: GitPullInput,
  success: GitPullResult,
  error: WsRpcError,
});

export const WsGitRunStackedActionRpc = Rpc.make(WS_METHODS.gitRunStackedAction, {
  payload: GitRunStackedActionInput,
  success: GitActionProgressEvent,
  error: WsRpcError,
  stream: true,
});

export const WsGitResolvePullRequestRpc = Rpc.make(WS_METHODS.gitResolvePullRequest, {
  payload: GitPullRequestRefInput,
  success: GitResolvePullRequestResult,
  error: WsRpcError,
});

export const WsGitPullRequestSnapshotRpc = Rpc.make(WS_METHODS.gitPullRequestSnapshot, {
  payload: GitPullRequestSnapshotInput,
  success: GitPullRequestSnapshotResult,
  error: WsRpcError,
});

export const WsGitPreparePullRequestThreadRpc = Rpc.make(WS_METHODS.gitPreparePullRequestThread, {
  payload: GitPreparePullRequestThreadInput,
  success: GitPreparePullRequestThreadResult,
  error: WsRpcError,
});

const PullRequestsRpcError = Schema.Union([PullRequestsUnavailableError, WsRpcError]);

export const WsGitHubInboxListRpc = Rpc.make(WS_METHODS.githubInboxList, {
  payload: GitHubInboxListInput,
  success: GitHubInboxListResult,
  error: PullRequestsRpcError,
});

export const WsGitHubInboxIssueDetailRpc = Rpc.make(WS_METHODS.githubInboxIssueDetail, {
  payload: GitHubIssueDetailInput,
  success: GitHubIssueDetail,
  error: PullRequestsRpcError,
});

export const WsGitHubInboxIssueCommentRpc = Rpc.make(WS_METHODS.githubInboxIssueComment, {
  payload: GitHubIssueCommentInput,
  success: GitHubIssueCommentResult,
  error: PullRequestsRpcError,
});

export const WsPullRequestsDetailRpc = Rpc.make(WS_METHODS.pullRequestsDetail, {
  payload: PullRequestDetailInput,
  success: PullRequestDetail,
  error: PullRequestsRpcError,
});

export const WsPullRequestsDiffRpc = Rpc.make(WS_METHODS.pullRequestsDiff, {
  payload: PullRequestDetailInput,
  success: PullRequestDiffResult,
  error: PullRequestsRpcError,
});

export const WsPullRequestsActionRpc = Rpc.make(WS_METHODS.pullRequestsAction, {
  payload: PullRequestActionInput,
  success: PullRequestActionResult,
  error: PullRequestsRpcError,
});

export const WsPullRequestsCommentRpc = Rpc.make(WS_METHODS.pullRequestsComment, {
  payload: PullRequestCommentInput,
  success: PullRequestActionResult,
  error: PullRequestsRpcError,
});

export const WsPullRequestsEditTitleRpc = Rpc.make(WS_METHODS.pullRequestsEditTitle, {
  payload: PullRequestEditTitleInput,
  success: PullRequestActionResult,
  error: PullRequestsRpcError,
});

export const WsPullRequestsSetPinnedRpc = Rpc.make(WS_METHODS.pullRequestsSetPinned, {
  payload: PullRequestSetPinnedInput,
  success: PullRequestSetPinnedResult,
  error: WsRpcError,
});

export const WsPullRequestsGetAutoFixRpc = Rpc.make(WS_METHODS.pullRequestsGetAutoFix, {
  payload: PullRequestAutoFixGetInput,
  success: PullRequestAutoFixListResult,
  error: WsRpcError,
});

export const WsPullRequestsSetAutoFixRpc = Rpc.make(WS_METHODS.pullRequestsSetAutoFix, {
  payload: PullRequestAutoFixSetInput,
  success: PullRequestAutoFixResult,
  error: WsRpcError,
});

export const WsGitListBranchesRpc = Rpc.make(WS_METHODS.gitListBranches, {
  payload: GitListBranchesInput,
  success: GitListBranchesResult,
  error: WsRpcError,
});

export const WsGitRefineBranchMergeStatesRpc = Rpc.make(WS_METHODS.gitRefineBranchMergeStates, {
  payload: GitRefineBranchMergeStatesInput,
  success: GitRefineBranchMergeStatesResult,
  error: WsRpcError,
});

export const WsGitListRecentCommitsRpc = Rpc.make(WS_METHODS.gitListRecentCommits, {
  payload: GitListRecentCommitsInput,
  success: GitListRecentCommitsResult,
  error: WsRpcError,
});

export const WsGitListCommitHistoryRpc = Rpc.make(WS_METHODS.gitListCommitHistory, {
  payload: GitListCommitHistoryInput,
  success: GitListCommitHistoryResult,
  error: WsRpcError,
});

export const WsGitReadCommitDiffRpc = Rpc.make(WS_METHODS.gitReadCommitDiff, {
  payload: GitReadCommitDiffInput,
  success: GitReadCommitDiffResult,
  error: WsRpcError,
});

export const WsGitCheckoutRemoteBranchRpc = Rpc.make(WS_METHODS.gitCheckoutRemoteBranch, {
  payload: GitCheckoutRemoteBranchInput,
  success: GitCheckoutRemoteBranchResult,
  error: WsRpcError,
});

export const WsGitFetchRpc = Rpc.make(WS_METHODS.gitFetch, {
  payload: GitFetchInput,
  success: GitFetchResult,
  error: WsRpcError,
});

export const WsGitCheckoutCommitRpc = Rpc.make(WS_METHODS.gitCheckoutCommit, {
  payload: GitCheckoutCommitInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsGitCherryPickCommitRpc = Rpc.make(WS_METHODS.gitCherryPickCommit, {
  payload: GitCherryPickCommitInput,
  success: GitCommitActionResult,
  error: WsRpcError,
});

export const WsGitRevertCommitRpc = Rpc.make(WS_METHODS.gitRevertCommit, {
  payload: GitRevertCommitInput,
  success: GitCommitActionResult,
  error: WsRpcError,
});

export const WsGitCreateTagRpc = Rpc.make(WS_METHODS.gitCreateTag, {
  payload: GitCreateTagInput,
  success: GitCreateTagResult,
  error: WsRpcError,
});

export const WsGitDeleteBranchRefRpc = Rpc.make(WS_METHODS.gitDeleteBranchRef, {
  payload: GitDeleteBranchRefInput,
  success: GitDeleteRefResult,
  error: WsRpcError,
});

export const WsGitDeleteTagRefRpc = Rpc.make(WS_METHODS.gitDeleteTagRef, {
  payload: GitDeleteTagRefInput,
  success: GitDeleteRefResult,
  error: WsRpcError,
});

export const WsGitCreateWorktreeRpc = Rpc.make(WS_METHODS.gitCreateWorktree, {
  payload: GitCreateWorktreeInput,
  success: GitCreateWorktreeResult,
  error: WsRpcError,
});

export const WsGitCreateDetachedWorktreeRpc = Rpc.make(WS_METHODS.gitCreateDetachedWorktree, {
  payload: GitCreateDetachedWorktreeInput,
  success: GitWorktreeSetupProgressEvent,
  error: WsRpcError,
  stream: true,
});

export const WsGitRemoveWorktreeRpc = Rpc.make(WS_METHODS.gitRemoveWorktree, {
  payload: GitRemoveWorktreeInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsGitRunWorktreeSetupRpc = Rpc.make(WS_METHODS.gitRunWorktreeSetup, {
  payload: GitRunWorktreeSetupInput,
  success: GitRunWorktreeSetupResult,
  error: WsRpcError,
});

export const WsGitCreateBranchRpc = Rpc.make(WS_METHODS.gitCreateBranch, {
  payload: GitCreateBranchInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsGitCheckoutRpc = Rpc.make(WS_METHODS.gitCheckout, {
  payload: GitCheckoutInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsGitStashAndCheckoutRpc = Rpc.make(WS_METHODS.gitStashAndCheckout, {
  payload: GitStashAndCheckoutInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsGitStashDropRpc = Rpc.make(WS_METHODS.gitStashDrop, {
  payload: GitStashDropInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsGitStashInfoRpc = Rpc.make(WS_METHODS.gitStashInfo, {
  payload: GitStashInfoInput,
  success: GitStashInfoResult,
  error: WsRpcError,
});

export const WsGitStashCreateRpc = Rpc.make(WS_METHODS.gitStashCreate, {
  payload: GitStashCreateInput,
  success: GitStashCreateResult,
  error: WsRpcError,
});

export const WsGitStashListRpc = Rpc.make(WS_METHODS.gitStashList, {
  payload: GitStashListInput,
  success: GitStashListResult,
  error: WsRpcError,
});

export const WsGitStashApplyRpc = Rpc.make(WS_METHODS.gitStashApply, {
  payload: GitStashApplyInput,
  success: GitStashApplyResult,
  error: WsRpcError,
});

export const WsGitRemoveIndexLockRpc = Rpc.make(WS_METHODS.gitRemoveIndexLock, {
  payload: GitRemoveIndexLockInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsGitInitRpc = Rpc.make(WS_METHODS.gitInit, {
  payload: GitInitInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsGitStageFilesRpc = Rpc.make(WS_METHODS.gitStageFiles, {
  payload: GitStageFilesInput,
  success: GitStageFilesResult,
  error: WsRpcError,
});

export const WsGitUnstageFilesRpc = Rpc.make(WS_METHODS.gitUnstageFiles, {
  payload: GitUnstageFilesInput,
  success: GitUnstageFilesResult,
  error: WsRpcError,
});

export const WsGitDiscardFilesRpc = Rpc.make(WS_METHODS.gitDiscardFiles, {
  payload: GitDiscardFilesInput,
  success: GitDiscardFilesResult,
  error: WsRpcError,
});

export const WsGitHandoffThreadRpc = Rpc.make(WS_METHODS.gitHandoffThread, {
  payload: GitHandoffThreadInput,
  success: GitHandoffThreadResult,
  error: WsRpcError,
});

export const WsGitPushBranchRpc = Rpc.make(WS_METHODS.gitPushBranch, {
  payload: GitPushBranchInput,
  success: GitBranchActionResult,
  error: WsRpcError,
});

export const WsGitPullBranchRpc = Rpc.make(WS_METHODS.gitPullBranch, {
  payload: GitPullBranchInput,
  success: GitPullResult,
  error: WsRpcError,
});

export const WsGitMergeBranchRpc = Rpc.make(WS_METHODS.gitMergeBranch, {
  payload: GitMergeBranchInput,
  success: GitBranchActionResult,
  error: WsRpcError,
});

export const WsGitRebaseBranchRpc = Rpc.make(WS_METHODS.gitRebaseBranch, {
  payload: GitRebaseBranchInput,
  success: GitBranchActionResult,
  error: WsRpcError,
});

export const WsTerminalOpenRpc = Rpc.make(WS_METHODS.terminalOpen, {
  payload: TerminalOpenInput,
  success: TerminalSessionSnapshot,
  error: WsRpcError,
});

export const WsTerminalWriteRpc = Rpc.make(WS_METHODS.terminalWrite, {
  payload: TerminalWriteInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsTerminalAckOutputRpc = Rpc.make(WS_METHODS.terminalAckOutput, {
  payload: TerminalAckOutputInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsTerminalResizeRpc = Rpc.make(WS_METHODS.terminalResize, {
  payload: TerminalResizeInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsTerminalClearRpc = Rpc.make(WS_METHODS.terminalClear, {
  payload: TerminalClearInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsTerminalRestartRpc = Rpc.make(WS_METHODS.terminalRestart, {
  payload: TerminalRestartInput,
  success: TerminalSessionSnapshot,
  error: WsRpcError,
});

export const WsTerminalCloseRpc = Rpc.make(WS_METHODS.terminalClose, {
  payload: TerminalCloseInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsSubscribeTerminalEventsRpc = Rpc.make(WS_METHODS.subscribeTerminalEvents, {
  payload: Schema.Struct({}),
  success: TerminalEvent,
  error: WsRpcError,
  stream: true,
});

export const WsServerGetRuntimeStatusRpc = Rpc.make(WS_METHODS.serverGetRuntimeStatus, {
  payload: Schema.Struct({}),
  success: ServerRuntimeStatus,
  error: WsRpcError,
});

export const WsServerGetConfigRpc = Rpc.make(WS_METHODS.serverGetConfig, {
  payload: Schema.Struct({}),
  success: ServerConfig,
  error: WsRpcError,
});

export const WsServerGetEnvironmentRpc = Rpc.make(WS_METHODS.serverGetEnvironment, {
  payload: Schema.Struct({}),
  success: ServerGetEnvironmentResult,
  error: WsRpcError,
});

export const WsServerDesktopUpdateStatusRpc = Rpc.make(WS_METHODS.serverDesktopUpdateStatus, {
  payload: Schema.Struct({}),
  success: ServerDesktopUpdateStatus,
  error: WsRpcError,
});

export const WsServerDesktopUpdateRpc = Rpc.make(WS_METHODS.serverDesktopUpdate, {
  payload: ServerDesktopUpdateInput,
  success: ServerDesktopUpdateResult,
  error: WsRpcError,
});

export const WsServerGetSettingsRpc = Rpc.make(WS_METHODS.serverGetSettings, {
  payload: Schema.Struct({}),
  success: ServerGetSettingsResult,
  error: WsRpcError,
});

export const WsServerUpdateSettingsRpc = Rpc.make(WS_METHODS.serverUpdateSettings, {
  payload: ServerUpdateSettingsInput,
  success: ServerUpdateSettingsResult,
  error: WsRpcError,
});

export const WsServerRefreshProvidersRpc = Rpc.make(WS_METHODS.serverRefreshProviders, {
  payload: Schema.Struct({}),
  success: ServerRefreshProvidersResult,
  error: WsRpcError,
});

export const WsServerUpdateProviderRpc = Rpc.make(WS_METHODS.serverUpdateProvider, {
  payload: ServerProviderUpdateInput,
  success: ServerProviderUpdateResult,
  error: ServerProviderUpdateError,
});

export const WsServerListExternalMcpIntegrationsRpc = Rpc.make(
  WS_METHODS.serverListExternalMcpIntegrations,
  {
    payload: Schema.Struct({}),
    success: Schema.Array(ExternalMcpIntegration),
    error: WsRpcError,
  },
);

export const WsServerCreateExternalMcpIntegrationRpc = Rpc.make(
  WS_METHODS.serverCreateExternalMcpIntegration,
  {
    payload: ExternalMcpCreateIntegrationInput,
    success: ExternalMcpCreateIntegrationResult,
    error: WsRpcError,
  },
);

export const WsServerRevokeExternalMcpIntegrationRpc = Rpc.make(
  WS_METHODS.serverRevokeExternalMcpIntegration,
  {
    payload: ExternalMcpRevokeIntegrationInput,
    success: Schema.Struct({ revoked: Schema.Boolean }),
    error: WsRpcError,
  },
);

export const WsServerRefreshExternalMcpPairingRpc = Rpc.make(
  WS_METHODS.serverRefreshExternalMcpPairing,
  {
    payload: ExternalMcpRefreshPairingInput,
    success: ExternalMcpCreateIntegrationResult,
    error: WsRpcError,
  },
);

export const WsServerListMcpConnectorsRpc = Rpc.make(WS_METHODS.serverListMcpConnectors, {
  payload: Schema.Struct({}),
  success: Schema.Array(McpConnector),
  error: WsRpcError,
});

export const WsServerListMcpConnectorProposalsRpc = Rpc.make(
  WS_METHODS.serverListMcpConnectorProposals,
  {
    payload: Schema.Struct({}),
    success: Schema.Array(McpConnectorProposal),
    error: WsRpcError,
  },
);
export const WsServerResolveMcpConnectorProposalRpc = Rpc.make(
  WS_METHODS.serverResolveMcpConnectorProposal,
  {
    payload: McpConnectorResolveProposalInput,
    success: McpConnectorResolveProposalResult,
    error: WsRpcError,
  },
);
export const WsServerGetMcpConnectorProposalRpc = Rpc.make(
  WS_METHODS.serverGetMcpConnectorProposal,
  {
    payload: McpConnectorGetProposalInput,
    success: Schema.NullOr(McpConnectorPairedProposal),
    error: WsRpcError,
  },
);
export const WsServerCompleteMcpConnectorAuthorizationRpc = Rpc.make(
  WS_METHODS.serverCompleteMcpConnectorAuthorization,
  {
    payload: McpConnectorCompleteAuthorizationInput,
    success: McpConnectorCompleteAuthorizationResult,
    error: WsRpcError,
  },
);

export const WsServerConnectMcpConnectorRpc = Rpc.make(WS_METHODS.serverConnectMcpConnector, {
  payload: McpConnectorConnectRequest,
  success: McpConnectorConnectResult,
  error: WsRpcError,
});

export const WsServerDisconnectMcpConnectorRpc = Rpc.make(WS_METHODS.serverDisconnectMcpConnector, {
  payload: McpConnectorDisconnectInput,
  success: McpConnectorDisconnectResult,
  error: WsRpcError,
});

export const WsServerGetMcpConnectorSetupRpc = Rpc.make(WS_METHODS.serverGetMcpConnectorSetup, {
  payload: Schema.Struct({}),
  success: McpConnectorSetup,
  error: WsRpcError,
});

export const WsServerListWorktreesRpc = Rpc.make(WS_METHODS.serverListWorktrees, {
  payload: Schema.Struct({}),
  success: ServerListWorktreesResult,
  error: WsRpcError,
});

export const WsServerGetStorageUsageRpc = Rpc.make(WS_METHODS.serverGetStorageUsage, {
  payload: ServerGetStorageUsageInput,
  success: ServerStorageUsage,
  error: WsRpcError,
});

export const WsServerGetWorktreeFoldersRpc = Rpc.make(WS_METHODS.serverGetWorktreeFolders, {
  payload: ServerGetWorktreeFoldersInput,
  success: ServerWorktreeFolders,
  error: WsRpcError,
});

export const WsServerCleanStorageRpc = Rpc.make(WS_METHODS.serverCleanStorage, {
  payload: ServerCleanStorageInput,
  success: ServerStorageUsage,
  error: WsRpcError,
});

export const WsServerPreviewWebsiteRpc = Rpc.make(WS_METHODS.serverPreviewWebsite, {
  payload: ServerPreviewWebsiteInput,
  success: ServerPreviewWebsiteResult,
  error: WsRpcError,
});

export const WsServerListLocalServersRpc = Rpc.make(WS_METHODS.serverListLocalServers, {
  payload: Schema.Struct({}),
  success: ServerListLocalServersResult,
  error: WsRpcError,
});

export const WsServerStopLocalServerRpc = Rpc.make(WS_METHODS.serverStopLocalServer, {
  payload: ServerStopLocalServerInput,
  success: ServerStopLocalServerResult,
  error: WsRpcError,
});

export const WsServerGetProviderUsageSnapshotRpc = Rpc.make(
  WS_METHODS.serverGetProviderUsageSnapshot,
  {
    payload: ServerGetProviderUsageSnapshotInput,
    success: ServerGetProviderUsageSnapshotResult,
    error: WsRpcError,
  },
);

export const WsServerListProviderUsageRpc = Rpc.make(WS_METHODS.serverListProviderUsage, {
  payload: ServerListProviderUsageInput,
  success: ServerListProviderUsageResult,
  error: WsRpcError,
});

export const WsServerConsumeCodexResetCreditRpc = Rpc.make(
  WS_METHODS.serverConsumeCodexResetCredit,
  {
    payload: ServerConsumeCodexResetCreditInput,
    success: ServerConsumeCodexResetCreditResult,
    error: WsRpcError,
  },
);

export const WsStatsGetProfileStatsRpc = Rpc.make(WS_METHODS.statsGetProfileStats, {
  payload: StatsGetProfileStatsInput,
  success: StatsGetProfileStatsResult,
  error: WsRpcError,
});

export const WsStatsGetProfileTokenStatsRpc = Rpc.make(WS_METHODS.statsGetProfileTokenStats, {
  payload: StatsGetProfileTokenStatsInput,
  success: StatsGetProfileTokenStatsResult,
  error: WsRpcError,
});

export const WsStatsGetRecapRpc = Rpc.make(WS_METHODS.statsGetRecap, {
  payload: StatsGetRecapInput,
  success: StatsGetRecapResult,
  error: WsRpcError,
});

export const WsStatsGetUsageAnalyticsRpc = Rpc.make(WS_METHODS.statsGetUsageAnalytics, {
  payload: StatsGetUsageAnalyticsInput,
  success: StatsGetUsageAnalyticsResult,
  error: WsRpcError,
});

export const WsServerGetDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerDiagnosticsResult,
  error: WsRpcError,
});

export const WsServerReadThreadDiagnosticsRpc = Rpc.make(WS_METHODS.serverReadThreadDiagnostics, {
  payload: ServerReadThreadDiagnosticsInput,
  success: ServerReadThreadDiagnosticsResult,
  error: WsRpcError,
});

export const WsServerPrewarmVoiceRpc = Rpc.make(WS_METHODS.serverPrewarmVoice, {
  payload: ServerVoicePrewarmInput,
  success: ServerVoicePrewarmResult,
  error: WsRpcError,
});

export const WsServerTranscribeVoiceRpc = Rpc.make(WS_METHODS.serverTranscribeVoice, {
  payload: ServerVoiceTranscriptionInput,
  success: ServerVoiceTranscriptionResult,
  error: WsRpcError,
});

export const WsServerGenerateThreadRecapRpc = Rpc.make(WS_METHODS.serverGenerateThreadRecap, {
  payload: ServerGenerateThreadRecapInput,
  success: ServerGenerateThreadRecapResult,
  error: WsRpcError,
});

export const WsServerGenerateComposerPredictionRpc = Rpc.make(
  WS_METHODS.serverGenerateComposerPrediction,
  {
    payload: ServerGenerateComposerPredictionInput,
    success: ServerGenerateComposerPredictionResult,
    error: WsRpcError,
  },
);

export const WsServerGenerateAutomationIntentRpc = Rpc.make(
  WS_METHODS.serverGenerateAutomationIntent,
  {
    payload: ServerGenerateAutomationIntentInput,
    success: ServerGenerateAutomationIntentResult,
    error: WsRpcError,
  },
);

export const WsServerUpsertKeybindingRpc = Rpc.make(WS_METHODS.serverUpsertKeybinding, {
  payload: ServerUpsertKeybindingInput,
  success: ServerUpsertKeybindingResult,
  error: WsRpcError,
});

export const WsServerEditKeybindingsRpc = Rpc.make(WS_METHODS.serverEditKeybindings, {
  payload: ServerEditKeybindingsInput,
  success: ServerEditKeybindingsResult,
  error: WsRpcError,
});

export const WsSubscribeServerLifecycleRpc = Rpc.make(WS_METHODS.subscribeServerLifecycle, {
  payload: Schema.Struct({}),
  success: ServerLifecycleStreamEvent,
  error: WsRpcError,
  stream: true,
});

export const WsSubscribeServerConfigRpc = Rpc.make(WS_METHODS.subscribeServerConfig, {
  payload: Schema.Struct({
    includeInitialSettings: Schema.optional(Schema.Boolean),
  }),
  success: ServerConfigStreamEvent,
  error: WsRpcError,
  stream: true,
});

export const WsSubscribeServerProviderStatusesRpc = Rpc.make(
  WS_METHODS.subscribeServerProviderStatuses,
  {
    payload: Schema.Struct({}),
    success: ServerRefreshProvidersResult,
    error: WsRpcError,
    stream: true,
  },
);

export const WsSubscribeServerSettingsRpc = Rpc.make(WS_METHODS.subscribeServerSettings, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ settings: ServerGetSettingsResult }),
  error: WsRpcError,
  stream: true,
});

export const WsSubscribeServerKeepAwakeRpc = Rpc.make(WS_METHODS.subscribeServerKeepAwake, {
  payload: Schema.Struct({}),
  success: ServerKeepAwakeUpdatedPayload,
  error: WsRpcError,
  stream: true,
});

export const WsProviderGetComposerCapabilitiesRpc = Rpc.make(
  WS_METHODS.providerGetComposerCapabilities,
  {
    payload: ProviderGetComposerCapabilitiesInput,
    success: ProviderComposerCapabilities,
    error: WsRpcError,
  },
);

export const WsProviderCompactThreadRpc = Rpc.make(WS_METHODS.providerCompactThread, {
  payload: ProviderCompactThreadInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsProviderPrewarmThreadRpc = Rpc.make(WS_METHODS.providerPrewarmThread, {
  payload: ProviderPrewarmThreadInput,
  success: ProviderPrewarmThreadResult,
  error: WsRpcError,
});

export const WsProviderListCommandsRpc = Rpc.make(WS_METHODS.providerListCommands, {
  payload: ProviderListCommandsInput,
  success: ProviderListCommandsResult,
  error: WsRpcError,
});

export const WsProviderListSkillsRpc = Rpc.make(WS_METHODS.providerListSkills, {
  payload: ProviderListSkillsInput,
  success: ProviderListSkillsResult,
  error: WsRpcError,
});

export const WsProviderListSkillsCatalogRpc = Rpc.make(WS_METHODS.providerListSkillsCatalog, {
  payload: ProviderSkillsCatalogInput,
  success: ProviderSkillsCatalogResult,
  error: WsRpcError,
});

export const WsProviderListPluginsRpc = Rpc.make(WS_METHODS.providerListPlugins, {
  payload: ProviderListPluginsInput,
  success: ProviderListPluginsResult,
  error: WsRpcError,
});

export const WsProviderReadPluginRpc = Rpc.make(WS_METHODS.providerReadPlugin, {
  payload: ProviderReadPluginInput,
  success: ProviderReadPluginResult,
  error: WsRpcError,
});

export const WsProviderListModelsRpc = Rpc.make(WS_METHODS.providerListModels, {
  payload: ProviderListModelsInput,
  success: ProviderListModelsResult,
  error: WsRpcError,
});

export const WsProviderListAgentsRpc = Rpc.make(WS_METHODS.providerListAgents, {
  payload: ProviderListAgentsInput,
  success: ProviderListAgentsResult,
  error: WsRpcError,
});

export const WsAccountStatusRpc = Rpc.make(WS_METHODS.accountStatus, {
  payload: Schema.Struct({}),
  success: AccountStatus,
  error: WsRpcError,
});

export const WsAccountRecordOpeningRpc = Rpc.make(WS_METHODS.accountRecordOpening, {
  payload: Schema.Struct({}),
  success: Schema.Void,
  error: WsRpcError,
});

export const WsAccountBillingStatusRpc = Rpc.make(WS_METHODS.accountBillingStatus, {
  payload: Schema.Struct({}),
  success: AccountBillingStatus,
  error: WsRpcError,
});
export const WsAccountBillingCheckoutRpc = Rpc.make(WS_METHODS.accountBillingCheckout, {
  payload: AccountBillingCheckoutRequest,
  success: AccountBillingRedirect,
  error: WsRpcError,
});
export const WsAccountBillingPortalRpc = Rpc.make(WS_METHODS.accountBillingPortal, {
  payload: Schema.Struct({}),
  success: AccountBillingRedirect,
  error: WsRpcError,
});

export const WsAccountSendOtpRpc = Rpc.make(WS_METHODS.accountSendOtp, {
  payload: AccountSendOtpInput,
  success: AccountSendOtpResult,
  error: WsRpcError,
});

/** The payload is a credential: transport-level request tracing must never log it. */
export const WsAccountAuthenticateOtpRpc = Rpc.make(WS_METHODS.accountAuthenticateOtp, {
  payload: AccountAuthenticateOtpInput,
  success: AccountStatus,
  error: WsRpcError,
});

/** The payload is a secret pair: same no-logging rule as the OTP RPC. */
export const WsAccountBeginSsoRpc = Rpc.make(WS_METHODS.accountBeginSso, {
  payload: AccountBeginSsoInput,
  success: AccountBeginSsoResult,
  error: WsRpcError,
});

/** Waits on the loopback browser callback for the attempt's lifetime, so clients must not apply their usual RPC timeout. */
export const WsAccountCompleteSsoRpc = Rpc.make(WS_METHODS.accountCompleteSso, {
  payload: AccountCompleteSsoInput,
  success: AccountStatus,
  error: WsRpcError,
});

export const WsAccountCancelSsoRpc = Rpc.make(WS_METHODS.accountCancelSso, {
  payload: AccountCompleteSsoInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsAccountUsageSummaryRpc = Rpc.make(WS_METHODS.accountUsageSummary, {
  payload: AccountUsageSummaryInput,
  success: UsageSummary,
  error: WsRpcError,
});

export const WsAccountSaveInboxRecapRpc = Rpc.make(WS_METHODS.accountSaveInboxRecap, {
  payload: AccountSaveInboxRecapInput,
  success: SavedInboxRecap,
  error: WsRpcError,
});
export const WsAccountListInboxRecapsRpc = Rpc.make(WS_METHODS.accountListInboxRecaps, {
  payload: ListSavedInboxRecapsInput,
  success: ListSavedInboxRecapsResponse,
  error: WsRpcError,
});
export const WsAccountDeleteInboxRecapRpc = Rpc.make(WS_METHODS.accountDeleteInboxRecap, {
  payload: SavedInboxRecapIdInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsAccountUpdateProfileRpc = Rpc.make(WS_METHODS.accountUpdateProfile, {
  payload: AccountUpdateProfileInput,
  success: AccountMe,
  error: WsRpcError,
});

export const WsAccountUploadAvatarRpc = Rpc.make(WS_METHODS.accountUploadAvatar, {
  payload: AccountUploadAvatarInput,
  success: AccountMe,
  error: WsRpcError,
});

export const WsAccountDeleteAvatarRpc = Rpc.make(WS_METHODS.accountDeleteAvatar, {
  payload: Schema.Struct({}),
  success: AccountMe,
  error: WsRpcError,
});

export const WsAccountDeleteRpc = Rpc.make(WS_METHODS.accountDelete, {
  payload: AccountDeleteInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsAccountSignOutRpc = Rpc.make(WS_METHODS.accountSignOut, {
  payload: Schema.Struct({}),
  success: Schema.Void,
  error: WsRpcError,
});

export const WsAccountOpenVerificationUrlRpc = Rpc.make(WS_METHODS.accountOpenVerificationUrl, {
  payload: AccountOpenVerificationUrlInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsHostsListRpc = Rpc.make(WS_METHODS.hostsList, {
  payload: Schema.Struct({}),
  success: ListHostsResponse,
  error: WsRpcError,
});

export const WsHostsUpdateRpc = Rpc.make(WS_METHODS.hostsUpdate, {
  payload: HostsUpdateInput,
  success: AccountHost,
  error: WsRpcError,
});

export const WsHostsDeleteRpc = Rpc.make(WS_METHODS.hostsDelete, {
  payload: HostsHostInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsHostsListDevicesRpc = Rpc.make(WS_METHODS.hostsListDevices, {
  payload: Schema.Struct({}),
  success: ListDevicesResponse,
  error: WsRpcError,
});

export const WsHostsRevokeDeviceRpc = Rpc.make(WS_METHODS.hostsRevokeDevice, {
  payload: HostsRevokeDeviceInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsHostsApproveDeviceLinkRpc = Rpc.make(WS_METHODS.hostsApproveDeviceLink, {
  payload: LinkDeviceApproveRequest,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsHostsRequestGrantRpc = Rpc.make(WS_METHODS.hostsRequestGrant, {
  payload: HostsHostInput,
  success: GrantResponse,
  error: WsRpcError,
});

export const WsHostsEnrollmentRpc = Rpc.make(WS_METHODS.hostsEnrollment, {
  payload: Schema.Struct({}),
  success: HostsEnrollmentResult,
  error: WsRpcError,
});

export const WsHostsUnlinkLocalHostRpc = Rpc.make(WS_METHODS.hostsUnlinkLocalHost, {
  payload: Schema.Struct({}),
  success: Schema.Void,
  error: WsRpcError,
});

export const WsHostsListSessionsRpc = Rpc.make(WS_METHODS.hostsListSessions, {
  payload: Schema.Struct({}),
  success: ListHostSessionsResponse,
  error: WsRpcError,
});

export const WsHostsEndSessionRpc = Rpc.make(WS_METHODS.hostsEndSession, {
  payload: EndHostSessionInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsHostsBeginSyncKeyPairingRpc = Rpc.make(WS_METHODS.hostsBeginSyncKeyPairing, {
  payload: Schema.Struct({}),
  success: SyncKeyPairingRequest,
  error: WsRpcError,
});

export const WsHostsOfferSyncKeyRpc = Rpc.make(WS_METHODS.hostsOfferSyncKey, {
  payload: SyncKeyPairingRequest,
  success: SyncKeyPairingCode,
  error: WsRpcError,
});

export const WsHostsReceiveSyncKeyRpc = Rpc.make(WS_METHODS.hostsReceiveSyncKey, {
  payload: Schema.Struct({}),
  success: SyncKeyPairingCode,
  error: WsRpcError,
});

export const WsHostsConfirmSyncKeyRpc = Rpc.make(WS_METHODS.hostsConfirmSyncKey, {
  payload: ConfirmSyncKeyPairingRequest,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsHostsRemoteAccessRpc = Rpc.make(WS_METHODS.hostsRemoteAccess, {
  payload: RemoteAccessInput,
  success: RemoteAccessResult,
  error: WsRpcError,
});

export const WsHostsConnectRpc = Rpc.make(WS_METHODS.hostsConnect, {
  payload: HostsConnectInput,
  success: HostConnection,
  error: WsRpcError,
});

export const WsHostsDisconnectRpc = Rpc.make(WS_METHODS.hostsDisconnect, {
  payload: HostsDisconnectInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsHostsListConnectionsRpc = Rpc.make(WS_METHODS.hostsListConnections, {
  payload: Schema.Struct({}),
  success: ListHostConnectionsResponse,
  error: WsRpcError,
});

export const WsAutomationListRpc = Rpc.make(WS_METHODS.automationList, {
  payload: AutomationListInput,
  success: AutomationListResult,
  error: WsRpcError,
});

export const WsAutomationGetMemoryRpc = Rpc.make(WS_METHODS.automationGetMemory, {
  payload: AutomationGetMemoryInput,
  success: Schema.NullOr(AutomationMemory),
  error: WsRpcError,
});

export const WsAutomationCreateRpc = Rpc.make(WS_METHODS.automationCreate, {
  payload: AutomationCreateInput,
  success: AutomationDefinition,
  error: WsRpcError,
});

export const WsAutomationUpdateRpc = Rpc.make(WS_METHODS.automationUpdate, {
  payload: AutomationUpdateInput,
  success: AutomationDefinition,
  error: WsRpcError,
});

export const WsAutomationDeleteRpc = Rpc.make(WS_METHODS.automationDelete, {
  payload: AutomationDeleteInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsAutomationRunNowRpc = Rpc.make(WS_METHODS.automationRunNow, {
  payload: AutomationRunNowInput,
  success: AutomationRunNowResult,
  error: WsRpcError,
});

export const WsAutomationCancelRunRpc = Rpc.make(WS_METHODS.automationCancelRun, {
  payload: AutomationCancelRunInput,
  success: AutomationCancelRunResult,
  error: WsRpcError,
});

export const WsAutomationMarkRunReadRpc = Rpc.make(WS_METHODS.automationMarkRunRead, {
  payload: AutomationMarkRunReadInput,
  success: AutomationRunActionResult,
  error: WsRpcError,
});

export const WsAutomationArchiveRunRpc = Rpc.make(WS_METHODS.automationArchiveRun, {
  payload: AutomationArchiveRunInput,
  success: AutomationRunActionResult,
  error: WsRpcError,
});

export const WsAutomationResolveProposalRpc = Rpc.make(WS_METHODS.automationResolveProposal, {
  payload: AutomationResolveProposalInput,
  success: AutomationResolveProposalResult,
  error: WsRpcError,
});

export const WsSubscribeAutomationEventsRpc = Rpc.make(WS_METHODS.subscribeAutomationEvents, {
  payload: Schema.Struct({}),
  success: AutomationStreamEvent,
  error: WsRpcError,
  stream: true,
});

export const WsSubscribeCanvasEventsRpc = Rpc.make(WS_METHODS.subscribeCanvasEvents, {
  payload: Schema.Struct({}),
  success: CanvasStreamEvent,
  error: WsRpcError,
  stream: true,
});
export const WsCanvasListRpc = Rpc.make(WS_METHODS.canvasList, {
  payload: CanvasListInput,
  success: CanvasListResult,
  error: WsRpcError,
});
export const WsCanvasGetRpc = Rpc.make(WS_METHODS.canvasGet, {
  payload: CanvasWorkInput,
  success: CanvasWork,
  error: WsRpcError,
});
export const WsCanvasGetAssetRpc = Rpc.make(WS_METHODS.canvasGetAsset, {
  payload: CanvasAssetInput,
  success: CanvasAssetData,
  error: WsRpcError,
});
export const WsCanvasCopyAssetsRpc = Rpc.make(WS_METHODS.canvasCopyAssets, {
  payload: CanvasCopyAssetsInput,
  success: CanvasCopyAssetsResult,
  error: WsRpcError,
});
export const WsCanvasCreateRpc = Rpc.make(WS_METHODS.canvasCreate, {
  payload: CanvasCreateInput,
  success: CanvasWork,
  error: WsRpcError,
});
export const WsCanvasCreateFolderRpc = Rpc.make(WS_METHODS.canvasCreateFolder, {
  payload: CanvasCreateInput,
  success: CanvasFolder,
  error: WsRpcError,
});
export const WsCanvasUpdateRpc = Rpc.make(WS_METHODS.canvasUpdate, {
  payload: CanvasResourceUpdateInput,
  success: CanvasResource,
  error: WsRpcError,
});
export const WsCanvasDuplicateRpc = Rpc.make(WS_METHODS.canvasDuplicate, {
  payload: CanvasDuplicateInput,
  success: CanvasWork,
  error: WsRpcError,
});
export const WsCanvasChangePagesRpc = Rpc.make(WS_METHODS.canvasChangePages, {
  payload: CanvasPageChangeInput,
  success: CanvasWork,
  error: WsRpcError,
});
export const WsCanvasBindChatRpc = Rpc.make(WS_METHODS.canvasBindChat, {
  payload: CanvasBindChatInput,
  success: CanvasWork,
  error: WsRpcError,
});
export const WsCanvasLayoutRpc = Rpc.make(WS_METHODS.canvasLayout, {
  payload: CanvasPageLayoutInput,
  success: CanvasWork,
  error: WsRpcError,
});

export const WsCanvasEditLayersRpc = Rpc.make(WS_METHODS.canvasEditLayers, {
  payload: CanvasEditLayersInput,
  success: CanvasEditResult,
  error: WsRpcError,
});
export const WsCanvasRestoreFramesRpc = Rpc.make(WS_METHODS.canvasRestoreFrames, {
  payload: CanvasRestoreFramesInput,
  success: CanvasWork,
  error: WsRpcError,
});
export const WsCanvasChangeCommentsRpc = Rpc.make(WS_METHODS.canvasChangeComments, {
  payload: CanvasCommentChangeInput,
  success: CanvasWork,
  error: WsRpcError,
});
export const WsCanvasImportImageRpc = Rpc.make(WS_METHODS.canvasImportImage, {
  payload: CanvasImportImageInput,
  success: CanvasWork,
  error: WsRpcError,
});
export const WsCanvasFontCatalogRpc = Rpc.make(WS_METHODS.canvasFontCatalog, {
  payload: Schema.Struct({}),
  success: CanvasFontCatalog,
  error: WsRpcError,
});
export const WsCanvasAddFontRpc = Rpc.make(WS_METHODS.canvasAddFont, {
  payload: CanvasAddFontInput,
  success: CanvasWork,
  error: WsRpcError,
});
export const WsCanvasTurnActivityRpc = Rpc.make(WS_METHODS.canvasTurnActivity, {
  payload: CanvasTurnActivityInput,
  success: CanvasTurnActivityResult,
  error: WsRpcError,
});
export const WsCanvasRestoreTurnRpc = Rpc.make(WS_METHODS.canvasRestoreTurn, {
  payload: CanvasRestoreTurnInput,
  success: CanvasWork,
  error: WsRpcError,
});
export const WsCanvasSubmitRenderRpc = Rpc.make(WS_METHODS.canvasSubmitRender, {
  payload: CanvasSubmitRenderInput,
  success: CanvasSubmitRenderResult,
  error: WsRpcError,
});
export const WsCanvasSetChatSelectionRpc = Rpc.make(WS_METHODS.canvasSetChatSelection, {
  payload: CanvasChatSelectionInput,
  success: Schema.Struct({}),
  error: WsRpcError,
});

export const WsTodoListRpc = Rpc.make(WS_METHODS.todoList, {
  payload: Schema.Struct({}),
  success: TodoListResult,
  error: WsRpcError,
});

export const WsTodoCreateRpc = Rpc.make(WS_METHODS.todoCreate, {
  payload: TodoCreateInput,
  success: Todo,
  error: WsRpcError,
});

export const WsTodoUpdateRpc = Rpc.make(WS_METHODS.todoUpdate, {
  payload: TodoUpdateInput,
  success: Todo,
  error: WsRpcError,
});

export const WsTodoDeleteRpc = Rpc.make(WS_METHODS.todoDelete, {
  payload: TodoDeleteInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsSecretRequestAnswerRpc = Rpc.make(WS_METHODS.secretRequestAnswer, {
  payload: SecretRequestAnswerInput,
  success: Schema.Void,
  error: WsRpcError,
});

export const WsSubscribeTodoEventsRpc = Rpc.make(WS_METHODS.subscribeTodoEvents, {
  payload: Schema.Struct({}),
  success: TodoStreamEvent,
  error: WsRpcError,
  stream: true,
});

export const WsProjectAgentGetOverviewRpc = Rpc.make(WS_METHODS.projectAgentGetOverview, {
  payload: ProjectAgentGetOverviewInput,
  success: ProjectAgentOverview,
  error: WsRpcError,
});
export const WsProjectAgentListSummariesRpc = Rpc.make(WS_METHODS.projectAgentListSummaries, {
  payload: ProjectAgentListSummariesInput,
  success: ProjectAgentListSummariesResult,
  error: WsRpcError,
});
export const WsProjectAgentConfigureRpc = Rpc.make(WS_METHODS.projectAgentConfigure, {
  payload: ProjectAgentConfigureInput,
  success: ProjectAgentOverview,
  error: WsRpcError,
});
export const WsProjectAgentLinkProjectRpc = Rpc.make(WS_METHODS.projectAgentLinkProject, {
  payload: ProjectAgentLinkProjectInput,
  success: ProjectAgentOverview,
  error: WsRpcError,
});
export const WsProjectAgentUnlinkProjectRpc = Rpc.make(WS_METHODS.projectAgentUnlinkProject, {
  payload: ProjectAgentUnlinkProjectInput,
  success: ProjectAgentOverview,
  error: WsRpcError,
});
export const WsProjectAgentPauseGroupRpc = Rpc.make(WS_METHODS.projectAgentPauseGroup, {
  payload: ProjectAgentGroupControlInput,
  success: ProjectAgentOverview,
  error: WsRpcError,
});
export const WsProjectAgentResumeGroupRpc = Rpc.make(WS_METHODS.projectAgentResumeGroup, {
  payload: ProjectAgentGroupControlInput,
  success: ProjectAgentOverview,
  error: WsRpcError,
});
export const WsProjectAgentArchiveGroupRpc = Rpc.make(WS_METHODS.projectAgentArchiveGroup, {
  payload: ProjectAgentGroupControlInput,
  success: ProjectAgentOverview,
  error: WsRpcError,
});
export const WsProjectAgentUnarchiveGroupRpc = Rpc.make(WS_METHODS.projectAgentUnarchiveGroup, {
  payload: ProjectAgentGroupControlInput,
  success: ProjectAgentOverview,
  error: WsRpcError,
});
export const WsProjectAgentRestartCoordinatorRpc = Rpc.make(
  WS_METHODS.projectAgentRestartCoordinator,
  {
    payload: ProjectAgentGroupControlInput,
    success: ProjectAgentOverview,
    error: WsRpcError,
  },
);
export const WsProjectAgentDeleteGroupRpc = Rpc.make(WS_METHODS.projectAgentDeleteGroup, {
  payload: ProjectAgentDeleteGroupInput,
  success: ProjectAgentDeleteGroupResult,
  error: WsRpcError,
});
export const WsProjectAgentStartGoalRpc = Rpc.make(WS_METHODS.projectAgentStartGoal, {
  payload: ProjectAgentStartGoalInput,
  success: ProjectGoal,
  error: WsRpcError,
});
export const WsProjectAgentUpdateGoalRpc = Rpc.make(WS_METHODS.projectAgentUpdateGoal, {
  payload: ProjectAgentUpdateGoalInput,
  success: ProjectGoal,
  error: WsRpcError,
});
export const WsProjectAgentPauseGoalRpc = Rpc.make(WS_METHODS.projectAgentPauseGoal, {
  payload: ProjectAgentGoalControlInput,
  success: ProjectGoal,
  error: WsRpcError,
});
export const WsProjectAgentResumeGoalRpc = Rpc.make(WS_METHODS.projectAgentResumeGoal, {
  payload: ProjectAgentGoalControlInput,
  success: ProjectGoal,
  error: WsRpcError,
});
export const WsProjectAgentStopGoalRpc = Rpc.make(WS_METHODS.projectAgentStopGoal, {
  payload: ProjectAgentGoalControlInput,
  success: ProjectGoal,
  error: WsRpcError,
});
export const WsProjectAgentListTasksRpc = Rpc.make(WS_METHODS.projectAgentListTasks, {
  payload: ProjectAgentListTasksInput,
  success: ProjectAgentListTasksResult,
  error: WsRpcError,
});
export const WsProjectAgentUpdateTaskRpc = Rpc.make(WS_METHODS.projectAgentUpdateTask, {
  payload: ProjectAgentUpdateTaskInput,
  success: ProjectTask,
  error: WsRpcError,
});
export const WsProjectAgentCreateTaskRpc = Rpc.make(WS_METHODS.projectAgentCreateTask, {
  payload: ProjectAgentCreateTaskInput,
  success: ProjectTask,
  error: WsRpcError,
});
export const WsProjectAgentListEvidenceRpc = Rpc.make(WS_METHODS.projectAgentListEvidence, {
  payload: ProjectAgentListEvidenceInput,
  success: ProjectAgentListEvidenceResult,
  error: WsRpcError,
});
export const WsProjectAgentListThreadIndexRpc = Rpc.make(WS_METHODS.projectAgentListThreadIndex, {
  payload: ProjectAgentListThreadIndexInput,
  success: ProjectAgentListThreadIndexResult,
  error: WsRpcError,
});
export const WsProjectAgentExcludeThreadRpc = Rpc.make(WS_METHODS.projectAgentExcludeThread, {
  payload: ProjectAgentExcludeThreadInput,
  success: ProjectThreadIndexEntry,
  error: WsRpcError,
});
export const WsProjectAgentBackfillSummariesRpc = Rpc.make(
  WS_METHODS.projectAgentBackfillSummaries,
  {
    payload: ProjectAgentBackfillInput,
    success: ProjectAgentOverview,
    error: WsRpcError,
  },
);
export const WsProjectAgentListActivityRpc = Rpc.make(WS_METHODS.projectAgentListActivity, {
  payload: ProjectAgentListActivityInput,
  success: ProjectAgentListActivityResult,
  error: WsRpcError,
});
export const WsProjectAgentListDocumentsRpc = Rpc.make(WS_METHODS.projectAgentListDocuments, {
  payload: ProjectAgentListDocumentsInput,
  success: ProjectAgentListDocumentsResult,
  error: WsRpcError,
});
export const WsProjectAgentReadDocumentRpc = Rpc.make(WS_METHODS.projectAgentReadDocument, {
  payload: ProjectAgentReadDocumentInput,
  success: ProjectAgentReadDocumentResult,
  error: WsRpcError,
});
export const WsProjectAgentWriteDocumentRpc = Rpc.make(WS_METHODS.projectAgentWriteDocument, {
  payload: ProjectAgentWriteDocumentInput,
  success: ProjectDocumentRevision,
  error: WsRpcError,
});
export const WsProjectAgentExportDocumentsRpc = Rpc.make(WS_METHODS.projectAgentExportDocuments, {
  payload: ProjectAgentExportDocumentsInput,
  success: ProjectAgentExportDocumentsResult,
  error: WsRpcError,
});
export const WsProjectAgentRefreshDigestRpc = Rpc.make(WS_METHODS.projectAgentRefreshDigest, {
  payload: ProjectAgentRefreshDigestInput,
  success: ProjectAgentOverview,
  error: WsRpcError,
});
export const WsProjectAgentLibraryListRpc = Rpc.make(WS_METHODS.projectAgentLibraryList, {
  payload: ProjectAgentLibraryListInput,
  success: ProjectAgentLibraryListResult,
  error: WsRpcError,
});
export const WsProjectAgentLibraryMkdirRpc = Rpc.make(WS_METHODS.projectAgentLibraryMkdir, {
  payload: ProjectAgentLibraryMkdirInput,
  success: ProjectAgentLibraryMutationResult,
  error: WsRpcError,
});
export const WsProjectAgentLibraryRenameRpc = Rpc.make(WS_METHODS.projectAgentLibraryRename, {
  payload: ProjectAgentLibraryRenameInput,
  success: ProjectAgentLibraryMutationResult,
  error: WsRpcError,
});
export const WsProjectAgentLibraryDeleteRpc = Rpc.make(WS_METHODS.projectAgentLibraryDelete, {
  payload: ProjectAgentLibraryDeleteInput,
  success: ProjectAgentLibraryMutationResult,
  error: WsRpcError,
});
export const WsProjectAgentLibraryHistoryRpc = Rpc.make(WS_METHODS.projectAgentLibraryHistory, {
  payload: ProjectAgentLibraryHistoryInput,
  success: ProjectAgentLibraryHistoryResult,
  error: WsRpcError,
});
export const WsProjectAgentLibraryRestoreRpc = Rpc.make(WS_METHODS.projectAgentLibraryRestore, {
  payload: ProjectAgentLibraryRestoreInput,
  success: ProjectAgentLibraryMutationResult,
  error: WsRpcError,
});
export const WsProjectAgentLibraryStatusRpc = Rpc.make(WS_METHODS.projectAgentLibraryStatus, {
  payload: ProjectAgentLibraryStatusInput,
  success: ProjectAgentLibraryStatusResult,
  error: WsRpcError,
});
export const WsProjectAgentResolveWorkerRpc = Rpc.make(WS_METHODS.projectAgentResolveWorker, {
  payload: ProjectAgentResolveWorkerInput,
  success: ProjectAgentResolveWorkerResult,
  error: WsRpcError,
});
export const WsSubscribeProjectAgentEventsRpc = Rpc.make(WS_METHODS.subscribeProjectAgentEvents, {
  payload: ProjectAgentSubscribeInput,
  success: ProjectAgentStreamEvent,
  error: WsRpcError,
  stream: true,
});

export const WsBootstrapRpcGroup = RpcGroup.make(WsBootstrapNegotiateRpc);

export const WsAgentGatewayCallRpc = Rpc.make(WS_METHODS.agentGatewayCall, {
  payload: RemoteAgentCall,
  success: RemoteAgentResult,
  error: WsRpcError,
});

const WsRemoteThreadHandoffRpc = Rpc.make(WS_METHODS.remoteThreadHandoff, {
  payload: RemoteThreadHandoffInput,
  success: RemoteThreadHandoffResult,
  error: WsRpcError,
});
const WsRemoteThreadHandoffExportRpc = Rpc.make(WS_METHODS.remoteThreadHandoffExport, {
  payload: RemoteThreadHandoffSource,
  success: RemoteThreadHandoffTranscript,
  error: WsRpcError,
});
const WsRemoteThreadHandoffReceiveRpc = Rpc.make(WS_METHODS.remoteThreadHandoffReceive, {
  payload: RemoteThreadHandoffReceiveInput,
  success: Schema.NullOr(RemoteThreadHandoffResult),
  error: WsRpcError,
});
const WsRemoteThreadHandoffWorkspaceRpc = Rpc.make(WS_METHODS.remoteThreadHandoffWorkspace, {
  payload: RemoteThreadHandoffWorkspaceInput,
  success: RemoteThreadHandoffWorkspaceResult,
  error: WsRpcError,
});

// Reference each RPC instead of expanding every schema to keep declaration emit bounded.
export type WsFeatureRpc =
  | typeof WsAgentGatewayCallRpc
  | typeof WsRemoteThreadHandoffRpc
  | typeof WsRemoteThreadHandoffExportRpc
  | typeof WsRemoteThreadHandoffReceiveRpc
  | typeof WsRemoteThreadHandoffWorkspaceRpc
  | typeof WsOrchestrationDispatchCommandRpc
  | typeof WsOrchestrationSettleTurnDispatchRpc
  | typeof WsOrchestrationImportThreadRpc
  | typeof WsListProjectImportsRpc
  | typeof WsListProjectImportThreadsRpc
  | typeof WsFindProjectImportSessionsRpc
  | typeof WsImportProjectRpc
  | typeof WsLoadProjectImportHistoryRpc
  | typeof WsOrchestrationRegenerateThreadTitleRpc
  | typeof WsOrchestrationGetSnapshotRpc
  | typeof WsOrchestrationGetShellSnapshotRpc
  | typeof WsOrchestrationGetThreadDetailSnapshotRpc
  | typeof WsOrchestrationSearchThreadsRpc
  | typeof WsOrchestrationRepairStateRpc
  | typeof WsOrchestrationGetTurnDiffRpc
  | typeof WsOrchestrationArtifactRpc
  | typeof WsOrchestrationGetInlineVisualRpc
  | typeof WsOrchestrationGetFullThreadDiffRpc
  | typeof WsOrchestrationReplayEventsRpc
  | typeof WsOrchestrationListProviderDeliveryBlockersRpc
  | typeof WsOrchestrationReconcileProviderDeliveryRpc
  | typeof WsOrchestrationPrepareQuitResumeRpc
  | typeof WsOrchestrationSubscribeShellRpc
  | typeof WsOrchestrationUnsubscribeShellRpc
  | typeof WsOrchestrationSubscribeThreadRpc
  | typeof WsOrchestrationUnsubscribeThreadRpc
  | typeof WsOrchestrationSubscribeDomainEventsRpc
  | typeof WsProjectsDiscoverScriptsRpc
  | typeof WsProjectsListDirectoriesRpc
  | typeof WsProjectsSearchEntriesRpc
  | typeof WsProjectsSearchLocalEntriesRpc
  | typeof WsProjectsSearchContentRpc
  | typeof WsProjectsPrewarmSearchIndexRpc
  | typeof WsEditorIntelligenceRpc
  | typeof WsEditorDebugStartRpc
  | typeof WsEditorDebugActionRpc
  | typeof WsEditorDebugPollRpc
  | typeof WsProjectsReadFileRpc
  | typeof WsProjectsSubscribeFileChangeRpc
  | typeof WsProjectsResolveWorkspaceFileReferencesRpc
  | typeof WsProjectsResolveOutOfRootFileReferenceRpc
  | typeof WsProjectsResolveEntryRpc
  | typeof WsProjectsCreateLocalFilePreviewGrantRpc
  | typeof WsProjectsWriteFileRpc
  | typeof WsProjectsRunDevServerRpc
  | typeof WsProjectsStopDevServerRpc
  | typeof WsProjectsListDevServersRpc
  | typeof WsSubscribeProjectDevServerEventsRpc
  | typeof WsProjectsProvisionFromGitHubRpc
  | typeof WsStudioListThreadOutputsRpc
  | typeof WsFilesystemBrowseRpc
  | typeof WsFilesystemCreateFolderRpc
  | typeof WsShellOpenInEditorRpc
  | typeof WsGitGithubRepositoryRpc
  | typeof WsGitStatusRpc
  | typeof WsGitReadWorkingTreeDiffRpc
  | typeof WsGitBlameLineRpc
  | typeof WsGitReadFileAtRevRpc
  | typeof WsGitWorkingTreeDiffStatsRpc
  | typeof WsGitSummarizeDiffRpc
  | typeof WsGitPullRpc
  | typeof WsGitRunStackedActionRpc
  | typeof WsGitResolvePullRequestRpc
  | typeof WsGitPullRequestSnapshotRpc
  | typeof WsGitPreparePullRequestThreadRpc
  | typeof WsGitHubInboxListRpc
  | typeof WsGitHubInboxIssueDetailRpc
  | typeof WsGitHubInboxIssueCommentRpc
  | typeof WsPullRequestsDetailRpc
  | typeof WsPullRequestsDiffRpc
  | typeof WsPullRequestsActionRpc
  | typeof WsPullRequestsCommentRpc
  | typeof WsPullRequestsEditTitleRpc
  | typeof WsPullRequestsSetPinnedRpc
  | typeof WsPullRequestsGetAutoFixRpc
  | typeof WsPullRequestsSetAutoFixRpc
  | typeof WsGitListBranchesRpc
  | typeof WsGitRefineBranchMergeStatesRpc
  | typeof WsGitListRecentCommitsRpc
  | typeof WsGitListCommitHistoryRpc
  | typeof WsGitReadCommitDiffRpc
  | typeof WsGitCheckoutCommitRpc
  | typeof WsGitCheckoutRemoteBranchRpc
  | typeof WsGitFetchRpc
  | typeof WsGitCherryPickCommitRpc
  | typeof WsGitRevertCommitRpc
  | typeof WsGitCreateTagRpc
  | typeof WsGitDeleteBranchRefRpc
  | typeof WsGitDeleteTagRefRpc
  | typeof WsGitCreateWorktreeRpc
  | typeof WsGitCreateDetachedWorktreeRpc
  | typeof WsGitRemoveWorktreeRpc
  | typeof WsGitRunWorktreeSetupRpc
  | typeof WsGitCreateBranchRpc
  | typeof WsGitCheckoutRpc
  | typeof WsGitStashAndCheckoutRpc
  | typeof WsGitStashDropRpc
  | typeof WsGitStashInfoRpc
  | typeof WsGitRemoveIndexLockRpc
  | typeof WsGitInitRpc
  | typeof WsGitStageFilesRpc
  | typeof WsGitUnstageFilesRpc
  | typeof WsGitDiscardFilesRpc
  | typeof WsGitHandoffThreadRpc
  | typeof WsGitStashCreateRpc
  | typeof WsGitStashListRpc
  | typeof WsGitStashApplyRpc
  | typeof WsGitPushBranchRpc
  | typeof WsGitPullBranchRpc
  | typeof WsGitMergeBranchRpc
  | typeof WsGitRebaseBranchRpc
  | typeof WsTerminalOpenRpc
  | typeof WsTerminalWriteRpc
  | typeof WsTerminalAckOutputRpc
  | typeof WsTerminalResizeRpc
  | typeof WsTerminalClearRpc
  | typeof WsTerminalRestartRpc
  | typeof WsTerminalCloseRpc
  | typeof WsSubscribeTerminalEventsRpc
  | typeof WsServerGetRuntimeStatusRpc
  | typeof WsServerGetConfigRpc
  | typeof WsServerGetEnvironmentRpc
  | typeof WsServerDesktopUpdateStatusRpc
  | typeof WsServerDesktopUpdateRpc
  | typeof WsServerGetSettingsRpc
  | typeof WsServerUpdateSettingsRpc
  | typeof WsServerRefreshProvidersRpc
  | typeof WsServerUpdateProviderRpc
  | typeof WsServerListExternalMcpIntegrationsRpc
  | typeof WsServerCreateExternalMcpIntegrationRpc
  | typeof WsServerRevokeExternalMcpIntegrationRpc
  | typeof WsServerRefreshExternalMcpPairingRpc
  | typeof WsServerListMcpConnectorsRpc
  | typeof WsServerListMcpConnectorProposalsRpc
  | typeof WsServerResolveMcpConnectorProposalRpc
  | typeof WsServerGetMcpConnectorProposalRpc
  | typeof WsServerCompleteMcpConnectorAuthorizationRpc
  | typeof WsServerConnectMcpConnectorRpc
  | typeof WsServerDisconnectMcpConnectorRpc
  | typeof WsServerGetMcpConnectorSetupRpc
  | typeof WsServerListWorktreesRpc
  | typeof WsServerGetStorageUsageRpc
  | typeof WsServerGetWorktreeFoldersRpc
  | typeof WsServerCleanStorageRpc
  | typeof WsServerPreviewWebsiteRpc
  | typeof WsServerListLocalServersRpc
  | typeof WsServerStopLocalServerRpc
  | typeof WsServerGetProviderUsageSnapshotRpc
  | typeof WsServerListProviderUsageRpc
  | typeof WsServerConsumeCodexResetCreditRpc
  | typeof WsStatsGetProfileStatsRpc
  | typeof WsStatsGetProfileTokenStatsRpc
  | typeof WsStatsGetRecapRpc
  | typeof WsStatsGetUsageAnalyticsRpc
  | typeof WsServerGetDiagnosticsRpc
  | typeof WsServerReadThreadDiagnosticsRpc
  | typeof WsServerPrewarmVoiceRpc
  | typeof WsServerTranscribeVoiceRpc
  | typeof WsServerGenerateThreadRecapRpc
  | typeof WsServerGenerateComposerPredictionRpc
  | typeof WsServerGenerateAutomationIntentRpc
  | typeof WsServerUpsertKeybindingRpc
  | typeof WsServerEditKeybindingsRpc
  | typeof WsSubscribeServerLifecycleRpc
  | typeof WsSubscribeServerConfigRpc
  | typeof WsSubscribeServerProviderStatusesRpc
  | typeof WsSubscribeServerKeepAwakeRpc
  | typeof WsSubscribeServerSettingsRpc
  | typeof WsProviderGetComposerCapabilitiesRpc
  | typeof WsProviderCompactThreadRpc
  | typeof WsProviderPrewarmThreadRpc
  | typeof WsProviderListCommandsRpc
  | typeof WsProviderListSkillsRpc
  | typeof WsProviderListSkillsCatalogRpc
  | typeof WsProviderListPluginsRpc
  | typeof WsProviderReadPluginRpc
  | typeof WsProviderListModelsRpc
  | typeof WsProviderListAgentsRpc
  | typeof WsAccountStatusRpc
  | typeof WsAccountRecordOpeningRpc
  | typeof WsAccountBillingStatusRpc
  | typeof WsAccountBillingCheckoutRpc
  | typeof WsAccountBillingPortalRpc
  | typeof WsAccountSendOtpRpc
  | typeof WsAccountAuthenticateOtpRpc
  | typeof WsAccountBeginSsoRpc
  | typeof WsAccountCompleteSsoRpc
  | typeof WsAccountCancelSsoRpc
  | typeof WsAccountUsageSummaryRpc
  | typeof WsAccountSaveInboxRecapRpc
  | typeof WsAccountListInboxRecapsRpc
  | typeof WsAccountDeleteInboxRecapRpc
  | typeof WsAccountUpdateProfileRpc
  | typeof WsAccountUploadAvatarRpc
  | typeof WsAccountDeleteAvatarRpc
  | typeof WsAccountDeleteRpc
  | typeof WsAccountSignOutRpc
  | typeof WsAccountOpenVerificationUrlRpc
  | typeof WsHostsListRpc
  | typeof WsHostsUpdateRpc
  | typeof WsHostsDeleteRpc
  | typeof WsHostsListDevicesRpc
  | typeof WsHostsRevokeDeviceRpc
  | typeof WsHostsApproveDeviceLinkRpc
  | typeof WsHostsRequestGrantRpc
  | typeof WsHostsEnrollmentRpc
  | typeof WsHostsUnlinkLocalHostRpc
  | typeof WsHostsListSessionsRpc
  | typeof WsHostsEndSessionRpc
  | typeof WsHostsBeginSyncKeyPairingRpc
  | typeof WsHostsOfferSyncKeyRpc
  | typeof WsHostsReceiveSyncKeyRpc
  | typeof WsHostsConfirmSyncKeyRpc
  | typeof WsHostsRemoteAccessRpc
  | typeof WsHostsConnectRpc
  | typeof WsHostsDisconnectRpc
  | typeof WsHostsListConnectionsRpc
  | typeof WsAutomationListRpc
  | typeof WsAutomationGetMemoryRpc
  | typeof WsAutomationCreateRpc
  | typeof WsAutomationUpdateRpc
  | typeof WsAutomationDeleteRpc
  | typeof WsAutomationRunNowRpc
  | typeof WsAutomationCancelRunRpc
  | typeof WsAutomationMarkRunReadRpc
  | typeof WsAutomationArchiveRunRpc
  | typeof WsAutomationResolveProposalRpc
  | typeof WsSubscribeAutomationEventsRpc
  | typeof WsSubscribeCanvasEventsRpc
  | typeof WsCanvasListRpc
  | typeof WsCanvasGetRpc
  | typeof WsCanvasGetAssetRpc
  | typeof WsCanvasCopyAssetsRpc
  | typeof WsCanvasCreateRpc
  | typeof WsCanvasCreateFolderRpc
  | typeof WsCanvasUpdateRpc
  | typeof WsCanvasDuplicateRpc
  | typeof WsCanvasChangePagesRpc
  | typeof WsCanvasBindChatRpc
  | typeof WsCanvasLayoutRpc
  | typeof WsCanvasEditLayersRpc
  | typeof WsCanvasRestoreFramesRpc
  | typeof WsCanvasChangeCommentsRpc
  | typeof WsCanvasImportImageRpc
  | typeof WsCanvasFontCatalogRpc
  | typeof WsCanvasAddFontRpc
  | typeof WsCanvasTurnActivityRpc
  | typeof WsCanvasRestoreTurnRpc
  | typeof WsCanvasSubmitRenderRpc
  | typeof WsCanvasSetChatSelectionRpc
  | typeof WsTodoListRpc
  | typeof WsTodoCreateRpc
  | typeof WsTodoUpdateRpc
  | typeof WsTodoDeleteRpc
  | typeof WsSecretRequestAnswerRpc
  | typeof WsSubscribeTodoEventsRpc;

const wsOrchestrationRpcGroup = RpcGroup.make(
  WsAgentGatewayCallRpc,
  WsRemoteThreadHandoffRpc,
  WsRemoteThreadHandoffExportRpc,
  WsRemoteThreadHandoffReceiveRpc,
  WsRemoteThreadHandoffWorkspaceRpc,
  WsOrchestrationDispatchCommandRpc,
  WsOrchestrationSettleTurnDispatchRpc,
  WsOrchestrationImportThreadRpc,
  WsListProjectImportsRpc,
  WsListProjectImportThreadsRpc,
  WsFindProjectImportSessionsRpc,
  WsImportProjectRpc,
  WsLoadProjectImportHistoryRpc,
  WsOrchestrationRegenerateThreadTitleRpc,
  WsOrchestrationGetSnapshotRpc,
  WsOrchestrationGetShellSnapshotRpc,
  WsOrchestrationGetThreadDetailSnapshotRpc,
  WsOrchestrationSearchThreadsRpc,
  WsOrchestrationRepairStateRpc,
  WsOrchestrationGetTurnDiffRpc,
  WsOrchestrationGetFullThreadDiffRpc,
  WsOrchestrationArtifactRpc,
  WsOrchestrationGetInlineVisualRpc,
  WsOrchestrationReplayEventsRpc,
  WsOrchestrationListProviderDeliveryBlockersRpc,
  WsOrchestrationReconcileProviderDeliveryRpc,
  WsOrchestrationPrepareQuitResumeRpc,
  WsOrchestrationSubscribeShellRpc,
  WsOrchestrationUnsubscribeShellRpc,
  WsOrchestrationSubscribeThreadRpc,
  WsOrchestrationUnsubscribeThreadRpc,
  WsOrchestrationSubscribeDomainEventsRpc,
);

const wsApplicationRpcGroup = RpcGroup.make(
  WsProjectsDiscoverScriptsRpc,
  WsProjectsListDirectoriesRpc,
  WsProjectsSearchEntriesRpc,
  WsProjectsSearchLocalEntriesRpc,
  WsProjectsSearchContentRpc,
  WsProjectsPrewarmSearchIndexRpc,
  WsEditorIntelligenceRpc,
  WsEditorDebugStartRpc,
  WsEditorDebugActionRpc,
  WsEditorDebugPollRpc,
  WsProjectsReadFileRpc,
  WsProjectsSubscribeFileChangeRpc,
  WsProjectsResolveWorkspaceFileReferencesRpc,
  WsProjectsResolveOutOfRootFileReferenceRpc,
  WsProjectsResolveEntryRpc,
  WsProjectsCreateLocalFilePreviewGrantRpc,
  WsProjectsWriteFileRpc,
  WsProjectsRunDevServerRpc,
  WsProjectsStopDevServerRpc,
  WsProjectsListDevServersRpc,
  WsSubscribeProjectDevServerEventsRpc,
  WsProjectsProvisionFromGitHubRpc,
  WsStudioListThreadOutputsRpc,
  WsFilesystemBrowseRpc,
  WsFilesystemCreateFolderRpc,
  WsShellOpenInEditorRpc,
  WsGitGithubRepositoryRpc,
  WsGitStatusRpc,
  WsGitReadWorkingTreeDiffRpc,
  WsGitBlameLineRpc,
  WsGitReadFileAtRevRpc,
  WsGitWorkingTreeDiffStatsRpc,
  WsGitSummarizeDiffRpc,
  WsGitPullRpc,
  WsGitRunStackedActionRpc,
  WsGitResolvePullRequestRpc,
  WsGitPullRequestSnapshotRpc,
  WsGitPreparePullRequestThreadRpc,
  WsGitHubInboxListRpc,
  WsGitHubInboxIssueDetailRpc,
  WsGitHubInboxIssueCommentRpc,
  WsPullRequestsDetailRpc,
  WsPullRequestsDiffRpc,
  WsPullRequestsActionRpc,
  WsPullRequestsCommentRpc,
  WsPullRequestsEditTitleRpc,
  WsPullRequestsSetPinnedRpc,
  WsPullRequestsGetAutoFixRpc,
  WsPullRequestsSetAutoFixRpc,
  WsGitListBranchesRpc,
  WsGitRefineBranchMergeStatesRpc,
  WsGitListRecentCommitsRpc,
  WsGitListCommitHistoryRpc,
  WsGitReadCommitDiffRpc,
  WsGitCheckoutCommitRpc,
  WsGitCheckoutRemoteBranchRpc,
  WsGitFetchRpc,
  WsGitCherryPickCommitRpc,
  WsGitRevertCommitRpc,
  WsGitCreateTagRpc,
  WsGitDeleteBranchRefRpc,
  WsGitDeleteTagRefRpc,
  WsGitCreateWorktreeRpc,
  WsGitCreateDetachedWorktreeRpc,
  WsGitRemoveWorktreeRpc,
  WsGitRunWorktreeSetupRpc,
  WsGitCreateBranchRpc,
  WsGitCheckoutRpc,
  WsGitStashAndCheckoutRpc,
  WsGitStashDropRpc,
  WsGitStashInfoRpc,
  WsGitRemoveIndexLockRpc,
  WsGitInitRpc,
  WsGitStageFilesRpc,
  WsGitUnstageFilesRpc,
  WsGitDiscardFilesRpc,
  WsGitHandoffThreadRpc,
  WsGitStashCreateRpc,
  WsGitStashListRpc,
  WsGitStashApplyRpc,
  WsGitPushBranchRpc,
  WsGitPullBranchRpc,
  WsGitMergeBranchRpc,
  WsGitRebaseBranchRpc,
  WsTerminalOpenRpc,
  WsTerminalWriteRpc,
  WsTerminalAckOutputRpc,
  WsTerminalResizeRpc,
  WsTerminalClearRpc,
  WsTerminalRestartRpc,
  WsTerminalCloseRpc,
  WsSubscribeTerminalEventsRpc,
  WsServerGetRuntimeStatusRpc,
  WsServerGetConfigRpc,
  WsServerGetEnvironmentRpc,
  WsServerDesktopUpdateStatusRpc,
  WsServerDesktopUpdateRpc,
  WsServerGetSettingsRpc,
  WsServerUpdateSettingsRpc,
  WsServerRefreshProvidersRpc,
  WsServerUpdateProviderRpc,
  WsServerListExternalMcpIntegrationsRpc,
  WsServerCreateExternalMcpIntegrationRpc,
  WsServerRevokeExternalMcpIntegrationRpc,
  WsServerRefreshExternalMcpPairingRpc,
  WsServerListMcpConnectorsRpc,
  WsServerListMcpConnectorProposalsRpc,
  WsServerResolveMcpConnectorProposalRpc,
  WsServerGetMcpConnectorProposalRpc,
  WsServerCompleteMcpConnectorAuthorizationRpc,
  WsServerConnectMcpConnectorRpc,
  WsServerDisconnectMcpConnectorRpc,
  WsServerGetMcpConnectorSetupRpc,
  WsServerListWorktreesRpc,
  WsServerGetStorageUsageRpc,
  WsServerGetWorktreeFoldersRpc,
  WsServerCleanStorageRpc,
  WsServerPreviewWebsiteRpc,
  WsServerListLocalServersRpc,
  WsServerStopLocalServerRpc,
  WsServerGetProviderUsageSnapshotRpc,
  WsServerListProviderUsageRpc,
  WsServerConsumeCodexResetCreditRpc,
  WsStatsGetProfileStatsRpc,
  WsStatsGetProfileTokenStatsRpc,
  WsStatsGetRecapRpc,
  WsStatsGetUsageAnalyticsRpc,
  WsServerGetDiagnosticsRpc,
  WsServerReadThreadDiagnosticsRpc,
  WsServerPrewarmVoiceRpc,
  WsServerTranscribeVoiceRpc,
  WsServerGenerateThreadRecapRpc,
  WsServerGenerateComposerPredictionRpc,
  WsServerGenerateAutomationIntentRpc,
  WsServerUpsertKeybindingRpc,
  WsServerEditKeybindingsRpc,
  WsSubscribeServerLifecycleRpc,
  WsSubscribeServerConfigRpc,
  WsSubscribeServerProviderStatusesRpc,
  WsSubscribeServerKeepAwakeRpc,
  WsSubscribeServerSettingsRpc,
  WsProviderGetComposerCapabilitiesRpc,
  WsProviderCompactThreadRpc,
  WsProviderPrewarmThreadRpc,
  WsProviderListCommandsRpc,
  WsProviderListSkillsRpc,
  WsProviderListSkillsCatalogRpc,
  WsProviderListPluginsRpc,
  WsProviderReadPluginRpc,
  WsProviderListModelsRpc,
  WsProviderListAgentsRpc,
  WsAccountStatusRpc,
  WsAccountRecordOpeningRpc,
  WsAccountBillingStatusRpc,
  WsAccountBillingCheckoutRpc,
  WsAccountBillingPortalRpc,
  WsAccountSendOtpRpc,
  WsAccountAuthenticateOtpRpc,
  WsAccountBeginSsoRpc,
  WsAccountCompleteSsoRpc,
  WsAccountCancelSsoRpc,
  WsAccountUsageSummaryRpc,
  WsAccountSaveInboxRecapRpc,
  WsAccountListInboxRecapsRpc,
  WsAccountDeleteInboxRecapRpc,
  WsAccountUpdateProfileRpc,
  WsAccountUploadAvatarRpc,
  WsAccountDeleteAvatarRpc,
  WsAccountDeleteRpc,
  WsAccountSignOutRpc,
  WsAccountOpenVerificationUrlRpc,
  WsHostsListRpc,
  WsHostsUpdateRpc,
  WsHostsDeleteRpc,
  WsHostsListDevicesRpc,
  WsHostsRevokeDeviceRpc,
  WsHostsApproveDeviceLinkRpc,
  WsHostsRequestGrantRpc,
  WsHostsEnrollmentRpc,
  WsHostsUnlinkLocalHostRpc,
  WsHostsListSessionsRpc,
  WsHostsEndSessionRpc,
  WsHostsBeginSyncKeyPairingRpc,
  WsHostsOfferSyncKeyRpc,
  WsHostsReceiveSyncKeyRpc,
  WsHostsConfirmSyncKeyRpc,
  WsHostsRemoteAccessRpc,
  WsHostsConnectRpc,
  WsHostsDisconnectRpc,
  WsHostsListConnectionsRpc,
  WsAutomationListRpc,
  WsAutomationGetMemoryRpc,
  WsAutomationCreateRpc,
  WsAutomationUpdateRpc,
  WsAutomationDeleteRpc,
  WsAutomationRunNowRpc,
  WsAutomationCancelRunRpc,
  WsAutomationMarkRunReadRpc,
  WsAutomationArchiveRunRpc,
  WsAutomationResolveProposalRpc,
  WsSubscribeAutomationEventsRpc,
  WsSubscribeCanvasEventsRpc,
  WsCanvasListRpc,
  WsCanvasGetRpc,
  WsCanvasGetAssetRpc,
  WsCanvasCopyAssetsRpc,
  WsCanvasCreateRpc,
  WsCanvasCreateFolderRpc,
  WsCanvasUpdateRpc,
  WsCanvasDuplicateRpc,
  WsCanvasChangePagesRpc,
  WsCanvasBindChatRpc,
  WsCanvasLayoutRpc,
  WsCanvasEditLayersRpc,
  WsCanvasRestoreFramesRpc,
  WsCanvasChangeCommentsRpc,
  WsCanvasImportImageRpc,
  WsCanvasFontCatalogRpc,
  WsCanvasAddFontRpc,
  WsCanvasTurnActivityRpc,
  WsCanvasRestoreTurnRpc,
  WsCanvasSubmitRenderRpc,
  WsCanvasSetChatSelectionRpc,
  WsTodoListRpc,
  WsTodoCreateRpc,
  WsTodoUpdateRpc,
  WsTodoDeleteRpc,
  WsSecretRequestAnswerRpc,
  WsSubscribeTodoEventsRpc,
);

export const WsFeatureRpcGroup: RpcGroup.RpcGroup<WsFeatureRpc> =
  wsOrchestrationRpcGroup.merge(wsApplicationRpcGroup);

// Folding these into WsFeatureRpcGroup pushes its inferred type past the declaration emit limit.
export const WsProjectAgentRpcGroup = RpcGroup.make(
  WsProjectAgentGetOverviewRpc,
  WsProjectAgentListSummariesRpc,
  WsProjectAgentConfigureRpc,
  WsProjectAgentLinkProjectRpc,
  WsProjectAgentUnlinkProjectRpc,
  WsProjectAgentPauseGroupRpc,
  WsProjectAgentResumeGroupRpc,
  WsProjectAgentArchiveGroupRpc,
  WsProjectAgentUnarchiveGroupRpc,
  WsProjectAgentRestartCoordinatorRpc,
  WsProjectAgentDeleteGroupRpc,
  WsProjectAgentStartGoalRpc,
  WsProjectAgentUpdateGoalRpc,
  WsProjectAgentPauseGoalRpc,
  WsProjectAgentResumeGoalRpc,
  WsProjectAgentStopGoalRpc,
  WsProjectAgentListTasksRpc,
  WsProjectAgentUpdateTaskRpc,
  WsProjectAgentCreateTaskRpc,
  WsProjectAgentListEvidenceRpc,
  WsProjectAgentListThreadIndexRpc,
  WsProjectAgentExcludeThreadRpc,
  WsProjectAgentBackfillSummariesRpc,
  WsProjectAgentListActivityRpc,
  WsProjectAgentListDocumentsRpc,
  WsProjectAgentReadDocumentRpc,
  WsProjectAgentWriteDocumentRpc,
  WsProjectAgentExportDocumentsRpc,
  WsProjectAgentRefreshDigestRpc,
  WsProjectAgentLibraryListRpc,
  WsProjectAgentLibraryMkdirRpc,
  WsProjectAgentLibraryRenameRpc,
  WsProjectAgentLibraryDeleteRpc,
  WsProjectAgentLibraryHistoryRpc,
  WsProjectAgentLibraryRestoreRpc,
  WsProjectAgentLibraryStatusRpc,
  WsProjectAgentResolveWorkerRpc,
  WsSubscribeProjectAgentEventsRpc,
);

export const WsMatesListRpc = Rpc.make(WS_METHODS.matesList, {
  payload: MatesListInput,
  success: MatesSnapshot,
  error: WsRpcError,
});
export const WsMatesEnsureMainRpc = Rpc.make(WS_METHODS.matesEnsureMain, {
  payload: MatesEnsureMainInput,
  success: Mate,
  error: WsRpcError,
});
export const WsMatesCreateRpc = Rpc.make(WS_METHODS.matesCreate, {
  payload: MatesCreateInput,
  success: Mate,
  error: WsRpcError,
});
export const WsMatesUpdateRpc = Rpc.make(WS_METHODS.matesUpdate, {
  payload: MatesUpdateInput,
  success: Mate,
  error: WsRpcError,
});
export const WsMatesRemoveRpc = Rpc.make(WS_METHODS.matesRemove, {
  payload: MatesRemoveInput,
  success: Schema.Void,
  error: WsRpcError,
});
export const WsMatesUpdateSettingsRpc = Rpc.make(WS_METHODS.matesUpdateSettings, {
  payload: MatesUpdateSettingsInput,
  success: MateSettings,
  error: WsRpcError,
});
export const WsMatesCardActionRpc = Rpc.make(WS_METHODS.matesCardAction, {
  payload: MatesCardActionInput,
  success: MatesCardActionResult,
  error: WsRpcError,
});
export const WsMatesSuggestRpc = Rpc.make(WS_METHODS.matesSuggest, {
  payload: MatesSuggestInput,
  success: MatesSuggestResult,
  error: WsRpcError,
});
export const WsMatesCancelDelegationRpc = Rpc.make(WS_METHODS.matesCancelDelegation, {
  payload: MatesCancelDelegationInput,
  success: MateDelegation,
  error: WsRpcError,
});
export const WsMatesMergeProofRpc = Rpc.make(WS_METHODS.matesMergeProof, {
  payload: MatesMergeProofInput,
  success: MateMergeProof,
  error: WsRpcError,
});
export const WsMatesMergeRpc = Rpc.make(WS_METHODS.matesMerge, {
  payload: MatesMergeInput,
  success: MatesMergeResult,
  error: WsRpcError,
});
export const WsMatesUpdateBranchRpc = Rpc.make(WS_METHODS.matesUpdateBranch, {
  payload: MatesUpdateBranchInput,
  success: MateMergeProof,
  error: WsRpcError,
});
export const WsMatesApplyLocalRpc = Rpc.make(WS_METHODS.matesApplyLocal, {
  payload: MatesApplyLocalInput,
  success: MatesApplyLocalResult,
  error: WsRpcError,
});
export const WsMatesStopAllRpc = Rpc.make(WS_METHODS.matesStopAll, {
  payload: MatesStopAllInput,
  success: MatesStopAllResult,
  error: WsRpcError,
});
export const WsMatesReactRpc = Rpc.make(WS_METHODS.matesReact, {
  payload: MatesReactInput,
  success: MateMessageReactions,
  error: WsRpcError,
});
export const WsMatesMarkReadRpc = Rpc.make(WS_METHODS.matesMarkRead, {
  payload: MatesMarkReadInput,
  success: Mate,
  error: WsRpcError,
});
export const WsMatesAddRuleRpc = Rpc.make(WS_METHODS.matesAddRule, {
  payload: MatesAddRuleInput,
  success: Mate,
  error: WsRpcError,
});
export const WsMatesRemoveRuleRpc = Rpc.make(WS_METHODS.matesRemoveRule, {
  payload: MatesRemoveRuleInput,
  success: Mate,
  error: WsRpcError,
});
export const WsSubscribeMatesEventsRpc = Rpc.make(WS_METHODS.subscribeMatesEvents, {
  payload: MatesSubscribeInput,
  success: MateStreamEvent,
  error: WsRpcError,
  stream: true,
});

export const WsMatesRpcGroup = RpcGroup.make(
  WsMatesListRpc,
  WsMatesEnsureMainRpc,
  WsMatesCreateRpc,
  WsMatesUpdateRpc,
  WsMatesRemoveRpc,
  WsMatesUpdateSettingsRpc,
  WsMatesCardActionRpc,
  WsMatesSuggestRpc,
  WsMatesCancelDelegationRpc,
  WsMatesMergeProofRpc,
  WsMatesMergeRpc,
  WsMatesUpdateBranchRpc,
  WsMatesApplyLocalRpc,
  WsMatesStopAllRpc,
  WsMatesReactRpc,
  WsMatesMarkReadRpc,
  WsMatesAddRuleRpc,
  WsMatesRemoveRuleRpc,
  WsSubscribeMatesEventsRpc,
);

export const WsInboxRecapsListRpc = Rpc.make(WS_METHODS.inboxRecapsList, {
  payload: ChatRecapsListInput,
  success: ChatRecapsListResult,
  error: WsRpcError,
});
export const WsInboxRecapsMarkReadRpc = Rpc.make(WS_METHODS.inboxRecapsMarkRead, {
  payload: ChatRecapsMarkReadInput,
  success: ChatRecapsMarkReadResult,
  error: WsRpcError,
});
export const WsInboxRecapsMarkAllReadRpc = Rpc.make(WS_METHODS.inboxRecapsMarkAllRead, {
  payload: ChatRecapsMarkAllReadInput,
  success: ChatRecapsMarkReadResult,
  error: WsRpcError,
});
export const WsSubscribeInboxRecapsEventsRpc = Rpc.make(WS_METHODS.subscribeInboxRecapsEvents, {
  payload: ChatRecapsSubscribeInput,
  success: ChatRecapStreamEvent,
  error: WsRpcError,
  stream: true,
});

export const WsInboxRecapsRpcGroup = RpcGroup.make(
  WsInboxRecapsListRpc,
  WsInboxRecapsMarkReadRpc,
  WsInboxRecapsMarkAllReadRpc,
  WsSubscribeInboxRecapsEventsRpc,
);
