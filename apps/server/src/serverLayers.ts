import { RemoteHostTrustRepositoryLive } from "./persistence/Layers/RemoteHostTrust";
import { RemoteDeviceTrustRepositoryLive } from "./persistence/Layers/RemoteDeviceTrust";
import { ProjectionThreadMessageRepositoryLive } from "./persistence/Layers/ProjectionThreadMessages";
import { OrchestrationCommandReceiptRepositoryLive } from "./persistence/Layers/OrchestrationCommandReceipts";
import { QueuedTurnPromotionRepositoryLive } from "./persistence/Layers/QueuedTurnPromotions";
import { HubWorkRepositoryLive } from "./persistence/Layers/HubWorkRepository";
import { ManagedAttachmentRepositoryLive } from "./persistence/Layers/ManagedAttachments";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Layer } from "effect";

import { AgentGatewayLive } from "./agentGateway/Layers/AgentGateway";
import { AgentGatewayOperationRepositoryLive } from "./agentGateway/Layers/AgentGatewayOperationRepository";
import { AgentGatewayCredentialsWithSecretsLive } from "./agentGateway/Layers/AgentGatewayCredentials";
import { BrowserAutomationHostLive } from "./browserAutomation/Layers/BrowserAutomationHost";
import { AutomationRunReactorLive } from "./automation/Layers/AutomationRunReactor";
import { AutomationSchedulerLive } from "./automation/Layers/AutomationScheduler";
import { AutomationServiceLive } from "./automation/Layers/AutomationService";
import { AutomationWatchGatesLive } from "./automation/Layers/AutomationWatchGates";
import { CheckpointDiffQueryLive } from "./checkpointing/Layers/CheckpointDiffQuery";
import { CheckpointStoreLive } from "./checkpointing/Layers/CheckpointStore";
import { CheckpointReactorLive } from "./orchestration/Layers/CheckpointReactor";
import { OrchestrationReactorLive } from "./orchestration/Layers/OrchestrationReactor";
import { HubOutputReactorLive } from "./orchestration/Layers/HubOutputReactor";
import { ThreadGitMetadataReactorLive } from "./orchestration/Layers/ThreadGitMetadataReactor";
import { ProviderCommandReactorLive } from "./orchestration/Layers/ProviderCommandReactor";
import { ProviderRuntimeIngestionLive } from "./orchestration/Layers/ProviderRuntimeIngestion";
import { RuntimeReceiptBusLive } from "./orchestration/Layers/RuntimeReceiptBus";
import { SidechatExpiryReactorLive } from "./orchestration/Layers/SidechatExpiryReactor";
import { ThreadSnoozeReactorLive } from "./orchestration/Layers/ThreadSnoozeReactor";
import { UsageLimitRecoveryReactorLive } from "./orchestration/Layers/UsageLimitRecoveryReactor";
import { ThreadDeletionReactorLive } from "./orchestration/Layers/ThreadDeletionReactor";
import { TurnCheckpointCoordinatorLive } from "./orchestration/Layers/TurnCheckpointCoordinator";
import { OrchestrationLayerLive } from "./orchestration/runtimeLayer";

import { DevServerManagerLive } from "./devServerManager";
import { DeviceServiceLive } from "./device/Layers/DeviceService";
import type { DeviceService } from "./device/Services/DeviceService";
import { ComputerServiceLive } from "./computer/Layers/ComputerService";
import { KeybindingsLive } from "./keybindings";
import { MindServiceLive } from "./mind/Layers/MindService";
import { GitCoreLive } from "./git/Layers/GitCore";
import { GitLayerLive, TextGenerationLayerLive } from "./git/runtimeLayer";
import { TerminalLayerLive } from "./terminal/runtimeLayer";
import { AuthControlPlaneLive } from "./auth/Layers/AuthControlPlane";
import { BootstrapCredentialServiceLive } from "./auth/Layers/BootstrapCredentialService";
import { ServerAuthLive } from "./auth/Layers/ServerAuth";
import { ServerAuthPolicyLive } from "./auth/Layers/ServerAuthPolicy";
import { ServerSecretStoreLive } from "./auth/Layers/ServerSecretStore";
import { SessionCredentialServiceLive } from "./auth/Layers/SessionCredentialService";
import { ProfileStatsQueryLive } from "./profileStats";
import { RecapStatsQueryLive } from "./recapStats";
import { UsageAnalyticsQueryLive } from "./usageAnalyticsStats";
import { ThreadSearchQueryLive } from "./threadSearch";
import { ProfileStatsArchiveLive } from "./profileStatsArchive";
import { ServerEventLoopMonitorLive } from "./eventLoopMonitor";
import { ServerLifecycleEventsLive } from "./serverLifecycleEvents";
import { ServerRuntimeStartupLive } from "./serverRuntimeStartup";
import { KeepAwakeLive } from "./keepAwake";
import { ServerSettingsLive } from "./serverSettings";
import { WorkspaceLayerLive } from "./workspace/runtimeLayer";
import { ProjectFaviconResolverLive } from "./project/Layers/ProjectFaviconResolver";
import { ExternalMcpRepositoryLive } from "./externalMcp/Layers/ExternalMcpRepository";
import { ExternalMcpServiceLive } from "./externalMcp/Layers/ExternalMcpService";
import { ExternalMcpGatewayLive } from "./externalMcp/Layers/ExternalMcpGateway";
import { McpConnectorsLive } from "./mcpConnectors/Layers/McpConnectors";
import { ServerEnvironmentLive } from "./environment/Layers/ServerEnvironment";
import { AutomationRepositoryLive } from "./persistence/Layers/AutomationRepository";
import { TodoRepositoryLive } from "./persistence/Layers/TodoRepository";
import { TodoServiceLive } from "./todo/Layers/TodoService";
import { ProjectAgentRepositoryLive } from "./persistence/Layers/ProjectAgentRepository";
import { MindRepositoryLive } from "./persistence/Layers/MindRepository";
import { ProjectAgentReactorLive } from "./projectAgent/Layers/ProjectAgentReactor";
import { ProjectAgentServiceLive } from "./projectAgent/Layers/ProjectAgentService";
import { MateReactorLive } from "./mates/Layers/MateReactor";
import { MateServiceLive } from "./mates/Layers/MateService";
import { MateRepositoryLive } from "./persistence/Layers/MateRepository";
import { ProjectPullRequestPinsLive } from "./persistence/Layers/ProjectPullRequestPins";
import { ProjectionTurnRepositoryLive } from "./persistence/Layers/ProjectionTurns";
import { OrchestrationEventDeliveryRepositoryLive } from "./persistence/Layers/OrchestrationEventDeliveries";
import { ProviderRuntimeEventRepositoryLive } from "./persistence/Layers/ProviderRuntimeEvents";
import { ThreadDiagnosticsQueryLive } from "./diagnostics/Layers/ThreadDiagnosticsQuery";
import { ManagedAttachmentCleanupLive } from "./managedAttachmentCleanup";
import { PullRequestServiceLive } from "./pullRequests/Layers/PullRequestService";
import { PullRequestAutoFixRepositoryLive } from "./persistence/Layers/PullRequestAutoFixRepository";
import { PullRequestAutoFixServiceLive } from "./pullRequestAutoFix/Layers/PullRequestAutoFixService";
import { ComposerPredictionServiceLive } from "./composerPrediction/Layers/ComposerPredictionService";
import { ChatRecapServiceLive } from "./chatRecaps/Layers/ChatRecapService";
import { GitHubInboxServiceLive } from "./githubInbox/Layers/GitHubInboxService";
import { GitLabCliLive } from "./git/Layers/GitLabCli";
import { ProviderHealthLive } from "./provider/Layers/ProviderHealth";
import { makeServerProviderLayer } from "./provider/runtimeLayer";
import { RemoteSessionRegistryLive } from "./remoteSessions/sessionRegistry";
import { HostConnectionRegistryLive } from "./hostConnections/registry";

export { makeServerProviderLayer } from "./provider/runtimeLayer";

export function provideThreadDeletionReactorDeviceService<
  ReactorServices,
  ReactorError,
  ReactorRequirements,
  DeviceError,
  DeviceRequirements,
>(
  reactorLayer: Layer.Layer<ReactorServices, ReactorError, ReactorRequirements>,
  deviceServiceLayer: Layer.Layer<DeviceService, DeviceError, DeviceRequirements>,
) {
  return reactorLayer.pipe(Layer.provideMerge(deviceServiceLayer));
}

export function makeServerRuntimeServicesLayer(
  options: {
    readonly agentGatewayCredentialsLayer?: typeof AgentGatewayCredentialsWithSecretsLive;
  } = {},
) {
  const agentGatewayCredentialsLayer =
    options.agentGatewayCredentialsLayer ?? AgentGatewayCredentialsWithSecretsLive;

  // Build the runtime graph in flat dependency tiers instead of nesting repeated
  // Layer.provideMerge chains per service. Effect memoizes every layer by reference,
  // so shared services (ServerSettings, Terminal, DeviceService, ComputerService,
  // TodoService, GitHubInboxService, AgentGatewayCredentials) remain singletons while
  // avoiding redundant DAG traversal and ServiceMap merges during Layer.build.

  // Tier 1: Foundation services and leaf repositories (depend only on NodeServices / external inputs).
  const tier1 = Layer.mergeAll(
    ServerSettingsLive,
    agentGatewayCredentialsLayer,
    GitCoreLive,
    GitLayerLive,
    // GitHubInboxService lists GitLab issues through glab.
    GitLabCliLive,
    TextGenerationLayerLive,
    TerminalLayerLive,
    WorkspaceLayerLive,
    ProjectFaviconResolverLive,
    ServerSecretStoreLive,
    ServerAuthPolicyLive,
    BootstrapCredentialServiceLive,
    RemoteSessionRegistryLive,
    RemoteDeviceTrustRepositoryLive,
    RemoteHostTrustRepositoryLive,
    HostConnectionRegistryLive,
    ServerEnvironmentLive,
    ServerLifecycleEventsLive,
    ServerEventLoopMonitorLive,
    ServerRuntimeStartupLive,
    KeybindingsLive,
    BrowserAutomationHostLive,
    DeviceServiceLive,
    ComputerServiceLive,
    ProfileStatsQueryLive,
    RecapStatsQueryLive,
    UsageAnalyticsQueryLive,
    ThreadSearchQueryLive,
    OrchestrationLayerLive,
    RuntimeReceiptBusLive,
    TurnCheckpointCoordinatorLive,
    AutomationRepositoryLive,
    ProjectionTurnRepositoryLive,
    ProjectionThreadMessageRepositoryLive,
    OrchestrationCommandReceiptRepositoryLive,
    QueuedTurnPromotionRepositoryLive,
    HubWorkRepositoryLive,
    ProjectAgentRepositoryLive,
    MateRepositoryLive,
    ManagedAttachmentRepositoryLive,
    AgentGatewayOperationRepositoryLive,
    OrchestrationEventDeliveryRepositoryLive,
    ProviderRuntimeEventRepositoryLive,
    TodoRepositoryLive,
    ExternalMcpRepositoryLive,
    ProjectPullRequestPinsLive,
    PullRequestAutoFixRepositoryLive,
    ThreadDiagnosticsQueryLive,
    MindRepositoryLive,
  ).pipe(Layer.provideMerge(NodeServices.layer));

  // Tier 2: Services depending on Tier 1.
  const tier2 = Layer.mergeAll(
    ProviderHealthLive,
    CheckpointStoreLive,
    DevServerManagerLive,
    SessionCredentialServiceLive,
    TodoServiceLive,
    McpConnectorsLive,
    ManagedAttachmentCleanupLive,
    HubOutputReactorLive,
    ThreadGitMetadataReactorLive,
    SidechatExpiryReactorLive,
    ThreadSnoozeReactorLive,
    KeepAwakeLive,
    ExternalMcpServiceLive,
    GitHubInboxServiceLive,
    PullRequestAutoFixServiceLive,
    ComposerPredictionServiceLive,
    // Inbox chat recaps (Beta): listens for finished turns; inert on Stable.
    ChatRecapServiceLive,
    AutomationServiceLive,
    // Mind domain service over its repository; the SQL client is provided upstream.
    MindServiceLive,
  ).pipe(Layer.provideMerge(tier1));

  // Tier 3: Services depending on Tier 2 (CheckpointStore, SessionCredential, Automation, GitHubInbox, ExternalMcpService).
  const tier3 = Layer.mergeAll(
    CheckpointDiffQueryLive,
    CheckpointReactorLive,
    ProfileStatsArchiveLive,
    AuthControlPlaneLive,
    PullRequestServiceLive,
    ProviderRuntimeIngestionLive,
    ExternalMcpGatewayLive,
    ProjectAgentServiceLive,
    AutomationRunReactorLive,
  ).pipe(Layer.provideMerge(tier2));

  // SynMate shares the initialized Hub and pull request services with the runtime.
  const tier3WithMates = MateServiceLive.pipe(Layer.provideMerge(tier3));

  // Tier 4: Services depending on Tier 3 (AuthControlPlane, ProfileStatsArchive, ProjectAgentService).
  const tier4 = Layer.mergeAll(
    ServerAuthLive,
    ThreadDeletionReactorLive,
    ProviderCommandReactorLive,
    ProjectAgentReactorLive,
    MateReactorLive,
    AgentGatewayLive,
    // Watch gates read pull requests (tier 3).
    AutomationWatchGatesLive,
  ).pipe(Layer.provideMerge(tier3WithMates));

  // Tier 5: Top-level orchestration reactors depending on ProviderCommandReactor & ProviderRuntimeIngestion.
  // The automation scheduler hands each due pass the watch gate checker (tier 4).
  return Layer.mergeAll(
    OrchestrationReactorLive,
    UsageLimitRecoveryReactorLive,
    AutomationSchedulerLive,
  ).pipe(Layer.provideMerge(tier4));
}

/**
 * Compose the two top-level server graphs around one credential layer. Provider
 * adapters issue tokens from this registry and the HTTP gateway verifies those
 * same tokens, so constructing them independently would break scoped MCP.
 */
export function makeServerApplicationLayers() {
  const agentGatewayCredentialsLayer = AgentGatewayCredentialsWithSecretsLive;
  const runtimeServicesLayer = makeServerRuntimeServicesLayer({
    agentGatewayCredentialsLayer,
  });
  // Provider start/discovery gates must observe the same settings instance as
  // the RPC layer. Reusing this layer in the final graph lets Effect memoize a
  // single ServerSettings service instead of capturing private defaults.
  const providerLayer = makeServerProviderLayer({ agentGatewayCredentialsLayer }).pipe(
    Layer.provideMerge(ServerSettingsLive),
  );
  return {
    runtimeServicesLayer,
    providerLayer,
  } as const;
}
