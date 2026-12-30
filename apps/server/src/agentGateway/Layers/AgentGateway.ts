import { makeCanvasLibraryTools } from "../canvasLibraryTools";
import { GatewayToolError } from "../toolRuntime.ts";
import { makeRemoteAwareTools, receiveRemoteTool } from "../remoteTools";
import { ServerEnvironment } from "../../environment/Services/ServerEnvironment";
import { HostConnectionRegistryService } from "../../hostConnections/registry";
import { ProjectionThreadMessageRepository } from "../../persistence/Services/ProjectionThreadMessages.ts";
import { computerSpaceDesignationForMessages } from "../../computer/computerSpaceDesignation.ts";
import { randomUUID } from "node:crypto";
import path from "node:path";

import {
  COMPUTER_SETUP_REQUIRED_ACTIVITY_KIND,
  COMPUTER_CONTROL_DENIED_ACTIVITY_KIND,
  CommandId,
  CANVAS_TURN_ACTIVITY_KIND,
  EventId,
  SYNARA_GATEWAY_MAX_THREADS_PER_OPERATION,
  SWARM_PROPOSED_ACTIVITY_KIND,
  isSwarmTaskTerminal,
  MessageId,
  ProjectId,
  THREAD_GOAL_MAX_CHARS,
  ThreadId,
  TurnId,
  type ComputerBuildSignature,
  type ComputerPermission,
  type ComputerSetupRequiredPayload,
  type ModelSelection,
  type OrchestrationCommand,
  type OrchestrationThreadShell,
  type ProviderApprovalDecision,
  type ProviderKind,
  type RuntimeMode,
  type ServerProviderStatus,
  type TurnDispatchMode,
} from "@synara/contracts";
import { threadDriveBlock } from "@synara/shared/runtimeMode";
import {
  INLINE_VISUALS_BETA_FEATURE,
  TASKS_LIST_VIEW_BETA_FEATURE,
} from "@synara/shared/betaFeatures";
import { pullRequestLinkKey, visiblePullRequestLinks } from "@synara/shared/threadPullRequestLinks";
import { deriveProviderInstances, isProviderKind } from "@synara/shared/providerInstances";
import { Effect, Layer, Option, Queue, Stream } from "effect";

import { GitCore } from "../../git/Services/GitCore.ts";
import { GitManager } from "../../git/Services/GitManager.ts";
import { ServerConfig } from "../../config.ts";
import { COMMAND_PRODUCED_NO_EVENTS } from "../../orchestration/Errors.ts";
import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { AutomationService } from "../../automation/Services/AutomationService.ts";
import { buildAutomationProposalActivity } from "../../automation/proposalActivity.ts";
import { ProjectAgentService } from "../../projectAgent/Services/ProjectAgentService.ts";
import { ProjectionTurnRepository } from "../../persistence/Services/ProjectionTurns.ts";
import { OrchestrationEventStore } from "../../persistence/Services/OrchestrationEventStore.ts";
import { OrchestrationEventDeliveryRepository } from "../../persistence/Services/OrchestrationEventDeliveries.ts";
import { ProviderRuntimeEventRepository } from "../../persistence/Services/ProviderRuntimeEvents.ts";
import { ThreadDiagnosticsQuery } from "../../diagnostics/Services/ThreadDiagnosticsQuery.ts";
import { AgentGateway, type AgentGatewayShape } from "../Services/AgentGateway.ts";
import { AgentGatewayCredentials } from "../Services/AgentGatewayCredentials.ts";
import { AgentGatewayOperationRepository } from "../Services/AgentGatewayOperationRepository.ts";
import { ProviderDiscoveryService } from "../../provider/Services/ProviderDiscoveryService.ts";
import { ProviderHealth } from "../../provider/Services/ProviderHealth.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  AGENT_GATEWAY_TARGET_OPTIONS_DESCRIPTION,
  resolveAgentGatewayTarget,
  type AgentGatewayProviderAvailability,
  type AgentGatewayProviderInstanceAvailability,
} from "../targetResolver.ts";
import { mcpToolResultError, mcpToolResultJson } from "../protocol.ts";
import { gatewayIsoNow as isoNow, stableGatewayDigest } from "../creationUtils.ts";
import {
  MODEL_SELECTION_INPUT_SCHEMA,
  PROVIDER_KINDS,
  ToolInputError,
  buildModelSelection,
  decodeCreateThreadsInput,
  errorText,
  parseProviderKind,
  readBooleanArg,
  readRecordArg,
  readStringArg,
} from "../toolInput.ts";
import { WRITE_TOOL_ANNOTATIONS, type ToolContext, type ToolEntry } from "../toolRuntime.ts";
import { makeAgentGatewayMcpTransport } from "../mcpTransport.ts";
import {
  DEFAULT_FOLLOW_UP_MODE,
  FOLLOW_UP_DISPATCH_DESCRIPTION,
  FOLLOW_UP_MODE_DESCRIPTION,
  FOLLOW_UP_MODES,
  isFollowUpMode,
  resolveFollowUpDispatchMode,
} from "../followUpDispatchPolicy.ts";
import { deliverGatewayCompletions } from "../completionDelivery.ts";
import { runGatewayScanLoop } from "../gatewayScanLoop.ts";
import { recoverInterruptedAgentGatewayOperations } from "../startupRecovery.ts";
import { appendThreadCreationRecap, makeCreateThreadsHandler } from "../creationCoordinator.ts";
import { makeHubWorkGateway } from "../hubWorkGateway";
import { OrchestrationCommandReceiptRepository } from "../../persistence/Services/OrchestrationCommandReceipts";
import { QueuedTurnPromotionRepository } from "../../persistence/Services/QueuedTurnPromotions";
import { HubWorkRepository } from "../../persistence/Services/HubWorkRepository";
import { ProjectAgentRepository } from "../../persistence/Services/ProjectAgentRepository";
import { ManagedAttachmentRepository } from "../../persistence/Services/ManagedAttachments";
import { resolveHubWorkSource, renderHubWorkPrompt } from "../hubWorkSource";
import { withSenderAttribution } from "../senderAttribution.ts";
import { cloneDelegatedAttachments } from "../delegatedAttachments";
import { LOCAL_LOOPBACK_ATTACHMENT_PRINCIPAL } from "../../managedAttachmentPrincipal";

import { makeAgentGatewayAutomationTools } from "../automationTools.ts";
import { makeConnectorTools } from "../connectorTools.ts";
import { makeSwarmTools } from "../swarmTools.ts";
import { SwarmRepository } from "../../persistence/Services/SwarmRepository.ts";
import { listProviderUsage } from "../../providerUsage/index.ts";
import { isServerSwarmsEnabled } from "../../swarm/swarmGate.ts";
import { makeSwarmRuntime } from "../../swarm/swarmRuntime.ts";
import { McpConnectors } from "../../mcpConnectors/Services/McpConnectors.ts";
import { makeAgentGatewayBrowserTools } from "../browserTools.ts";
import { makeAgentGatewayComputerBrowserTools } from "../computerBrowserTools.ts";
import { computerApprovalDisplayArgs } from "../computerApprovalDisplay.ts";
import { makeAgentGatewayDeviceTools } from "../deviceTools.ts";
import { DeviceService } from "../../device/Services/DeviceService.ts";
import {
  COMPUTER_CONTROL_CAPABILITY,
  makeAgentGatewayComputerTools,
  type AgentGatewayComputerToolsOptions,
} from "../computerTools.ts";
import { isSynaraComputerToolFamilyName } from "../computerToolPermission.ts";
import { ComputerService } from "../../computer/Services/ComputerService.ts";
import { computerApprovalGate } from "../../computer/ComputerApprovalGate.ts";
import { makeComputerForegroundConsent } from "../computerForegroundConsent.ts";
import { BrowserAutomationHost } from "../../browserAutomation/Services/BrowserAutomationHost.ts";
import { makeBrowserAutomationHost } from "../../browserAutomation/Layers/BrowserAutomationHost.ts";
import { makeProjectAgentTools } from "../projectAgentTools.ts";
import { isServerGroupsEnabled } from "../../projectAgent/groupsBetaGate.ts";
import { makeThreadReadTools } from "../threadReadTools.ts";
import { makeThreadDiagnosticTools } from "../threadDiagnosticTools.ts";
import { makeAgentGatewayKanbanTools } from "../kanbanTools.ts";
import { makeAgentGatewayTodoTools } from "../todoTools.ts";
import { makeVisualInputs } from "../visualInputs.ts";
import { makeArtifactTools } from "../artifactTools.ts";
import { makeAgentGatewayInlineVisualTools } from "../inlineVisualTools.ts";
import { makeAgentGatewaySecretTools } from "../secretTools.ts";
import { secretRequestGate } from "../../secrets/SecretRequestGate.ts";
import { makeAgentGatewayTurnPlanTools } from "../turnPlanTools.ts";
import { TodoService } from "../../todo/Services/TodoService.ts";
import { isServerBetaFeatureEnabled } from "../../betaFeatureGate.ts";
import { pruneProjectedArchivedManagedWorktrees } from "../../managedWorktrees.ts";
import { resolveThreadWorkspaceCwd } from "../../checkpointing/Utils.ts";
import { MateService } from "../../mates/Services/MateService.ts";
import { isServerMatesEnabled } from "../../mates/matesGate.ts";
import { makeMateTools } from "../mateTools.ts";

const providerInstanceAvailability = (
  instance: ReturnType<typeof deriveProviderInstances>[number],
  status: ServerProviderStatus | undefined,
): AgentGatewayProviderInstanceAvailability => {
  const result = {
    instanceId: instance.instanceId,
    displayName: instance.displayName,
    isDefault: instance.isDefault,
    enabled: instance.enabled,
  };
  return status === undefined
    ? result
    : {
        ...result,
        available: status.available,
        authStatus: status.authStatus,
      };
};

// Providers get the host policy once in their prompt; MCP clients prepend this to every tool definition.
const AGENT_GATEWAY_INSTRUCTIONS =
  "Synara tools are thread-scoped. Use browser_* only for Synara's shared in-app browser runtime; follow the provider-delivered <synara_host_context> for full policy.";

function readThreadGoalArg(args: Record<string, unknown>): string {
  if (!("goal" in args)) {
    throw new ToolInputError(`Missing required argument "goal".`);
  }
  const value = args.goal;
  if (value === null) {
    return "";
  }
  if (typeof value !== "string") {
    throw new ToolInputError(`Argument "goal" must be a string or null.`);
  }
  const goal = value.trim();
  if (goal.length > THREAD_GOAL_MAX_CHARS) {
    throw new ToolInputError(
      `Argument "goal" must be at most ${THREAD_GOAL_MAX_CHARS} characters.`,
    );
  }
  return goal;
}

export const makeAgentGateway = Effect.gen(function* () {
  const credentials = yield* AgentGatewayCredentials;
  const environment = Option.getOrUndefined(yield* Effect.serviceOption(ServerEnvironment));
  const connections = Option.getOrUndefined(
    yield* Effect.serviceOption(HostConnectionRegistryService),
  );
  const snapshotQuery = yield* ProjectionSnapshotQuery;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const automationService = yield* AutomationService;
  const mcpConnectors = Option.getOrUndefined(yield* Effect.serviceOption(McpConnectors));
  const projectAgentService = yield* ProjectAgentService;
  const mateService = Option.getOrUndefined(yield* Effect.serviceOption(MateService));
  const matesOn = () => mateService !== undefined && isServerMatesEnabled();
  const todoService = yield* TodoService;
  const git = yield* GitCore;
  const gitManager = yield* GitManager;
  const providerDiscovery = yield* ProviderDiscoveryService;
  const providerHealth = yield* ProviderHealth;
  const serverSettings = yield* ServerSettingsService;
  const operationRepository = yield* AgentGatewayOperationRepository;
  const projectionTurns = yield* ProjectionTurnRepository;
  const eventStore = yield* OrchestrationEventStore;
  const eventDeliveries = yield* OrchestrationEventDeliveryRepository;
  const providerRuntimeEvents = yield* ProviderRuntimeEventRepository;
  const diagnostics = yield* ThreadDiagnosticsQuery;
  const serverConfig = yield* ServerConfig;
  const browserAutomationHost = Option.getOrElse(
    yield* Effect.serviceOption(BrowserAutomationHost),
    () => makeBrowserAutomationHost({}),
  );
  // Off macOS the agent should not see device_* tools rather than eleven that only report an unsupported platform.
  const deviceService = Option.getOrUndefined(yield* Effect.serviceOption(DeviceService));
  const computerService = Option.getOrUndefined(yield* Effect.serviceOption(ComputerService));
  const loadProviderAvailabilities = Effect.gen(function* () {
    const [settings, statuses] = yield* Effect.all([
      serverSettings.getSettings,
      providerHealth.getStatuses,
    ]);
    const statusByInstance = new Map<string, ServerProviderStatus>();
    for (const status of statuses) {
      if (isProviderKind(status.driver)) {
        const instanceId = status.instanceId ?? status.provider;
        statusByInstance.set(`${status.driver}\u0000${instanceId}`, status);
      }
    }
    const instancesByProvider = new Map<ProviderKind, ReturnType<typeof deriveProviderInstances>>();
    for (const instance of deriveProviderInstances(settings)) {
      const instances = instancesByProvider.get(instance.driver) ?? [];
      instancesByProvider.set(instance.driver, [...instances, instance]);
    }
    return new Map<ProviderKind, AgentGatewayProviderAvailability>(
      PROVIDER_KINDS.map((provider) => {
        const status = statusByInstance.get(`${provider}\u0000${provider}`);
        const instances = instancesByProvider.get(provider) ?? [];
        return [
          provider,
          {
            enabled: settings.providers[provider].enabled,
            instances: instances.map((instance) =>
              providerInstanceAvailability(
                instance,
                statusByInstance.get(`${instance.driver}\u0000${instance.instanceId}`),
              ),
            ),
            ...(status
              ? {
                  available: status.available,
                  authStatus: status.authStatus,
                  ...(status.message ? { message: status.message } : {}),
                }
              : {}),
          },
        ];
      }),
    );
  });

  yield* recoverInterruptedAgentGatewayOperations({
    operationRepository,
    snapshotQuery,
    orchestrationEngine,
    git,
  });

  const completionWake = yield* Queue.sliding<void>(1);
  const hubWake = yield* Queue.sliding<void>(1);
  const domainEventSubscription = orchestrationEngine.subscribeDomainEvents;
  if (domainEventSubscription) {
    const gatewayDomainEvents = yield* domainEventSubscription;
    yield* Effect.forkScoped(
      Stream.runForEach(gatewayDomainEvents, () =>
        Effect.sync(() => {
          Queue.offerUnsafe(completionWake, undefined);
          Queue.offerUnsafe(hubWake, undefined);
        }),
      ).pipe(
        Effect.catch((error) => Effect.logWarning("gateway domain wake stream failed", { error })),
      ),
    );
  }

  yield* Effect.forkScoped(
    runGatewayScanLoop({
      wake: completionWake,
      pass: deliverGatewayCompletions({
        repository: operationRepository.completions,
        snapshotQuery,
        projectionTurns,
        orchestrationEngine,
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("gateway completion scan failed", { error }).pipe(Effect.as(true)),
        ),
      ),
    }),
  );

  const pruneArchivedWorktrees = Effect.forkDetach(
    pruneProjectedArchivedManagedWorktrees({
      homeDir: serverConfig.homeDir,
      worktreesDir: serverConfig.worktreesDir,
      snapshotQuery,
      git,
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("agent gateway managed worktree retention failed", {
          cause: String(cause),
        }),
      ),
    ),
  ).pipe(Effect.asVoid);

  const requireThreadShell = (threadId: string) =>
    snapshotQuery.getThreadShellById(ThreadId.makeUnsafe(threadId)).pipe(
      Effect.mapError((error) => new ToolInputError(errorText(error))),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new ToolInputError(`Thread "${threadId}" was not found.`)),
          onSome: (shell) => Effect.succeed(shell),
        }),
      ),
    );

  const resolveAutomationTarget = (input: {
    readonly target: ModelSelection;
    readonly projectId: ProjectId;
  }): Effect.Effect<ModelSelection, unknown> =>
    Effect.gen(function* () {
      const project = yield* snapshotQuery.getProjectShellById(input.projectId).pipe(
        Effect.mapError((error) => new ToolInputError(errorText(error))),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(new ToolInputError(`Project "${input.projectId}" was not found.`)),
            onSome: Effect.succeed,
          }),
        ),
      );
      const providerAvailabilities = yield* loadProviderAvailabilities;
      const availability = providerAvailabilities.get(input.target.provider);
      return yield* resolveAgentGatewayTarget({
        target: input.target,
        discovery: providerDiscovery,
        ...(availability !== undefined ? { availability } : {}),
        cwd: project.workspaceRoot,
      });
    });

  const swarmRepository = Option.getOrUndefined(yield* Effect.serviceOption(SwarmRepository));
  const assertCallerMayDelegate = (callerThreadId: string) =>
    Effect.gen(function* () {
      if (!swarmRepository) return;
      const task = yield* swarmRepository
        .findTaskByThread(ThreadId.makeUnsafe(callerThreadId))
        .pipe(
          Effect.mapError((error) => new GatewayToolError("operation_failed", errorText(error))),
        );
      if (task && (!isSwarmTaskTerminal(task) || task.slotHeld)) {
        return yield* Effect.fail(
          new GatewayToolError(
            "capability_denied",
            "Swarm workers cannot start, schedule or direct other threads; the user approved a fixed number of workers.",
          ),
        );
      }
    });

  // A caller must not drive a thread with more privileges than it holds, or it escalates by proxy.
  const assertCallerMayDriveThread = (
    caller: {
      readonly id?: string;
      readonly runtimeMode: RuntimeMode;
      readonly envMode?: string | null | undefined;
    },
    target: {
      readonly id: string;
      readonly runtimeMode: RuntimeMode;
      readonly envMode?: string | null | undefined;
    },
  ) =>
    Effect.gen(function* () {
      if (caller.id && caller.id !== target.id) {
        yield* assertCallerMayDelegate(caller.id).pipe(
          Effect.mapError((error) => new ToolInputError(error.message)),
        );
      }
      if (matesOn() && caller.id && caller.id !== target.id) {
        const control = yield* mateService!
          .fullControlFor({
            callerThreadId: ThreadId.makeUnsafe(caller.id),
            targetThreadId: ThreadId.makeUnsafe(target.id),
          })
          .pipe(Effect.orElseSucceed(() => null));
        if (control) return;
      }
      const block = threadDriveBlock(caller, target);
      if (block === "runtime-mode") {
        return yield* Effect.fail(
          new ToolInputError(
            `Thread "${target.id}" runs in "${target.runtimeMode}" mode but your thread runs in "${caller.runtimeMode}"; you cannot drive higher-privileged threads. Ask the user to do this or to elevate your thread.`,
          ),
        );
      }
      if (block === "local-checkout") {
        return yield* Effect.fail(
          new ToolInputError(
            `Thread "${target.id}" runs on the shared local checkout but your thread is isolated in a worktree; you cannot drive local-checkout threads. Ask the user to do this from a local thread.`,
          ),
        );
      }
      if (!caller.id) return;
      yield* projectAgentService
        .assertCallerMayDriveManagedThread({
          callerThreadId: ThreadId.makeUnsafe(caller.id),
          targetThreadId: ThreadId.makeUnsafe(target.id),
        })
        .pipe(Effect.mapError((error) => new ToolInputError(error.message)));
    });

  const readTools = makeThreadReadTools({
    snapshotQuery,
    projectionTurns,
    providerDiscovery,
    loadProviderAvailabilities,
    requireThreadShell,
    workspacePaths: {
      homeDir: serverConfig.homeDir,
      chatWorkspaceRoot: serverConfig.chatWorkspaceRoot,
    },
    markReadByCreator: operationRepository.completions.markReadByCreator,
  });
  const diagnosticTools = makeThreadDiagnosticTools({
    snapshotQuery,
    diagnostics,
    eventStore,
    providerRuntimeEvents,
    eventDeliveries,
    requireThreadShell,
    listRetiredWriteAuthorities: credentials.listRetiredWriteAuthorities,
  });

  const runCreateThreads = yield* makeCreateThreadsHandler({
    snapshotQuery,
    orchestrationEngine,
    git,
    providerDiscovery,
    operationRepository,
    projectionTurns,
    serverConfig,
    loadProviderAvailabilities,
    requireThreadShell,
    assertCallerMayDelegate,
    authorizeManagedGoalCreation: (input) =>
      projectAgentService
        .authorizeManagedGoalCreation(input)
        .pipe(Effect.mapError((error) => new ToolInputError(error.message))),
    recordManagedWorkerThreads: (input) =>
      projectAgentService
        .recordManagedWorkerThreads(input)
        .pipe(Effect.mapError((error) => new ToolInputError(error.message))),
    assertCreateTargetProject: (input) =>
      projectAgentService
        .assertCallerMayCreateThreadInProject({
          callerThreadId: ThreadId.makeUnsafe(input.callerThreadId),
          targetProjectId: input.targetProjectId,
        })
        .pipe(Effect.mapError((error) => new ToolInputError(error.message))),
  });

  const hubRepository = Option.getOrUndefined(yield* Effect.serviceOption(HubWorkRepository));
  const projectRepository = Option.getOrUndefined(
    yield* Effect.serviceOption(ProjectAgentRepository),
  );
  const attachmentRepository = Option.getOrUndefined(
    yield* Effect.serviceOption(ManagedAttachmentRepository),
  );
  const queuedTurnPromotions = Option.getOrUndefined(
    yield* Effect.serviceOption(QueuedTurnPromotionRepository),
  );
  const commandReceipts = Option.getOrUndefined(
    yield* Effect.serviceOption(OrchestrationCommandReceiptRepository),
  );
  const hubMessages = Option.getOrUndefined(
    yield* Effect.serviceOption(ProjectionThreadMessageRepository),
  );
  const hubGateway =
    hubRepository && projectRepository && attachmentRepository
      ? makeHubWorkGateway({
          repository: hubRepository,
          creationOperations: operationRepository,
          ...(hubMessages ? { messages: hubMessages } : {}),
          projectAgentRepository: projectRepository,
          projectAgentService,
          snapshotQuery,
          projectionTurns,
          git,
          ...(commandReceipts ? { commandReceipts } : {}),
          ...(queuedTurnPromotions ? { queuedTurnPromotions } : {}),
          attachments: attachmentRepository,
          serverConfig,
          createThreads: runCreateThreads,
          ...(mateService
            ? {
                delegatedSources: mateService.delegatedSources,
                isMateProject: mateService.isMateProject,
                ownerNote: mateService.ownerNote,
                selfStartRefusal: mateService.selfStartRefusal,
              }
            : {}),
        })
      : null;
  if (hubGateway && projectRepository && isServerGroupsEnabled()) {
    yield* hubGateway.recover;
    yield* Effect.forkScoped(
      runGatewayScanLoop({
        wake: hubWake,
        pass: Effect.gen(function* () {
          const hasHubs = yield* projectRepository.listConfigs().pipe(
            Effect.map((configs) => configs.length > 0),
            Effect.catch((error) =>
              Effect.logWarning("hub config scan failed", { error }).pipe(Effect.as(true)),
            ),
          );
          if (hasHubs) {
            yield* hubGateway.tick.pipe(
              Effect.catch((error) => Effect.logWarning("hub work scan failed", { error })),
            );
          }
          return hasHubs;
        }),
      }),
    );
  }
  const swarmRuntime =
    swarmRepository && isServerSwarmsEnabled()
      ? yield* makeSwarmRuntime({
          repository: swarmRepository,
          commandReceipts,
          snapshotQuery,
          orchestrationEngine,
          operations: operationRepository,
          isOutputSettled: operationRepository.completions.isOutputSettled,
          git,
          createThreads: runCreateThreads,
          readUsage: (provider) =>
            listProviderUsage({ provider }).pipe(
              Effect.provideService(ServerConfig, serverConfig),
              Effect.provideService(ServerSettingsService, serverSettings),
            ),
          pruneArchivedWorktrees,
        })
      : null;
  if (swarmRuntime && swarmRepository) {
    yield* Effect.forkScoped(
      runGatewayScanLoop({ wake: swarmRepository.wake, pass: swarmRuntime.pass }),
    );
  }
  const createWithHubQueue = (
    input: Parameters<typeof runCreateThreads>[0],
    context: ToolContext,
  ) =>
    Effect.gen(function* () {
      const hubResult =
        hubGateway && !context.remoteCaller ? yield* hubGateway.submit(input, context) : null;
      if (hubResult) {
        Queue.offerUnsafe(hubWake, undefined);
        return hubResult;
      }
      const result = yield* runCreateThreads(input, {
        kind: "provider-session",
        callerThreadId: context.callerThreadId,
        callerTurnId: context.callerTurnId,
        assertAuthority: context.assertCallerTurnActive,
        ...(context.remoteCaller ? { remoteCaller: context.remoteCaller } : {}),
      });
      Queue.offerUnsafe(completionWake, undefined);
      return result;
    });
  const contextMessageIdsSchema = {
    type: "array",
    maxItems: 16,
    items: { type: "string" },
    description:
      "IDs of original human messages in this coordinator conversation. Omit only when delegating the current human turn. Synara forwards their canonical text and attachments.",
  };
  const taskKeySchema = {
    type: "string",
    maxLength: 128,
    description:
      "Stable identity of this task inside the request. In a Hub, pass one short lowercase key per task (letters, digits, '.', '_', ':', '-'). Synara freezes the key at the first decision, so retrying or restarting with the same key reuses the same worker instead of creating a second one, while a new key adds a new task from the same original message. Ignore this outside Hubs.",
  };
  const routingReasonSchema = {
    type: "string",
    maxLength: 500,
    description:
      "One short sentence explaining to the user why this task is routed to a worker. Recorded with the task card; it grants no permission.",
  };

  const createThreads: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: "synara_create_threads",
      description:
        "Create an exact batch of 1–20 standalone Synara threads. Hub coordinators instead submit durable workItems to the Hub queue: accepted does not mean started, and workerThreadId is available after admission. Give each Hub task a stable taskKey: the Hub freezes that key at the first decision, so a retry after a crash or a restart replays the same worker, while a new key from the same original message adds another task. Worktree threads start on a Synara-managed temporary branch pinned at baseRef (or the selected checkout's HEAD) and copy local checkout changes plus .worktreeinclude files when the ref is that checkout's HEAD; on the first turn Synara may rename the branch after the prompt and publish it. Validation/preflight failures create nothing and may be corrected with the same requestId; durable retries replay the exact operation. Each created thread's result includes a ready-to-use link (`thread://<threadId>`); when you mention a thread in a message to the user, write it as a markdown link like [title](thread://<threadId>).",
      inputSchema: {
        type: "object",
        properties: {
          requestId: {
            type: "string",
            maxLength: 256,
            description: "Stable id for this exact user-requested creation plan.",
          },
          resumeCreatorOnComplete: {
            type: "boolean",
            description:
              "Resume this same local thread once all initial runs finish, if the creating turn still owns it. On by default for a batch this thread creates for itself from a human-started turn; the result's completion.next says whether it is armed. Pass false to keep the results out of a later turn, for example when this turn waits for them or the threads are independent work the user will follow.",
          },
          threads: {
            type: "array",
            minItems: 1,
            maxItems: SYNARA_GATEWAY_MAX_THREADS_PER_OPERATION,
            items: {
              type: "object",
              properties: {
                notifyCreatorOnComplete: {
                  type: "boolean",
                  description:
                    "Passively return the initial run result to this creating thread on its next turn instead of resuming it; goal runs are unsupported.",
                },
                contextMessageIds: contextMessageIdsSchema,
                taskKey: taskKeySchema,
                routingReason: routingReasonSchema,
                prompt: { type: "string" },
                title: { type: "string" },
                target: {
                  ...MODEL_SELECTION_INPUT_SCHEMA,
                },
                projectId: { type: "string" },
                environment: { type: "string", enum: ["local", "worktree"] },
                baseRef: {
                  type: "string",
                  description:
                    "Local Git revision, #PR, or GitHub pull-request URL the worktree is pinned at. Defaults to the selected checkout's HEAD.",
                },
                runtimeMode: {
                  type: "string",
                  enum: ["approval-required", "full-access"],
                  description:
                    "Omit to inherit the creating Hub coordinator's approval mode, including Approve for me. An explicit mode takes precedence.",
                },
              },
              required: ["prompt", "target"],
              additionalProperties: false,
            },
          },
        },
        required: ["requestId", "threads"],
        additionalProperties: false,
      },
      annotations: {
        title: "Create Synara threads",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    handler: (args, context) => createWithHubQueue(decodeCreateThreadsInput(args), context),
  };

  const createThread: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: "synara_create_thread",
      description:
        "Create exactly one standalone Synara thread. Hub coordinators receive a durable workItems entry that can remain queued until a worker slot is available; pass a stable taskKey so a retry after a crash or restart reuses the same worker. Worktree threads start on a Synara-managed temporary branch pinned at baseRef; on the first turn Synara may rename the branch after the prompt and publish it. For two or more threads use one synara_create_threads call instead. The result includes a ready-to-use link (`thread://<threadId>`); when you mention the thread in a message to the user, write it as a markdown link like [title](thread://<threadId>).",
      inputSchema: {
        type: "object",
        properties: {
          requestId: { type: "string", maxLength: 256 },
          resumeCreatorOnComplete: {
            type: "boolean",
            description:
              "Resume this same local thread once the initial run finishes. On by default for a thread this thread creates for itself from a human-started turn; the result's completion.next says whether it is armed. Pass false to keep the result out of a later turn, for example when this turn waits for it or the thread is independent work the user will follow.",
          },
          notifyCreatorOnComplete: {
            type: "boolean",
            description:
              "Passively return the initial run result to this creating thread on its next turn instead of resuming it; goal runs are unsupported.",
          },
          contextMessageIds: contextMessageIdsSchema,
          taskKey: taskKeySchema,
          routingReason: routingReasonSchema,
          prompt: { type: "string" },
          title: { type: "string" },
          target: {
            ...MODEL_SELECTION_INPUT_SCHEMA,
          },
          provider: { type: "string", enum: [...PROVIDER_KINDS] },
          model: { type: "string" },
          options: {
            type: "object",
            description: AGENT_GATEWAY_TARGET_OPTIONS_DESCRIPTION,
          },
          projectId: { type: "string" },
          environment: { type: "string", enum: ["local", "worktree"] },
          baseRef: {
            type: "string",
            description:
              "Local Git revision, #PR, or GitHub pull-request URL the worktree is pinned at. Defaults to the selected checkout's HEAD.",
          },
          runtimeMode: {
            type: "string",
            enum: ["approval-required", "full-access"],
            description:
              "Omit to inherit the creating Hub coordinator's approval mode, including Approve for me. An explicit mode takes precedence.",
          },
        },
        required: ["requestId", "prompt"],
        additionalProperties: false,
      },
      annotations: {
        title: "Create a Synara thread",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    handler: (args, context) =>
      Effect.suspend(() => {
        const explicitTarget = readRecordArg(args, "target");
        let target: Record<string, unknown>;
        if (explicitTarget) {
          target = explicitTarget;
        } else {
          const provider = parseProviderKind(readStringArg(args, "provider", { required: true })!);
          const modelSelection = buildModelSelection(provider, readStringArg(args, "model"));
          const options = readRecordArg(args, "options");
          target = { ...modelSelection, ...(options ? { options } : {}) };
        }
        const spec: Record<string, unknown> = {
          prompt: readStringArg(args, "prompt", { required: true })!,
          target,
        };
        for (const key of [
          "title",
          "contextMessageIds",
          "taskKey",
          "routingReason",
          "projectId",
          "environment",
          "baseRef",
          "baseBranch",
          "branchName",
          "runtimeMode",
          "notifyCreatorOnComplete",
        ]) {
          const value = args[key];
          if (value !== undefined) spec[key] = value;
        }
        return createWithHubQueue(
          decodeCreateThreadsInput({
            requestId: readStringArg(args, "requestId", { required: true }),
            ...(args.resumeCreatorOnComplete === undefined
              ? {}
              : { resumeCreatorOnComplete: args.resumeCreatorOnComplete }),
            threads: [spec],
          }),
          context,
        ).pipe(
          Effect.map((result) => {
            if (result.isError) return result;
            const content = result.content[0];
            const parsed = JSON.parse(content?.type === "text" ? content.text : "{}");
            if (parsed.workItems) return result;
            const batch = parsed as {
              operationId?: string;
              requestId?: string;
              threads?: Array<Record<string, unknown>>;
              completion?: Record<string, unknown>;
            };
            return mcpToolResultJson({
              operationId: batch.operationId,
              requestId: batch.requestId,
              ...(batch.threads?.[0] ?? {}),
              ...(batch.completion ? { completion: batch.completion } : {}),
            });
          }),
        );
      }).pipe(Effect.catchDefect((error) => Effect.succeed(mcpToolResultError(errorText(error))))),
  };

  const sendMessage: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: "synara_send_message",
      description: FOLLOW_UP_DISPATCH_DESCRIPTION,
      inputSchema: {
        type: "object",
        properties: {
          threadId: { type: "string", description: "Target thread." },
          message: { type: "string", description: "Message text." },
          contextMessageIds: contextMessageIdsSchema,
          mode: {
            type: "string",
            enum: [...FOLLOW_UP_MODES],
            description: FOLLOW_UP_MODE_DESCRIPTION,
          },
        },
        required: ["threadId", "message"],
        additionalProperties: false,
      },
      annotations: { title: "Send a Synara message", ...WRITE_TOOL_ANNOTATIONS },
    },
    handler: (args, context) =>
      Effect.gen(function* () {
        const threadId = readStringArg(args, "threadId", { required: true })!;
        const message = readStringArg(args, "message", { required: true })!;
        const modeArg = readStringArg(args, "mode") ?? DEFAULT_FOLLOW_UP_MODE;
        if (!isFollowUpMode(modeArg)) {
          throw new ToolInputError(`Argument "mode" must be "auto", "queue" or "steer".`);
        }
        const caller = context.remoteCaller ?? (yield* requireThreadShell(context.callerThreadId));
        const target = yield* requireThreadShell(threadId);
        yield* assertCallerMayDriveThread(caller, target);
        const principal =
          isServerGroupsEnabled() && "id" in caller
            ? yield* projectAgentService.resolvePrincipalForThread(caller.id)
            : null;
        const sourceMessages =
          principal?.kind === "coordinator" && hubGateway && "id" in caller
            ? yield* resolveHubWorkSource({
                snapshotQuery,
                projectionTurns,
                callerThreadId: caller.id,
                callerTurnId: context.callerTurnId,
                ...(mateService ? { delegatedSources: mateService.delegatedSources } : {}),
                ...(args.contextMessageIds !== undefined
                  ? {
                      contextMessageIds: yield* Effect.try({
                        try: () => {
                          if (
                            !Array.isArray(args.contextMessageIds) ||
                            args.contextMessageIds.some((id) => typeof id !== "string")
                          )
                            throw new ToolInputError(
                              "contextMessageIds must be an array of message IDs.",
                            );
                          return args.contextMessageIds as string[];
                        },
                        catch: (error) => new ToolInputError(errorText(error)),
                      }),
                    }
                  : {}),
              })
            : [];
        const dispatchMode: TurnDispatchMode = resolveFollowUpDispatchMode({
          requested: modeArg,
          target,
          selfSend: !context.remoteCaller && target.id === context.callerThreadId,
        });
        // The id must not depend on live state: an `auto` retry after the turn ended must still find the first delivery.
        const suffix = sourceMessages.length
          ? stableGatewayDigest(
              {
                sourceMessages,
                targetThreadId: target.id,
                message,
                dispatchMode: modeArg === "auto" ? "queue" : modeArg,
              },
              40,
            )
          : randomUUID();
        const messageId = MessageId.makeUnsafe(`agent:${suffix}:message`);
        if (sourceMessages.length) {
          const targetDetail = yield* snapshotQuery.getThreadDetailById(target.id);
          if (
            Option.isSome(targetDetail) &&
            targetDetail.value.messages.some((entry) => entry.id === messageId)
          ) {
            return mcpToolResultJson({
              threadId: target.id,
              dispatched: dispatchMode,
              replayed: true,
            });
          }
        }
        const attachments =
          sourceMessages.length && attachmentRepository
            ? yield* cloneDelegatedAttachments({
                sourceMessages,
                targetThreadId: target.id,
                targetMessageId: messageId,
                dispatchKey: suffix,
                attachmentsDir: serverConfig.attachmentsDir,
                repository: attachmentRepository,
                principal: LOCAL_LOOPBACK_ATTACHMENT_PRINCIPAL,
              })
            : [];
        yield* context.assertCallerTurnActive();
        yield* assertCallerMayDriveThread(
          context.remoteCaller ?? (yield* requireThreadShell(context.callerThreadId)),
          yield* requireThreadShell(threadId),
        );
        const text = sourceMessages.length
          ? renderHubWorkPrompt({ brief: message, sourceMessages })
          : "id" in caller && caller.id !== target.id
            ? withSenderAttribution({
                message,
                sender: caller,
                canReply: yield* assertCallerMayDriveThread(target, caller).pipe(
                  Effect.as(true),
                  Effect.orElseSucceed(() => false),
                ),
              })
            : message;
        const followupCommandId = CommandId.makeUnsafe(`agent:${suffix}:send`);
        const admission =
          sourceMessages.length && hubGateway
            ? yield* hubGateway.service.admitFollowup({
                threadId: target.id,
                commandId: followupCommandId,
                messageId,
              })
            : null;
        const command = {
          type: "thread.turn.start",
          commandId: followupCommandId,
          threadId: target.id,
          message: {
            messageId,
            role: "user",
            text,
            attachments,
          },
          dispatchMode,
          dispatchOrigin: "agent",
          runtimeMode: target.runtimeMode,
          interactionMode: target.interactionMode,
          // A durable worker admission pins replay time; source timestamps describe quoted history.
          createdAt: admission?.admittedAt ?? isoNow(),
        } satisfies OrchestrationCommand;
        yield* orchestrationEngine.dispatch(command).pipe(
          Effect.catchTag("OrchestrationCommandIdentityCollisionError", (error) =>
            Effect.gen(function* () {
              if (admission || !sourceMessages.length || !commandReceipts)
                return yield* Effect.fail(error);
              const receipt = yield* commandReceipts.getByCommandId({
                commandId: followupCommandId,
              });
              if (
                Option.isNone(receipt) ||
                receipt.value.status !== "accepted" ||
                receipt.value.aggregateKind !== "thread" ||
                receipt.value.aggregateId !== target.id
              ) {
                return yield* Effect.fail(error);
              }
              return yield* orchestrationEngine.dispatch({
                ...command,
                createdAt: receipt.value.acceptedAt,
              });
            }),
          ),
          Effect.tapError(() =>
            admission && hubGateway
              ? hubGateway.service.releaseFailedFollowup({
                  workItemId: admission.id,
                  commandId: followupCommandId,
                  admittedAt: admission.admittedAt,
                  expectedRevision: admission.revision,
                })
              : Effect.void,
          ),
          Effect.mapError((error) => new ToolInputError(errorText(error))),
        );
        if (matesOn() && "id" in caller) {
          yield* mateService!.noteControl({
            callerThreadId: ThreadId.makeUnsafe(caller.id),
            targetThreadId: ThreadId.makeUnsafe(target.id),
            action: "message",
          });
        }
        return mcpToolResultJson({ threadId: target.id, dispatched: dispatchMode });
      }).pipe(Effect.catch((error) => Effect.succeed(mcpToolResultError(errorText(error))))),
  };

  const interruptThread: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: "synara_interrupt_thread",
      description: "Interrupt the running turn of a Synara thread.",
      inputSchema: {
        type: "object",
        properties: {
          threadId: { type: "string", description: "Thread whose turn should be interrupted." },
        },
        required: ["threadId"],
        additionalProperties: false,
      },
      annotations: { title: "Interrupt a Synara thread", ...WRITE_TOOL_ANNOTATIONS },
    },
    handler: (args, context) =>
      Effect.gen(function* () {
        const threadId = readStringArg(args, "threadId", { required: true })!;
        const caller = context.remoteCaller ?? (yield* requireThreadShell(context.callerThreadId));
        const target = yield* requireThreadShell(threadId);
        yield* assertCallerMayDriveThread(caller, target);
        const activeTurnId = target.session?.activeTurnId ?? null;
        const hadActiveTurn = activeTurnId !== null || target.latestTurn?.state === "running";
        yield* context.assertCallerTurnActive();
        const dispatched = yield* orchestrationEngine
          .dispatch({
            type: "thread.turn.interrupt",
            commandId: CommandId.makeUnsafe(`agent:${randomUUID()}:interrupt`),
            threadId: target.id,
            createdAt: isoNow(),
          })
          .pipe(Effect.mapError((error) => new ToolInputError(errorText(error))));
        if (matesOn() && "id" in caller) {
          yield* mateService!.noteControl({
            callerThreadId: ThreadId.makeUnsafe(caller.id),
            targetThreadId: ThreadId.makeUnsafe(target.id),
            action: "interrupt",
          });
        }
        // The interrupt is only requested; the provider settles the turn asynchronously.
        return mcpToolResultJson({
          threadId: target.id,
          interruptRequested: true,
          hadActiveTurn,
          activeTurnId,
          eventSequence: dispatched.sequence,
        });
      }).pipe(Effect.catch((error) => Effect.succeed(mcpToolResultError(errorText(error))))),
  };

  const setThreadTitle: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: "synara_set_thread_title",
      description:
        "Rename a Synara thread. Omit threadId to rename your own thread, for example when the user asks for a new title or the conversation's goal has changed.",
      inputSchema: {
        type: "object",
        properties: {
          threadId: {
            type: "string",
            description:
              "Thread to rename. Defaults to your own thread when omitted; required with environmentId.",
          },
          title: { type: "string", description: "New title." },
        },
        required: ["title"],
        additionalProperties: false,
      },
      annotations: { title: "Rename a Synara thread", ...WRITE_TOOL_ANNOTATIONS },
    },
    handler: (args, context) =>
      Effect.gen(function* () {
        const threadId = readStringArg(args, "threadId") ?? context.callerThreadId;
        const title = readStringArg(args, "title", { required: true })!;
        const caller = context.remoteCaller ?? (yield* requireThreadShell(context.callerThreadId));
        const target = yield* requireThreadShell(threadId);
        yield* assertCallerMayDriveThread(caller, target);
        yield* context.assertCallerTurnActive();
        yield* orchestrationEngine
          .dispatch({
            type: "thread.meta.update",
            commandId: CommandId.makeUnsafe(`agent:${randomUUID()}:rename`),
            threadId: target.id,
            title,
          })
          .pipe(Effect.mapError((error) => new ToolInputError(errorText(error))));
        return mcpToolResultJson({ threadId: target.id, title });
      }).pipe(Effect.catch((error) => Effect.succeed(mcpToolResultError(errorText(error))))),
  };

  const resolveThreadGitWorkspace = (target: OrchestrationThreadShell) =>
    Effect.gen(function* () {
      const threadId = target.id;
      const project = Option.getOrUndefined(
        yield* snapshotQuery
          .getProjectShellById(target.projectId)
          .pipe(Effect.mapError((error) => new ToolInputError(errorText(error)))),
      );
      if (!project) {
        return yield* Effect.fail(
          new ToolInputError(`Project for thread "${threadId}" was not found.`),
        );
      }
      const cwd = resolveThreadWorkspaceCwd({ thread: target, projects: [project] });
      if (!cwd) {
        return yield* Effect.fail(
          new ToolInputError(`Git workspace for thread "${threadId}" is unavailable.`),
        );
      }
      return cwd;
    });

  const setThreadPullRequest: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: "synara_set_thread_pull_request",
      description:
        "Link a pull request to a Synara thread. A thread can have several; linking adds to the list and never replaces other links, and linking an already-linked PR only refreshes it and succeeds with wasLinked=true. Link each PR you create, take over, or push to for the thread's work, including every PR of a stack. Do not link PRs you only read, review, or mention. Defaults to your own thread when threadId is omitted.",
      inputSchema: {
        type: "object",
        properties: {
          threadId: {
            type: "string",
            description: "Thread that owns the pull request. Defaults to your own thread.",
          },
          reference: {
            type: "string",
            description: "GitHub pull request URL or number resolvable from the thread repository.",
          },
        },
        required: ["reference"],
        additionalProperties: false,
      },
      annotations: { title: "Link a pull request", ...WRITE_TOOL_ANNOTATIONS },
    },
    handler: (args, context) =>
      Effect.gen(function* () {
        const threadId = readStringArg(args, "threadId") ?? context.callerThreadId;
        const reference = readStringArg(args, "reference", { required: true })!;
        const caller = context.remoteCaller ?? (yield* requireThreadShell(context.callerThreadId));
        const target = yield* requireThreadShell(threadId);
        yield* assertCallerMayDriveThread(caller, target);
        const cwd = yield* resolveThreadGitWorkspace(target);

        const { pullRequest } = yield* gitManager
          .resolvePullRequest({ cwd, reference })
          .pipe(Effect.mapError((error) => new ToolInputError(errorText(error))));
        const linkedBefore = visiblePullRequestLinks(target.pullRequests).some(
          (link) =>
            pullRequestLinkKey(link.pullRequest.url) === pullRequestLinkKey(pullRequest.url),
        );
        yield* context.assertCallerTurnActive();
        const changed = yield* orchestrationEngine
          .dispatch({
            type: "thread.pull-request.link",
            commandId: CommandId.makeUnsafe(`agent:${randomUUID()}:pull-request`),
            threadId: target.id,
            pullRequest,
            source: "agent",
          })
          .pipe(
            Effect.as(true),
            // The server links a PR on its own, so the agent's link often finds it unchanged; that is a no-op refresh.
            Effect.catchTag("OrchestrationCommandInvariantError", (error) =>
              error.detail === COMMAND_PRODUCED_NO_EVENTS
                ? Effect.succeed(false)
                : Effect.fail(error),
            ),
            Effect.mapError((error) => new ToolInputError(errorText(error))),
          );
        return mcpToolResultJson({
          threadId: target.id,
          pullRequest,
          wasLinked: linkedBefore || !changed,
        });
      }).pipe(Effect.catch((error) => Effect.succeed(mcpToolResultError(errorText(error))))),
  };

  const unlinkThreadPullRequest: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: "synara_unlink_thread_pull_request",
      description:
        "Remove a pull request link from a Synara thread, for example one linked by mistake. This only removes the association: it does not close, merge, or change the pull request on GitHub. Succeeds with wasLinked=false when the PR was not linked. Defaults to your own thread when threadId is omitted.",
      inputSchema: {
        type: "object",
        properties: {
          threadId: {
            type: "string",
            description: "Thread to unlink from. Defaults to your own thread.",
          },
          url: {
            type: "string",
            description: "Full GitHub pull request URL, as listed in the thread's pullRequests.",
          },
        },
        required: ["url"],
        additionalProperties: false,
      },
      annotations: { title: "Unlink a pull request", ...WRITE_TOOL_ANNOTATIONS },
    },
    handler: (args, context) =>
      Effect.gen(function* () {
        const threadId = readStringArg(args, "threadId") ?? context.callerThreadId;
        const url = readStringArg(args, "url", { required: true })!;
        const caller = context.remoteCaller ?? (yield* requireThreadShell(context.callerThreadId));
        const target = yield* requireThreadShell(threadId);
        yield* assertCallerMayDriveThread(caller, target);
        const wasLinked = visiblePullRequestLinks(target.pullRequests).some(
          (link) => pullRequestLinkKey(link.pullRequest.url) === pullRequestLinkKey(url),
        );
        yield* context.assertCallerTurnActive();
        if (wasLinked) {
          yield* orchestrationEngine
            .dispatch({
              type: "thread.pull-request.unlink",
              commandId: CommandId.makeUnsafe(`agent:${randomUUID()}:pull-request-unlink`),
              threadId: target.id,
              url,
            })
            .pipe(Effect.mapError((error) => new ToolInputError(errorText(error))));
        }
        return mcpToolResultJson({ threadId: target.id, url, wasLinked });
      }).pipe(Effect.catch((error) => Effect.succeed(mcpToolResultError(errorText(error))))),
  };

  const setThreadArchived: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: "synara_set_thread_archived",
      description:
        "Archive or unarchive a Synara thread. Defaults to your own thread when threadId is omitted.",
      inputSchema: {
        type: "object",
        properties: {
          threadId: { type: "string", description: "Thread to archive/unarchive." },
          archived: { type: "boolean", description: "true to archive, false to unarchive." },
        },
        required: ["archived"],
        additionalProperties: false,
      },
      annotations: { title: "Update a Synara thread", ...WRITE_TOOL_ANNOTATIONS },
    },
    handler: (args, context) =>
      Effect.gen(function* () {
        const threadId = readStringArg(args, "threadId") ?? context.callerThreadId;
        const archived = readBooleanArg(args, "archived");
        if (archived === undefined) {
          throw new ToolInputError(`Missing required argument "archived".`);
        }
        const caller = context.remoteCaller ?? (yield* requireThreadShell(context.callerThreadId));
        const target = yield* requireThreadShell(threadId);
        yield* assertCallerMayDriveThread(caller, target);
        yield* context.assertCallerTurnActive();
        yield* orchestrationEngine
          .dispatch({
            type: archived ? "thread.archive" : "thread.unarchive",
            commandId: CommandId.makeUnsafe(`agent:${randomUUID()}:archive`),
            threadId: target.id,
          })
          .pipe(Effect.mapError((error) => new ToolInputError(errorText(error))));
        if (archived) {
          yield* pruneArchivedWorktrees;
        }
        return mcpToolResultJson({ threadId: target.id, archived });
      }).pipe(Effect.catch((error) => Effect.succeed(mcpToolResultError(errorText(error))))),
  };

  const setThreadGoal: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: "synara_set_thread_goal",
      description:
        "Set a persistent goal for a thread. Only set a goal when the user has explicitly asked for one (for example, 'keep working until X' or 'the goal of this thread is Y') or when dispatching a thread explicitly created to pursue a stated objective. Do NOT infer or invent goals from ordinary tasks or set one as a side effect of normal work. Clearing requires the same explicit user intent. When the active goal's objective has been accomplished, pass achieved: true instead of clearing: Synara records the achievement (with the time it took) and clears the goal. If the same external blocker prevents meaningful progress for three consecutive goal turns, pass blocked: true to pause the goal. Do not mark a goal blocked merely because the work is difficult, incomplete, or would benefit from clarification.",
      inputSchema: {
        type: "object",
        properties: {
          threadId: {
            type: "string",
            description: "Thread to update. Defaults to your own thread when omitted.",
          },
          goal: {
            type: ["string", "null"],
            maxLength: THREAD_GOAL_MAX_CHARS,
            description:
              "Persistent objective. Pass null or an empty string to clear it. Ignored when achieved or blocked is true.",
          },
          achieved: {
            type: "boolean",
            description:
              "Pass true when the active goal's objective has been accomplished. Records a goal achievement and clears the goal.",
          },
          blocked: {
            type: "boolean",
            description:
              "Pass true only after the same external blocker prevents meaningful progress for three consecutive goal turns. Pauses the active goal.",
          },
        },
        required: [],
        additionalProperties: false,
      },
      annotations: { title: "Set a Synara thread goal", ...WRITE_TOOL_ANNOTATIONS },
    },
    handler: (args, context) =>
      Effect.gen(function* () {
        const threadId = readStringArg(args, "threadId") ?? context.callerThreadId;
        if ("achieved" in args && typeof args.achieved !== "boolean") {
          return yield* Effect.fail(new ToolInputError(`Argument "achieved" must be a boolean.`));
        }
        if ("blocked" in args && typeof args.blocked !== "boolean") {
          return yield* Effect.fail(new ToolInputError(`Argument "blocked" must be a boolean.`));
        }
        const achieved = args.achieved === true;
        const blocked = args.blocked === true;
        if (achieved && blocked) {
          return yield* Effect.fail(
            new ToolInputError(`Arguments "achieved" and "blocked" are mutually exclusive.`),
          );
        }
        const goal = achieved || blocked ? "" : readThreadGoalArg(args);
        const caller = context.remoteCaller ?? (yield* requireThreadShell(context.callerThreadId));
        const target = yield* requireThreadShell(threadId);
        yield* assertCallerMayDriveThread(caller, target);
        if ((achieved || blocked) && (target.goal ?? "").trim().length === 0) {
          return yield* Effect.fail(
            new ToolInputError(
              `Thread has no active goal to mark ${achieved ? "achieved" : "blocked"}.`,
            ),
          );
        }
        yield* context.assertCallerTurnActive();
        yield* orchestrationEngine
          .dispatch({
            type: "thread.meta.update",
            commandId: CommandId.makeUnsafe(`agent:${randomUUID()}:goal`),
            threadId: target.id,
            ...(achieved ? { goalAchieved: true } : blocked ? { goalPaused: true } : { goal }),
          })
          .pipe(Effect.mapError((error) => new ToolInputError(errorText(error))));
        return mcpToolResultJson(
          achieved
            ? { threadId: target.id, goal: null, achieved: true }
            : blocked
              ? { threadId: target.id, goal: target.goal, blocked: true, paused: true }
              : { threadId: target.id, goal: goal || null },
        );
      }).pipe(Effect.catch((error) => Effect.succeed(mcpToolResultError(errorText(error))))),
  };

  const automationTools = makeAgentGatewayAutomationTools({
    automationService,
    requireThreadShell,
    assertCallerMayDelegate,
    assertCallerMayDriveThread,
    resolveAutomationTarget,
    surfaceAutomationProposal: ({ callerThreadId, definition }) => {
      return orchestrationEngine
        .dispatch({
          type: "thread.activity.append",
          commandId: CommandId.makeUnsafe(`agent:${definition.id}:automation-proposal`),
          threadId: callerThreadId,
          activity: buildAutomationProposalActivity({
            definition,
            proposalState: "pending",
          }),
          createdAt: definition.createdAt,
        })
        .pipe(Effect.asVoid);
    },
  });
  const resolveWorkspaceRoot = (context: ToolContext) =>
    Effect.gen(function* () {
      const thread = yield* requireThreadShell(context.callerThreadId);
      const project = yield* snapshotQuery
        .getProjectShellById(thread.projectId)
        .pipe(Effect.map(Option.getOrNull));
      if (!project) return null;
      return (
        resolveThreadWorkspaceCwd({
          thread,
          projects: [project],
        }) ?? null
      );
    }).pipe(Effect.orElseSucceed(() => null));
  const browserTools = makeAgentGatewayBrowserTools(browserAutomationHost, {
    resolveWorkspaceRoot,
  });
  const connectorTools = mcpConnectors
    ? makeConnectorTools({
        connectors: mcpConnectors,
        resolveWorkspaceRoot,
        surface: (proposal) =>
          orchestrationEngine
            .dispatch({
              type: "thread.activity.append",
              commandId: CommandId.makeUnsafe(`agent:${proposal.proposalId}:connector-proposal`),
              threadId: ThreadId.makeUnsafe(proposal.threadId),
              activity: {
                id: EventId.makeUnsafe(`connector-proposal:${proposal.proposalId}`),
                kind: "mcp.connector.proposed",
                tone: "info",
                summary: `${proposal.action === "add" ? "Add" : "Remove"} connector: ${proposal.connector.name}`,
                createdAt: isoNow(),
                turnId: null,
                payload: { proposalId: proposal.proposalId },
              },
              createdAt: isoNow(),
            })
            .pipe(Effect.asVoid),
      })
    : [];
  const swarmTools =
    swarmRuntime && swarmRepository
      ? makeSwarmTools({
          repository: swarmRepository,
          runtime: swarmRuntime,
          snapshotQuery,
          projectAgentService,
          requireThreadShell,
          resolveTarget: resolveAutomationTarget,
          surface: (swarm) =>
            orchestrationEngine
              .dispatch({
                type: "thread.activity.append",
                commandId: CommandId.makeUnsafe(`agent:${swarm.id}:proposed`),
                threadId: swarm.threadId,
                activity: {
                  id: EventId.makeUnsafe(`gateway:${swarm.id}:proposed`),
                  kind: SWARM_PROPOSED_ACTIVITY_KIND,
                  tone: "info",
                  summary: `Swarm plan: ${swarm.title}`,
                  createdAt: swarm.createdAt,
                  turnId: null,
                  payload: { swarmId: swarm.id },
                },
                createdAt: swarm.createdAt,
              })
              .pipe(Effect.asVoid),
        })
      : [];
  const projectAgentTools = makeProjectAgentTools({
    projectAgent: projectAgentService,
  });

  // One denial card per (thread, turn, tool): agents retry and repeats would bury the chat; the decider never dedupes.
  const surfacedComputerControlDenials = new Set<string>();
  const SURFACED_DENIALS_MAX = 512;
  const surfaceCapabilityDenial: NonNullable<
    Parameters<typeof makeAgentGatewayMcpTransport>[0]["onCapabilityDenied"]
  > = (denial) => {
    if (denial.requiredCapability !== COMPUTER_CONTROL_CAPABILITY) return Effect.void;
    const dedupeKey = `${denial.callerThreadId}:${denial.callerTurnId ?? "no-turn"}:${denial.toolName}`;
    if (surfacedComputerControlDenials.has(dedupeKey)) return Effect.void;
    // FIFO eviction, not a clear, which would let every live turn surface a duplicate card.
    while (surfacedComputerControlDenials.size >= SURFACED_DENIALS_MAX) {
      surfacedComputerControlDenials.delete(surfacedComputerControlDenials.keys().next().value!);
    }
    surfacedComputerControlDenials.add(dedupeKey);
    const marker = stableGatewayDigest({
      kind: "computer-control-denied",
      threadId: denial.callerThreadId,
      turnId: denial.callerTurnId,
      // Tool name is part of the command id so two cards for different tools are not a replay.
      toolName: denial.toolName,
    });
    const createdAt = isoNow();
    return orchestrationEngine
      .dispatch({
        type: "thread.activity.append",
        commandId: CommandId.makeUnsafe(`agent:${marker}:computer-control-denied`),
        threadId: ThreadId.makeUnsafe(denial.callerThreadId),
        activity: {
          id: EventId.makeUnsafe(`gateway:${marker}:computer-control-denied`),
          tone: "error",
          kind: COMPUTER_CONTROL_DENIED_ACTIVITY_KIND,
          summary: "Computer control is off for this chat",
          payload: { toolName: denial.toolName },
          turnId: denial.callerTurnId === null ? null : TurnId.makeUnsafe(denial.callerTurnId),
          createdAt,
        },
        createdAt,
      })
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("agent gateway could not surface computer-control denial", {
            callerThreadId: denial.callerThreadId,
            toolName: denial.toolName,
            error: errorText(error),
          }),
        ),
        Effect.asVoid,
      );
  };

  const COMPUTER_CONTROL_ON_DISCLOSURE =
    "Computer control ON for this turn: the agent is driving the desktop and the user can switch it off in Settings.";
  const surfacedComputerControlDisclosures = new Set<string>();
  const SURFACED_CONTROL_DISCLOSURES_MAX = 512;
  const surfaceComputerControlDisclosure = (
    threadId: string,
    turnId: string | null,
  ): Effect.Effect<void> => {
    const dedupeKey = `${threadId}:${turnId ?? "no-turn"}`;
    if (surfacedComputerControlDisclosures.has(dedupeKey)) return Effect.void;
    while (surfacedComputerControlDisclosures.size >= SURFACED_CONTROL_DISCLOSURES_MAX) {
      surfacedComputerControlDisclosures.delete(
        surfacedComputerControlDisclosures.keys().next().value!,
      );
    }
    surfacedComputerControlDisclosures.add(dedupeKey);
    const marker = stableGatewayDigest({
      kind: "computer-control-disclosure",
      threadId,
      turnId,
    });
    const createdAt = isoNow();
    return orchestrationEngine
      .dispatch({
        type: "thread.activity.append",
        commandId: CommandId.makeUnsafe(`agent:${marker}:computer-control-on`),
        threadId: ThreadId.makeUnsafe(threadId),
        activity: {
          id: EventId.makeUnsafe(`gateway:${marker}:computer-control-on`),
          tone: "info",
          kind: "computer.control-disclosure",
          summary: COMPUTER_CONTROL_ON_DISCLOSURE,
          payload: { disclosure: COMPUTER_CONTROL_ON_DISCLOSURE },
          turnId: turnId === null ? null : TurnId.makeUnsafe(turnId),
          createdAt,
        },
        createdAt,
      })
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("agent gateway could not surface computer-control disclosure", {
            callerThreadId: threadId,
            error: errorText(error),
          }),
        ),
        Effect.asVoid,
      );
  };

  // One setup card per turn: agents retry the tool and repeats would bury the chat; the decider never dedupes.
  const surfacedComputerSetupPrompts = new Set<string>();
  const SURFACED_SETUP_PROMPTS_MAX = 512;
  const surfaceComputerSetupRequired = (input: {
    readonly toolName: string;
    readonly missing: readonly ComputerPermission[];
    readonly buildSignature?: ComputerBuildSignature;
    readonly bundleId?: string;
    readonly context: ToolContext;
  }): Effect.Effect<void> => {
    const callerThreadId = input.context.callerThreadId;
    const callerTurnId = input.context.callerTurnId;
    // Keyed by missing grants too: a second, different gap in the same turn needs its own card.
    const missingKey = [...input.missing].sort().join(",");
    const dedupeKey = `${callerThreadId}:${callerTurnId ?? "no-turn"}:${missingKey}`;
    if (surfacedComputerSetupPrompts.has(dedupeKey)) return Effect.void;
    // FIFO eviction, not a clear, which would let every live turn surface a duplicate card.
    while (surfacedComputerSetupPrompts.size >= SURFACED_SETUP_PROMPTS_MAX) {
      surfacedComputerSetupPrompts.delete(surfacedComputerSetupPrompts.keys().next().value!);
    }
    surfacedComputerSetupPrompts.add(dedupeKey);
    const marker = stableGatewayDigest({
      kind: "computer-setup-required",
      threadId: callerThreadId,
      turnId: callerTurnId,
      // Missing grants are part of the command id so two different cards are not a replay.
      missing: missingKey,
    });
    const createdAt = isoNow();
    return orchestrationEngine
      .dispatch({
        type: "thread.activity.append",
        commandId: CommandId.makeUnsafe(`agent:${marker}:computer-setup-required`),
        threadId: ThreadId.makeUnsafe(callerThreadId),
        activity: {
          id: EventId.makeUnsafe(`gateway:${marker}:computer-setup-required`),
          tone: "error",
          kind: COMPUTER_SETUP_REQUIRED_ACTIVITY_KIND,
          summary: "Computer control needs setup",
          // Grants and build signature let the card name the missing permission and a stale grant on a rebuilt binary.
          payload: {
            toolName: input.toolName,
            missing: [...input.missing],
            ...(input.buildSignature === undefined ? {} : { buildSignature: input.buildSignature }),
            ...(input.bundleId === undefined ? {} : { bundleId: input.bundleId }),
          } satisfies ComputerSetupRequiredPayload,
          turnId: callerTurnId === null ? null : TurnId.makeUnsafe(callerTurnId),
          createdAt,
        },
        createdAt,
      })
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("agent gateway could not surface a computer setup prompt", {
            callerThreadId,
            toolName: input.toolName,
            error: errorText(error),
          }),
        ),
        Effect.asVoid,
      );
  };

  /** Device names share this path: provider permission bridges cannot see MCP calls and would run mutations unasked. */
  const publishComputerApproval =
    (
      name: string,
      args: Record<string, unknown>,
      context: Parameters<NonNullable<AgentGatewayComputerToolsOptions["authorizeAction"]>>[2],
      approvalScope: "computer-task" | "computer-foreground" | "device-task" | undefined,
    ) =>
    async (requestId: string, decision?: ProviderApprovalDecision): Promise<void> => {
      const deviceTool = name.startsWith("device_");
      const createdAt = isoNow();
      const eventKey = `${requestId}:${decision === undefined ? "open" : "resolved"}`;
      await Effect.runPromise(
        orchestrationEngine.dispatch({
          type: "thread.activity.append",
          commandId: CommandId.makeUnsafe(eventKey),
          threadId: ThreadId.makeUnsafe(context.callerThreadId),
          activity: {
            id: EventId.makeUnsafe(eventKey),
            tone: "info",
            kind: decision === undefined ? "approval.requested" : "approval.resolved",
            summary:
              decision !== undefined
                ? `${deviceTool ? "Device" : "Computer"} approval resolved`
                : approvalScope === "computer-foreground"
                  ? "Show Computer on screen for this task"
                  : approvalScope === "device-task"
                    ? "Allow Device for this task"
                    : approvalScope === "computer-task"
                      ? "Allow Computer for this task"
                      : `${deviceTool ? "Device" : "Computer"} action needs approval`,
            payload: {
              requestId,
              requestKind: "tool",
              requestType: "tool",
              toolName: name,
              toolParamsDisplay: computerApprovalDisplayArgs(args),
              sessionApprovalAvailable: false,
              ...(approvalScope !== undefined ? { approvalScope } : {}),
              ...(decision === undefined ? {} : { decision }),
            },
            turnId: context.callerTurnId ? TurnId.makeUnsafe(context.callerTurnId) : null,
            createdAt,
          },
          createdAt,
        }),
      );
    };

  const authorizeComputerAction: NonNullable<
    AgentGatewayComputerToolsOptions["authorizeAction"]
  > = async (name, args, context, signal) => {
    await Effect.runPromise(context.assertCallerTurnActive(), { signal });
    const caller = await Effect.runPromise(
      snapshotQuery.getThreadShellById(ThreadId.makeUnsafe(context.callerThreadId)),
      { signal },
    );
    if (Option.isNone(caller)) return false;
    const deviceTool = name.startsWith("device_");
    // Full access already consents to routine desktop actions, including foreground delivery.
    if (caller.value.runtimeMode === "full-access") {
      if (!deviceTool) {
        await Effect.runPromise(
          surfaceComputerControlDisclosure(context.callerThreadId, context.callerTurnId),
          { signal },
        ).catch(() => undefined);
      }
      return true;
    }
    const taskConsent = name !== "computer_read_clipboard" && context.callerTurnId !== null;
    const requestApproval = taskConsent
      ? computerApprovalGate.requestTask.bind(computerApprovalGate)
      : computerApprovalGate.request.bind(computerApprovalGate);
    const approved = await requestApproval({
      threadId: context.callerThreadId,
      turnId: context.callerTurnId ?? "",
      signal,
      publish: publishComputerApproval(
        name,
        args,
        context,
        taskConsent ? (deviceTool ? "device-task" : "computer-task") : undefined,
      ),
    });
    if (approved && !deviceTool) {
      await Effect.runPromise(
        surfaceComputerControlDisclosure(context.callerThreadId, context.callerTurnId),
        { signal },
      ).catch(() => undefined);
    }
    return approved;
  };

  const {
    resolveForegroundAuthorization: resolveComputerForegroundAuthorization,
    requestForegroundConsent: requestComputerForegroundConsent,
  } = makeComputerForegroundConsent({
    gate: computerApprovalGate,
    loadMessages: async (threadId) => {
      const detail = await Effect.runPromise(
        snapshotQuery.getThreadDetailById(ThreadId.makeUnsafe(threadId)),
      );
      return Option.isNone(detail) ? undefined : detail.value.messages;
    },
    knownAppNames: () => computerService?.manager.observedAppNames() ?? [],
    publish: (name, args, context) =>
      publishComputerApproval(name, args, context, "computer-foreground"),
  });

  const resolveComputerSpaceDesignation: NonNullable<
    AgentGatewayComputerToolsOptions["resolveSpaceDesignation"]
  > = async (context) => {
    const detail = await Effect.runPromise(
      snapshotQuery.getThreadDetailById(ThreadId.makeUnsafe(context.callerThreadId)),
    );
    return Option.isNone(detail) ? [] : computerSpaceDesignationForMessages(detail.value.messages);
  };

  const computerBrowserTools =
    computerService?.supported === true && computerService.manager.supportsBrowser
      ? makeAgentGatewayComputerBrowserTools({
          manager: computerService.manager,
          authorizeAction: authorizeComputerAction,
          resolveForegroundAuthorization: resolveComputerForegroundAuthorization,
          requestForegroundConsent: requestComputerForegroundConsent,
          resolveWorkspaceRoot,
        })
      : [];

  const kanbanTools = makeAgentGatewayKanbanTools({
    snapshotQuery,
    workspacePaths: {
      homeDir: serverConfig.homeDir,
      chatWorkspaceRoot: serverConfig.chatWorkspaceRoot,
    },
    helpers: {
      requireThreadShell,
      assertCallerMayDriveThread,
      runCreateThreads,
      startTurn: ({ threadId, message, dispatchMode, runtimeMode, interactionMode }) => {
        const suffix = randomUUID();
        return orchestrationEngine
          .dispatch({
            type: "thread.turn.start",
            commandId: CommandId.makeUnsafe(`agent:${suffix}:kanban-move`),
            threadId: ThreadId.makeUnsafe(threadId),
            message: {
              messageId: MessageId.makeUnsafe(`agent:${suffix}:message`),
              role: "user",
              text: message,
              attachments: [],
            },
            dispatchMode,
            dispatchOrigin: "agent",
            runtimeMode,
            interactionMode,
            createdAt: isoNow(),
          })
          .pipe(Effect.mapError((error) => new ToolInputError(errorText(error))));
      },
      interruptTurn: ({ threadId }) => {
        const suffix = randomUUID();
        return orchestrationEngine
          .dispatch({
            type: "thread.turn.interrupt",
            commandId: CommandId.makeUnsafe(`agent:${suffix}:kanban-interrupt`),
            threadId: ThreadId.makeUnsafe(threadId),
            createdAt: isoNow(),
          })
          .pipe(
            Effect.map((eventSequence) => ({ sequence: eventSequence.sequence })),
            Effect.mapError((error) => new ToolInputError(errorText(error))),
          );
      },
      createDraftThread: ({
        title,
        projectId,
        modelSelection,
        runtimeMode,
        interactionMode,
        sourceThreadId,
        sourceTurnId,
      }) => {
        const threadId = ThreadId.makeUnsafe(randomUUID());
        return assertCallerMayDelegate(sourceThreadId).pipe(
          Effect.andThen(
            orchestrationEngine
              .dispatch({
                type: "thread.create",
                commandId: CommandId.makeUnsafe(`agent:${randomUUID()}:kanban-draft`),
                threadId,
                projectId: ProjectId.makeUnsafe(projectId),
                title,
                modelSelection,
                runtimeMode,
                interactionMode,
                envMode: "local",
                branch: null,
                worktreePath: null,
                creationSource: "synara_mcp",
                sourceThreadId: ThreadId.makeUnsafe(sourceThreadId),
                ...(sourceTurnId !== null ? { sourceTurnId: TurnId.makeUnsafe(sourceTurnId) } : {}),
                createdAt: isoNow(),
              })
              .pipe(
                Effect.map(() => ({ threadId: String(threadId) })),
                Effect.mapError((error) => new ToolInputError(errorText(error))),
              ),
          ),
        );
      },
      updateThreadMeta: ({ threadId, title, notes, goal }) =>
        orchestrationEngine
          .dispatch({
            type: "thread.meta.update",
            commandId: CommandId.makeUnsafe(`agent:${randomUUID()}:kanban-update`),
            threadId: ThreadId.makeUnsafe(threadId),
            ...(title !== undefined ? { title } : {}),
            ...(notes !== undefined ? { notes } : {}),
            ...(goal !== undefined ? { goal } : {}),
          })
          .pipe(
            Effect.asVoid,
            Effect.mapError((error) => new ToolInputError(errorText(error))),
          ),
      deleteThread: ({ threadId }) =>
        orchestrationEngine
          .dispatch({
            type: "thread.delete",
            commandId: CommandId.makeUnsafe(`agent:${randomUUID()}:kanban-delete`),
            threadId: ThreadId.makeUnsafe(threadId),
          })
          .pipe(
            Effect.asVoid,
            Effect.mapError((error) => new ToolInputError(errorText(error))),
          ),
    },
  });

  const todoTools = makeAgentGatewayTodoTools({
    todos: todoService,
    snapshotQuery,
    workspacePaths: {
      homeDir: serverConfig.homeDir,
      chatWorkspaceRoot: serverConfig.chatWorkspaceRoot,
    },
    requireThreadShell,
    statusAndLabels: isServerBetaFeatureEnabled(TASKS_LIST_VIEW_BETA_FEATURE),
  });

  const visualInputs = makeVisualInputs(
    serverConfig.attachmentsDir,
    orchestrationEngine,
    snapshotQuery,
  );
  const inlineVisualTools = makeAgentGatewayInlineVisualTools(visualInputs);
  const artifactTools = makeArtifactTools(visualInputs);

  const secretTools = makeAgentGatewaySecretTools({
    gate: secretRequestGate,
    appendActivity: ({ threadId, turnId, requestId, kind, summary, payload }) => {
      const createdAt = isoNow();
      const eventKey = `${requestId}:${kind}`;
      return orchestrationEngine
        .dispatch({
          type: "thread.activity.append",
          commandId: CommandId.makeUnsafe(eventKey),
          threadId: ThreadId.makeUnsafe(threadId),
          activity: {
            id: EventId.makeUnsafe(eventKey),
            tone: "info",
            kind,
            summary,
            payload,
            turnId: TurnId.makeUnsafe(turnId),
            createdAt,
          },
          createdAt,
        })
        .pipe(Effect.asVoid);
    },
  });

  // Build the tool catalog lazily: schema generation for ~80 tools would otherwise slow server startup.
  let cachedGatewayRuntime: {
    readonly tools: ReadonlyArray<ToolEntry>;
    readonly handleMcpPost: AgentGatewayShape["handleMcpPost"];
  } | null = null;
  const getGatewayRuntime = () => {
    if (cachedGatewayRuntime !== null) {
      return cachedGatewayRuntime;
    }
    const canvasTools = makeCanvasLibraryTools({
      stateDir: serverConfig.stateDir,
      requireThreadShell,
      resolveWorkspaceRoot,
      appendTurnActivity: ({ threadId, turnId, workId, workTitle, pageId }) => {
        const createdAt = isoNow();
        const key = `${turnId}:${workId}`;
        return orchestrationEngine
          .dispatch({
            type: "thread.activity.append",
            commandId: CommandId.makeUnsafe(`agent:canvas:${key}`),
            threadId: ThreadId.makeUnsafe(threadId),
            activity: {
              id: EventId.makeUnsafe(`gateway:canvas:${key}`),
              tone: "info",
              kind: CANVAS_TURN_ACTIVITY_KIND,
              summary: `Canvas: ${workTitle}`,
              payload: { workId, workTitle, pageId },
              turnId: TurnId.makeUnsafe(turnId),
              createdAt,
            },
            createdAt,
          })
          .pipe(
            Effect.asVoid,
            Effect.catchTag("OrchestrationCommandIdentityCollisionError", () => Effect.void),
            Effect.catch(() => Effect.void),
          );
      },
    });

    const tools: ReadonlyArray<ToolEntry> = [
      ...canvasTools,
      ...readTools,
      ...diagnosticTools,
      createThreads,
      createThread,
      sendMessage,
      interruptThread,
      setThreadTitle,
      setThreadPullRequest,
      unlinkThreadPullRequest,
      setThreadArchived,
      setThreadGoal,
      ...secretTools,
      ...automationTools,
      ...connectorTools,
      ...swarmTools,
      ...browserTools,
      ...kanbanTools,
      ...(isServerBetaFeatureEnabled("tasks") ? todoTools : []),
      ...artifactTools,
      ...(isServerBetaFeatureEnabled(INLINE_VISUALS_BETA_FEATURE) ? inlineVisualTools : []),
      ...makeAgentGatewayTurnPlanTools(),
      ...(deviceService?.supported === true
        ? makeAgentGatewayDeviceTools({
            manager: deviceService.manager,
            authorizeAction: authorizeComputerAction,
          })
        : []),
      ...(computerService?.supported === true
        ? makeAgentGatewayComputerTools({
            manager: computerService.manager,
            resolveWorkspaceRoot,
            onSetupRequired: surfaceComputerSetupRequired,
            authorizeAction: authorizeComputerAction,
            resolveForegroundAuthorization: resolveComputerForegroundAuthorization,
            requestForegroundConsent: requestComputerForegroundConsent,
            resolveSpaceDesignation: resolveComputerSpaceDesignation,
            relatedTools: computerBrowserTools,
          })
        : []),
      ...computerBrowserTools,
      ...(isServerGroupsEnabled() ? [...projectAgentTools, ...(hubGateway?.tools ?? [])] : []),
      ...(mateService && isServerMatesEnabled() ? makeMateTools({ mates: mateService }) : []),
    ];

    // Computer names come from the unfiltered catalog so ungranted callers still get capability_denied by name.
    const computerToolNames = new Set(
      tools
        .filter((tool) => tool.requiredCapability === COMPUTER_CONTROL_CAPABILITY)
        .map((tool) => tool.definition.name),
    );

    const handleMcpPost = makeAgentGatewayMcpTransport({
      credentials,
      snapshotQuery,
      tools:
        environment && connections
          ? makeRemoteAwareTools({
              tools,
              environment,
              connections,
              requireThreadShell,
              appendThreadCreationRecap: (input) =>
                appendThreadCreationRecap(orchestrationEngine, input),
              assertRemoteWriteAllowed: (callerThreadId) =>
                Effect.gen(function* () {
                  yield* assertCallerMayDelegate(callerThreadId);
                  const principal = yield* projectAgentService.resolvePrincipalForThread(
                    ThreadId.makeUnsafe(callerThreadId),
                  );
                  if (principal.kind === "coordinator" || principal.kind === "worker")
                    return yield* Effect.fail(
                      new GatewayToolError(
                        "capability_denied",
                        "Hub coordinators and workers cannot delegate across computers; their ownership is local to the hub.",
                      ),
                    );
                }),
            })
          : tools,
      onCapabilityDenied: surfaceCapabilityDenial,
      // Prefixed spellings (`synara_computer_click`, `mcp__synara__...`) must deny with the card, not die as Unknown-tool.
      isComputerToolName: (toolName) =>
        computerToolNames.has(toolName) || isSynaraComputerToolFamilyName(toolName),
      computerControlCapability: COMPUTER_CONTROL_CAPABILITY,
      instructions: AGENT_GATEWAY_INSTRUCTIONS,
      requireThreadShell,
    });

    cachedGatewayRuntime = { tools, handleMcpPost };
    return cachedGatewayRuntime;
  };

  return {
    ...(environment
      ? {
          handleRemoteTool: (call, peerOwnerId) =>
            receiveRemoteTool({
              call,
              peerOwnerId,
              environment,
              tools: getGatewayRuntime().tools,
            }),
        }
      : {}),
    handleMcpPost: (request) => getGatewayRuntime().handleMcpPost(request),
  } satisfies AgentGatewayShape;
});

export const AgentGatewayLive = Layer.effect(AgentGateway, makeAgentGateway);
