// FILE: MateService.ts (layer)
// Purpose: SynMate on top of Hubs. A mate is a Hub (project kind "group") plus a mate profile; this
//          layer creates and edits them through ProjectAgentService, routes delegations between
//          mate chats with server-resolved provenance, settles them from the target's turns and
//          Hub work, reports back once, posts cards, pushes finished tasks and opens their pull
//          requests (then asks to merge them), computes the merge proof and runs Stop all.
// Layer: Server domain service
// See: docs/plans/mates.md, ../Services/MateService.ts

import * as nodePath from "node:path";

import {
  MATE_BRIEF_MAX_LENGTH,
  MATE_CARD_ACTIVITY_KIND,
  MATE_CARD_BODY_MAX_LENGTH,
  MATE_CARD_RESOLVED_ACTIVITY_KIND,
  MATE_CARD_TITLE_MAX_LENGTH,
  MATE_CONTROL_ACTIVITY_KIND,
  MATE_DELEGATION_ACTIVITY_KIND,
  MATE_DELEGATION_MAX_DEPTH,
  MATE_DELEGATION_MESSAGE_PREFIX,
  MATE_DELEGATION_TERMINAL_STATES,
  MATE_DELEGATIONS_PER_TURN,
  MATE_SELF_STEPS_PER_REQUEST,
  MATE_MAX_CONCURRENT_WORKERS,
  MATE_PARALLEL_TASKS_MAX,
  MATE_MESSAGE_REACTIONS_MAX,
  MATE_REPORT_ACTIVITY_KIND,
  MATE_REPORT_MESSAGE_PREFIX,
  MATE_RULE_ALLOWED_ACTIVITY_KIND,
  MATE_RULES_MAX,
  ApprovalRequestId,
  MateCard,
  CommandId,
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_PROJECT_AGENT_LIMITS,
  EventId,
  MODEL_OPTIONS_BY_PROVIDER,
  MessageId,
  ModelSelection,
  ProjectId,
  MATES_MAIN_MATE_NAME,
  ThreadId,
  TurnId,
  hubWorkItem,
  type Mate,
  type MateCardOutcome,
  type MateCardPullRequest,
  type MateCardTask,
  type MatesMergeInput,
  type MateCardResolution,
  type MateDelegation,
  type MateDelegationNotice,
  type MateDraft,
  type MateMascot,
  type MateMergeProof,
  type MateMessageReactions,
  type MateReportNotice,
  type MateRuleAllowedNotice,
  type MateScope,
  type MateSettings,
  type MateStreamEvent,
  type MatesSnapshot,
  type HubWorkRecord,
  type HubWorkSourceMessage,
  type OrchestrationCommand,
  type OrchestrationMessage,
  type OrchestrationThreadPullRequest,
  type OrchestrationThreadShell,
  type ProjectAgentConfig,
  type ProviderKind,
} from "@synara/contracts";
import { MATE_TEMPLATES, economyModelSlug, suggestMateDrafts } from "@synara/shared/mates";
import { slugifyGroupTitle } from "@synara/shared/groupSlug";
import { isOrdinaryProjectRow } from "@synara/shared/projectContainers";
import { MEMORY_AUTO_DOCUMENT_PATH } from "@synara/shared/projectAgent";
import { threadMentionPathForThreadId } from "@synara/shared/threadMentions";
import { userStoppedTurnId } from "@synara/shared/turnStopActivity";
import {
  Cause,
  Deferred,
  Duration,
  Effect,
  Equal,
  FileSystem,
  Layer,
  Option,
  Path,
  PubSub,
  Queue,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { MATE_DELEGATION_STOP_COMMAND_PREFIX } from "../../orchestration/commandInvariants.ts";
import { stableGatewayDigest } from "../../agentGateway/creationUtils.ts";
import { humanMessageSteeredIntoTurn, isHumanMessage } from "../../agentGateway/hubWorkSource.ts";
import { ServerConfig } from "../../config.ts";
import { TextGeneration } from "../../git/Services/TextGeneration.ts";
import { GitCore } from "../../git/Services/GitCore.ts";
import { GitHubCli } from "../../git/Services/GitHubCli.ts";
import { GitManager } from "../../git/Services/GitManager.ts";
import { pullRequestFromGitActionResult } from "../../git/gitActionPullRequest.ts";
import { prepareGroupWorkspaceRoot } from "../../groupWorkspaceScaffold.ts";
import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  MateRepository,
  type MateDelegationRecord,
  type MateProfileRecord,
  type MateReactionRecord,
} from "../../persistence/Services/MateRepository.ts";
import { HubWorkRepository } from "../../persistence/Services/HubWorkRepository.ts";
import { ProjectAgentRepository } from "../../persistence/Services/ProjectAgentRepository.ts";
import { ProjectionTurnRepository } from "../../persistence/Services/ProjectionTurns.ts";
import { ProjectionThreadMessageRepository } from "../../persistence/Services/ProjectionThreadMessages.ts";
import { QueuedTurnPromotionRepository } from "../../persistence/Services/QueuedTurnPromotions.ts";
import { makeHubWorkService } from "../../projectAgent/hubWorkService.ts";
import { ProjectAgentService } from "../../projectAgent/Services/ProjectAgentService.ts";
import { ProviderHealth } from "../../provider/Services/ProviderHealth.ts";
import { PullRequestService } from "../../pullRequests/Services/PullRequestService.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  clip,
  describeMateScope,
  describeObservedTask,
  renderMateContextSection,
  renderMateGreeting,
  renderDelegationMessage,
  renderDelegationReport,
  renderOwnTaskFallback,
  renderOwnTaskReport,
  summarizeDelegationResult,
  type DelegationReportEntry,
  type FinishedWorkGroup,
  type ObservedTask,
  type OwnTaskFallbackTask,
} from "../matePrompts.ts";
import {
  evaluateOwnTaskRecap,
  OWN_RECAP_MESSAGE_PREFIX,
  OWN_TASK_RECAP_MAX_AGE_MS,
  ownRecapSourceMessageId,
  type OwnRecapGroup,
} from "../ownTaskRecap.ts";
import { ruleCommandOf } from "../mateApprovalRules.ts";
import { rankMateProviders } from "../mateEngines.ts";
import { isReactionEmoji, toggleReaction } from "../mateReactions.ts";
import { ACTIVE_ITEM_STATES, evaluateDelegationSettlement } from "../delegationSettle.ts";
import { briefWithPlacement } from "../delegationPlan.ts";
import { projectsOwnedBy, resolveMateOwner } from "../mateRouting.ts";
import { evaluateMergeProof, summarizeChecks } from "../mergeProof.ts";
import {
  decideDirectMerge,
  MERGE_CARD_OPTION_ID,
  mergeCardDue,
  mergeCardFor,
  mergeCardId,
  pullRequestTextFor,
  SHIP_CARD_OPTION_ID,
  SHIP_CARD_WAITING_NOTE,
  shipCandidate,
  shipCardFor,
  shipCardId,
  shipReadiness,
  withinShipWindow,
} from "../taskPullRequest.ts";
import {
  MateService,
  MateServiceError,
  type MateCaller,
  type MateServiceShape,
} from "../Services/MateService.ts";
import {
  MATES_SUBSCRIPTION_REQUIRED_MESSAGE,
  MATES_UNAVAILABLE_MESSAGE,
  checkServerAltoAccess,
  checkServerAltoDecision,
  altoRefusal,
  isServerMatesEnabled,
  onServerAltoAccessRevoked,
  requiresServerAlto,
} from "../matesGate.ts";
import { makeMateMemory } from "./mateMemory.ts";

const USER = { kind: "user" } as const;
const MAIN_ROLE = "Routes work to the right mate";
const MAIN_MASCOT: MateMascot = { shape: "synara", color: "#1a80fa" };
const RECENT_DELEGATIONS = 60;
const TASKS_PER_MATE = 40;
const RECENT_TASK_MS = 7 * 24 * 60 * 60 * 1000;
const PENDING_TURN_START_POLL_MS = 100;
/** How long a recap waits for a PR's checks before it goes without them. */
const OBSERVED_CHECKS_TIMEOUT_MS = 5_000;
/** Tighter timeout on the interactive turn-context hot path so GitHub never stalls prompt dispatch. */
const TURN_CONTEXT_CHECKS_TIMEOUT_MS = 500;
const PENDING_TURN_START_MAX_POLLS = 100;
/** How often a host that requires Alto, with SynMate streams open, confirms the access they opened with. */
const STREAM_ALTO_RECHECK_MS = 5 * 60_000;
/**
 * How many approval requests the rule matcher remembers at once (mate command requests waiting
 * for the user, and command requests whose provider event has not arrived yet); the oldest go.
 */
const PENDING_RULE_REQUESTS_MAX = 512;
/** One approval request's key in the rule matcher: its thread and its request id. */
const ruleRequestKey = (threadId: string, requestId: string) => `${threadId}\u0000${requestId}`;
/** The answers that turn a card down without doing anything. */
const DISMISS_OPTION_IDS = new Set(["dismiss", "not-now"]);
/** A task whose worker these states hold is stopped by interrupting that worker's turn; a
 * worker waiting on the user (an approval or a question) is mid-turn too. */
const INTERRUPTIBLE_ITEM_STATES = new Set(["starting", "working", "waiting"]);
/** The user stopped the run its worker's chat shows last: the task's `recapSettledAt` is set and
 * no turn was asked of its worker after it. */
const isStoppedRun = (
  item: HubWorkRecord,
  latestTurn: OrchestrationThreadShell["latestTurn"] | null | undefined,
) =>
  item.recapSettledAt !== undefined &&
  (!latestTurn || !(Date.parse(latestTurn.requestedAt) > Date.parse(item.recapSettledAt)));
/** How many interrupted turns' Stop answers a server remembers; the oldest unused goes first. */
const SETTLED_TURN_STOPS_MAX = 1_000;
/** Saved but never delivered: sent without a start, or still waiting for the user's Start. */
/** The delegations a thread's event concerns: those to or from it; all of them for a sweep. */
const relevantTo = (records: readonly MateDelegationRecord[], threadId: ThreadId | undefined) =>
  threadId
    ? records.filter((record) => record.toThreadId === threadId || record.fromThreadId === threadId)
    : records;
const isUndelivered = (record: MateDelegationRecord) =>
  record.settledAt === null &&
  ((record.state === "sent" && record.startedAt === null) || record.state === "awaiting-start");
const decodeModelSelection = Schema.decodeUnknownSync(ModelSelection);
const decodeCard = Schema.decodeUnknownOption(MateCard);

const isoNow = () => new Date().toISOString();
const fail = (message: string, code: MateServiceError["code"], cause?: unknown) =>
  new MateServiceError({ message, code, ...(cause !== undefined ? { cause } : {}) });
const toServiceError =
  (message: string, code: MateServiceError["code"] = "storage") =>
  (cause: unknown) =>
    cause instanceof MateServiceError
      ? cause
      : fail(
          cause &&
            typeof cause === "object" &&
            "message" in cause &&
            typeof cause.message === "string"
            ? `${message} ${cause.message}`
            : message,
          code,
          cause,
        );

const repositoryFromPrUrl = (url: string): string | null => {
  const match = /github\.com\/([^/]+)\/([^/]+)\/pull\/\d+/i.exec(url);
  return match ? `${match[1]}/${match[2]}` : null;
};

const toDelegation = (record: MateDelegationRecord): MateDelegation => ({
  id: record.id,
  requestId: record.requestId,
  rootId: record.rootId,
  depth: record.depth,
  fromMateId: record.fromMateId,
  fromThreadId: record.fromThreadId,
  fromTurnId: record.fromTurnId === null ? null : TurnId.makeUnsafe(record.fromTurnId),
  toMateId: record.toMateId,
  toThreadId: record.toThreadId,
  brief: record.brief,
  state: record.state,
  humanRooted: record.humanRooted,
  resultSummary: record.resultSummary,
  taskIds: record.taskIds,
  createdAt: record.createdAt,
  startedAt: record.startedAt,
  settledAt: record.settledAt,
});

/** The source messages behind `records`, one per message id (a later record's copy wins). */
const mergeSourceMessages = (records: readonly MateDelegationRecord[]) => {
  const sources = new Map<string, HubWorkSourceMessage>();
  for (const record of records)
    for (const source of record.sourceMessages) sources.set(source.messageId, source);
  return [...sources.values()];
};

/** "synara" is SynMate's own shape; any other mate asking for it gets a circle. */
const nonMainMascot = (mascot: MateMascot): MateMascot =>
  mascot.shape === "synara" ? { ...mascot, shape: "circle" } : mascot;

/** What `refreshMateStatus` compares to decide whether a mate changed since it was published. */
const statusSignature = (mate: Mate) =>
  `${mate.status}:${mate.revision}:${mate.updatedAt}:${mate.lastSpokeAt ?? ""}`;

/** Reaction rows (sorted by thread, message, then time) as one entry per message. */
const groupReactions = (records: readonly MateReactionRecord[]): MateMessageReactions[] => {
  const grouped = new Map<string, { threadId: ThreadId; messageId: string; emoji: string[] }>();
  for (const record of records) {
    const key = `${record.threadId}\u0000${record.messageId}`;
    const entry = grouped.get(key) ?? {
      threadId: record.threadId,
      messageId: record.messageId,
      emoji: [],
    };
    // Two adds racing past the cap can store one too many; the wire never carries more.
    if (entry.emoji.length < MATE_MESSAGE_REACTIONS_MAX) entry.emoji.push(record.emoji);
    grouped.set(key, entry);
  }
  return [...grouped.values()];
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const repository = yield* MateRepository;
  const queuedTurnPromotions = yield* QueuedTurnPromotionRepository;
  const projectAgent = yield* ProjectAgentService;
  const projectAgentRepository = yield* ProjectAgentRepository;
  const hubWorkRepository = yield* HubWorkRepository;
  const snapshotQuery = yield* ProjectionSnapshotQuery;
  const projectionTurns = yield* ProjectionTurnRepository;
  const projectionMessages = yield* ProjectionThreadMessageRepository;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const serverConfig = yield* ServerConfig;
  const providerHealth = yield* ProviderHealth;
  const serverSettings = yield* ServerSettingsService;
  const git = yield* GitCore;
  const fileSystem = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const pullRequests = yield* Effect.serviceOption(PullRequestService);
  const gitManager = yield* Effect.serviceOption(GitManager);
  const githubCli = yield* Effect.serviceOption(GitHubCli);
  const textGeneration = yield* Effect.serviceOption(TextGeneration);
  const events = yield* PubSub.unbounded<MateStreamEvent>();
  const createLock = yield* Semaphore.make(1);
  const settleLock = yield* Semaphore.make(1);
  const hubWork = makeHubWorkService({
    repository: hubWorkRepository,
    projectAgentRepository,
    projectAgentService: projectAgent,
    snapshotQuery,
  });
  const lastPublishedStatus = new Map<ProjectId, string>();
  /** Ends each open SynMate stream on a host that requires Alto; one entry per stream. */
  const openStreamRevokers = new Set<() => void>();
  const hasMatesAccess = Effect.suspend(() => {
    if (!isServerMatesEnabled()) return Effect.succeed(false);
    if (!requiresServerAlto()) return Effect.succeed(true);
    return Effect.promise(() => checkServerAltoAccess());
  });
  /**
   * SynMate exists on this host. Enough for stopping, cancelling and dismissing: ending work never
   * needs an entitlement, so a user who signed out or lost Alto can still stop running mates.
   */
  const requireAvailable = Effect.suspend(() =>
    isServerMatesEnabled()
      ? Effect.void
      : Effect.fail(fail(MATES_UNAVAILABLE_MESSAGE, "unavailable")),
  );
  /** SynMate exists and this host's entitlement allows starting or accepting work. */
  const requireEnabled = Effect.gen(function* () {
    yield* requireAvailable;
    if (requiresServerAlto()) {
      const decision = yield* Effect.promise(checkServerAltoDecision);
      if (decision !== "pro") {
        return yield* Effect.fail(
          new MateServiceError(altoRefusal(MATES_SUBSCRIPTION_REQUIRED_MESSAGE, decision)),
        );
      }
    }
  });

  const publish = (event: MateStreamEvent) => PubSub.publish(events, event).pipe(Effect.asVoid);

  // ── Reads ──────────────────────────────────────────────────────────

  const threadShellOption = (threadId: ThreadId) =>
    snapshotQuery
      .getThreadShellById(threadId)
      .pipe(Effect.orElseSucceed(() => Option.none<OrchestrationThreadShell>()));

  const threadShellOrNull = (threadId: ThreadId) =>
    snapshotQuery.getThreadShellById(threadId).pipe(
      Effect.map(Option.getOrNull),
      Effect.orElseSucceed(() => null),
    );

  const configOption = (projectId: ProjectId) =>
    projectAgentRepository
      .getConfig(projectId)
      .pipe(Effect.orElseSucceed(() => Option.none<ProjectAgentConfig>()));

  const coordinatorConfigOption = (threadId: ThreadId) =>
    projectAgentRepository
      .getConfigByCoordinatorThread(threadId)
      .pipe(Effect.orElseSucceed(() => Option.none<ProjectAgentConfig>()));

  const loadProfile = (projectId: ProjectId) =>
    repository
      .getProfile(projectId)
      .pipe(Effect.mapError(toServiceError("Could not load the mate.")));

  const activeDelegationsOrEmpty = () =>
    repository
      .listActiveDelegations()
      .pipe(Effect.orElseSucceed(() => [] as MateDelegationRecord[]));

  const requireActiveDelegations = () =>
    repository
      .listActiveDelegations()
      .pipe(Effect.mapError(toServiceError("Could not load delegations.")));

  /** What the target of `record` handed on since it was created. */
  const onwardDelegationsOf = (record: MateDelegationRecord) =>
    repository
      .listDelegationsFromThread({ fromThreadId: record.toThreadId, since: record.createdAt })
      .pipe(Effect.orElseSucceed(() => [] as readonly MateDelegationRecord[]));

  const workItemOrNull = (taskId: string) =>
    hubWorkRepository.get(taskId).pipe(Effect.orElseSucceed(() => null));

  const requireTaskShell = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const shell = yield* snapshotQuery
        .getThreadShellById(threadId)
        .pipe(Effect.mapError(toServiceError("Could not load the task.")));
      if (Option.isNone(shell)) return yield* Effect.fail(fail("Task was not found.", "not-found"));
      return shell.value;
    });

  const requireProjectShell = (projectId: ProjectId) =>
    Effect.gen(function* () {
      const project = yield* snapshotQuery
        .getProjectShellById(projectId)
        .pipe(Effect.mapError(toServiceError("Could not load the project.")));
      if (Option.isNone(project))
        return yield* Effect.fail(fail("Project was not found.", "not-found"));
      return project.value;
    });

  const readInstructions = (projectId: ProjectId) =>
    projectAgentRepository.readDocumentRevision({ projectId, logicalPath: "instructions.md" }).pipe(
      Effect.map((revision) =>
        Option.isSome(revision) ? revision.value.content.replace(/^# Instructions\s*/, "") : "",
      ),
      Effect.orElseSucceed(() => ""),
    );

  const readMemoryIndex = (projectId: ProjectId) =>
    projectAgentRepository
      .readDocumentRevision({ projectId, logicalPath: MEMORY_AUTO_DOCUMENT_PATH })
      .pipe(
        Effect.map((revision) => (Option.isSome(revision) ? revision.value.content : "")),
        Effect.orElseSucceed(() => ""),
      );

  const listItems = (projectId: ProjectId) =>
    hubWorkRepository.list(projectId).pipe(Effect.orElseSucceed(() => [] as HubWorkRecord[]));

  // Shared project notes and the background memory capture (mateMemory.ts).
  const mateMemory = makeMateMemory({
    repository,
    projectAgent,
    textGeneration,
    getServerSettings: serverSettings.getSettings,
    listItems,
    threadShellsByIds: (threadIds) =>
      snapshotQuery.getThreadShellsByIds(threadIds).pipe(Effect.orElseSucceed(() => [])),
    threadShell: (threadId) => threadShellOrNull(threadId),
    projectShellsByIds: (projectIds) =>
      snapshotQuery.getProjectShellsByIds(projectIds).pipe(Effect.orElseSucceed(() => [])),
    threadMessages: (threadId) => threadMessages(threadId),
    deniedTurns: (threadId) =>
      snapshotQuery.getThreadDetailById(threadId).pipe(
        Effect.flatMap((detail) =>
          Option.isSome(detail)
            ? Effect.succeed(detail.value)
            : Effect.fail(fail("Could not check the memory source.", "not-found")),
        ),
        Effect.map(
          (detail) =>
            new Set(
              detail.activities.flatMap((activity) =>
                activity.turnId &&
                activity.kind === "approval.resolved" &&
                (activity.payload as { decision?: unknown } | null)?.decision === "decline"
                  ? [activity.turnId]
                  : [],
              ),
            ),
        ),
      ),
    readMemoryIndex,
    configOption,
  });

  const statusFor = (input: {
    readonly config: ProjectAgentConfig;
    readonly shell: OrchestrationThreadShell | null;
    readonly items: readonly HubWorkRecord[];
    readonly awaitingStart: boolean;
  }): Mate["status"] => {
    if (input.config.pausedAt || input.config.archivedAt) return "paused";
    const { shell } = input;
    if (
      shell?.hasPendingApprovals ||
      shell?.hasPendingUserInput ||
      input.awaitingStart ||
      input.items.some((item) => item.state === "waiting")
    )
      return "waiting";
    if (
      shell?.latestTurn?.state === "running" ||
      (shell?.session?.activeTurnId ?? null) !== null ||
      input.items.some((item) => ACTIVE_ITEM_STATES.has(item.state))
    )
      return "working";
    return "idle";
  };

  const assembleMate = (
    profile: MateProfileRecord,
    sharedActiveDelegations?: readonly MateDelegationRecord[],
  ) =>
    Effect.gen(function* () {
      const config = yield* configOption(profile.projectId);
      if (Option.isNone(config)) return null;
      const shell = yield* threadShellOption(config.value.coordinatorThreadId);
      const items = yield* listItems(profile.projectId);
      const delegations = sharedActiveDelegations ?? (yield* activeDelegationsOrEmpty());
      const instructions = yield* readInstructions(profile.projectId);
      const readMark = yield* repository
        .getReadMark(profile.projectId)
        .pipe(Effect.orElseSucceed(() => null));
      const rules = yield* repository
        .listRules(profile.projectId)
        .pipe(Effect.orElseSucceed(() => []));
      // Undefined when it cannot be read: the client then judges from the turn, as before.
      const lastSpokeAt = yield* projectionMessages
        .getLatestSpokenAssistantMessageAt({ threadId: config.value.coordinatorThreadId })
        .pipe(Effect.orElseSucceed(() => undefined));
      const taskModel = config.value.workerRouting?.modelSelection;
      const mate: Mate = {
        id: profile.projectId,
        kind: profile.kind,
        name: config.value.coordinatorName,
        role: profile.role,
        mascot: profile.mascot,
        instructions,
        scope: profile.scope,
        modelSelection: config.value.coordinatorModelSelection,
        ...(taskModel ? { taskModelSelection: taskModel } : {}),
        autonomy: profile.autonomy,
        pinnedSkills: profile.pinnedSkills,
        pinned: profile.pinned,
        threadId: config.value.coordinatorThreadId,
        status: statusFor({
          config: config.value,
          shell: Option.getOrNull(shell),
          items,
          awaitingStart: delegations.some(
            (delegation) =>
              delegation.toMateId === profile.projectId && delegation.state === "awaiting-start",
          ),
        }),
        revision: config.value.revision + profile.revision,
        createdAt: profile.createdAt,
        updatedAt:
          profile.updatedAt > config.value.updatedAt ? profile.updatedAt : config.value.updatedAt,
        ...(readMark ? { readAt: readMark.readAt, markedUnread: readMark.markedUnread } : {}),
        ...(lastSpokeAt !== undefined ? { lastSpokeAt } : {}),
        rules: rules.map((rule) => ({
          kind: rule.kind,
          command: rule.command,
          createdAt: rule.createdAt,
        })),
      };
      return mate;
    });

  const loadMate = (projectId: ProjectId) =>
    Effect.gen(function* () {
      const profile = yield* loadProfile(projectId);
      if (!profile) return null;
      return yield* assembleMate(profile);
    });

  const requireMate = (projectId: ProjectId) =>
    loadMate(projectId).pipe(
      Effect.flatMap((mate) =>
        mate ? Effect.succeed(mate) : Effect.fail(fail("Mate was not found.", "not-found")),
      ),
    );

  const listMates = () =>
    Effect.gen(function* () {
      const profiles = yield* repository
        .listProfiles()
        .pipe(Effect.mapError(toServiceError("Could not list mates.")));
      if (profiles.length === 0) return [] as Mate[];
      const activeDelegations = yield* activeDelegationsOrEmpty();
      const mates = yield* Effect.forEach(
        profiles,
        (profile) => assembleMate(profile, activeDelegations),
        { concurrency: 4 },
      );
      return mates.filter((mate): mate is Mate => mate !== null);
    });

  const publishMate = (projectId: ProjectId) =>
    loadMate(projectId).pipe(
      Effect.flatMap((mate) => {
        if (!mate) return Effect.void;
        lastPublishedStatus.set(mate.id, statusSignature(mate));
        return publish({ type: "mate-upserted", mate });
      }),
      Effect.catch(() => Effect.void),
    );

  /** Republish only when the derived status changed (cheap enough to call on every event). */
  const refreshMateStatus = (projectId: ProjectId) =>
    loadMate(projectId).pipe(
      Effect.flatMap((mate) => {
        if (!mate) return Effect.void;
        const signature = statusSignature(mate);
        if (lastPublishedStatus.get(mate.id) === signature) return Effect.void;
        lastPublishedStatus.set(mate.id, signature);
        return publish({ type: "mate-upserted", mate });
      }),
      Effect.catch(() => Effect.void),
    );

  /**
   * Republishes a mate after Synara wrote a message in its chat (an import, which MateReactor does
   * not republish on), with that message as its latest word: clients outside the chat judge
   * unread from `lastSpokeAt` and would otherwise never mark it.
   */
  const publishMateSpoke = (projectId: ProjectId, at: string) =>
    loadMate(projectId).pipe(
      Effect.flatMap((mate) => {
        if (!mate) return Effect.void;
        const spoke =
          mate.lastSpokeAt && mate.lastSpokeAt >= at ? mate : { ...mate, lastSpokeAt: at };
        lastPublishedStatus.set(spoke.id, statusSignature(spoke));
        return publish({ type: "mate-upserted", mate: spoke });
      }),
      Effect.catch(() => Effect.void),
    );

  const publishDelegation = (record: MateDelegationRecord) =>
    publish({ type: "delegation-upserted", delegation: toDelegation(record) }).pipe(
      Effect.andThen(refreshMateStatus(record.toMateId)),
      Effect.andThen(refreshMateStatus(record.fromMateId)),
    );

  const getSettings = () =>
    repository
      .getSettings()
      .pipe(Effect.mapError(toServiceError("Could not load Mates settings.")));

  // ── Thread writes ──────────────────────────────────────────────────

  const appendActivity = (input: {
    readonly threadId: ThreadId;
    readonly id: string;
    readonly kind: string;
    readonly summary: string;
    readonly payload: unknown;
    readonly tone?: "info" | "approval" | "error";
    /** The turn it belongs to; none for SynMate's own cards. */
    readonly turnId?: TurnId | null;
  }) => {
    const createdAt = isoNow();
    return orchestrationEngine
      .dispatch({
        type: "thread.activity.append",
        commandId: CommandId.makeUnsafe(`${input.id}:append`),
        threadId: input.threadId,
        activity: {
          id: EventId.makeUnsafe(input.id),
          tone: input.tone ?? "info",
          kind: input.kind,
          summary: input.summary,
          payload: JSON.parse(JSON.stringify(input.payload)),
          turnId: input.turnId ?? null,
          createdAt,
        },
        createdAt,
      })
      .pipe(
        Effect.asVoid,
        // Deterministic ids make a repeated append a no-op instead of a failure.
        Effect.catchTag("OrchestrationCommandIdentityCollisionError", () => Effect.void),
        Effect.mapError(toServiceError("Could not write to the mate thread.")),
      );
  };

  // A thread keeps one pending turn start until the provider turn it asked for is running. A
  // second start in that window replaces it, so the first turn is attributed to the second
  // message and the first message never gets a turn. Two hand-offs to one mate in a single turn
  // hit that window, so a mate's turn start waits until the slot clears (bounded: a start that
  // never runs must not block the mate forever).
  const readPendingTurnStart = (threadId: ThreadId) =>
    projectionTurns
      .getPendingTurnStartByThreadId({ threadId })
      .pipe(Effect.orElseSucceed(() => Option.none()));
  const awaitPendingTurnStartCleared = (threadId: ThreadId) =>
    Effect.gen(function* () {
      let expiredMessageId: MessageId | undefined;
      for (let attempt = 0; attempt < PENDING_TURN_START_MAX_POLLS; attempt += 1) {
        const pending = yield* readPendingTurnStart(threadId);
        if (Option.isNone(pending)) return undefined;
        expiredMessageId = pending.value.messageId;
        yield* Effect.sleep(PENDING_TURN_START_POLL_MS);
      }
      yield* Effect.logWarning("mates.turn_start.pending_slot_timeout", { threadId });
      return expiredMessageId;
    });

  const dispatchTurn = (input: {
    readonly threadId: ThreadId;
    readonly commandId: string;
    readonly messageId: string;
    readonly text: string;
  }) =>
    Effect.gen(function* () {
      const shell = yield* snapshotQuery
        .getThreadShellById(input.threadId)
        .pipe(Effect.mapError(toServiceError("Could not load the mate thread.")));
      if (Option.isNone(shell))
        return yield* Effect.fail(fail("The mate thread no longer exists.", "not-found"));
      const command: OrchestrationCommand = {
        type: "thread.turn.start",
        commandId: CommandId.makeUnsafe(input.commandId),
        threadId: input.threadId,
        message: {
          messageId: MessageId.makeUnsafe(input.messageId),
          role: "user",
          text: input.text,
          attachments: [],
        },
        dispatchMode: "queue",
        dispatchOrigin: "agent",
        runtimeMode: shell.value.runtimeMode,
        interactionMode: shell.value.interactionMode,
        createdAt: isoNow(),
      };
      yield* orchestrationEngine.dispatch(command).pipe(
        Effect.asVoid,
        Effect.catchTag("OrchestrationCommandIdentityCollisionError", () => Effect.void),
        Effect.mapError(toServiceError("Could not start the mate's turn.")),
      );
    });

  const interruptThread = (threadId: ThreadId, reason: string, turnId?: TurnId) =>
    orchestrationEngine
      .dispatch({
        type: "thread.turn.interrupt",
        commandId: CommandId.makeUnsafe(
          turnId === undefined
            ? `mates:${reason}:${threadId}:${Date.now()}`
            : `${MATE_DELEGATION_STOP_COMMAND_PREFIX}${threadId}:${turnId}:${Date.now()}`,
        ),
        threadId,
        ...(turnId === undefined ? {} : { turnId }),
        requestedBy: "user",
        createdAt: isoNow(),
      } as OrchestrationCommand)
      .pipe(Effect.asVoid, Effect.mapError(toServiceError("Could not stop the thread.")));

  /** Posts a card; its title and body are clipped to the card schema, which the answer decodes. */
  const postCard = (input: {
    readonly threadId: ThreadId;
    readonly card: MateCard;
    readonly summary: string;
  }) =>
    appendActivity({
      threadId: input.threadId,
      id: input.card.id,
      kind: MATE_CARD_ACTIVITY_KIND,
      summary: input.summary,
      payload: {
        ...input.card,
        title: clip(input.card.title, MATE_CARD_TITLE_MAX_LENGTH),
        ...(input.card.body === undefined
          ? {}
          : { body: clip(input.card.body, MATE_CARD_BODY_MAX_LENGTH) }),
      } satisfies MateCard,
      tone: "approval",
    });

  // ── Projects and folders ───────────────────────────────────────────

  const shellSnapshot = () =>
    snapshotQuery
      .getShellSnapshot()
      .pipe(Effect.mapError(toServiceError("Could not load projects.")));

  const isOrdinary = (project: {
    readonly title: string;
    readonly workspaceRoot: string;
    readonly kind?: string | undefined;
  }) =>
    isOrdinaryProjectRow({
      projectTitle: project.title,
      projectWorkspaceRoot: project.workspaceRoot,
      projectKind: project.kind as never,
      paths: { homeDir: serverConfig.homeDir, chatWorkspaceRoot: serverConfig.chatWorkspaceRoot },
    });

  const ordinaryProjectIds = () =>
    shellSnapshot().pipe(
      Effect.map((snapshot) => snapshot.projects.filter(isOrdinary).map((project) => project.id)),
    );

  const uniqueMateFolder = (name: string) =>
    Effect.gen(function* () {
      const root = serverConfig.groupsWorkspaceRoot;
      const snapshot = yield* shellSnapshot();
      const taken = new Set(
        snapshot.projects
          .filter((project) => project.kind === "group")
          .map((project) => nodePath.basename(project.workspaceRoot).toLowerCase()),
      );
      const existing = yield* fileSystem
        .readDirectory(root)
        .pipe(Effect.orElseSucceed(() => [] as readonly string[]));
      for (const entry of existing) taken.add(entry.toLowerCase());
      const base = `mate-${slugifyGroupTitle(name)}`;
      for (let suffix = 1; ; suffix += 1) {
        const slug = suffix === 1 ? base : `${base}-${suffix}`;
        if (!taken.has(slug.toLowerCase())) return nodePath.join(root, slug);
      }
    });

  /** Keeps the Hub's linked projects equal to the mate's scope ("all": every ordinary project). */
  const syncScopeLinks = (projectId: ProjectId, scope: MateScope) =>
    Effect.gen(function* () {
      const wanted = new Set<ProjectId>(
        scope.projects === "all" ? yield* ordinaryProjectIds() : scope.projects,
      );
      const current = new Set(
        yield* projectAgentRepository
          .listLinkedProjectIds(projectId)
          .pipe(Effect.orElseSucceed(() => [] as ProjectId[])),
      );
      for (const linkedProjectId of wanted) {
        if (current.has(linkedProjectId) || linkedProjectId === projectId) continue;
        yield* projectAgent
          .linkProject(
            {
              requestId: `mates-link:${projectId}:${linkedProjectId}`,
              projectId,
              linkedProjectId,
            },
            USER,
          )
          .pipe(
            Effect.catch((error) =>
              Effect.logDebug("Mates could not link a project to a mate", {
                projectId,
                linkedProjectId,
                error: error.message,
              }),
            ),
          );
      }
      for (const linkedProjectId of current) {
        if (wanted.has(linkedProjectId)) continue;
        yield* projectAgent
          .unlinkProject(
            {
              requestId: `mates-unlink:${projectId}:${linkedProjectId}:${Date.now()}`,
              projectId,
              linkedProjectId,
            },
            USER,
          )
          .pipe(Effect.catch(() => Effect.void));
      }
    });

  // ── Engines ────────────────────────────────────────────────────────

  const availableProviders = () =>
    Effect.gen(function* () {
      const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      const isEnabled = (provider: ProviderKind) =>
        settings?.providers?.[provider]?.enabled ?? true;
      let statuses = yield* providerHealth.getStatuses;
      // Right after launch the health probe may not have reported yet. Only mate creation picks
      // an engine, so probe once in the foreground rather than guess an engine that cannot run.
      if (
        (Object.keys(DEFAULT_MODEL_BY_PROVIDER) as ProviderKind[]).some(
          (provider) =>
            isEnabled(provider) && !statuses.some((entry) => entry.provider === provider),
        )
      ) {
        statuses = yield* providerHealth.refresh;
      }
      return rankMateProviders({ isEnabled, statuses });
    });

  const defaultModel = (kind: "strong" | "economy", near?: ModelSelection) =>
    Effect.gen(function* () {
      const provider =
        (near?.provider as ProviderKind | undefined) ?? (yield* availableProviders())[0] ?? "codex";
      const slugs = (MODEL_OPTIONS_BY_PROVIDER[provider] ?? []).map(
        (model) => model.slug as string,
      );
      const economy = kind === "economy" ? economyModelSlug(provider, slugs) : null;
      const model =
        economy ??
        (near?.provider === provider ? near.model : undefined) ??
        DEFAULT_MODEL_BY_PROVIDER[provider as keyof typeof DEFAULT_MODEL_BY_PROVIDER] ??
        slugs[0];
      return decodeModelSelection({ provider, model });
    });

  // ── Create / update / remove ───────────────────────────────────────

  const createMate = (spec: {
    readonly requestId: string;
    readonly kind: "main" | "mate";
    readonly name: string;
    readonly role: string;
    readonly mascot: MateMascot;
    readonly instructions: string;
    readonly scope: MateScope;
    readonly modelSelection: ModelSelection;
    readonly taskModelSelection?: ModelSelection | undefined;
    readonly autonomy: "auto" | "ask";
    readonly pinnedSkills: MateProfileRecord["pinnedSkills"];
    readonly pinned: boolean;
  }) =>
    createLock.withPermits(1)(
      Effect.gen(function* () {
        // The request id fixes the project id, so a retried create finds the first attempt.
        const projectId = ProjectId.makeUnsafe(
          `mate-${stableGatewayDigest({ requestId: spec.requestId }, 24)}`,
        );
        const existingProfile = yield* loadProfile(projectId);
        if (existingProfile) return yield* requireMate(projectId);
        if (spec.kind === "main") {
          const main = yield* repository
            .getMainProfile()
            .pipe(Effect.mapError(toServiceError("Could not load Mates.")));
          if (main) return yield* requireMate(main.projectId);
        }
        const project = yield* snapshotQuery
          .getProjectShellById(projectId)
          .pipe(Effect.mapError(toServiceError("Could not load the mate's project.")));
        if (Option.isNone(project)) {
          const workspaceRoot = yield* uniqueMateFolder(spec.name);
          yield* prepareGroupWorkspaceRoot(workspaceRoot).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, pathService),
            Effect.mapError(toServiceError("Could not create the mate's folder.")),
          );
          yield* orchestrationEngine
            .dispatch({
              type: "project.create",
              commandId: CommandId.makeUnsafe(`mates-create:${projectId}`),
              projectId,
              kind: "group",
              title: spec.name,
              workspaceRoot,
              createWorkspaceRootIfMissing: true,
              defaultModelSelection: null,
              isPinned: false,
              createdAt: isoNow(),
            } as OrchestrationCommand)
            .pipe(
              Effect.catchTag("OrchestrationCommandIdentityCollisionError", () => Effect.void),
              Effect.mapError(toServiceError("Could not create the mate.")),
            );
        }
        yield* projectAgent
          .configure(
            {
              requestId: `mates-configure:${projectId}`,
              projectId,
              coordinatorName: spec.name,
              coordinatorModelSelection: spec.modelSelection,
              // Tasks edit in their own worktree; the chat itself stays approval-required.
              workerRouting: {
                ...(spec.taskModelSelection ? { modelSelection: spec.taskModelSelection } : {}),
                runtimeMode: "full-access",
              },
              // The shared Parallel tasks setting caps a mate's tasks; its own cap stays at the ceiling.
              limits: {
                ...DEFAULT_PROJECT_AGENT_LIMITS,
                maxConcurrentWorkers: MATE_MAX_CONCURRENT_WORKERS,
              },
              captureEnabled: true,
              ...(spec.instructions.trim()
                ? { importedInstructions: `# Instructions\n\n${spec.instructions.trim()}\n` }
                : {}),
              coordinatorColor: spec.mascot.color,
              autoMemoryEnabled: true,
              greeting: renderMateGreeting({ kind: spec.kind, name: spec.name, role: spec.role }),
            },
            USER,
          )
          .pipe(Effect.mapError(toServiceError("Could not set up the mate.", "invalid")));
        const now = isoNow();
        yield* repository
          .upsertProfile({
            projectId,
            kind: spec.kind,
            role: spec.role,
            mascot: spec.mascot,
            scope: spec.scope,
            autonomy: spec.autonomy,
            pinnedSkills: spec.pinnedSkills,
            pinned: spec.pinned,
            revision: 0,
            createdAt: now,
            updatedAt: now,
          })
          .pipe(Effect.mapError(toServiceError("Could not save the mate.")));
        yield* syncScopeLinks(projectId, spec.scope);
        yield* publishMate(projectId);
        return yield* requireMate(projectId);
      }),
    );

  const ensureMain: MateServiceShape["ensureMain"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const main = yield* repository
        .getMainProfile()
        .pipe(Effect.mapError(toServiceError("Could not load Mates.")));
      if (main) {
        const mate = yield* loadMate(main.projectId);
        if (mate) return mate;
      }
      return yield* createMate({
        requestId: "mates-main",
        kind: "main",
        name: MATES_MAIN_MATE_NAME,
        role: MAIN_ROLE,
        mascot: MAIN_MASCOT,
        instructions: "",
        scope: { projects: "all", paths: [] },
        modelSelection: input.modelSelection ?? (yield* defaultModel("strong")),
        autonomy: "auto",
        pinnedSkills: [],
        pinned: true,
      });
    });

  const create: MateServiceShape["create"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      return yield* createMate({
        requestId: input.requestId,
        kind: "mate",
        name: input.name,
        role: input.role,
        mascot: nonMainMascot(input.mascot),
        instructions: input.instructions ?? "",
        scope: input.scope,
        modelSelection: input.modelSelection,
        taskModelSelection: input.taskModelSelection,
        autonomy: input.autonomy ?? "auto",
        pinnedSkills: input.pinnedSkills ?? [],
        pinned: input.pinned ?? false,
      });
    });

  /**
   * The mate's chat runs on its saved engine. Configure moves the chat only when the saved engine
   * changes, and a failed move is not retried, so a chat left on another engine is moved here.
   */
  const alignChatEngine = (mateId: ProjectId) =>
    Effect.gen(function* () {
      const config = yield* configOption(mateId);
      if (Option.isNone(config)) return;
      const { coordinatorThreadId, coordinatorModelSelection } = config.value;
      const shell = yield* threadShellOption(coordinatorThreadId);
      if (Option.isNone(shell)) return;
      if (Equal.equals(shell.value.modelSelection, coordinatorModelSelection)) return;
      yield* orchestrationEngine.dispatch({
        type: "thread.meta.update",
        // A fresh id: a second repair onto the same engine must not replay the first as a no-op.
        commandId: CommandId.makeUnsafe(
          `mates-engine:${coordinatorThreadId}:${crypto.randomUUID()}`,
        ),
        threadId: coordinatorThreadId,
        modelSelection: coordinatorModelSelection,
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("mates.engine.align_failed", { mateId, error: String(error) }),
      ),
    );

  const update: MateServiceShape["update"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const profile = yield* loadProfile(input.id);
      if (!profile) return yield* Effect.fail(fail("Mate was not found.", "not-found"));
      const config = yield* projectAgentRepository
        .getConfig(input.id)
        .pipe(Effect.mapError(toServiceError("Could not load the mate.")));
      if (Option.isNone(config))
        return yield* Effect.fail(fail("Mate was not found.", "not-found"));
      if (
        input.expectedRevision !== undefined &&
        input.expectedRevision !== config.value.revision + profile.revision
      ) {
        return yield* Effect.fail(fail("The mate changed. Reload and retry.", "conflict"));
      }
      if (
        profile.kind === "main" &&
        input.name !== undefined &&
        input.name !== config.value.coordinatorName
      ) {
        return yield* Effect.fail(fail("SynMate cannot be renamed.", "forbidden"));
      }
      const mascot =
        input.mascot === undefined
          ? profile.mascot
          : profile.kind === "main"
            ? { shape: "synara" as const, color: input.mascot.color }
            : nonMainMascot(input.mascot);
      const engineChanged =
        input.name !== undefined ||
        input.modelSelection !== undefined ||
        input.taskModelSelection !== undefined ||
        input.mascot !== undefined;
      if (engineChanged) {
        const routing = config.value.workerRouting ?? {};
        const { modelSelection: _previousTaskModel, ...routingRest } = routing;
        const taskModel =
          input.taskModelSelection === undefined
            ? routing.modelSelection
            : input.taskModelSelection === null
              ? undefined
              : input.taskModelSelection;
        yield* projectAgent
          .configure(
            {
              // What changed is part of the key: two edits made on one revision are two
              // requests (the second fails on the revision), not one replayed receipt.
              requestId: `mates-update:${input.id}:${config.value.revision}:${stableGatewayDigest(
                {
                  name: input.name,
                  modelSelection: input.modelSelection,
                  taskModelSelection: input.taskModelSelection,
                  mascot: input.mascot,
                },
                16,
              )}`,
              projectId: input.id,
              expectedRevision: config.value.revision,
              coordinatorName: input.name ?? config.value.coordinatorName,
              coordinatorModelSelection:
                input.modelSelection ?? config.value.coordinatorModelSelection,
              workerRouting: {
                ...routingRest,
                ...(taskModel ? { modelSelection: taskModel } : {}),
                runtimeMode: routing.runtimeMode ?? "full-access",
              },
              limits: config.value.limits,
              captureEnabled: config.value.captureEnabled,
              coordinatorColor: mascot.color,
            },
            USER,
            // A pick in the mate's chat applies at its next turn; it does not spend one now.
            { rebindOnNextTurn: true },
          )
          .pipe(Effect.mapError(toServiceError("Could not update the mate.", "invalid")));
      }
      if (input.modelSelection !== undefined) yield* alignChatEngine(input.id);
      if (input.instructions !== undefined) {
        const head = yield* projectAgentRepository
          .getDocumentHead(input.id, "instructions.md")
          .pipe(Effect.orElseSucceed(() => Option.none()));
        yield* projectAgent
          .writeDocument(
            {
              requestId: `mates-instructions:${input.id}:${Date.now()}`,
              projectId: input.id,
              logicalPath: "instructions.md",
              ...(Option.isSome(head) ? { expectedRevision: head.value.revision } : {}),
              content: `# Instructions\n\n${input.instructions.trim()}\n`,
              sources: [],
              importExternal: false,
            },
            USER,
          )
          .pipe(Effect.mapError(toServiceError("Could not save the instructions.", "invalid")));
      }
      const scope = profile.kind === "main" ? profile.scope : (input.scope ?? profile.scope);
      yield* repository
        .upsertProfile({
          ...profile,
          role: input.role ?? profile.role,
          mascot,
          scope,
          autonomy: input.autonomy ?? profile.autonomy,
          pinnedSkills: input.pinnedSkills ?? profile.pinnedSkills,
          pinned: input.pinned ?? profile.pinned,
          revision: profile.revision + 1,
          updatedAt: isoNow(),
        })
        .pipe(Effect.mapError(toServiceError("Could not save the mate.")));
      if (input.scope !== undefined && profile.kind !== "main")
        yield* syncScopeLinks(input.id, scope);
      yield* publishMate(input.id);
      return yield* requireMate(input.id);
    });

  const remove: MateServiceShape["remove"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const profile = yield* loadProfile(input.id);
      if (!profile) return;
      if (profile.kind === "main")
        return yield* Effect.fail(fail("SynMate cannot be removed.", "forbidden"));
      // Its hand-offs end with it: what it handed on stops, and work handed to it fails back to
      // the asker, who is told. Otherwise they stay open and hold their whole request's recap.
      const removing = yield* loadMate(input.id);
      const name = removing?.name ?? "The mate";
      yield* settleLock.withPermits(1)(
        Effect.gen(function* () {
          const open = (yield* requireActiveDelegations()).filter(
            (record) =>
              record.settledAt === null &&
              (record.fromMateId === input.id || record.toMateId === input.id),
          );
          for (const record of open) {
            yield* endDelegation(
              record,
              record.toMateId === input.id
                ? { state: "failed", resultSummary: `${name} was removed.` }
                : { state: "cancelled" },
            );
          }
        }),
      );
      const project = yield* snapshotQuery
        .getProjectShellById(input.id)
        .pipe(Effect.mapError(toServiceError("Could not load the mate.")));
      if (Option.isSome(project)) {
        yield* projectAgent
          .deleteGroup(
            {
              requestId: `mates-remove:${input.id}`,
              projectId: input.id,
              confirmName: project.value.title,
            },
            USER,
          )
          .pipe(Effect.mapError(toServiceError("Could not remove the mate.")));
      }
      const removedThreadId = removing?.threadId;
      yield* repository
        .deleteProfile(input.id)
        .pipe(Effect.mapError(toServiceError("Could not remove the mate.")));
      // Its chat's reactions and read mark go with it; failing to drop them only leaves rows
      // no mate refers to, which the snapshot already skips.
      if (removedThreadId) {
        declinedTurns.delete(removedThreadId);
        yield* repository
          .deleteReactionsForThread(removedThreadId)
          .pipe(Effect.catch(() => Effect.void));
      }
      yield* repository.deleteReadMark(input.id).pipe(Effect.catch(() => Effect.void));
      yield* repository.deleteMemoryCaptureCursor(input.id).pipe(Effect.catch(() => Effect.void));
      // Its rules go with it, so they can never approve anything again.
      yield* repository.deleteRulesForMate(input.id).pipe(Effect.catch(() => Effect.void));
      forgetRuleRequestsOf(input.id);
      lastPublishedStatus.delete(input.id);
      yield* publish({ type: "mate-removed", mateId: input.id });
      // Report the hand-offs that failed with it.
      yield* evaluateDelegations({});
    });

  const updateSettings: MateServiceShape["updateSettings"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const current = yield* getSettings();
      const next: MateSettings = {
        recapMode: input.recapMode ?? current.recapMode,
        controlWithoutAsking: input.controlWithoutAsking ?? current.controlWithoutAsking,
        mergeProofEnabled: input.mergeProofEnabled ?? current.mergeProofEnabled,
        maxParallelTasks: input.maxParallelTasks ?? current.maxParallelTasks,
      };
      yield* repository
        .putSettings(next)
        .pipe(Effect.mapError(toServiceError("Could not save Mates settings.")));
      yield* publish({ type: "settings-updated", settings: next });
      return next;
    });

  const snapshot: MateServiceShape["snapshot"] = () =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const mates = yield* listMates();
      const settings = yield* getSettings();
      const delegations = yield* repository
        .listRecentDelegations(RECENT_DELEGATIONS)
        .pipe(Effect.mapError(toServiceError("Could not load delegations.")));
      const cutoff = Date.now() - RECENT_TASK_MS;
      const tasks: Array<MatesSnapshot["tasks"][number]> = [];
      for (const mate of mates) {
        const items = (yield* listItems(mate.id))
          .filter(
            (item) =>
              !["completed", "failed", "cancelled"].includes(item.state) ||
              Date.parse(item.updatedAt) >= cutoff,
          )
          .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
          .slice(0, TASKS_PER_MATE);
        for (const item of items) tasks.push({ mateId: mate.id, task: hubWorkItem(item) });
      }
      const mateThreads = new Set<string>(mates.map((mate) => mate.threadId));
      const reactions = groupReactions(
        (yield* repository
          .listReactions()
          .pipe(Effect.mapError(toServiceError("Could not load reactions.")))).filter((record) =>
          mateThreads.has(record.threadId),
        ),
      );
      return {
        mates,
        settings,
        parallelTasksMaximum: MATE_PARALLEL_TASKS_MAX,
        delegations: delegations.map(toDelegation),
        tasks,
        reactions,
      };
    });

  // ── Callers and delegation ─────────────────────────────────────────

  const threadMessages = (threadId: ThreadId) =>
    snapshotQuery.getThreadDetailWithoutActivitiesById(threadId).pipe(
      Effect.map((detail) => (Option.isSome(detail) ? detail.value.messages : [])),
      Effect.orElseSucceed(() => [] as readonly OrchestrationMessage[]),
    );

  /** The delegation context of a turn, from the message that started it. */
  const callerFromMessage = (mate: Mate, turnId: string | null, pendingMessageId: string | null) =>
    Effect.gen(function* () {
      const base: MateCaller = {
        mate,
        turnId,
        delegationId: null,
        chain: [mate.id],
        depth: 0,
        humanRooted: false,
        sourceMessages: [],
      };
      if (!pendingMessageId) return base;
      if (pendingMessageId.startsWith(MATE_DELEGATION_MESSAGE_PREFIX)) {
        const delegation = yield* repository
          .getDelegationByMessage(pendingMessageId)
          .pipe(Effect.orElseSucceed(() => null));
        if (delegation) {
          return {
            ...base,
            delegationId: delegation.id,
            chain: delegation.chain,
            depth: delegation.depth,
            humanRooted: delegation.humanRooted,
            sourceMessages: delegation.sourceMessages,
          };
        }
        return base;
      }
      const ownRecapSource = ownRecapSourceMessageId(pendingMessageId);
      if (pendingMessageId.startsWith(OWN_RECAP_MESSAGE_PREFIX)) {
        // A recap of the mate's own tasks stands for the user message that asked for them.
        const source = ownRecapSource
          ? (yield* threadMessages(mate.threadId)).find((entry) => entry.id === ownRecapSource)
          : undefined;
        return source && isHumanMessage(source)
          ? {
              ...base,
              sourceMessages: [
                {
                  threadId: mate.threadId,
                  messageId: source.id,
                  turnId: source.turnId,
                  text: source.text,
                  attachments: [...(source.attachments ?? [])],
                  createdAt: source.createdAt,
                  updatedAt: source.updatedAt,
                },
              ],
            }
          : base;
      }
      if (pendingMessageId.startsWith(MATE_REPORT_MESSAGE_PREFIX)) {
        const reported = yield* repository
          .listDelegationsByReportMessage(pendingMessageId)
          .pipe(Effect.orElseSucceed(() => [] as MateDelegationRecord[]));
        const parent = reported[0];
        return {
          ...base,
          chain: parent ? parent.chain.slice(0, -1) : base.chain,
          depth: parent ? Math.max(0, parent.depth - 1) : 0,
          sourceMessages: mergeSourceMessages(reported),
        };
      }
      const messages = yield* threadMessages(mate.threadId);
      const message = messages.find((entry) => entry.id === pendingMessageId);
      if (message && isHumanMessage(message)) {
        return {
          ...base,
          humanRooted: true,
          sourceMessages: [
            {
              threadId: mate.threadId,
              messageId: message.id,
              turnId: message.turnId,
              text: message.text,
              attachments: [...(message.attachments ?? [])],
              createdAt: message.createdAt,
              updatedAt: message.updatedAt,
            },
          ],
        };
      }
      // A Hub wake while this mate works on a delegation keeps that delegation's provenance.
      if (message?.dispatchOrigin === "automation") {
        const candidates = (yield* activeDelegationsOrEmpty()).filter(
          (record) => record.toMateId === mate.id && record.settledAt === null,
        );
        let open: MateDelegationRecord | undefined;
        if (candidates.length === 1) {
          open = candidates[0];
        } else if (candidates.length > 1) {
          const items = yield* listItems(mate.id).pipe(Effect.orElseSucceed(() => []));
          open =
            candidates.find((record) =>
              items.some(
                (item) =>
                  record.taskIds.includes(item.id) &&
                  (message.text.includes(item.id) || message.text.includes(item.title)),
              ),
            ) ??
            candidates.toSorted(
              (left, right) =>
                Date.parse(right.startedAt ?? right.createdAt) -
                Date.parse(left.startedAt ?? left.createdAt),
            )[0];
        }
        if (open) {
          return {
            ...base,
            delegationId: open.id,
            chain: open.chain,
            depth: open.depth,
            sourceMessages: open.sourceMessages,
          };
        }
      }
      return base;
    });

  /**
   * The mate whose chat is `threadId`; null for every other thread. This runs for every turn of
   * every chat, so the cheap mate lookup comes first and only a mate's own chat reaches the Alto
   * check, which fails with `subscription-required` when the host requires Alto and lacks it.
   */
  const mateForThread = (threadId: ThreadId) =>
    Effect.gen(function* () {
      if (!isServerMatesEnabled()) return null;
      const config = yield* coordinatorConfigOption(threadId);
      if (Option.isNone(config)) return null;
      const profile = yield* repository
        .getProfile(config.value.projectId)
        .pipe(Effect.orElseSucceed(() => null));
      if (!profile) return null;
      yield* requireEnabled;
      return yield* assembleMate(profile).pipe(Effect.orElseSucceed(() => null));
    });

  const resolveCaller: MateServiceShape["resolveCaller"] = (input) =>
    Effect.gen(function* () {
      const mate = yield* mateForThread(input.threadId);
      if (!mate) return null;
      if (input.turnId === null) return yield* callerFromMessage(mate, null, null);
      const turn = yield* projectionTurns
        .getByTurnId({ threadId: input.threadId, turnId: TurnId.makeUnsafe(input.turnId) })
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(turn)) return yield* callerFromMessage(mate, input.turnId, null);
      // The user wrote into a turn Synara started (a check-in, a report, a recap): from then on
      // the turn acts for what the user wrote, not for the message that started it.
      const messages = yield* threadMessages(input.threadId);
      const pending = messages.find((message) => message.id === turn.value.pendingMessageId);
      const steered =
        pending && !isHumanMessage(pending)
          ? humanMessageSteeredIntoTurn(messages, turn.value)
          : null;
      return yield* callerFromMessage(
        mate,
        input.turnId,
        steered?.id ?? turn.value.pendingMessageId,
      );
    });

  const workspaceForCaller: MateServiceShape["workspaceForCaller"] = ({ caller, projectId }) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const { id: mateId, threadId } = caller.mate;
      const config = yield* coordinatorConfigOption(threadId);
      const profile = yield* loadProfile(mateId);
      if (
        Option.isNone(config) ||
        config.value.projectId !== mateId ||
        !config.value.enabled ||
        config.value.pausedAt != null ||
        config.value.archivedAt != null ||
        !profile ||
        caller.turnId === null
      ) {
        return yield* Effect.fail(fail("An active mate turn is required.", "forbidden"));
      }
      const scope = profile.scope.projects;
      const linked = yield* projectAgentRepository
        .listLinkedProjectIds(mateId)
        .pipe(Effect.mapError(toServiceError("Could not load linked projects.")));
      if (!linked.includes(projectId) || (scope !== "all" && !scope.includes(projectId))) {
        return yield* Effect.fail(
          fail("The project is outside this mate's linked scope.", "forbidden"),
        );
      }
      const project = yield* requireProjectShell(projectId);
      if (!isOrdinary(project)) {
        return yield* Effect.fail(
          fail("Only ordinary project folders can be inspected.", "forbidden"),
        );
      }
      const workspaceRoot = yield* fileSystem
        .realPath(project.workspaceRoot)
        .pipe(Effect.mapError(() => fail("The project folder is unavailable.", "not-found")));
      const stat = yield* fileSystem
        .stat(workspaceRoot)
        .pipe(Effect.mapError(() => fail("The project folder is unavailable.", "not-found")));
      if (stat.type !== "Directory") {
        return yield* Effect.fail(fail("The project workspace is not a folder.", "invalid"));
      }
      const { isRepo, branch, upstreamRef } = yield* git
        .readBranchContext(workspaceRoot)
        .pipe(Effect.mapError(toServiceError("Could not inspect the project's Git branch.")));
      let dirty = false;
      let hasRemote = false;
      if (isRepo) {
        // The richer Git status APIs schedule a background upstream fetch. This lookup is local.
        const status = yield* git
          .execute({
            operation: "MateService.workspaceStatus",
            cwd: workspaceRoot,
            args: [
              "--no-optional-locks",
              "-c",
              "core.fsmonitor=false",
              "status",
              "--porcelain",
              "-z",
              "--",
              ".",
            ],
            env: { GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
            timeoutMs: 5_000,
            maxOutputBytes: 1_024,
            outputMode: "truncate",
          })
          .pipe(
            Effect.mapError(toServiceError("Could not inspect the project's local Git status.")),
          );
        dirty = status.stdout.length > 0 || status.stdoutTruncated === true;
        const remotes = yield* git
          .execute({
            operation: "MateService.workspaceRemotes",
            cwd: workspaceRoot,
            args: ["remote"],
            timeoutMs: 5_000,
            maxOutputBytes: 1_024,
            outputMode: "truncate",
          })
          .pipe(
            Effect.mapError(toServiceError("Could not inspect the project's configured remotes.")),
          );
        hasRemote = remotes.stdout.trim().length > 0 || remotes.stdoutTruncated === true;
      }
      const activeWorkerCount = yield* hubWorkRepository
        .countActiveWorkersForTarget(projectId)
        .pipe(Effect.mapError(toServiceError("Could not check for active project workers.")));
      return {
        projectId,
        workspaceRoot,
        isRepo,
        branch,
        dirty,
        upstream: upstreamRef,
        hasRemote,
        activeWorkerCount,
      };
    });

  /**
   * The projects each mate owns as a whole (mateRouting), by name, out of `projectIds` (default:
   * every project some mate's scope names).
   */
  const ownedProjectNames = (mates: readonly Mate[], projectIds?: readonly ProjectId[]) =>
    Effect.gen(function* () {
      const ids = projectIds ?? [
        ...new Set(
          mates.flatMap((entry) => (entry.scope.projects === "all" ? [] : entry.scope.projects)),
        ),
      ];
      const owned = projectsOwnedBy({ mates: mates, projectIds: ids });
      const result = new Map<string, readonly string[]>();
      if (owned.size === 0) return result;
      const titles = new Map(
        (yield* snapshotQuery
          .getProjectShellsByIds([...new Set([...owned.values()].flat())] as ProjectId[])
          .pipe(Effect.orElseSucceed(() => []))).map((shell) => [shell.id as string, shell.title]),
      );
      for (const [mateId, ownedIds] of owned) {
        const named = ownedIds.flatMap((id) => {
          const title = titles.get(id);
          return title ? [title] : [];
        });
        if (named.length > 0) result.set(mateId, named);
      }
      return result;
    });

  const ownerNote: MateServiceShape["ownerNote"] = (input) =>
    Effect.gen(function* () {
      if (input.projectIds.length === 0) return null;
      const mate = yield* mateForThread(input.callerThreadId);
      if (!mate || mate.kind !== "main") return null;
      const mates = yield* listMates();
      const owned = yield* ownedProjectNames(mates, input.projectIds);
      if (owned.size === 0) return null;
      const owners = mates
        .filter((entry) => owned.has(entry.id))
        .map((entry) => `${entry.name} owns ${owned.get(entry.id)!.join(", ")}`);
      return `${owners.join("; ")}. Consider that specialist for independent work. Do not duplicate the task you just started.`;
    }).pipe(Effect.orElseSucceed(() => null));

  const formatContextForTurn: MateServiceShape["formatContextForTurn"] = (input) =>
    Effect.gen(function* () {
      // A locked mate gets no SynMate context; its tools answer why.
      const mate = yield* mateForThread(input.threadId).pipe(Effect.orElseSucceed(() => null));
      if (!mate) return "";
      const caller = yield* callerFromMessage(mate, null, input.messageId);
      const mates = yield* listMates();
      const settings = yield* getSettings();
      // Never bind a long-lived provider session to a project. A turn gets the current
      // absolute root only for an unambiguous linked project and keeps its native approvals.
      const linked = yield* projectAgentRepository
        .listLinkedProjectIds(mate.id)
        .pipe(Effect.orElseSucceed(() => [] as ProjectId[]));
      const scoped =
        mate.scope.projects === "all" ? (linked.length === 1 ? linked : []) : mate.scope.projects;
      const projects = scoped.length
        ? (yield* snapshotQuery
            .getProjectShellsByIds(scoped)
            .pipe(Effect.orElseSucceed(() => []))).filter(isOrdinary)
        : [];
      const workspace =
        scoped.length === 1 && projects.length === 1 && linked.includes(projects[0]!.id)
          ? projects[0]
          : undefined;
      const scopeProjectNames = projects.map((project) => project.title);
      const names = new Map(mates.map((entry) => [entry.id, entry.name]));
      // SynMate's roster marks each mate's own projects, by the same rules its hand-offs use.
      const owns = mate.kind === "main" ? yield* ownedProjectNames(mates) : new Map();
      const roster = yield* Effect.forEach(mates, (entry) =>
        Effect.gen(function* () {
          const scopeLabel =
            entry.scope.projects === "all"
              ? describeMateScope(entry.scope, [])
              : describeMateScope(
                  entry.scope,
                  (yield* snapshotQuery
                    .getProjectShellsByIds(entry.scope.projects)
                    .pipe(Effect.orElseSucceed(() => []))).map((project) => project.title),
                );
          return {
            id: entry.id,
            kind: entry.kind,
            name: entry.name,
            role: entry.role,
            scopeLabel,
            busy: entry.status === "working",
            ...(owns.has(entry.id) ? { owns: owns.get(entry.id) } : {}),
            // SynMate reads every mate's memory to route well; mates see each other's roles only.
            memoryIndex:
              mate.kind === "main" && entry.id !== mate.id ? yield* readMemoryIndex(entry.id) : "",
          };
        }),
      );
      const main = mates.find((entry) => entry.kind === "main");
      return renderMateContextSection({
        mate: {
          id: mate.id,
          kind: mate.kind,
          name: mate.name,
          role: mate.role,
          scope: mate.scope,
          scopeProjectNames,
          ...(workspace
            ? { workspace: { projectId: workspace.id, workspaceRoot: workspace.workspaceRoot } }
            : {}),
          pinnedSkills: mate.pinnedSkills,
        },
        roster,
        delegation: {
          chainNames: caller.chain.slice(0, -1).map((id) => names.get(id) ?? "a removed mate"),
          depth: caller.depth,
          humanRooted: caller.humanRooted,
        },
        controlWithoutAsking: settings.controlWithoutAsking,
        // A recap turn's own message already lists them.
        finishedWork: input.messageId?.startsWith(OWN_RECAP_MESSAGE_PREFIX)
          ? []
          : (yield* ownTaskRecaps(mate, Date.now(), {
              checksTimeoutMs: TURN_CONTEXT_CHECKS_TIMEOUT_MS,
            }).pipe(Effect.orElseSucceed(() => [] as const))).map((entry) => entry.note),
        projectNotes: yield* mateMemory.projectNotesFor(mate, mates, Date.now()),
        // SynMate's memory is the user's global memory: every other mate reads it.
        globalMemoryIndex: main && main.id !== mate.id ? yield* readMemoryIndex(main.id) : "",
      });
    }).pipe(Effect.orElseSucceed(() => ""));

  const roster: MateServiceShape["roster"] = () => requireEnabled.pipe(Effect.andThen(listMates()));

  /**
   * Delegations whose first turn start is being dispatched right now. Saved as `sent` with no
   * start until the dispatch lands, they look like an abandoned delivery; this tells them apart.
   * In memory on purpose: after a restart nothing is mid-dispatch.
   */
  const delivering = new Set<string>();

  /**
   * A delivery that failed and can no longer be retried: saved but never started, not being
   * dispatched, and its asker is no longer in the turn that could ask again (with no known turn,
   * no longer in any turn).
   */
  const isAbandonedDelivery = (
    record: MateDelegationRecord,
    requesterShell: OrchestrationThreadShell | null,
  ) => {
    if (record.settledAt !== null || record.state !== "sent" || record.startedAt !== null)
      return false;
    if (delivering.has(record.id)) return false;
    const activeTurnId = requesterShell?.session?.activeTurnId ?? null;
    return record.fromTurnId !== null ? activeTurnId !== record.fromTurnId : activeTurnId === null;
  };

  const dispatchDelegation = (record: MateDelegationRecord) =>
    Effect.suspend(() => {
      delivering.add(record.id);
      return Effect.gen(function* () {
        yield* awaitPendingTurnStartCleared(record.toThreadId);
        return yield* settleLock.withPermits(1)(
          Effect.gen(function* () {
            const latest = yield* repository
              .getDelegation(record.id)
              .pipe(Effect.mapError(toServiceError("Could not load the delegation.")));
            if (!latest) return yield* Effect.fail(fail("Delegation was not found.", "not-found"));
            return isUndelivered(latest) ? yield* dispatchDelegationNow(latest) : latest;
          }),
        );
      }).pipe(Effect.ensuring(Effect.sync(() => delivering.delete(record.id))));
    });

  const dispatchDelegationNow = (record: MateDelegationRecord) =>
    Effect.gen(function* () {
      const from = yield* loadMate(record.fromMateId);
      yield* dispatchTurn({
        threadId: record.toThreadId,
        commandId: `${record.messageId}:start`,
        messageId: record.messageId,
        text: renderDelegationMessage({
          delegationId: record.id,
          fromName: from?.name ?? "another mate",
          brief: record.brief,
          sourceMessages: record.sourceMessages,
        }),
      });
      const next: MateDelegationRecord = {
        ...record,
        state: "sent",
        startedAt: isoNow(),
        updatedAt: isoNow(),
      };
      yield* repository
        .saveDelegation(next)
        .pipe(Effect.mapError(toServiceError("Could not save the delegation.")));
      yield* publishDelegation(next);
      return next;
    });

  /**
   * The mate a hand-off goes to: the named one, else the owner of `projectId` (and `paths`) by
   * the fixed rules; no owner or a tie goes to SynMate, which routes it on.
   */
  const resolveDelegationTarget = (input: Parameters<MateServiceShape["delegate"]>[0]) =>
    Effect.gen(function* () {
      if (input.targetMateId !== null) {
        return yield* requireMate(input.targetMateId);
      }
      if (!input.projectId) {
        return yield* Effect.fail(
          fail(
            "Pass mateId, or projectId so Synara picks the mate that owns that project.",
            "invalid",
          ),
        );
      }
      const mates = yield* listMates();
      const owner = resolveMateOwner({
        mates: mates,
        projectId: input.projectId,
        paths: input.paths ?? [],
      });
      const owning = owner.ownerId ? mates.find((mate) => mate.id === owner.ownerId) : undefined;
      if (owning) return owning;
      const main = mates.find((mate) => mate.kind === "main");
      if (main && main.id !== input.caller.mate.id) return main;
      const tied = mates.filter((mate) => owner.tied.includes(mate.id)).map((mate) => mate.name);
      return yield* Effect.fail(
        fail(
          tied.length > 1
            ? `${tied.join(" and ")} fit this work equally; pass mateId to choose one.`
            : "No mate owns this work. Do it yourself, or pass mateId.",
          "invalid",
        ),
      );
    });

  /** The hand-off line in the asker's chat and its copy in the target's. */
  const noteHandoff = (record: MateDelegationRecord, from: Mate, target: Mate) =>
    Effect.gen(function* () {
      const notice: MateDelegationNotice = {
        delegationId: record.id,
        fromMateId: from.id,
        toMateId: target.id,
        brief: record.brief,
        createdAt: record.createdAt,
      };
      yield* appendActivity({
        threadId: from.threadId,
        id: `mates:delegation:${record.id}:from`,
        kind: MATE_DELEGATION_ACTIVITY_KIND,
        summary: `${target.name} is on it`,
        payload: notice,
      });
      yield* appendActivity({
        threadId: target.threadId,
        id: `mates:delegation:${record.id}:to`,
        kind: MATE_DELEGATION_ACTIVITY_KIND,
        summary: `Message from ${from.name}`,
        payload: notice,
      });
    });

  const delegate: MateServiceShape["delegate"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const { caller } = input;
      const target = yield* resolveDelegationTarget(input);
      if (target.id === caller.mate.id) {
        return yield* Effect.fail(
          fail("A mate cannot delegate to itself. Do the work here.", "invalid"),
        );
      }
      if (target.status === "paused") {
        return yield* Effect.fail(fail(`${target.name} is paused.`, "invalid"));
      }
      if (caller.chain.includes(target.id)) {
        return yield* Effect.fail(
          fail(
            `${target.name} is already in this delegation chain; finish the work here instead.`,
            "invalid",
          ),
        );
      }
      const depth = caller.depth + 1;
      if (depth > MATE_DELEGATION_MAX_DEPTH) {
        return yield* Effect.fail(
          fail(
            `Delegation chains stop at ${MATE_DELEGATION_MAX_DEPTH} mates; do this part yourself.`,
            "limit",
          ),
        );
      }
      if (caller.sourceMessages.length === 0) {
        return yield* Effect.fail(
          fail(
            "No user request stands behind this turn; ask the user before delegating.",
            "forbidden",
          ),
        );
      }
      const requestedProjectId = input.projectId ?? null;
      const baseRef = input.baseRef?.trim() || null;
      const id = `d${stableGatewayDigest(
        {
          from: caller.mate.threadId,
          turn: caller.turnId,
          requestId: input.requestId,
          to: target.id,
        },
        24,
      )}`;
      /**
       * Tells both mates and starts the target's turn on the brief, or asks the user first. Every
       * step has a fixed id, so a retry repeats only what did not happen: a delegation whose first
       * delivery failed after it was saved is delivered when the mate asks again.
       */
      const deliver = (record: MateDelegationRecord) =>
        Effect.gen(function* () {
          yield* noteHandoff(record, caller.mate, target);
          if (record.state === "awaiting-start") {
            yield* postCard({
              threadId: target.threadId,
              summary: `${caller.mate.name} asks ${target.name} to start`,
              card: {
                id: `mates:card:start:${record.id}`,
                kind: "delegation-start",
                mateId: target.id,
                title: `${caller.mate.name} asks ${target.name}: ${record.brief.slice(0, 300)}`,
                options: [
                  { id: "start", label: "Start", tone: "primary" },
                  { id: "not-now", label: "Not now", tone: "dismiss" },
                ],
                delegationId: record.id,
                createdAt: record.createdAt,
              },
            });
            yield* publishDelegation(record);
            return record;
          }
          return yield* dispatchDelegation(record);
        });
      const existing = yield* repository
        .getDelegation(id)
        .pipe(Effect.mapError(toServiceError("Could not load the delegation.")));
      if (existing) {
        return toDelegation(isUndelivered(existing) ? yield* deliver(existing) : existing);
      }
      const siblings = yield* repository
        .listDelegationsByRequesterTurn({
          fromThreadId: caller.mate.threadId,
          fromTurnId: caller.turnId,
        })
        .pipe(Effect.mapError(toServiceError("Could not load delegations.")));
      if (caller.turnId !== null && siblings.length >= MATE_DELEGATIONS_PER_TURN) {
        return yield* Effect.fail(
          fail(`At most ${MATE_DELEGATIONS_PER_TURN} delegations per turn.`, "limit"),
        );
      }
      // A hand-off from a wake or report turn is a step the mate takes on its own: capped per
      // request like the tasks it starts.
      const selfStartRefused = yield* selfStartRefusal({
        callerThreadId: caller.mate.threadId,
        callerTurnId: caller.turnId,
        sourceMessageIds: caller.sourceMessages.map((source) => source.messageId),
      });
      if (selfStartRefused) return yield* Effect.fail(fail(selfStartRefused, "limit"));
      const now = isoNow();
      const parentRoot = caller.delegationId
        ? (yield* repository
            .getDelegation(caller.delegationId)
            .pipe(Effect.orElseSucceed(() => null)))?.rootId
        : undefined;
      const record: MateDelegationRecord = {
        id,
        requestId: `${caller.mate.threadId}:${caller.turnId ?? "none"}`,
        rootId: parentRoot ?? id,
        depth,
        chain: [...caller.chain, target.id],
        fromMateId: caller.mate.id,
        fromThreadId: caller.mate.threadId,
        fromTurnId: caller.turnId,
        toMateId: target.id,
        toThreadId: target.threadId,
        messageId: `${MATE_DELEGATION_MESSAGE_PREFIX}${id}`,
        // The brief names the project and branch the asker picked, so the target works there.
        brief: briefWithPlacement(
          input.brief.trim(),
          {
            projectName:
              requestedProjectId === null
                ? null
                : ((yield* snapshotQuery
                    .getProjectShellsByIds([requestedProjectId])
                    .pipe(Effect.orElseSucceed(() => [])))[0]?.title ?? null),
            baseRef,
          },
          MATE_BRIEF_MAX_LENGTH,
        ),
        sourceMessages: caller.sourceMessages,
        humanRooted: caller.humanRooted,
        state: target.autonomy === "ask" ? "awaiting-start" : "sent",
        resultSummary: null,
        taskIds: [],
        reportedAt: null,
        reportMessageId: null,
        createdAt: now,
        startedAt: null,
        settledAt: null,
        updatedAt: now,
      };
      const inserted = yield* repository
        .insertDelegation(record)
        .pipe(Effect.mapError(toServiceError("Could not save the delegation.")));
      if (!inserted.inserted && !isUndelivered(inserted.record)) {
        return toDelegation(inserted.record);
      }
      return toDelegation(yield* deliver(inserted.record));
    });

  const listDelegationsFor: MateServiceShape["listDelegationsFor"] = (caller) =>
    requireEnabled.pipe(
      Effect.andThen(repository.listRecentDelegations(RECENT_DELEGATIONS)),
      Effect.map((records) =>
        records
          .filter(
            (record) => record.fromMateId === caller.mate.id || record.toMateId === caller.mate.id,
          )
          .map(toDelegation),
      ),
      Effect.mapError(toServiceError("Could not load delegations.")),
    );

  // ── Settlement and reports ─────────────────────────────────────────

  const workerShell = (item: HubWorkRecord) =>
    item.workerThreadId ? threadShellOrNull(item.workerThreadId) : Effect.succeed(null);

  /** What a task did: its filed result, else its worker's last reply. */
  const taskOutcome = (item: HubWorkRecord) =>
    Effect.gen(function* () {
      if (item.resultSummary?.trim()) return item.resultSummary.trim();
      if (!item.workerThreadId) return null;
      const reply = (yield* threadMessages(item.workerThreadId)).findLast(
        (message) => message.role === "assistant" && message.text.trim().length > 0,
      );
      return reply ? reply.text.trim().slice(0, 1_200) : null;
    });

  /** Why Synara did not push a finished task or open its pull request, per task thread. */
  const shipNotes = new Map<string, string>();

  /** What Synara itself saw on a task's thread: PR, branch, last turn, last error. */
  /** An open PR's checks from GitHub (the PR service caches them); null when unknown. */
  const checksFor = (
    shell: OrchestrationThreadShell | null,
    timeoutMs: number = OBSERVED_CHECKS_TIMEOUT_MS,
  ) =>
    Effect.gen(function* () {
      const pr = shell?.lastKnownPr;
      if (!shell || !pr || pr.state !== "open" || Option.isNone(pullRequests)) return null;
      const repository = repositoryFromPrUrl(pr.url);
      if (!repository) return null;
      const detail = yield* pullRequests.value
        .detail({ projectId: shell.projectId, repository, number: pr.number })
        .pipe(Effect.timeoutOption(Duration.millis(timeoutMs)));
      return Option.isSome(detail) ? summarizeChecks(detail.value.checks) : null;
    }).pipe(Effect.orElseSucceed(() => null));

  const observedOf = (shell: OrchestrationThreadShell | null, checks: ObservedTask["checks"]) =>
    shell
      ? describeObservedTask({
          pr: shell.lastKnownPr ?? null,
          checks: checks ?? null,
          branch: shell.branch ?? null,
          lastTurnState: shell.latestTurn?.state ?? null,
          lastError: shell.session?.lastError ?? null,
          prNote: shipNotes.get(shell.id) ?? null,
          usageLimit: shell.usageLimitRecovery ?? null,
        })
      : null;

  /** What Synara saw of a task: its PR (with checks), branch, last turn and error. */
  const observedFor = (shell: OrchestrationThreadShell | null) =>
    checksFor(shell).pipe(Effect.map((checks) => observedOf(shell, checks)));

  // ── Own tasks: the word owed when they end, and the steps a mate starts on its own ──

  /** The user message in the mate's own chat that a task answers; null for delegated work. */
  const ownSourceOf = (mate: Mate, item: HubWorkRecord) =>
    item.sourceMessages.find((source) => source.threadId === mate.threadId) ?? null;

  /**
   * Whether a turn of a mate's chat was started by the mate's own machinery (a Hub wake, a watch,
   * a report) rather than by the user or a delegation, which carry the user's authorization.
   */
  const isSelfStartedTurn = (
    pendingMessageId: string | null,
    messagesById: ReadonlyMap<string, OrchestrationMessage>,
  ) => {
    if (pendingMessageId === null) return false;
    if (pendingMessageId.startsWith(MATE_DELEGATION_MESSAGE_PREFIX)) return false;
    if (pendingMessageId.startsWith(MATE_REPORT_MESSAGE_PREFIX)) return true;
    const message = messagesById.get(pendingMessageId);
    return message !== undefined && !isHumanMessage(message);
  };

  /**
   * Distinct self-started turns of the mate that started a task or handed work off for any of
   * `sourceMessageIds` (the caller's own turn left out, so a replay or a batch counts once).
   */
  const selfStepsTaken = (input: {
    readonly mate: Mate;
    readonly sourceMessageIds: ReadonlySet<string>;
    readonly excludeTurnId: string | null;
    readonly turns: readonly {
      readonly turnId: string | null;
      readonly pendingMessageId: string | null;
    }[];
    readonly messagesById: ReadonlyMap<string, OrchestrationMessage>;
  }) =>
    Effect.gen(function* () {
      if (input.sourceMessageIds.size === 0) return 0;
      const pendingByTurn = new Map(
        input.turns.flatMap((turn) =>
          turn.turnId === null ? [] : [[turn.turnId, turn.pendingMessageId] as const],
        ),
      );
      const overlaps = (sources: readonly HubWorkSourceMessage[]) =>
        sources.some((source) => input.sourceMessageIds.has(source.messageId));
      const turnIds = new Set<string>();
      for (const item of yield* listItems(input.mate.id)) {
        const turnId = item.delegationTurnId ?? null;
        if (turnId === null || item.sourceThreadId !== input.mate.threadId) continue;
        if (overlaps(item.sourceMessages)) turnIds.add(turnId);
      }
      const oldest = Math.min(
        ...[...input.sourceMessageIds].map(
          (id) => Date.parse(input.messagesById.get(id)?.createdAt ?? "") || 0,
        ),
      );
      const handedOn = yield* repository
        .listDelegationsFromThread({
          fromThreadId: input.mate.threadId,
          since: new Date(Math.max(0, oldest - 1_000)).toISOString(),
        })
        .pipe(Effect.orElseSucceed(() => [] as readonly MateDelegationRecord[]));
      for (const record of handedOn) {
        if (record.fromTurnId !== null && overlaps(record.sourceMessages)) {
          turnIds.add(record.fromTurnId);
        }
      }
      let taken = 0;
      for (const turnId of turnIds) {
        if (turnId === input.excludeTurnId) continue;
        if (isSelfStartedTurn(pendingByTurn.get(turnId) ?? null, input.messagesById)) taken += 1;
      }
      return taken;
    });

  /**
   * Refusal text when a self-started turn of a mate's chat would start one step too many for the
   * user's request (HoloBot's roll-up cap); null when the step may start. A user's or a
   * delegation's own turn is never capped.
   */
  const selfStartRefusal: MateServiceShape["selfStartRefusal"] = (input) =>
    Effect.gen(function* () {
      if (input.callerTurnId === null || input.sourceMessageIds.length === 0) return null;
      const mate = yield* mateForThread(input.callerThreadId).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (!mate) return null;
      const turns = yield* projectionTurns
        .listByThreadId({ threadId: mate.threadId })
        .pipe(Effect.orElseSucceed(() => []));
      const messagesById = new Map(
        (yield* threadMessages(mate.threadId)).map((message) => [message.id as string, message]),
      );
      const caller = turns.find((turn) => turn.turnId === input.callerTurnId);
      if (!caller || !isSelfStartedTurn(caller.pendingMessageId, messagesById)) return null;
      const taken = yield* selfStepsTaken({
        mate,
        sourceMessageIds: new Set(input.sourceMessageIds),
        excludeTurnId: input.callerTurnId,
        turns,
        messagesById,
      });
      if (taken < MATE_SELF_STEPS_PER_REQUEST) return null;
      return `You already started ${MATE_SELF_STEPS_PER_REQUEST} steps on your own for this request. Tell the user what is done and what is left, and ask before starting more.`;
    }).pipe(Effect.orElseSucceed(() => null));

  /**
   * What `userStoppedTurns` found per interrupted turn (`threadId` NUL `turnId`): when the user
   * pressed Stop, or null when they did not, for the run that ended at `endedAt`. A user's Stop is
   * projected before the turn it interrupts ends, so the answer holds for as long as the turn
   * stays ended at that time. Live reconciliation can reopen an interrupted turn, and the user
   * can then stop it: it ends again at a later time, and that run is read afresh. Remembering it
   * keeps every sweep and every turn's context from reloading the whole thread for a turn
   * already looked at. Bounded; a restart reads each turn once more.
   */
  const settledTurnStops = new Map<string, { endedAt: string; stoppedAt: string | null }>();
  const rememberSettledTurnStop = (key: string, endedAt: string, stoppedAt: string | null) => {
    settledTurnStops.delete(key);
    settledTurnStops.set(key, { endedAt, stoppedAt });
    if (settledTurnStops.size > SETTLED_TURN_STOPS_MAX) {
      const oldest = settledTurnStops.keys().next();
      if (!oldest.done) settledTurnStops.delete(oldest.value);
    }
  };

  /**
   * When the user pressed Stop on each of `turns` (turn id to the time it ended) in `threadId`,
   * from the thread's projected activities (so it holds after a restart or a replay). Only for
   * turns that ended interrupted: a turn that ended on its own needs no look, and the answer for
   * one that was interrupted is remembered for that ending, so its thread is read once. A turn
   * with no recorded end is read every time.
   */
  const userStoppedTurns = (threadId: ThreadId, turns: ReadonlyMap<string, string | null>) =>
    Effect.gen(function* () {
      const stopped = new Map<string, string>();
      const unread = new Map<string, string | null>();
      for (const [turnId, endedAt] of turns) {
        const key = `${threadId}\u0000${turnId}`;
        const known = settledTurnStops.get(key);
        if (known === undefined || endedAt === null || known.endedAt !== endedAt) {
          unread.set(turnId, endedAt);
          continue;
        }
        rememberSettledTurnStop(key, known.endedAt, known.stoppedAt);
        if (known.stoppedAt !== null) stopped.set(turnId, known.stoppedAt);
      }
      if (unread.size === 0) return stopped;
      // A failed or empty read remembers nothing: the next call looks again.
      const detail = yield* snapshotQuery
        .getThreadDetailById(threadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(detail)) return stopped;
      const found = new Map<string, string>();
      for (const activity of detail.value.activities) {
        const turnId = userStoppedTurnId(activity);
        if (turnId !== null && unread.has(turnId) && !found.has(turnId)) {
          found.set(turnId, activity.createdAt);
        }
      }
      for (const [turnId, endedAt] of unread) {
        const stoppedAt = found.get(turnId) ?? null;
        if (endedAt !== null) {
          rememberSettledTurnStop(`${threadId}\u0000${turnId}`, endedAt, stoppedAt);
        }
        if (stoppedAt !== null) stopped.set(turnId, stoppedAt);
      }
      return stopped;
    });

  /**
   * Saves that the user stopped a task at `at` (its `recapSettledAt`), the way Stop all marks a
   * delegation's report as given: its mate never recaps the run that was going then. Leaves
   * `updatedAt` alone (the recap's age and the merge card read it); a Hub update that lands in
   * between is re-read and the mark applied over it. Never moves a later mark back.
   */
  const settleOwnRecap = (itemId: string, at: string) =>
    Effect.gen(function* () {
      for (let tries = 0; tries < 3; tries += 1) {
        const latest = yield* hubWorkRepository.get(itemId);
        if (!latest || (latest.recapSettledAt !== undefined && latest.recapSettledAt >= at)) return;
        const saved = yield* hubWorkRepository
          .save({
            record: { ...latest, recapSettledAt: at, revision: latest.revision + 1 },
            expectedRevision: latest.revision,
          })
          .pipe(
            Effect.as(true),
            Effect.catchIf(
              (error) => error.code === "conflict",
              () => Effect.succeed(false),
            ),
          );
        if (saved) return;
      }
      yield* Effect.logWarning("mates.own_task_recap.settle_conflict", { itemId });
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("mates.own_task_recap.settle_failed", { itemId, error: error.message }),
      ),
    );

  /**
   * The mate's own tasks whose latest run the user stopped, so they are never recapped as
   * finished. Stop and Stop all mark them (`recapSettledAt`), which holds until the worker starts
   * another run. A Stop pressed in the task's own chat is found on its worker's last turn and
   * marked the same way, so later sweeps need not look again.
   */
  const stoppedOwnItems = (
    items: readonly HubWorkRecord[],
    workers: ReadonlyMap<ThreadId, OrchestrationThreadShell>,
  ) =>
    Effect.gen(function* () {
      const stopped = new Set<string>();
      for (const item of items) {
        const stoppedInChat = item.state === "idle" || item.state === "failed";
        if (item.recapSettledAt === undefined && !stoppedInChat) continue;
        const latest = item.workerThreadId ? workers.get(item.workerThreadId)?.latestTurn : null;
        if (isStoppedRun(item, latest)) {
          stopped.add(item.id);
          continue;
        }
        if (!stoppedInChat || latest?.state !== "interrupted" || item.workerThreadId === null) {
          continue;
        }
        const stoppedAt = (yield* userStoppedTurns(
          item.workerThreadId,
          new Map([[latest.turnId, latest.completedAt]]),
        )).get(latest.turnId);
        if (stoppedAt === undefined) continue;
        stopped.add(item.id);
        yield* settleOwnRecap(item.id, stoppedAt);
      }
      return stopped;
    });

  /**
   * The mate's own tasks per user request, as `evaluateOwnTaskRecap` sees them. Tasks the user
   * stopped are left out, and a group whose recap turn the user stopped comes back `declined`.
   */
  const evaluateOwnRecapGroups = (mate: Mate, nowMs: number) =>
    Effect.gen(function* () {
      const items = (yield* listItems(mate.id)).filter(
        (item) => item.sourceThreadId === mate.threadId && ownSourceOf(mate, item) !== null,
      );
      if (items.length === 0) return null;
      const settings = yield* getSettings().pipe(Effect.orElseSucceed(() => null));
      const recapMode = settings?.recapMode ?? "request";
      const groupKey = (item: HubWorkRecord) =>
        recapMode === "task" ? item.id : ownSourceOf(mate, item)!.messageId;
      const recentGroups = new Set(
        items
          .filter(
            (item) =>
              (item.state === "idle" || item.state === "completed" || item.state === "failed") &&
              nowMs - (Date.parse(item.updatedAt) || 0) <= OWN_TASK_RECAP_MAX_AGE_MS,
          )
          .map(groupKey),
      );
      if (recentGroups.size === 0) return null;
      // A recent completion can still belong to a group with older siblings. Keep their turn
      // identities in the recap ID for as long as that group remains eligible.
      const recapItems = items.filter(
        (item) => item.state !== "cancelled" && recentGroups.has(groupKey(item)),
      );
      const turns = yield* projectionTurns
        .listByThreadId({ threadId: mate.threadId })
        .pipe(Effect.orElseSucceed(() => []));
      const messages = yield* threadMessages(mate.threadId);
      const messagesById = new Map(messages.map((message) => [message.id as string, message]));
      const workerIds = recapItems.flatMap((item) =>
        item.workerThreadId ? [item.workerThreadId] : [],
      );
      const workerShells =
        workerIds.length > 0
          ? yield* snapshotQuery
              .getThreadShellsByIds(workerIds)
              .pipe(Effect.orElseSucceed(() => null))
          : [];
      if (!workerShells) return null;
      const workers = new Map(workerShells.map((shell) => [shell.id, shell]));
      const stopped = yield* stoppedOwnItems(recapItems, workers);
      const config = yield* configOption(mate.id);
      const wakeId = Option.getOrNull(config)?.automationId;
      const stoppedRecapTurns = yield* userStoppedTurns(
        mate.threadId,
        new Map(
          turns.flatMap((turn) =>
            turn.turnId !== null &&
            turn.state === "interrupted" &&
            turn.pendingMessageId?.startsWith(OWN_RECAP_MESSAGE_PREFIX) === true
              ? [[turn.turnId, turn.completedAt] as const]
              : [],
          ),
        ),
      );
      const groups = evaluateOwnTaskRecap({
        items: recapItems.map((item) => {
          const worker = item.workerThreadId ? workers.get(item.workerThreadId) : undefined;
          const latest = worker?.latestTurn;
          return {
            id: item.id,
            title: item.title,
            state: item.state,
            delegationTurnId: item.delegationTurnId ?? null,
            updatedAt: item.updatedAt,
            sourceMessageId: ownSourceOf(mate, item)?.messageId ?? null,
            admittedAt: item.admittedAt ?? null,
            workerCompletion: latest?.completedAt
              ? { turnId: latest.turnId, at: latest.completedAt }
              : null,
            outcomeLinks: [
              ...(item.workerThreadId ? [threadMentionPathForThreadId(item.workerThreadId)] : []),
              ...(worker?.lastKnownPr ? [worker.lastKnownPr.url] : []),
            ],
            stopped: stopped.has(item.id),
          };
        }),
        turns: turns.map((turn) => {
          const pending = turn.pendingMessageId ? messagesById.get(turn.pendingMessageId) : null;
          return {
            turnId: turn.turnId,
            pendingMessageId: turn.pendingMessageId,
            state: turn.state,
            requestedAt: turn.requestedAt,
            stoppedByUser: turn.turnId !== null && stoppedRecapTurns.has(turn.turnId),
            hubWake:
              !!wakeId &&
              pending?.dispatchOrigin === "automation" &&
              pending.text.split("\n", 2)[1] === `Automation ID: ${wakeId}` &&
              turn.turnId !== null &&
              !humanMessageSteeredIntoTurn(messages, { ...turn, turnId: turn.turnId }),
          };
        }),
        messages: messages.map((message) => ({
          id: message.id,
          role: message.role,
          text: message.text,
          turnId: message.turnId,
          createdAt: message.createdAt,
          streaming: message.streaming,
        })),
        delegatedTurnIds: new Set(
          turns.flatMap((turn) =>
            turn.turnId !== null &&
            turn.pendingMessageId?.startsWith(MATE_DELEGATION_MESSAGE_PREFIX) === true
              ? [turn.turnId]
              : [],
          ),
        ),
        recapMode,
        sessionActiveTurnId:
          (yield* threadShellOrNull(mate.threadId))?.session?.activeTurnId ?? null,
        nowMs,
      });
      return { groups, items, turns, messagesById };
    });

  /**
   * The mate's own task groups it has not spoken about, with the note each gets in the mate's
   * context. Groups the user declined (stopped their recap turn) are left out: nothing is owed.
   */
  const ownTaskRecaps = (
    mate: Mate,
    nowMs: number,
    options?: {
      /** Build notes only for groups the server acts on now (the sweep). */
      readonly actionableOnly?: boolean;
      readonly checksTimeoutMs?: number;
    },
  ) =>
    Effect.gen(function* () {
      const evaluated = yield* evaluateOwnRecapGroups(mate, nowMs);
      if (evaluated === null) return [] as const;
      const { groups, items, turns, messagesById } = evaluated;
      const itemsById = new Map(items.map((item) => [item.id, item]));
      const result: {
        readonly group: OwnRecapGroup;
        readonly note: FinishedWorkGroup;
        readonly fallback: readonly OwnTaskFallbackTask[];
      }[] = [];
      for (const group of groups) {
        if (group.spoken || group.declined) continue;
        let failedStart = false;
        if (options?.actionableOnly && !group.due && !group.fallbackDue) {
          // A provider that failed to initialize can leave its projection pending with no
          // turn ID. Match only this exact recap attempt and the failure at its request time.
          if (!group.mustSpeak || !group.pendingStartAt) continue;
          const detail = yield* snapshotQuery.getThreadDetailById(mate.threadId);
          failedStart =
            Option.isSome(detail) &&
            detail.value.activities.some(
              (activity) =>
                activity.kind === "provider.turn.start.failed" &&
                activity.turnId == null &&
                activity.createdAt === group.pendingStartAt,
            );
          if (!failedStart) continue;
        }
        const ended = [];
        const fallback: OwnTaskFallbackTask[] = [];
        for (const entry of group.ended) {
          const item = itemsById.get(entry.id);
          if (!item) continue;
          const shell = yield* workerShell(item);
          const checks = yield* checksFor(shell, options?.checksTimeoutMs);
          ended.push({
            title: item.title,
            // An idle worker finished its turn; the Hub has not marked it accepted yet.
            state: item.state === "idle" ? "finished" : item.state,
            resultSummary: yield* taskOutcome(item),
            threadId: item.workerThreadId,
            observed: observedOf(shell, checks),
          });
          const pr = shell?.lastKnownPr ?? null;
          fallback.push({
            title: item.title,
            failed: item.state === "failed",
            pr: pr ? { number: pr.number, url: pr.url, state: pr.state } : null,
            checks,
            branch: shell?.branch ?? null,
            error: shell?.session?.lastError ?? null,
          });
        }
        const source = group.sourceMessageId
          ? (messagesById.get(group.sourceMessageId) ?? null)
          : null;
        const taken = group.sourceMessageId
          ? yield* selfStepsTaken({
              mate,
              sourceMessageIds: new Set([group.sourceMessageId]),
              excludeTurnId: null,
              turns,
              messagesById,
            })
          : 0;
        result.push({
          group: failedStart ? { ...group, fallbackDue: true } : group,
          note: {
            sourceMessageId: group.sourceMessageId,
            requestText: source?.text ?? null,
            ended,
            stillRunning: group.open.map((item) => item.title),
            mustSpeak: group.mustSpeak,
            stepsLeft: Math.max(0, MATE_SELF_STEPS_PER_REQUEST - taken),
          },
          fallback,
        });
      }
      return result;
    });

  const writeObservedReply = (mate: Mate, messageId: string, text: string) =>
    Effect.gen(function* () {
      const at = isoNow();
      yield* orchestrationEngine
        .dispatch({
          type: "thread.messages.import",
          commandId: CommandId.makeUnsafe(`${messageId}:import`),
          threadId: mate.threadId,
          messages: [
            {
              messageId: MessageId.makeUnsafe(messageId),
              role: "assistant",
              text,
              createdAt: at,
              updatedAt: at,
            },
          ],
          createdAt: at,
        })
        .pipe(
          Effect.asVoid,
          Effect.catchTag("OrchestrationCommandIdentityCollisionError", () => Effect.void),
        );
      yield* publishMateSpoke(mate.id, at);
    });

  // Some providers end a turn immediately on denial, leaving only the progress message.
  // Never run the operation again. Only inspect the transcript after a real denial on this chat.
  const declinedTurns = new Map<ThreadId, TurnId>();
  const reportUnansweredDenial = (mate: Mate) =>
    Effect.gen(function* () {
      const turnId = declinedTurns.get(mate.threadId);
      if (!turnId) return;
      const shell = yield* threadShellOrNull(mate.threadId);
      const latest = shell?.latestTurn;
      if (
        !shell ||
        (latest?.turnId === turnId && (latest.state === "running" || shell.session?.activeTurnId))
      )
        return;
      if (declinedTurns.get(mate.threadId) !== turnId) return;
      declinedTurns.delete(mate.threadId);
      if (latest?.turnId !== turnId || latest.state !== "completed") return;
      const detail = yield* snapshotQuery.getThreadDetailById(mate.threadId);
      if (Option.isNone(detail)) return;
      const { activities, messages } = detail.value;
      const source = messages.find((message) => message.id === latest.pendingMessageId);
      if (!source || !isHumanMessage(source)) return;
      const denied = activities.findLast(
        (activity) =>
          activity.turnId === turnId &&
          activity.kind === "approval.resolved" &&
          (activity.payload as { decision?: unknown } | null)?.decision === "decline",
      );
      const lastTool = activities.findLast(
        (activity) => activity.turnId === turnId && activity.kind.startsWith("tool."),
      );
      if (
        !denied ||
        lastTool?.kind !== "tool.completed" ||
        (lastTool.payload as { status?: unknown } | null)?.status !== "failed" ||
        lastTool.createdAt < denied.createdAt
      )
        return;
      const messageId = `mates:denied:${turnId}`;
      if (
        messages.some(
          (message) =>
            message.id === messageId ||
            (message.role === "user" && message.createdAt > source.createdAt) ||
            (message.role === "assistant" &&
              message.updatedAt >= denied.createdAt &&
              message.text.trim()),
        )
      )
        return;
      if (
        Option.isSome(
          yield* projectionTurns.getPendingTurnStartByThreadId({ threadId: mate.threadId }),
        )
      )
        return;
      yield* writeObservedReply(
        mate,
        messageId,
        "Permission was declined. The requested step did not run.",
      );
    }).pipe(Effect.catch(() => Effect.void));

  /**
   * Both recap turns ran and the mate still said nothing the user can see: Synara writes the
   * message in the mate's chat itself, from what it observed (HoloBot's engine message). Its id
   * is fixed per set of ended tasks, so it is written once; once written, the set counts as spoken.
   */
  const writeOwnTaskFallback = (
    mate: Mate,
    entry: {
      readonly group: OwnRecapGroup;
      readonly note: FinishedWorkGroup;
      readonly fallback: readonly OwnTaskFallbackTask[];
    },
  ) =>
    Effect.gen(function* () {
      const text = renderOwnTaskFallback({
        ended: entry.fallback,
        stillRunning: entry.note.stillRunning,
      });
      if (!text) return;
      yield* writeObservedReply(mate, entry.group.fallbackMessageId, text);
      yield* Effect.logInfo("mates.own_task_recap.fallback_written", { mateId: mate.id });
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("mates.own_task_recap.fallback_failed", {
          mateId: mate.id,
          error: String(error),
        }),
      ),
    );

  // ── Finished tasks: Synara asks to push and open the PR, then asks to merge it ──

  /** Task threads Synara already checked and asked about (once per task). */
  const shipTried = new Set<string>();
  /** Merge cards already posted (or found posted), so a sweep reads each thread once. */
  const mergeCardsPosted = new Set<string>();

  /**
   * Whether a finished task's worktree may be pushed and get its pull request now, as git and
   * the GitHub CLI report it, and why not. Why not, when the mate should know, lands in its
   * observed facts. Never fails: a worktree git cannot read is a reason, not an error.
   */
  const shipGitReadiness = (
    mate: Mate,
    shell: OrchestrationThreadShell,
  ): Effect.Effect<{ readonly ready: true } | { readonly ready: false; readonly reason: string }> =>
    Effect.gen(function* () {
      if (Option.isNone(gitManager)) return { ready: false, reason: "Git is unavailable" } as const;
      if (!shell.worktreePath || !shell.branch) {
        return { ready: false, reason: "the task has no worktree branch" } as const;
      }
      const cwd = shell.worktreePath;
      const details = yield* git.statusDetails(cwd);
      // Any configured remote will do (`upstream`, a fork): the push resolves a non-origin one
      // itself. `hasOriginRemote` only says whether the primary remote is named origin.
      const hasRemote =
        details.hasOriginRemote ||
        (yield* git
          .execute({
            operation: "mates.ship.remotes",
            cwd,
            args: ["remote"],
            allowNonZeroExit: true,
            timeoutMs: 10_000,
          })
          .pipe(
            Effect.map((result) => result.code === 0 && result.stdout.trim().length > 0),
            Effect.orElseSucceed(() => false),
          ));
      const githubReady =
        Option.isSome(githubCli) &&
        (yield* githubCli.value.getViewerLogin({ cwd }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ));
      const readiness = shipReadiness({
        isRepo: details.isRepo,
        branch: details.branch,
        threadBranch: shell.branch,
        isDefaultBranch: details.isDefaultBranch,
        upstreamRef: details.upstreamRef,
        hasRemote,
        hasWorkingTreeChanges: details.hasWorkingTreeChanges,
        aheadCount: details.aheadCount,
        githubReady,
      });
      if (!readiness.ready) {
        if (readiness.notable) shipNotes.set(shell.id, readiness.reason);
        yield* Effect.logInfo("mates.ship.skipped", {
          mateId: mate.id,
          threadId: shell.id,
          reason: readiness.reason,
        });
        return { ready: false, reason: readiness.reason } as const;
      }
      return { ready: true } as const;
    }).pipe(
      Effect.catch((error: unknown) => {
        const message =
          error && typeof error === "object" && "message" in error ? String(error.message) : "";
        const reason = `reading the worktree failed${message ? `: ${message}` : ""}`;
        shipNotes.set(shell.id, reason);
        return Effect.logWarning("mates.ship.read_failed", {
          mateId: mate.id,
          threadId: shell.id,
          error: String(error),
        }).pipe(Effect.as({ ready: false, reason } as const));
      }),
    );

  const shipGitReady = (mate: Mate, shell: OrchestrationThreadShell) =>
    shipGitReadiness(mate, shell).pipe(Effect.map((readiness) => readiness.ready));

  /**
   * Pushes a finished task's branch and opens its pull request with the existing Git action,
   * linked to the task's thread. Runs only on Yes on the task's ship card. Returns the pull
   * request it opened; null when it did not, with why in the task's observed facts.
   */
  const shipTask = (mate: Mate, item: HubWorkRecord, shell: OrchestrationThreadShell) =>
    Effect.gen(function* () {
      if (Option.isNone(gitManager) || !shell.worktreePath || !shell.branch) return null;
      if (!(yield* shipGitReady(mate, shell))) return null;
      const cwd = shell.worktreePath;
      const text = pullRequestTextFor({
        taskTitle: item.title,
        result: yield* taskOutcome(item),
        mateName: mate.name,
      });
      const result = yield* gitManager.value.runStackedAction({
        actionId: `mates-ship:${shell.id}`,
        cwd,
        action: "create_pr",
        threadId: shell.id,
        prTitle: text.title,
        prBody: text.body,
      });
      const pr = pullRequestFromGitActionResult(result);
      if (!pr) {
        shipNotes.set(shell.id, "GitHub opened no pull request");
        return null;
      }
      yield* orchestrationEngine.dispatch({
        type: "thread.pull-request.link",
        commandId: CommandId.makeUnsafe(`mates:ship:${shell.id}:${pr.number}:link`),
        threadId: shell.id,
        pullRequest: pr,
        source: "created",
      });
      shipNotes.delete(shell.id);
      yield* Effect.logInfo("mates.ship.opened", {
        mateId: mate.id,
        threadId: shell.id,
        number: pr.number,
      });
      return pr;
    }).pipe(
      Effect.catch((error: unknown) => {
        const message =
          error && typeof error === "object" && "message" in error ? String(error.message) : "";
        shipNotes.set(
          shell.id,
          `pushing or opening the pull request failed${message ? `: ${message}` : ""}`,
        );
        return Effect.logWarning("mates.ship.failed", {
          mateId: mate.id,
          threadId: shell.id,
          error: String(error),
        }).pipe(Effect.as(null));
      }),
    );

  const taskShipCandidate = (
    item: HubWorkRecord,
    shell: OrchestrationThreadShell,
    origin: "automatic" | "requested",
  ) =>
    shipCandidate({
      state: item.state,
      updatedAt: item.updatedAt,
      nowMs: Date.now(),
      requested: origin === "requested",
      worktreePath: shell.worktreePath,
      branch: shell.branch,
      hasPullRequest: shell.lastKnownPr != null,
      turnRunning:
        (shell.session?.activeTurnId ?? null) !== null || shell.latestTurn?.state === "running",
      lastTurnCompleted: shell.latestTurn?.state === "completed",
    });

  // Automatic sweeps and explicit requests share the same durable question, even on a retry.
  const shipCardLock = yield* Semaphore.make(1);
  const postShipCard = (
    mate: Mate,
    item: HubWorkRecord,
    shell: OrchestrationThreadShell,
    request?: {
      readonly createdAt: string;
      readonly assertActive: () => Effect.Effect<void, unknown>;
    },
  ) =>
    Effect.gen(function* () {
      const branch = shell.branch;
      if (!branch) return yield* Effect.fail(fail("The task has no branch.", "conflict"));
      const baseId = shipCardId(shell.id);
      const cardId = request
        ? yield* nextCardId(mate.threadId, baseId, "dismissed", request.createdAt)
        : baseId;
      const existing = yield* findCard(mate.threadId, cardId).pipe(
        Effect.catch((error) =>
          error.code === "not-found" ? Effect.succeed(null) : Effect.fail(error),
        ),
      );
      const project = existing
        ? null
        : yield* requireProjectShell(shell.projectId).pipe(Effect.orElseSucceed(() => null));
      // Finish the lookups before rechecking a request from a turn that may have stopped.
      if (request) {
        yield* request
          .assertActive()
          .pipe(Effect.mapError(toServiceError("The turn ended.", "forbidden")));
      }
      if (existing) {
        if (existing.resolved) {
          return yield* Effect.fail(fail("The user already answered this PR request.", "conflict"));
        }
        if (existing.card.task?.branch !== branch || existing.card.task.id !== item.id) {
          return yield* Effect.fail(
            fail("The pending PR request is for different work.", "conflict"),
          );
        }
      } else {
        const card = shipCardFor({
          taskId: item.id,
          taskThreadId: shell.id,
          mateId: mate.id,
          branch,
          projectName: project?.title ?? null,
          taskTitle: item.title,
          createdAt: isoNow(),
        });
        yield* postCard({
          threadId: mate.threadId,
          card: { ...card, id: cardId },
          summary: card.title,
        });
      }
      shipNotes.set(shell.id, SHIP_CARD_WAITING_NOTE);
      return { status: "awaiting-approval", mateName: mate.name, branch } as const;
    }).pipe(shipCardLock.withPermits(1));

  const requestTaskPr: MateServiceShape["requestTaskPr"] = ({ caller, threadId, assertActive }) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      if (!caller.humanRooted || !caller.turnId || caller.sourceMessages.length === 0) {
        return yield* Effect.fail(fail("A user request is required for a task PR.", "forbidden"));
      }
      const item = yield* hubWorkRepository
        .findByWorker(threadId)
        .pipe(Effect.mapError(toServiceError("Could not load the task.")));
      if (!item) return yield* Effect.fail(fail("Mate task not found.", "not-found"));
      const scope = caller.mate.scope.projects;
      if (scope !== "all" && !scope.includes(item.targetProjectId)) {
        return yield* Effect.fail(fail("The task is outside your project scope.", "forbidden"));
      }
      if (item.projectId !== caller.mate.id && !(yield* getSettings()).controlWithoutAsking) {
        return yield* Effect.fail(fail("Ask in the task owner's chat.", "forbidden"));
      }
      const owner = yield* requireMate(item.projectId);
      if (owner.status === "paused")
        return yield* Effect.fail(fail("The mate is paused.", "conflict"));
      const shell = yield* requireTaskShell(threadId);
      if (shell.projectId !== item.targetProjectId || item.sourceThreadId !== owner.threadId) {
        return yield* Effect.fail(
          fail("The task no longer matches its project or mate.", "conflict"),
        );
      }
      if (shell.lastKnownPr) {
        return {
          status: "linked",
          url: shell.lastKnownPr.url,
          state: shell.lastKnownPr.state,
        } as const;
      }
      const candidate = taskShipCandidate(item, shell, "requested");
      if (!candidate.ship) return yield* Effect.fail(fail(candidate.reason, "conflict"));
      const readiness = yield* shipGitReadiness(owner, shell);
      if (!readiness.ready) return yield* Effect.fail(fail(readiness.reason, "conflict"));
      return yield* postShipCard(owner, item, shell, {
        createdAt: caller.sourceMessages[0]!.createdAt,
        assertActive,
      });
    });

  /** Posts "Merge PR #N into <base>?" in the owning mate's chat, once per task pull request. */
  const postMergeCard = (
    mate: Mate,
    taskThreadId: ThreadId,
    projectId: ProjectId,
    pr: OrchestrationThreadPullRequest,
  ) =>
    Effect.gen(function* () {
      if (pr.state !== "open" || pr.isDraft === true) return;
      const cardId = mergeCardId(taskThreadId, pr.number);
      if (mergeCardsPosted.has(cardId) || Option.isNone(pullRequests)) return;
      const posted = yield* findCard(mate.threadId, cardId).pipe(
        Effect.as(true),
        Effect.catch((error) =>
          error.code === "not-found" ? Effect.succeed(false) : Effect.fail(error),
        ),
      );
      if (posted) {
        mergeCardsPosted.add(cardId);
        return;
      }
      const repository = repositoryFromPrUrl(pr.url);
      if (!repository) return;
      // The head the question is about: Yes refuses once the pull request moved past it.
      const detail = yield* pullRequests.value.detail({
        projectId,
        repository,
        number: pr.number,
        forceRefresh: true,
      });
      if (detail.state !== "open" || detail.isDraft) return;
      const card = mergeCardFor({
        taskThreadId,
        mateId: mate.id,
        pr,
        headSha: detail.commits.at(-1)?.oid ?? null,
        createdAt: isoNow(),
      });
      yield* postCard({ threadId: mate.threadId, card, summary: card.title });
      mergeCardsPosted.add(cardId);
    }).pipe(
      Effect.catch((error: unknown) =>
        Effect.logWarning("mates.merge_card.failed", {
          mateId: mate.id,
          threadId: taskThreadId,
          error: String(error),
        }),
      ),
    );

  const shipFinishedTasks: MateServiceShape["shipFinishedTasks"] = () =>
    Effect.gen(function* () {
      if (!isServerMatesEnabled()) return;
      const profiles = yield* repository
        .listProfiles()
        .pipe(Effect.orElseSucceed(() => [] as readonly MateProfileRecord[]));
      if (profiles.length === 0 || !(yield* hasMatesAccess)) return;
      const nowMs = Date.now();
      for (const profile of profiles) {
        const items = yield* listItems(profile.projectId).pipe(Effect.orElseSucceed(() => []));
        const candidates = items.filter((item) =>
          withinShipWindow({ state: item.state, updatedAt: item.updatedAt, nowMs }),
        );
        if (candidates.length === 0) continue;
        const mate = yield* assembleMate(profile).pipe(Effect.orElseSucceed(() => null));
        if (!mate || mate.status === "paused") continue;
        for (const item of candidates) {
          const shell = yield* workerShell(item);
          if (!shell) continue;
          const pr = shell.lastKnownPr ?? null;
          const candidate = taskShipCandidate(item, shell, "automatic");
          if (candidate.ship && !shipTried.has(shell.id)) {
            shipTried.add(shell.id);
            if (yield* shipGitReady(mate, shell)) {
              yield* postShipCard(mate, item, shell).pipe(
                Effect.catch((error) =>
                  Effect.logWarning("mates.ship_card.failed", {
                    mateId: mate.id,
                    threadId: shell.id,
                    error: String(error),
                  }),
                ),
              );
            }
          }
          if (
            mergeCardDue({ state: item.state, updatedAt: item.updatedAt, nowMs, pr }) &&
            pr !== null
          ) {
            yield* postMergeCard(mate, shell.id, shell.projectId, pr);
          }
        }
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Mates shipping finished tasks failed", { cause: Cause.pretty(cause) }),
      ),
    );

  /** Yes on a merge card: the merge proof's rule when it is on, else the card's own guard. */
  const mergeFromCard = (pr: MateCardPullRequest) =>
    Effect.gen(function* () {
      const refused = (message: string): MateCardOutcome => ({
        kind: "refused",
        message: clip(message, 400),
      });
      const settings = yield* getSettings();
      if (settings.mergeProofEnabled) {
        if (!pr.headSha)
          return refused("Synara did not see the pull request's head. Look at the proof first.");
        const repositorySlug = repositoryFromPrUrl(pr.url);
        if (!repositorySlug) return refused("This is not a GitHub pull request.");
        const result = yield* mergeWithProof(
          { threadId: pr.threadId, headSha: pr.headSha },
          { repository: repositorySlug, number: pr.number, baseBranch: pr.baseBranch },
        );
        return result.outcome === "refused"
          ? refused(result.message ?? "The proof is not green.")
          : ({ kind: result.outcome } satisfies MateCardOutcome);
      }
      if (Option.isNone(pullRequests)) {
        return yield* Effect.fail(fail("Pull requests are unavailable.", "unavailable"));
      }
      const repositorySlug = repositoryFromPrUrl(pr.url);
      if (!repositorySlug) return refused("This is not a GitHub pull request.");
      const shell = yield* requireTaskShell(pr.threadId);
      const prInput = { projectId: shell.projectId, repository: repositorySlug, number: pr.number };
      const detail = yield* pullRequests.value
        .detail({ ...prInput, forceRefresh: true })
        .pipe(Effect.mapError(toServiceError("Could not read the pull request.", "unavailable")));
      const decision = decideDirectMerge({
        cardHeadSha: pr.headSha ?? null,
        cardBaseBranch: pr.baseBranch,
        detail,
      });
      if (!decision.merge) return refused(decision.reason);
      const result = yield* pullRequests.value
        .action({ ...prInput, action: "merge", mergeMethod: decision.method })
        .pipe(Effect.mapError(toServiceError("GitHub refused the merge.", "conflict")));
      return {
        kind: result.mergeOutcome === "enqueued" ? "enqueued" : "merged",
      } satisfies MateCardOutcome;
    });

  /**
   * HoloBot's "task finished" message: when a mate's own tasks ended and the Hub's wake let it
   * stay silent (or no wake ran), start one recap turn, at most twice per set of ended tasks.
   * Run by the reactor's sweep; one turn per mate per sweep, never over a running turn.
   */
  /** Saves what the user stated in each mate's chat once it is due (see memoryCapture.ts). */
  const captureMemory: MateServiceShape["captureMemory"] = () =>
    Effect.gen(function* () {
      if (!isServerMatesEnabled() || Option.isNone(textGeneration)) return;
      const profiles = yield* repository
        .listProfiles()
        .pipe(Effect.orElseSucceed(() => [] as readonly MateProfileRecord[]));
      if (profiles.length === 0 || !(yield* hasMatesAccess)) return;
      for (const profile of profiles) {
        const config = yield* configOption(profile.projectId).pipe(
          Effect.orElseSucceed(() => Option.none()),
        );
        if (
          Option.isNone(config) ||
          config.value.pausedAt ||
          config.value.archivedAt ||
          !config.value.captureEnabled ||
          config.value.autoMemoryEnabled !== true
        ) {
          continue;
        }
        yield* mateMemory.captureFor(
          {
            id: profile.projectId,
            threadId: config.value.coordinatorThreadId,
            status: "idle",
          },
          Date.now(),
        );
      }
    }).pipe(Effect.catch(() => Effect.void));

  const evaluateOwnTasks: MateServiceShape["evaluateOwnTasks"] = () =>
    Effect.gen(function* () {
      if (!isServerMatesEnabled()) return;
      const profiles = yield* repository
        .listProfiles()
        .pipe(Effect.orElseSucceed(() => [] as readonly MateProfileRecord[]));
      if (profiles.length === 0 || !(yield* hasMatesAccess)) return;
      const nowMs = Date.now();
      for (const profile of profiles) {
        const config = yield* configOption(profile.projectId).pipe(
          Effect.orElseSucceed(() => Option.none()),
        );
        if (Option.isNone(config) || config.value.pausedAt || config.value.archivedAt) continue;
        const hasDeclinedTurn = declinedTurns.has(config.value.coordinatorThreadId);
        const items = yield* listItems(profile.projectId).pipe(Effect.orElseSucceed(() => []));
        const hasRecentOwnItem = items.some(
          (item) =>
            item.sourceThreadId === config.value.coordinatorThreadId &&
            (item.state === "idle" || item.state === "completed" || item.state === "failed") &&
            nowMs - (Date.parse(item.updatedAt) || 0) <= OWN_TASK_RECAP_MAX_AGE_MS,
        );
        if (!hasDeclinedTurn && !hasRecentOwnItem) continue;
        const mate = yield* assembleMate(profile).pipe(Effect.orElseSucceed(() => null));
        if (!mate || mate.status === "paused") continue;
        yield* reportUnansweredDenial(mate);
        const entries = yield* ownTaskRecaps(mate, nowMs, { actionableOnly: true });
        const due = entries.find((entry) => entry.group.due);
        const silent = entries.find((entry) => entry.group.fallbackDue);
        if (!due && silent) {
          yield* writeOwnTaskFallback(mate, silent);
          continue;
        }
        if (!due) continue;
        const pending = yield* projectionTurns
          .getPendingTurnStartByThreadId({ threadId: mate.threadId })
          .pipe(Effect.orElseSucceed(() => Option.none()));
        if (Option.isSome(pending)) continue;
        const messageId = due.group.nextMessageId;
        yield* dispatchTurn({
          threadId: mate.threadId,
          commandId: `${messageId}:start`,
          messageId,
          text: renderOwnTaskReport([due.note]),
        }).pipe(
          Effect.tap(() =>
            Effect.logInfo("mates.own_task_recap.started", {
              mateId: mate.id,
              attempt: due.group.attempt,
            }),
          ),
          Effect.catch((error) =>
            Effect.logWarning("mates.own_task_recap.failed", {
              mateId: mate.id,
              error: error.message,
            }),
          ),
        );
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Mates own-task recap failed", { cause: Cause.pretty(cause) }),
      ),
    );

  const reportFor = (records: readonly MateDelegationRecord[]) =>
    Effect.gen(function* () {
      const entries: DelegationReportEntry[] = [];
      for (const record of records) {
        const mate = yield* loadMate(record.toMateId).pipe(Effect.orElseSucceed(() => null));
        const tasks = [];
        for (const taskId of record.taskIds) {
          const item = yield* workItemOrNull(taskId);
          if (!item) continue;
          const shell = yield* workerShell(item);
          tasks.push({
            title: item.title,
            // An idle worker finished its turn; the Hub has not marked it accepted yet. One the
            // user stopped did not finish.
            state:
              item.state !== "completed" && isStoppedRun(item, shell?.latestTurn)
                ? "stopped by the user"
                : item.state === "idle"
                  ? "finished"
                  : item.state,
            resultSummary: yield* taskOutcome(item),
            prUrl: shell?.lastKnownPr?.url ?? null,
            branch: shell?.branch ?? null,
            threadId: item.workerThreadId,
            observed: yield* observedFor(shell),
          });
        }
        entries.push({
          delegationId: record.id,
          mateName: mate?.name ?? "A removed mate",
          state: record.state,
          resultSummary: record.resultSummary,
          tasks,
        });
      }
      return entries;
    });

  const deliverReport = (messageId: string, records: readonly MateDelegationRecord[]) =>
    Effect.gen(function* () {
      const requester = records[0]!;
      const owedRecords = Effect.forEach(records, ({ id }) => repository.getDelegation(id)).pipe(
        Effect.map((current) =>
          current.filter(
            (record): record is MateDelegationRecord =>
              record !== null && record.reportMessageId === messageId && record.reportedAt === null,
          ),
        ),
      );
      const acknowledge = Effect.suspend(() =>
        repository.acknowledgeDelegationReport({ messageId, reportedAt: isoNow() }),
      );
      const shell = yield* snapshotQuery.getThreadShellById(requester.fromThreadId);
      if (Option.isNone(shell)) {
        // A deleted thread can receive neither a card nor a turn.
        yield* settleLock.withPermits(1)(acknowledge);
        return;
      }
      const fromMate = yield* loadMate(requester.fromMateId);
      // A paused requester keeps the report owed: its recap turn is the only place the result
      // shows, so the report is delivered once it resumes (the sweep retries until then).
      if (fromMate?.status === "paused") return;
      const posted = yield* settleLock.withPermits(1)(
        Effect.gen(function* () {
          const owed = yield* owedRecords;
          if (owed.length === 0) return [];
          const notice: MateReportNotice = {
            messageId,
            delegationIds: owed.map((record) => record.id).toSorted(),
            entries: owed.map((record) => ({
              delegationId: record.id,
              toMateId: record.toMateId,
              state: record.state,
              resultSummary: record.resultSummary,
            })),
            createdAt: isoNow(),
          };
          yield* appendActivity({
            threadId: requester.fromThreadId,
            id: `${messageId}:card`,
            kind: MATE_REPORT_ACTIVITY_KIND,
            summary:
              owed.length === 1 ? "Delegated work finished" : `${owed.length} delegations finished`,
            payload: notice,
          });
          // A removed requester keeps the card without starting a turn.
          if (!fromMate) {
            yield* acknowledge;
            return [];
          }
          return owed;
        }),
      );
      if (posted.length === 0) return;
      const entries = yield* reportFor(posted);
      const expiredMessageId = yield* awaitPendingTurnStartCleared(requester.fromThreadId);
      yield* settleLock.withPermits(1)(
        Effect.gen(function* () {
          // Stop can suppress reports while preparation or the pending-turn wait runs.
          const owed = yield* owedRecords;
          if (owed.length === 0) return;
          const pending = yield* readPendingTurnStart(requester.fromThreadId);
          // Another sweep may have taken the slot after our wait. Leave the report owed.
          if (Option.isSome(pending) && pending.value.messageId !== expiredMessageId) return;
          const ids = new Set(owed.map((record) => record.id));
          yield* dispatchTurn({
            threadId: requester.fromThreadId,
            commandId: `${messageId}:start`,
            messageId,
            text: renderDelegationReport(entries.filter((entry) => ids.has(entry.delegationId))),
          });
          yield* acknowledge;
        }),
      );
    }).pipe(
      // Accepted commands are idempotent. Until acknowledgement, the next sweep can retry.
      Effect.catch((error) =>
        Effect.logWarning("Mates could not deliver a delegation report", { error: error.message }),
      ),
    );

  /** Where a delegation stands in the target mate's thread; `null` when that thread is gone. */
  const assessDelegation = (record: MateDelegationRecord, nowMs: number) =>
    Effect.gen(function* () {
      const shell = yield* threadShellOption(record.toThreadId);
      if (Option.isNone(shell)) return null;
      const turns = yield* projectionTurns
        .listByThreadId({ threadId: record.toThreadId })
        .pipe(Effect.orElseSucceed(() => []));
      const messages = yield* threadMessages(record.toThreadId);
      const items = yield* listItems(record.toMateId);
      const activeOnTarget = (yield* activeDelegationsOrEmpty()).filter(
        (other) =>
          other.id !== record.id &&
          other.toThreadId === record.toThreadId &&
          other.settledAt === null,
      );
      const otherDelegationItems =
        activeOnTarget.length > 0
          ? items.filter((item) => activeOnTarget.some((other) => other.taskIds.includes(item.id)))
          : [];
      const ownTurnIds = new Set(
        turns
          .filter((turn) => turn.pendingMessageId === record.messageId && turn.turnId !== null)
          .map((turn) => turn.turnId!),
      );
      const hasOwnItems =
        record.taskIds.length > 0 ||
        items.some(
          (item) => item.delegationTurnId != null && ownTurnIds.has(item.delegationTurnId),
        );
      const recordStartMs = Date.parse(record.startedAt ?? record.createdAt) || 0;
      const attributable = new Set(
        messages
          .filter((message) => {
            if (message.dispatchOrigin !== "automation") return false;
            const createdMs = Date.parse(message.createdAt) || 0;
            if (createdMs < recordStartMs) return false;
            if (activeOnTarget.length === 0) return true;
            // When multiple delegations run on the same mate, don't claim a wake that names
            // another delegation's task or arrives while only another delegation owns tasks.
            const namesOtherTask = otherDelegationItems.some(
              (item) => message.text.includes(item.id) || message.text.includes(item.title),
            );
            if (namesOtherTask) return false;
            if (!hasOwnItems && otherDelegationItems.length > 0) return false;
            return true;
          })
          .map((message) => message.id as string),
      );
      // Work the target handed on counts as part of this delegation until it is reported back.
      const onward = yield* onwardDelegationsOf(record);
      const result = evaluateDelegationSettlement({
        messageId: record.messageId,
        turns: turns.map((turn) => ({
          turnId: turn.turnId,
          pendingMessageId: turn.pendingMessageId,
          state: turn.state,
          requestedAt: turn.requestedAt,
          completedAt: turn.completedAt,
          assistantMessageId: turn.assistantMessageId,
        })),
        attributableMessageIds: attributable,
        items: items
          .filter((item) => item.sourceThreadId === record.toThreadId)
          .map((item) => ({
            id: item.id,
            state: item.state,
            delegationTurnId: item.delegationTurnId ?? null,
            updatedAt: item.updatedAt,
          })),
        onward: onward
          .filter((child) => child.id !== record.id)
          .map((child) => ({
            fromTurnId: child.fromTurnId,
            reportMessageId: child.reportMessageId,
            reportedAt: child.reportedAt,
          })),
        sessionActiveTurnId: shell.value.session?.activeTurnId ?? null,
        nowMs,
      });
      return { shell: shell.value, messages, items, result };
    });

  const requesterShellOf = (record: MateDelegationRecord) => threadShellOrNull(record.fromThreadId);

  const saveAndPublishDelegation = (record: MateDelegationRecord) =>
    Effect.gen(function* () {
      yield* repository.saveDelegation(record);
      yield* publishDelegation(record);
    });

  const settleOne = (record: MateDelegationRecord, nowMs: number) =>
    Effect.gen(function* () {
      if (record.state === "awaiting-start" || MATE_DELEGATION_TERMINAL_STATES.has(record.state))
        return record;
      if (isAbandonedDelivery(record, yield* requesterShellOf(record))) {
        // The asker saw the delivery fail in its turn, so this is not reported again; settling it
        // stops the sweep re-reading it and the UI showing it as sent.
        const at = isoNow();
        const failed: MateDelegationRecord = {
          ...record,
          state: "failed",
          resultSummary: "The hand-off could not be started.",
          settledAt: at,
          reportedAt: at,
          updatedAt: at,
        };
        yield* saveAndPublishDelegation(failed);
        return failed;
      }
      const assessed = yield* assessDelegation(record, nowMs);
      if (assessed === null) {
        const failed: MateDelegationRecord = {
          ...record,
          state: "failed",
          resultSummary: "The mate's thread no longer exists.",
          settledAt: isoNow(),
          updatedAt: isoNow(),
        };
        yield* saveAndPublishDelegation(failed);
        return failed;
      }
      const { messages, items, result } = assessed;
      const state: MateDelegationRecord["state"] =
        result.state === "settled" ? (result.outcome ?? "completed") : result.state;
      const taskIds = result.itemIds.length > 0 ? result.itemIds : record.taskIds;
      if (state === record.state && taskIds.join() === record.taskIds.join()) return record;
      const lastReplyMessage = result.lastAssistantMessageId
        ? messages.find((message) => message.id === result.lastAssistantMessageId)
        : undefined;
      const settled = result.state === "settled";
      const tasks = items.filter((item) => taskIds.includes(item.id));
      const next: MateDelegationRecord = {
        ...record,
        state,
        taskIds,
        resultSummary: settled
          ? summarizeDelegationResult({
              lastReply: lastReplyMessage?.text ?? null,
              lastReplyAt: lastReplyMessage?.createdAt ?? null,
              tasksEndedAt:
                tasks.length > 0
                  ? tasks.reduce(
                      (latest, item) => (item.updatedAt > latest ? item.updatedAt : latest),
                      tasks[0]!.updatedAt,
                    )
                  : null,
              taskSummaries: yield* Effect.forEach(tasks, (item) =>
                Effect.all([taskOutcome(item), workerShell(item)]).pipe(
                  Effect.map(
                    ([outcome, shell]) =>
                      `${item.title}${shell?.branch ? ` (branch ${shell.branch})` : ""}: ${outcome ?? item.state}`,
                  ),
                ),
              ),
            })
          : record.resultSummary,
        settledAt: settled ? isoNow() : null,
        updatedAt: isoNow(),
      };
      yield* saveAndPublishDelegation(next);
      return next;
    });

  /**
   * The settle sweep. It runs every 10 s and on every thread event, so it costs nothing when no
   * delegation concerns it: the Alto check comes only after that, and outside `settleLock`, so a
   * slow Account API never holds up Stop or a cancel waiting on the lock. Settling is bookkeeping
   * and runs without Alto, so work that was running when Alto lapsed still shows how it ended;
   * delivering a report wakes the asker, which is new work, so only that waits for Alto.
   */
  const evaluateDelegations: MateServiceShape["evaluateDelegations"] = (reason) =>
    Effect.gen(function* () {
      if (!isServerMatesEnabled()) return;
      const pending = yield* repository.listActiveDelegations();
      if (relevantTo(pending, reason.threadId).length === 0) return;
      const entitled = yield* hasMatesAccess;
      const reportsToDeliver = new Map<string, readonly MateDelegationRecord[]>();
      // Claim all fresh groups before giving another sweep a chance to regroup them.
      const stageReport = Effect.fnUntraced(function* (records: readonly MateDelegationRecord[]) {
        const ids = records.map((record) => record.id).toSorted();
        const messageId = `${MATE_REPORT_MESSAGE_PREFIX}${stableGatewayDigest({ ids }, 24)}`;
        yield* repository.stageDelegationReport({ delegationIds: ids, messageId });
        reportsToDeliver.set(messageId, records);
      });
      yield* settleLock.withPermits(1)(
        Effect.gen(function* () {
          const active = yield* repository.listActiveDelegations();
          if (active.length === 0) return;
          const nowMs = Date.now();
          const relevant = relevantTo(active, reason.threadId);
          const updated = new Map<string, MateDelegationRecord>();
          for (const record of relevant) {
            const next = yield* settleOne(record, nowMs).pipe(
              Effect.catch(() => Effect.succeed(record)),
            );
            updated.set(next.id, next);
          }
          if (!entitled) return;
          const settings = yield* getSettings().pipe(Effect.orElseSucceed(() => null));
          const all = active.map((record) => updated.get(record.id) ?? record);
          const owed = all.filter(
            (record) => record.settledAt !== null && record.reportedAt === null,
          );
          const groups = new Map<string, MateDelegationRecord[]>();
          const staged = new Map<string, MateDelegationRecord[]>();
          for (const record of owed) {
            if (record.reportMessageId !== null) {
              const key = record.reportMessageId;
              staged.set(key, [...(staged.get(key) ?? []), record]);
            } else {
              const key = settings?.recapMode === "task" ? record.id : record.requestId;
              groups.set(key, [...(groups.get(key) ?? []), record]);
            }
          }
          for (const [messageId, records] of staged) {
            reportsToDeliver.set(messageId, records);
          }
          for (const [key, records] of groups) {
            if (settings?.recapMode !== "task") {
              const siblings = yield* repository.listDelegationsByRequest(key);
              const fresh = siblings.map((sibling) => updated.get(sibling.id) ?? sibling);
              const requesterShell = yield* requesterShellOf(records[0]!);
              const allSettled = fresh.every(
                (sibling) =>
                  sibling.settledAt !== null ||
                  // An abandoned delivery (settled on its own sweep) can never be retried; it
                  // must not hold completed siblings back from their recap.
                  isAbandonedDelivery(sibling, requesterShell),
              );
              // One recap per request; a failure is reported at once instead of waiting.
              const now = allSettled
                ? records
                : records.filter((record) => record.state === "failed");
              if (now.length > 0) yield* stageReport(now);
              continue;
            }
            yield* stageReport(records);
          }
        }),
      );
      // Deliver reports outside `settleLock` so slow pending-turn waits never stall other mates'
      // hand-offs, cancellations, or Stop actions; report delivery is idempotent via messageId.
      for (const [messageId, records] of reportsToDeliver) {
        yield* deliverReport(messageId, records);
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Mates delegation evaluation failed", { cause: Cause.pretty(cause) }),
      ),
    );

  /**
   * Ends an open delegation: stops the target's turns for it and its tasks, then records the
   * end. `cancelled` is the user's Stop (nothing is reported, nobody is woken); `failed` is
   * reported to the asker like any failure. Callers hold `settleLock`, so a settle sweep that
   * read the record earlier cannot write it back over the end.
   */
  const endDelegation = (
    record: MateDelegationRecord,
    end:
      | { readonly state: "cancelled" }
      | { readonly state: "failed"; readonly resultSummary: string },
    visited: Set<string> = new Set(),
    options: { readonly cascade: boolean } = { cascade: true },
  ): Effect.Effect<MateDelegationRecord, MateServiceError> =>
    Effect.gen(function* () {
      if (visited.has(record.id)) return record;
      const { next, assessedTurnIds, activeTurnId } = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const now = isoNow();
            const assessed =
              record.state === "awaiting-start"
                ? null
                : yield* assessDelegation(record, Date.now());
            const assessedTurnIds = assessed?.result.turnIds ?? [];
            const active = assessed?.shell.session?.activeTurnId ?? null;
            // Keep the interrupt bound to this hand-off even if another turn starts next.
            const activeTurnId =
              active !== null && assessedTurnIds.includes(active) ? active : null;
            if (record.state !== "awaiting-start") {
              const target = { threadId: record.toThreadId, messageId: record.messageId };
              yield* queuedTurnPromotions.cancelMessage({ ...target, updatedAt: now });
              const promoting = yield* queuedTurnPromotions.hasPendingMessage(target);
              const pending = yield* projectionTurns.getPendingTurnStartByThreadId(target);
              if (
                promoting ||
                (activeTurnId === null &&
                  Option.isSome(pending) &&
                  pending.value.messageId === record.messageId)
              ) {
                return yield* Effect.fail(
                  fail("This hand-off is starting. Stop it again once its turn opens.", "conflict"),
                );
              }
            }
            const next: MateDelegationRecord = {
              ...record,
              state: end.state,
              // The sweep fills task ids late. Collect work started since its last pass.
              taskIds: [...new Set([...record.taskIds, ...(assessed?.result.itemIds ?? [])])],
              resultSummary: end.state === "failed" ? end.resultSummary : record.resultSummary,
              settledAt: now,
              // User Stop never reports back or wakes the asker.
              reportedAt: end.state === "cancelled" ? now : null,
              updatedAt: now,
            };
            // Serialize the terminal marker with queue cancellation. A late queue insert
            // also checks this marker, so neither order can revive the hand-off.
            if (activeTurnId === null) yield* repository.saveDelegation(next);
            return { next, assessedTurnIds, activeTurnId };
          }),
        )
        .pipe(Effect.mapError(toServiceError("Could not end the delegation.")));
      if (activeTurnId !== null) {
        // Dispatch outside the SQLite transaction: the engine commits on its own fiber.
        // Leave the delegation open when admission fails so Stop can be retried.
        yield* interruptThread(record.toThreadId, "cancel-delegation", activeTurnId).pipe(
          Effect.andThen(
            repository
              .saveDelegation(next)
              .pipe(Effect.mapError(toServiceError("Could not save the delegation."))),
          ),
          Effect.uninterruptible,
        );
      }
      visited.add(record.id);
      if (record.state !== "awaiting-start") {
        for (const taskId of next.taskIds) {
          const item = yield* workItemOrNull(taskId);
          if (!item) continue;
          if (item.workerThreadId && INTERRUPTIBLE_ITEM_STATES.has(item.state)) {
            yield* interruptThread(item.workerThreadId, "cancel-delegation").pipe(
              Effect.catch(() => Effect.void),
            );
          } else if (item.state === "queued") {
            yield* hubWork
              .cancel({ workItemId: item.id, queuedOnly: true }, USER)
              .pipe(Effect.catch(() => Effect.void));
          }
        }
      }
      // Cancelling an intermediate delegation also cancels open child delegations it handed on,
      // so downstream mates stop and cannot wake the cancelled mate later. `visited` collects every
      // delegation ended this way.
      if (end.state === "cancelled" && options.cascade) {
        const onward = yield* onwardDelegationsOf(record);
        for (const child of onward) {
          if (
            child.id === record.id ||
            visited.has(child.id) ||
            MATE_DELEGATION_TERMINAL_STATES.has(child.state)
          ) {
            continue;
          }
          // A child names the turn that handed it on. Only one that does not falls back to its
          // place in the chain: the same root, exactly one hop further. A deeper child of the
          // same root came from another branch that passed through this mate.
          const belongsToChain =
            child.fromTurnId !== null
              ? assessedTurnIds.includes(child.fromTurnId)
              : child.rootId === record.rootId && child.depth === record.depth + 1;
          if (!belongsToChain) continue;
          yield* endDelegation(child, { state: "cancelled" }, visited).pipe(
            Effect.catch(() => Effect.void),
          );
        }
      }
      if (record.state === "awaiting-start") {
        yield* resolveCardSilently(
          record.toThreadId,
          `mates:card:start:${record.id}`,
          "not-now",
          "Not now",
        );
      }
      yield* publishDelegation(next);
      return next;
    });

  const cancelDelegation: MateServiceShape["cancelDelegation"] = (input) =>
    Effect.gen(function* () {
      yield* requireAvailable;
      return yield* settleLock.withPermits(1)(
        Effect.gen(function* () {
          const record = yield* repository
            .getDelegation(input.delegationId)
            .pipe(Effect.mapError(toServiceError("Could not load the delegation.")));
          if (!record) return yield* Effect.fail(fail("Delegation was not found.", "not-found"));
          if (MATE_DELEGATION_TERMINAL_STATES.has(record.state)) return toDelegation(record);
          return toDelegation(yield* endDelegation(record, { state: "cancelled" }));
        }),
      );
    });

  // ── Cards ──────────────────────────────────────────────────────────

  const resolveCardSilently = (
    threadId: ThreadId,
    cardId: string,
    optionId: string,
    label: string,
    outcome?: MateCardOutcome,
  ) => {
    const resolution: MateCardResolution = {
      cardId,
      optionId,
      label,
      ...(outcome ? { outcome } : {}),
      resolvedAt: isoNow(),
    };
    return appendActivity({
      threadId,
      id: `${cardId}:resolved`,
      kind: MATE_CARD_RESOLVED_ACTIVITY_KIND,
      summary: label,
      payload: resolution,
    }).pipe(Effect.catch(() => Effect.void));
  };

  const findCard = (threadId: ThreadId, cardId: string) =>
    Effect.gen(function* () {
      const detail = yield* snapshotQuery
        .getThreadDetailById(threadId)
        .pipe(Effect.mapError(toServiceError("Could not load the thread.")));
      if (Option.isNone(detail))
        return yield* Effect.fail(fail("Thread was not found.", "not-found"));
      const activities = detail.value.activities;
      const resolved = activities.some(
        (activity) =>
          activity.kind === MATE_CARD_RESOLVED_ACTIVITY_KIND &&
          (activity.payload as { cardId?: unknown } | null)?.cardId === cardId,
      );
      const activity = activities.find(
        (entry) =>
          entry.kind === MATE_CARD_ACTIVITY_KIND &&
          (entry.payload as { id?: unknown } | null)?.id === cardId,
      );
      const card = activity ? decodeCard(activity.payload) : Option.none();
      if (Option.isNone(card)) return yield* Effect.fail(fail("Card was not found.", "not-found"));
      return { card: card.value, resolved };
    });

  const draftToMate = (draft: MateDraft, index: number, requestId: string) =>
    Effect.gen(function* () {
      const main = yield* repository.getMainProfile().pipe(Effect.orElseSucceed(() => null));
      const mainMate = main
        ? yield* loadMate(main.projectId).pipe(Effect.orElseSucceed(() => null))
        : null;
      const template = MATE_TEMPLATES.find(
        (entry) => entry.name.toLowerCase() === draft.name.toLowerCase(),
      );
      return yield* createMate({
        requestId: `${requestId}:${index}`,
        kind: "mate",
        name: draft.name,
        role: draft.role || template?.role || "",
        mascot: draft.mascot ?? template?.mascot ?? { shape: "circle", color: "#1a80fa" },
        instructions: draft.instructions ?? template?.instructions ?? "",
        scope: draft.scope,
        modelSelection: yield* defaultModel("economy", mainMate?.modelSelection),
        autonomy: "auto",
        pinnedSkills: [],
        pinned: false,
      });
    });

  /** Ship and merge cards whose Yes is running now. */
  const mergingCards = new Set<string>();

  /**
   * Yes on a ship card: checks the task again as it stands now, pushes its branch, opens its
   * pull request and asks to merge it. Fails (leaving the card open) when it cannot.
   */
  const shipFromCard = (mateId: ProjectId, task: MateCardTask) =>
    Effect.gen(function* () {
      const mate = yield* requireMate(mateId);
      const item = yield* workItemOrNull(task.id);
      if (!item || item.workerThreadId !== task.threadId) {
        return yield* Effect.fail(fail("The task was not found.", "not-found"));
      }
      const shell = yield* requireTaskShell(task.threadId);
      if (shell.branch !== task.branch) {
        return yield* Effect.fail(
          fail(`The task is no longer on ${task.branch}. Look at it first.`, "conflict"),
        );
      }
      const existing = shell.lastKnownPr ?? null;
      if (existing) {
        return yield* Effect.fail(
          fail(`The task already has pull request #${existing.number}.`, "conflict"),
        );
      }
      const candidate = taskShipCandidate(item, shell, "requested");
      if (!candidate.ship) {
        return yield* Effect.fail(fail(`Synara did not push it: ${candidate.reason}.`, "conflict"));
      }
      // The "waiting for the user's OK" note is answered now; a refusal below names its own reason.
      shipNotes.delete(shell.id);
      const readiness = yield* shipGitReadiness(mate, shell);
      if (!readiness.ready) {
        return yield* Effect.fail(fail(`Synara did not push it: ${readiness.reason}.`, "conflict"));
      }
      const pr = yield* shipTask(mate, item, shell);
      if (!pr) {
        const why = shipNotes.get(shell.id);
        return yield* Effect.fail(
          fail(why ? `Synara did not push it: ${why}.` : "Synara did not push it.", "conflict"),
        );
      }
      yield* postMergeCard(mate, shell.id, shell.projectId, pr);
    });

  const cardAction: MateServiceShape["cardAction"] = (input) =>
    Effect.gen(function* () {
      // "Not now" starts nothing, so it needs no entitlement; every other answer starts or
      // accepts work. Refuse those before reading the card at all.
      const dismissing = DISMISS_OPTION_IDS.has(input.optionId);
      yield* dismissing ? requireAvailable : requireEnabled;
      const { card, resolved } = yield* findCard(input.threadId, input.cardId);
      if (resolved) return yield* Effect.fail(fail("This card was already answered.", "conflict"));
      const option = card.options.find((entry) => entry.id === input.optionId);
      if (!option) return yield* Effect.fail(fail("Unknown answer.", "invalid"));
      if (dismissing && option.tone !== "dismiss") yield* requireEnabled;
      // A Yes still pushing or merging: no other answer (another window's Not now) may land first.
      if (mergingCards.has(card.id)) {
        return yield* Effect.fail(fail("This card is being answered.", "conflict"));
      }
      const createdMateIds: ProjectId[] = [];
      let outcome: MateCardOutcome | undefined;
      switch (card.kind) {
        case "mate-suggestions":
        case "mate-proposal": {
          const drafts = card.drafts ?? [];
          const indexes =
            option.id === "create:all"
              ? drafts.map((_, index) => index)
              : option.id.startsWith("create:")
                ? [Number(option.id.slice("create:".length))]
                : [];
          for (const index of indexes) {
            const draft = drafts[index];
            if (!draft) continue;
            const mate = yield* draftToMate(draft, index, `mates-card:${card.id}`);
            createdMateIds.push(mate.id);
          }
          break;
        }
        case "delegation-start": {
          const record = card.delegationId
            ? yield* repository
                .getDelegation(card.delegationId)
                .pipe(Effect.orElseSucceed(() => null))
            : null;
          if (record && record.state === "awaiting-start") {
            if (option.id === "start") yield* dispatchDelegation(record);
            else yield* cancelDelegation({ delegationId: record.id });
          }
          break;
        }
        case "git-init": {
          if (option.id === "init" && card.projectPath) {
            yield* git
              .initRepo({ cwd: card.projectPath })
              .pipe(Effect.mapError(toServiceError("Could not create the repository.")));
            // An empty first commit gives worktrees a base without adding any file (secrets stay untracked).
            yield* git
              .execute({
                operation: "mates.initialCommit",
                cwd: card.projectPath,
                args: [
                  "-c",
                  "commit.gpgsign=false",
                  "commit",
                  "--allow-empty",
                  "-m",
                  "Initial commit",
                ],
              })
              .pipe(Effect.mapError(toServiceError("Could not make the first commit.")));
            yield* registerProject(card.projectPath);
          }
          break;
        }
        case "ship-pr": {
          if (!card.task) break;
          if (option.id !== SHIP_CARD_OPTION_ID) {
            shipNotes.set(card.task.threadId, "the user chose not to push it yet");
            break;
          }
          // One push per card: held until the answer is recorded below.
          mergingCards.add(card.id);
          // A failed push leaves the card open, so the user can fix the cause and answer again.
          yield* shipFromCard(card.mateId, card.task).pipe(
            Effect.onError(() => Effect.sync(() => mergingCards.delete(card.id))),
          );
          break;
        }
        case "merge-pr": {
          if (option.id !== MERGE_CARD_OPTION_ID || !card.pullRequest) break;
          // One merge per card: a second Yes while the first runs is refused above.
          mergingCards.add(card.id);
          // Held until the answer is recorded below; a failed merge frees the card at once.
          outcome = yield* mergeFromCard(card.pullRequest).pipe(
            Effect.onError(() => Effect.sync(() => mergingCards.delete(card.id))),
          );
          break;
        }
      }
      yield* resolveCardSilently(input.threadId, card.id, option.id, option.label, outcome);
      mergingCards.delete(card.id);
      return {
        cardId: card.id,
        optionId: option.id,
        createdMateIds,
        ...(outcome ? { outcome } : {}),
      };
    });

  // ── Suggestions, proposals and projects ────────────────────────────

  const scanProject = (projectId: ProjectId) =>
    Effect.gen(function* () {
      const project = yield* requireProjectShell(projectId);
      const root = project.workspaceRoot;
      const directories = (dir: string) =>
        fileSystem.readDirectory(dir).pipe(
          Effect.flatMap((names) =>
            Effect.filter(names, (name) =>
              fileSystem.stat(nodePath.join(dir, name)).pipe(
                Effect.map((info) => info.type === "Directory"),
                Effect.orElseSucceed(() => false),
              ),
            ),
          ),
          Effect.orElseSucceed(() => [] as string[]),
        );
      const topFolders = yield* directories(root);
      const appsFolders = topFolders.includes("apps")
        ? yield* directories(nodePath.join(root, "apps"))
        : [];
      const hasGitHubWorkflows = yield* fileSystem
        .exists(nodePath.join(root, ".github", "workflows"))
        .pipe(Effect.orElseSucceed(() => false));
      const takenNames = (yield* listMates()).map((mate) => mate.name);
      return {
        project,
        scan: suggestMateDrafts({
          projectId,
          projectName: project.title,
          topFolders,
          appsFolders,
          hasGitHubWorkflows,
          takenNames,
        }),
      };
    });

  const suggest: MateServiceShape["suggest"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const { scan } = yield* scanProject(input.projectId);
      return { drafts: scan.drafts };
    });

  /**
   * Returns `baseId` while it is still open (preserving idempotency), or picks a fresh
   * suffixed id when an earlier card with that id was already answered. With `freshAfter:
   * "dismissed"` only a "Not now" frees a new card: an accepted card keeps its id, so asking
   * again answers with the card that already did the work instead of a second one.
   */
  const nextCardId = (
    threadId: ThreadId,
    baseId: string,
    freshAfter: "answered" | "dismissed" = "answered",
    requestedAt?: string,
  ) =>
    snapshotQuery.getThreadDetailById(threadId).pipe(
      Effect.map((detail) => {
        if (Option.isNone(detail)) return baseId;
        const answers = new Map<string, Partial<MateCardResolution>>();
        for (const activity of detail.value.activities) {
          if (activity.kind !== MATE_CARD_RESOLVED_ACTIVITY_KIND) continue;
          const payload = activity.payload as Partial<MateCardResolution> | null;
          if (typeof payload?.cardId === "string") answers.set(payload.cardId, payload);
        }
        for (let attempt = 1; ; attempt += 1) {
          const candidate = attempt === 1 ? baseId : `${baseId}:${attempt}`;
          const answer = answers.get(candidate);
          if (!answer) return candidate;
          // Replaying the same turn must never undo a dismissal. Only a later human request can.
          if (requestedAt && !(Date.parse(requestedAt) > Date.parse(answer.resolvedAt ?? ""))) {
            return candidate;
          }
          const dismissed = DISMISS_OPTION_IDS.has(String(answer.optionId));
          if (freshAfter === "dismissed" && !dismissed) return candidate;
        }
      }),
      Effect.orElseSucceed(() => baseId),
    );

  const postSuggestionCard = (threadId: ThreadId, mateId: ProjectId, projectId: ProjectId) =>
    Effect.gen(function* () {
      const { scan } = yield* scanProject(projectId);
      const cardId = yield* nextCardId(threadId, `mates:card:suggest:${projectId}`);
      yield* postCard({
        threadId,
        summary: scan.message,
        card: {
          id: cardId,
          kind: "mate-suggestions",
          mateId,
          title: scan.message,
          options: [
            ...scan.drafts.map((draft, index) => ({
              id: `create:${index}`,
              label: `Create ${draft.name}`,
              tone: index === 0 ? ("primary" as const) : ("normal" as const),
            })),
            ...(scan.drafts.length > 1
              ? [{ id: "create:all", label: "Create all", tone: "normal" as const }]
              : []),
            { id: "dismiss", label: "Not now", tone: "dismiss" as const },
          ],
          drafts: [...scan.drafts],
          createdAt: isoNow(),
        },
      });
      return { cardId, drafts: scan.drafts };
    });

  const suggestForCaller: MateServiceShape["suggestForCaller"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      return yield* postSuggestionCard(
        input.caller.mate.threadId,
        input.caller.mate.id,
        input.projectId,
      );
    });

  const propose: MateServiceShape["propose"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const cardId = yield* nextCardId(
        input.caller.mate.threadId,
        `mates:card:propose:${stableGatewayDigest({ mate: input.caller.mate.id, draft: input.draft }, 20)}`,
        "dismissed",
      );
      yield* postCard({
        threadId: input.caller.mate.threadId,
        summary: `Save "${input.draft.name}" as a mate?`,
        card: {
          id: cardId,
          kind: "mate-proposal",
          mateId: input.caller.mate.id,
          title: `Save "${input.draft.name}" as a mate?`,
          ...(input.reason ? { body: input.reason.slice(0, MATE_CARD_BODY_MAX_LENGTH) } : {}),
          options: [
            { id: "create:0", label: "Create mate", tone: "primary" },
            { id: "dismiss", label: "Not now", tone: "dismiss" },
          ],
          drafts: [input.draft],
          createdAt: isoNow(),
        },
      });
      return { cardId };
    });

  const registerProject = (workspaceRoot: string) =>
    Effect.gen(function* () {
      const existing = yield* snapshotQuery
        .getActiveProjectByWorkspaceRoot(workspaceRoot)
        .pipe(Effect.mapError(toServiceError("Could not look up projects.")));
      if (Option.isSome(existing))
        return { status: "exists" as const, projectId: existing.value.id };
      const projectId = ProjectId.makeUnsafe(crypto.randomUUID());
      yield* orchestrationEngine
        .dispatch({
          type: "project.create",
          commandId: CommandId.makeUnsafe(`mates-add-project:${projectId}`),
          projectId,
          kind: "project",
          title: nodePath.basename(workspaceRoot) || workspaceRoot,
          workspaceRoot,
          createWorkspaceRootIfMissing: false,
          defaultModelSelection: null,
          isPinned: false,
          createdAt: isoNow(),
        } as OrchestrationCommand)
        .pipe(Effect.mapError(toServiceError("Could not add the project.")));
      return { status: "added" as const, projectId };
    });

  const addProject: MateServiceShape["addProject"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const raw = input.path.trim();
      const expanded = raw.startsWith("~")
        ? nodePath.join(serverConfig.homeDir, raw.slice(1))
        : raw;
      if (!nodePath.isAbsolute(expanded)) {
        return yield* Effect.fail(
          fail("Pass an absolute folder path (or one starting with ~).", "invalid"),
        );
      }
      const workspaceRoot = nodePath.resolve(expanded);
      const info = yield* fileSystem
        .stat(workspaceRoot)
        .pipe(
          Effect.mapError(() => fail(`Folder "${workspaceRoot}" does not exist.`, "not-found")),
        );
      if (info.type !== "Directory")
        return yield* Effect.fail(fail(`"${workspaceRoot}" is not a folder.`, "invalid"));
      const existing = yield* snapshotQuery
        .getActiveProjectByWorkspaceRoot(workspaceRoot)
        .pipe(Effect.mapError(toServiceError("Could not look up projects.")));
      if (Option.isSome(existing))
        return { status: "exists" as const, projectId: existing.value.id };
      const context = yield* git
        .readBranchContext(workspaceRoot)
        .pipe(Effect.orElseSucceed(() => null));
      if (!context?.isRepo) {
        const cardId = yield* nextCardId(
          input.caller.mate.threadId,
          `mates:card:git-init:${stableGatewayDigest({ workspaceRoot }, 20)}`,
        );
        yield* postCard({
          threadId: input.caller.mate.threadId,
          summary: "Make it a Git repository?",
          card: {
            id: cardId,
            kind: "git-init",
            mateId: input.caller.mate.id,
            title: `${nodePath.basename(workspaceRoot)} is not a Git repository. Make it one and add it?`,
            body: "Tasks run in worktrees, which need Git. The first commit is empty: no file is added.",
            options: [
              { id: "init", label: "Make it a repository", tone: "primary" },
              { id: "dismiss", label: "Not now", tone: "dismiss" },
            ],
            projectPath: workspaceRoot,
            createdAt: isoNow(),
          },
        });
        return { status: "needs-git" as const, cardId };
      }
      return yield* registerProject(workspaceRoot);
    });

  const onProjectCreated: MateServiceShape["onProjectCreated"] = (projectId) =>
    Effect.gen(function* () {
      if (!isServerMatesEnabled()) return;
      const project = yield* snapshotQuery.getProjectShellById(projectId);
      if (Option.isNone(project) || !isOrdinary(project.value)) return;
      const profiles = yield* repository.listProfiles();
      // Without mates there is nothing to link or suggest: skip the Alto check entirely.
      if (profiles.length === 0 || !(yield* hasMatesAccess)) return;
      for (const profile of profiles) {
        if (profile.scope.projects === "all")
          yield* syncScopeLinks(profile.projectId, profile.scope);
      }
      const main = profiles.find((profile) => profile.kind === "main");
      if (!main) return;
      const config = yield* projectAgentRepository.getConfig(main.projectId);
      if (Option.isNone(config)) return;
      yield* postSuggestionCard(config.value.coordinatorThreadId, main.projectId, projectId);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Mates could not process a new project", { cause: Cause.pretty(cause) }),
      ),
    );

  // ── Control over other chats ───────────────────────────────────────

  const fullControlFor: MateServiceShape["fullControlFor"] = (input) =>
    Effect.gen(function* () {
      if (!isServerMatesEnabled()) return null;
      const settings = yield* getSettings();
      if (!settings.controlWithoutAsking) return null;
      const shell = yield* threadShellOption(input.callerThreadId);
      if (Option.isNone(shell)) return null;
      // Never let a mate in approval-required mode silently control a full-access target thread.
      const targetShell = yield* threadShellOption(input.targetThreadId);
      if (
        Option.isSome(targetShell) &&
        shell.value.runtimeMode === "approval-required" &&
        targetShell.value.runtimeMode === "full-access"
      ) {
        return null;
      }
      const turnId = shell.value.session?.activeTurnId ?? shell.value.latestTurn?.turnId ?? null;
      // Only a mate's own chat reaches the Alto check, inside resolveCaller.
      const caller = yield* resolveCaller({ threadId: input.callerThreadId, turnId }).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (!caller || !caller.humanRooted) return null;
      return { mateId: caller.mate.id, mateName: caller.mate.name };
    });

  const noteControl: MateServiceShape["noteControl"] = (input) =>
    Effect.gen(function* () {
      if (!isServerMatesEnabled() || input.callerThreadId === input.targetThreadId) return;
      const config = yield* projectAgentRepository.getConfigByCoordinatorThread(
        input.callerThreadId,
      );
      if (Option.isNone(config)) return;
      const profile = yield* repository.getProfile(config.value.projectId);
      if (!profile) return;
      if (!(yield* hasMatesAccess)) return;
      // A mate steering its own task needs no label; the task card already says whose it is.
      const owned = yield* hubWorkRepository.findByWorker(input.targetThreadId);
      if (owned?.projectId === profile.projectId) return;
      const mateName = config.value.coordinatorName;
      yield* appendActivity({
        threadId: input.targetThreadId,
        id: `mates:control:${profile.projectId}:${input.targetThreadId}:${Date.now()}`,
        kind: MATE_CONTROL_ACTIVITY_KIND,
        summary: `From ${mateName}`,
        payload: { mateId: profile.projectId, mateName, action: input.action, createdAt: isoNow() },
      });
    }).pipe(Effect.catch(() => Effect.void));

  const delegatedSources: MateServiceShape["delegatedSources"] = (messageId) =>
    Effect.gen(function* () {
      if (messageId.startsWith(MATE_DELEGATION_MESSAGE_PREFIX)) {
        const record = yield* repository
          .getDelegationByMessage(messageId)
          .pipe(Effect.mapError(toServiceError("Could not load the delegation.")));
        return record ? record.sourceMessages : null;
      }
      if (messageId.startsWith(OWN_RECAP_MESSAGE_PREFIX)) {
        // A recap of a mate's own tasks stands for the user message those tasks answer.
        const sourceId = ownRecapSourceMessageId(messageId);
        if (!sourceId) return null;
        const profiles = yield* repository
          .listProfiles()
          .pipe(Effect.mapError(toServiceError("Could not list mates.")));
        for (const profile of profiles) {
          for (const item of yield* listItems(profile.projectId)) {
            const source = item.sourceMessages.find((entry) => entry.messageId === sourceId);
            if (source) return [source];
          }
        }
        return null;
      }
      if (messageId.startsWith(MATE_REPORT_MESSAGE_PREFIX)) {
        const records = yield* repository
          .listDelegationsByReportMessage(messageId)
          .pipe(Effect.mapError(toServiceError("Could not load the report.")));
        if (records.length === 0) return null;
        return mergeSourceMessages(records);
      }
      return null;
    });

  const isMateProject: MateServiceShape["isMateProject"] = (projectId) =>
    repository.getProfile(projectId).pipe(
      Effect.map((profile) => profile !== null),
      Effect.orElseSucceed(() => false),
    );

  // ── Merge proof ────────────────────────────────────────────────────

  const requirePullRequest = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const settings = yield* getSettings();
      if (!settings.mergeProofEnabled) {
        return yield* Effect.fail(
          fail("Turn on the merge proof in Settings → Mates first.", "forbidden"),
        );
      }
      if (Option.isNone(pullRequests))
        return yield* Effect.fail(fail("Pull requests are unavailable.", "unavailable"));
      const shell = yield* requireTaskShell(threadId);
      const pr = shell.lastKnownPr;
      const repositorySlug = pr ? repositoryFromPrUrl(pr.url) : null;
      if (!pr || !repositorySlug)
        return yield* Effect.fail(fail("This task has no pull request yet.", "invalid"));
      return {
        service: pullRequests.value,
        input: { projectId: shell.projectId, repository: repositorySlug, number: pr.number },
      };
    });

  const computeProof = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const { service, input } = yield* requirePullRequest(threadId);
      const detail = yield* service
        .detail({ ...input, forceRefresh: true })
        .pipe(Effect.mapError(toServiceError("Could not read the pull request.", "unavailable")));
      const diff = yield* service.diff(input).pipe(Effect.orElseSucceed(() => null));
      const owned = yield* hubWorkRepository
        .findByWorker(threadId)
        .pipe(Effect.orElseSucceed(() => null));
      const profile = owned
        ? yield* repository.getProfile(owned.projectId).pipe(Effect.orElseSucceed(() => null))
        : null;
      return {
        service,
        input,
        detail,
        proof: evaluateMergeProof({
          threadId,
          detail,
          patch: diff?.patch ?? "",
          patchComplete: diff !== null && !diff.truncated,
          ...(profile && profile.scope.paths.length > 0 ? { scopePaths: profile.scope.paths } : {}),
          checkedAt: isoNow(),
        }),
      };
    });

  const mergeProof: MateServiceShape["mergeProof"] = (input) =>
    requireEnabled.pipe(
      Effect.andThen(computeProof(input.threadId)),
      Effect.map(({ proof }) => proof),
    );

  /**
   * The merge proof's merge. `expected` pins it to the pull request a merge card asked about:
   * a task relinked to another pull request (or retargeted) since is refused, never merged.
   */
  const mergeWithProof = (
    input: MatesMergeInput,
    expected?: {
      readonly repository: string;
      readonly number: number;
      readonly baseBranch: string;
    },
  ) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const { service, input: prInput, detail, proof } = yield* computeProof(input.threadId);
      if (
        expected &&
        (prInput.number !== expected.number ||
          prInput.repository.toLowerCase() !== expected.repository.toLowerCase())
      ) {
        return {
          outcome: "refused" as const,
          message: `The task's pull request is now #${prInput.number}, not #${expected.number}. Look at it first.`,
          proof,
        };
      }
      if (expected && detail.baseBranch !== expected.baseBranch) {
        return {
          outcome: "refused" as const,
          message: `The pull request now targets ${detail.baseBranch}, not ${expected.baseBranch}. Look at it first.`,
          proof,
        };
      }
      if (!proof.ready) {
        return {
          outcome: "refused" as const,
          message: "The proof is not green; Merge stays off.",
          proof,
        };
      }
      if (proof.headSha !== input.headSha) {
        return {
          outcome: "refused" as const,
          message: "The pull request changed since you looked. Check the new proof.",
          proof,
        };
      }
      const capabilities = detail.mergeCapabilities;
      const method =
        input.method ?? (capabilities.squash ? "squash" : capabilities.merge ? "merge" : "rebase");
      const result = yield* service
        .action({ ...prInput, action: "merge", mergeMethod: method })
        .pipe(Effect.mapError(toServiceError("GitHub refused the merge.", "conflict")));
      const after: MateMergeProof = {
        ...proof,
        state: result.mergeOutcome === "merged" ? "merged" : proof.state,
        ready: false,
      };
      return {
        outcome: result.mergeOutcome === "enqueued" ? ("enqueued" as const) : ("merged" as const),
        proof: after,
      };
    });

  const merge: MateServiceShape["merge"] = (input) => mergeWithProof(input);

  const updateBranch: MateServiceShape["updateBranch"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const { service, input: prInput } = yield* requirePullRequest(input.threadId);
      yield* service
        .updateBranch(prInput)
        .pipe(Effect.mapError(toServiceError("GitHub could not update the branch.", "conflict")));
      return (yield* computeProof(input.threadId)).proof;
    });

  // ── Local apply ────────────────────────────────────────────────────

  // A task on a project without a pull request (no remote, local-only work) still owes the
  // user a way into the checkout. The merge runs in the main checkout, never the worktree,
  // and refuses anything ambiguous — a dirty tree, a running turn, conflicts — instead of
  // improvising around the user's uncommitted state.
  const applyLocal: MateServiceShape["applyLocal"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const thread = yield* requireTaskShell(input.threadId);
      const branch = thread.branch;
      if (!branch) {
        return {
          outcome: "refused" as const,
          message: "This task has no branch to apply.",
        };
      }
      if (thread.session?.activeTurnId) {
        return {
          outcome: "refused" as const,
          message: "The task is still running; wait for it to finish.",
        };
      }
      if (thread.lastKnownPr) {
        return {
          outcome: "refused" as const,
          message: "This task has a pull request; merge it through the proof instead.",
        };
      }
      const project = yield* requireProjectShell(thread.projectId);
      const cwd = project.workspaceRoot;
      const run = (operation: string, args: string[], allowNonZeroExit = false) =>
        git
          .execute({ operation, cwd, args, allowNonZeroExit, timeoutMs: 30_000 })
          .pipe(Effect.mapError(toServiceError("Git could not apply the task.")));

      const dirty = yield* run("mates.applyLocal.status", ["status", "--porcelain"]);
      if (dirty.stdout.trim().length > 0) {
        return {
          outcome: "refused" as const,
          message:
            "The project checkout has uncommitted changes. Commit or stash them before applying.",
        };
      }
      const ancestry = yield* run(
        "mates.applyLocal.ancestry",
        ["merge-base", "--is-ancestor", branch, "HEAD"],
        true,
      );
      if (ancestry.code === 0) {
        return { outcome: "uptodate" as const, message: "The branch is already applied." };
      }
      const verify = yield* run("mates.applyLocal.verify", ["rev-parse", "--verify", branch], true);
      if (verify.code !== 0) {
        return { outcome: "refused" as const, message: `Branch ${branch} no longer exists.` };
      }
      const merged = yield* run("mates.applyLocal.merge", ["merge", "--no-edit", branch], true);
      if (merged.code === 0) {
        return { outcome: "merged" as const };
      }
      // Leave the checkout exactly as found: a conflicted merge in progress is worse than none.
      const conflicts = yield* run(
        "mates.applyLocal.conflicts",
        ["diff", "--name-only", "--diff-filter=U"],
        true,
      );
      const conflictingFiles = conflicts.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      yield* run("mates.applyLocal.abort", ["merge", "--abort"], true).pipe(
        Effect.catch(() => Effect.void),
      );
      return {
        outcome: "refused" as const,
        message:
          conflictingFiles.length > 0
            ? `The branch conflicts with the project in ${conflictingFiles.length} file${conflictingFiles.length === 1 ? "" : "s"}.`
            : "Git refused the merge.",
        ...(conflictingFiles.length > 0 ? { conflictingFiles } : {}),
      };
    });

  // ── Stop all ───────────────────────────────────────────────────────

  const stopAll: MateServiceShape["stopAll"] = (input) =>
    Effect.gen(function* () {
      yield* requireAvailable;
      const only = input?.mateId ?? null;
      const onlyTaskId = input?.taskId ?? null;
      if (only !== null) yield* requireMate(only);
      const interruptedSet = new Set<ThreadId>();
      const cancelledTaskIds: string[] = [];
      const cancelledDelegationIds: string[] = [];
      if (onlyTaskId !== null) {
        const item = yield* hubWorkRepository
          .get(onlyTaskId)
          .pipe(Effect.mapError(toServiceError("Could not load the task.")));
        // A task this host doesn't have (or another mate's) is refused, not reported as stopped.
        if (!item || (only !== null && item.projectId !== only)) {
          return yield* Effect.fail(fail("That task was not found.", "not-found"));
        }
        // A task that already ended needs no stop, and nothing is reported as stopped.
        if (item.workerThreadId && INTERRUPTIBLE_ITEM_STATES.has(item.state)) {
          yield* interruptThread(item.workerThreadId, "stop-all");
          interruptedSet.add(item.workerThreadId);
          // The user stopped it: it did not finish, so its mate never recaps this run.
          yield* settleOwnRecap(item.id, isoNow());
        } else if (item.state === "queued") {
          yield* hubWork
            .cancel({ workItemId: item.id, queuedOnly: true }, USER)
            .pipe(Effect.mapError(toServiceError("Could not cancel the task.", "conflict")));
          cancelledTaskIds.push(item.id);
        } else if (INTERRUPTIBLE_ITEM_STATES.has(item.state)) {
          // Its worker is still being created: there is nothing to interrupt yet, and the
          // creation cannot be called back halfway. Say so instead of reporting a Stop.
          return yield* Effect.fail(
            fail(
              "This task is still starting. Stop it again once its chat has opened.",
              "conflict",
            ),
          );
        }
        return {
          interruptedThreadIds: [...interruptedSet],
          cancelledTaskIds,
          cancelledDelegationIds,
        };
      }
      const activeDelegations = yield* requireActiveDelegations();
      for (const record of activeDelegations) {
        const stopsTarget = only === null || record.toMateId === only;
        if (
          (!stopsTarget && record.fromMateId !== only) ||
          cancelledDelegationIds.includes(record.id)
        )
          continue;
        const ended = new Set<string>();
        yield* settleLock
          .withPermits(1)(
            Effect.gen(function* () {
              const latest = yield* repository
                .getDelegation(record.id)
                .pipe(Effect.mapError(toServiceError("Could not load the delegation.")));
              if (!latest) return;
              // A sweep may have settled this hand-off since the initial read.
              if (latest.settledAt !== null) {
                if (latest.reportedAt === null) {
                  const now = isoNow();
                  yield* repository.saveDelegation({ ...latest, reportedAt: now, updatedAt: now });
                }
                return;
              }
              // One mate stops work it received. Global Stop can also follow the delegation chain.
              if (!stopsTarget || MATE_DELEGATION_TERMINAL_STATES.has(latest.state)) return;
              yield* endDelegation(latest, { state: "cancelled" }, ended, {
                cascade: only === null,
              });
            }),
          )
          .pipe(Effect.catch(() => Effect.void));
        for (const id of ended) {
          if (!cancelledDelegationIds.includes(id)) cancelledDelegationIds.push(id);
        }
      }
      for (const mate of yield* listMates()) {
        if (only !== null && mate.id !== only) continue;
        const shell = yield* threadShellOption(mate.threadId);
        if (
          Option.isSome(shell) &&
          shell.value.session?.activeTurnId &&
          !interruptedSet.has(mate.threadId)
        ) {
          yield* interruptThread(mate.threadId, "stop-all").pipe(Effect.catch(() => Effect.void));
          interruptedSet.add(mate.threadId);
        }
        for (const item of yield* listItems(mate.id)) {
          if (item.workerThreadId && INTERRUPTIBLE_ITEM_STATES.has(item.state)) {
            if (!interruptedSet.has(item.workerThreadId)) {
              const interrupted = yield* interruptThread(item.workerThreadId, "stop-all").pipe(
                Effect.as(true),
                Effect.orElseSucceed(() => false),
              );
              interruptedSet.add(item.workerThreadId);
              // The user stopped it: it did not finish, so its mate never recaps this run.
              if (interrupted) yield* settleOwnRecap(item.id, isoNow());
            }
          } else if (item.state === "queued") {
            yield* hubWork.cancel({ workItemId: item.id, queuedOnly: true }, USER).pipe(
              Effect.tap(() => Effect.sync(() => cancelledTaskIds.push(item.id))),
              Effect.catch(() => Effect.void),
            );
          }
        }
        // Like the delegation reports above: tasks that ended but were not recapped yet stay
        // unmentioned, so the next sweep cannot start a recap turn right after the Stop.
        const settledAt = isoNow();
        const own = yield* evaluateOwnRecapGroups(mate, Date.now()).pipe(
          Effect.orElseSucceed(() => null),
        );
        for (const group of own?.groups ?? []) {
          if (group.spoken || group.declined) continue;
          for (const ended of group.ended) yield* settleOwnRecap(ended.id, settledAt);
        }
      }
      return {
        interruptedThreadIds: [...interruptedSet],
        cancelledTaskIds,
        cancelledDelegationIds,
      };
    });

  // ── Reactions and read marks ───────────────────────────────────────

  /** The mate whose chat is `threadId`, without the entitlement check of `mateForThread`. */
  const requireMateThread = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const config = yield* projectAgentRepository
        .getConfigByCoordinatorThread(threadId)
        .pipe(Effect.mapError(toServiceError("Could not load the chat.")));
      const profile = Option.isSome(config) ? yield* loadProfile(config.value.projectId) : null;
      if (!profile) return yield* Effect.fail(fail("That chat is not a mate chat.", "not-found"));
      return profile;
    });

  const react: MateServiceShape["react"] = (input) =>
    Effect.gen(function* () {
      yield* requireAvailable;
      if (!isReactionEmoji(input.emoji)) {
        return yield* Effect.fail(fail("A reaction is a single emoji.", "invalid"));
      }
      yield* requireMateThread(input.threadId);
      const key = { threadId: input.threadId, messageId: input.messageId };
      const current = yield* repository
        .getMessageReactions(key)
        .pipe(Effect.mapError(toServiceError("Could not load reactions.")));
      const change = toggleReaction(current, input.emoji, input.on);
      if (change.kind === "limit") {
        return yield* Effect.fail(fail("This message has as many reactions as it can.", "limit"));
      }
      if (change.kind === "add") {
        // Only a message the chat really has takes a new reaction; taking one back never
        // needs the message, so a reaction outlives a message that disappears.
        const messages = yield* threadMessages(input.threadId);
        if (!messages.some((message) => message.id === input.messageId)) {
          return yield* Effect.fail(fail("That message was not found.", "not-found"));
        }
        yield* repository
          .addReaction({ ...key, emoji: input.emoji, createdAt: isoNow() })
          .pipe(Effect.mapError(toServiceError("Could not save the reaction.")));
      } else if (change.kind === "remove") {
        yield* repository
          .removeReaction({ ...key, emoji: input.emoji })
          .pipe(Effect.mapError(toServiceError("Could not remove the reaction.")));
      }
      const emoji =
        change.kind === "unchanged"
          ? current
          : yield* repository
              .getMessageReactions(key)
              .pipe(Effect.mapError(toServiceError("Could not load reactions.")));
      const reactions: MateMessageReactions = {
        ...key,
        emoji: emoji.slice(0, MATE_MESSAGE_REACTIONS_MAX),
      };
      if (change.kind !== "unchanged") yield* publish({ type: "reactions-updated", reactions });
      return reactions;
    });

  /** Runs `write`, then reads the mate back, publishes it and returns it. */
  const writeThenPublishMate = <E>(mateId: ProjectId, write: Effect.Effect<void, E>) =>
    Effect.gen(function* () {
      yield* write;
      const mate = yield* requireMate(mateId);
      yield* publish({ type: "mate-upserted", mate });
      return mate;
    });

  const markRead: MateServiceShape["markRead"] = (input) =>
    Effect.gen(function* () {
      yield* requireAvailable;
      yield* requireMate(input.mateId);
      return yield* writeThenPublishMate(
        input.mateId,
        repository
          .putReadMark({ projectId: input.mateId, readAt: isoNow(), markedUnread: input.unread })
          .pipe(Effect.mapError(toServiceError("Could not save the read mark."))),
      );
    });

  // ── Approval rules ─────────────────────────────────────────────────
  //
  // "Always allow for <mate>" (docs/plans/mates.md): a rule is one exact command of one mate. A
  // command approval in the mate's chat or one of its task threads whose command equals a rule
  // (after trimming, nothing else) is approved once without asking, with a line in the thread.
  // The exact command comes from the provider's `request.opened` event, never from the client
  // or the activity's display text; the request reaches the thread as its `approval.requested`
  // activity, which may come first or second. Both are joined here, in memory: a request
  // pending across a server restart has no live provider callback left to answer anyway.

  interface PendingRuleRequest {
    /** The mate whose thread asked, once the provider event said it is a rule's kind. */
    mateId: ProjectId | null;
    /** The exact (trimmed) command, from the provider event. */
    command: string | null;
    /** The request is in the thread (its pending interaction exists), so it can be answered. */
    requested: boolean;
    turnId: TurnId | null;
    lifecycleGeneration: string | undefined;
    /** A rule answered it, or the user made it a rule: never answered here again. */
    claimed: boolean;
  }
  const ruleRequests = new Map<string, PendingRuleRequest>();
  const ruleRequestEntry = (key: string): PendingRuleRequest => {
    const existing = ruleRequests.get(key);
    if (existing) return existing;
    const entry: PendingRuleRequest = {
      mateId: null,
      command: null,
      requested: false,
      turnId: null,
      lifecycleGeneration: undefined,
      claimed: false,
    };
    ruleRequests.set(key, entry);
    while (ruleRequests.size > PENDING_RULE_REQUESTS_MAX) {
      const oldest = ruleRequests.keys().next().value;
      if (oldest === undefined) break;
      ruleRequests.delete(oldest);
    }
    return entry;
  };
  const forgetRuleRequestsOf = (mateId: ProjectId) => {
    for (const [key, entry] of ruleRequests) {
      if (entry.mateId === mateId) ruleRequests.delete(key);
    }
  };

  /** The mate whose chat, or whose task's worker thread, `threadId` is; null otherwise. */
  const ruleMateForThread = (threadId: ThreadId) =>
    Effect.gen(function* () {
      if (!isServerMatesEnabled()) return null;
      const coordinator = yield* coordinatorConfigOption(threadId);
      const projectId = Option.isSome(coordinator)
        ? coordinator.value.projectId
        : ((yield* hubWorkRepository.findByWorker(threadId).pipe(Effect.orElseSucceed(() => null)))
            ?.projectId ?? null);
      if (projectId === null) return null;
      const profile = yield* repository
        .getProfile(projectId)
        .pipe(Effect.orElseSucceed(() => null));
      return profile ? profile.projectId : null;
    });

  /** Answers the request once when both halves arrived and the mate has a rule for its command. */
  const applyRule = (threadId: ThreadId, requestId: string) =>
    Effect.gen(function* () {
      const key = ruleRequestKey(threadId, requestId);
      const entry = ruleRequests.get(key);
      if (!entry || entry.claimed || !entry.requested) return;
      const { mateId, command } = entry;
      if (mateId === null || command === null) return;
      // Claimed before anything waits, so the other half arriving meanwhile does not answer too.
      entry.claimed = true;
      if (!isServerMatesEnabled() || !(yield* hasMatesAccess)) {
        entry.claimed = false;
        return;
      }
      const allowed = yield* repository
        .hasRule({ projectId: mateId, kind: "command", command })
        .pipe(Effect.orElseSucceed(() => false));
      if (!allowed) {
        // Asks the user. "Always allow" on this card still finds the request.
        entry.claimed = false;
        return;
      }
      const createdAt = isoNow();
      const answered = yield* orchestrationEngine
        .dispatch({
          type: "thread.approval.respond",
          commandId: CommandId.makeUnsafe(`mates:rule:${threadId}:${requestId}`),
          threadId,
          requestId: ApprovalRequestId.makeUnsafe(requestId),
          ...(entry.lifecycleGeneration !== undefined
            ? { lifecycleGeneration: entry.lifecycleGeneration }
            : {}),
          decision: "accept",
          createdAt,
        })
        .pipe(
          Effect.as(true),
          // Already answered (the user was faster) or gone: nothing to say in the thread.
          Effect.catch(() => Effect.succeed(false)),
        );
      if (!answered) return;
      const config = yield* configOption(mateId);
      const mateName = Option.isSome(config) ? config.value.coordinatorName : "The mate";
      const notice: MateRuleAllowedNotice = {
        mateId,
        mateName,
        command,
        requestId: ApprovalRequestId.makeUnsafe(requestId),
        createdAt,
      };
      yield* appendActivity({
        threadId,
        id: `mates:rule:${threadId}:${requestId}`,
        kind: MATE_RULE_ALLOWED_ACTIVITY_KIND,
        summary: `Allowed by a rule: ${command}`,
        payload: notice,
        turnId: entry.turnId,
      }).pipe(Effect.catch(() => Effect.void));
    });

  const noteApprovalOpened: MateServiceShape["noteApprovalOpened"] = (input) =>
    Effect.gen(function* () {
      if (!isServerMatesEnabled()) return;
      const command = ruleCommandOf(input);
      if (command === null) return;
      const mateId = yield* ruleMateForThread(input.threadId);
      if (mateId === null) return;
      const entry = ruleRequestEntry(ruleRequestKey(input.threadId, input.requestId));
      entry.mateId = mateId;
      entry.command = command;
      yield* applyRule(input.threadId, input.requestId);
    }).pipe(Effect.catchCause(() => Effect.void));

  const noteApprovalRequested: MateServiceShape["noteApprovalRequested"] = (input) =>
    Effect.gen(function* () {
      if (!isServerMatesEnabled()) return;
      const entry = ruleRequestEntry(ruleRequestKey(input.threadId, input.requestId));
      entry.requested = true;
      entry.turnId = input.turnId;
      entry.lifecycleGeneration = input.lifecycleGeneration;
      yield* applyRule(input.threadId, input.requestId);
    }).pipe(Effect.catchCause(() => Effect.void));

  const noteApprovalResolved: MateServiceShape["noteApprovalResolved"] = (input) =>
    Effect.gen(function* () {
      ruleRequests.delete(ruleRequestKey(input.threadId, input.requestId));
      if (!input.declinedTurnId) return;
      const config = yield* coordinatorConfigOption(input.threadId);
      if (Option.isSome(config) && (yield* isMateProject(config.value.projectId))) {
        declinedTurns.set(input.threadId, input.declinedTurnId);
      }
    });

  const addRule: MateServiceShape["addRule"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const entry = ruleRequests.get(ruleRequestKey(input.threadId, input.requestId));
      if (!entry || entry.mateId === null || entry.command === null) {
        return yield* Effect.fail(
          fail(
            "Only a command a mate is waiting to run can become a rule. Approve or deny it instead.",
            "invalid",
          ),
        );
      }
      // The thread must still be that mate's (a removed mate leaves nothing to allow).
      const mateId = yield* ruleMateForThread(input.threadId);
      if (mateId !== entry.mateId) {
        return yield* Effect.fail(fail("This thread no longer belongs to the mate.", "conflict"));
      }
      const current = yield* requireMate(mateId);
      const rules = current.rules ?? [];
      if (
        rules.length >= MATE_RULES_MAX &&
        !rules.some((rule) => rule.kind === "command" && rule.command === entry.command)
      ) {
        return yield* Effect.fail(
          fail(`A mate can hold ${MATE_RULES_MAX} rules. Remove one first.`, "limit"),
        );
      }
      // The user answers this request themselves now; a rule never answers it as well.
      entry.claimed = true;
      return yield* writeThenPublishMate(
        mateId,
        repository
          .addRule({
            projectId: mateId,
            kind: "command",
            command: entry.command,
            createdAt: isoNow(),
          })
          .pipe(Effect.mapError(toServiceError("Could not save the rule."))),
      );
    });

  const removeRule: MateServiceShape["removeRule"] = (input) =>
    Effect.gen(function* () {
      // Taking a permission back never needs an entitlement.
      yield* requireAvailable;
      yield* requireMate(input.mateId);
      return yield* writeThenPublishMate(
        input.mateId,
        repository
          .removeRule({ projectId: input.mateId, kind: "command", command: input.command })
          .pipe(Effect.mapError(toServiceError("Could not remove the rule."))),
      );
    });

  // ── Stream ─────────────────────────────────────────────────────────

  /**
   * The live SynMate stream. On a host that requires Alto it ends with `subscription-required`
   * as soon as access is gone: on sign-out or account deletion, when any billing read or check
   * finds no grant, and at the latest on its own periodic re-check.
   */
  const streamEvents: MateServiceShape["streamEvents"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const revoked = yield* Deferred.make<void, MateServiceError>();
        const revoke = () =>
          Deferred.doneUnsafe(
            revoked,
            Effect.fail(new MateServiceError(altoRefusal(MATES_SUBSCRIPTION_REQUIRED_MESSAGE))),
          );
        if (requiresServerAlto()) {
          // Listen before the admission check, so a sign-out during it is not missed. The
          // host's one re-check loop below reaches this stream through the same set.
          const unsubscribe = onServerAltoAccessRevoked(revoke);
          openStreamRevokers.add(revoke);
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              unsubscribe();
              openStreamRevokers.delete(revoke);
            }),
          );
        }
        yield* requireEnabled;
        const liveQueue = yield* Queue.bounded<MateStreamEvent, Cause.Done>(256);
        // Stream.fromPubSub does not deliver under this runtime; subscribe in the stream's scope.
        const subscription = yield* PubSub.subscribe(events);
        yield* Stream.fromSubscription(subscription).pipe(
          Stream.runIntoQueue(liveQueue),
          Effect.forkScoped,
        );
        const initial = yield* snapshot();
        return Stream.concat(
          Stream.succeed({ type: "snapshot" as const, snapshot: initial }),
          Stream.fromQueue(liveQueue),
        ).pipe(Stream.interruptWhen(Deferred.await(revoked)));
      }),
    );

  // One Alto re-check for the whole host while any SynMate stream is open, however many there
  // are: a lapse found here ends them all.
  if (isServerMatesEnabled()) {
    yield* Effect.gen(function* () {
      for (;;) {
        yield* Effect.sleep(STREAM_ALTO_RECHECK_MS);
        if (openStreamRevokers.size === 0 || !requiresServerAlto()) continue;
        if (yield* hasMatesAccess) continue;
        for (const revoke of [...openStreamRevokers]) revoke();
      }
    }).pipe(Effect.forkScoped);
  }

  // Hub task updates of mate Hubs become mate task events (and may change a mate's status).
  if (isServerMatesEnabled()) {
    yield* projectAgent.streamWorkItemEvents().pipe(
      Stream.runForEach((event) =>
        isMateProject(event.projectId).pipe(
          Effect.flatMap((isMate) =>
            isMate
              ? publish({
                  type: "task-upserted",
                  mateId: event.projectId,
                  task: event.workItem,
                }).pipe(Effect.andThen(refreshMateStatus(event.projectId)))
              : Effect.void,
          ),
        ),
      ),
      Effect.forkScoped,
    );
  }

  return {
    snapshot,
    ensureMain,
    create,
    update,
    remove,
    updateSettings,
    cardAction,
    shipFinishedTasks,
    requestTaskPr,
    suggest,
    cancelDelegation,
    mergeProof,
    merge,
    updateBranch,
    applyLocal,
    stopAll,
    react,
    markRead,
    addRule,
    removeRule,
    streamEvents,
    resolveCaller,
    workspaceForCaller,
    formatContextForTurn,
    roster,
    delegate,
    listDelegationsFor,
    propose,
    suggestForCaller,
    addProject,
    fullControlFor,
    noteControl,
    delegatedSources,
    ownerNote,
    isMateProject,
    evaluateDelegations,
    evaluateOwnTasks,
    captureMemory,
    selfStartRefusal,
    onProjectCreated,
    refreshThread: (threadId: ThreadId) =>
      projectAgentRepository.getConfigByCoordinatorThread(threadId).pipe(
        Effect.flatMap((config) =>
          Option.isSome(config) ? refreshMateStatus(config.value.projectId) : Effect.void,
        ),
        // Check at session settlement so a fast follow-up need not wait for the next sweep.
        Effect.andThen(() =>
          declinedTurns.has(threadId)
            ? mateForThread(threadId).pipe(
                Effect.flatMap((mate) =>
                  mate && mate.status !== "paused" ? reportUnansweredDenial(mate) : Effect.void,
                ),
              )
            : Effect.void,
        ),
        Effect.catch(() => Effect.void),
      ),
    noteApprovalOpened,
    noteApprovalRequested,
    noteApprovalResolved,
  } satisfies MateServiceShape;
});

export const MateServiceLive = Layer.effect(MateService, make);
